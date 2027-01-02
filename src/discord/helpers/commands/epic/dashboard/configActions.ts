/**
 * /dashboard: config-page actions. Each handler acknowledges its interaction
 * (deferUpdate or showModal → modalSubmit.deferUpdate), writes the change and
 * leaves feedback in session.notice; the router reloads state and re-renders.
 */

import {
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type MessageComponentInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import { fetchLoadouts, MISSION_TYPES, saveLoadoutAssignment } from '#helpers/commands/stw/loadoutAssignments.ts';
import { fetchSurvivorSquads, MAX_PRESETS, saveSurvivorMapping, saveSurvivorPreset } from '#helpers/commands/stw/survivorPresets.ts';
import AutoLoadout from '#models/AutoLoadout.ts';
import AutoSurvivors from '#models/AutoSurvivors.ts';
import { translate, type SupportedLanguage } from '#helpers/locales/index.ts';
import { log } from '#helpers/core/logger.ts';
import { callCore, callCoreWithTimeout } from '#api/glowCore.ts';
import { composeMCP } from '#helpers/epic/utils/mcp.ts';
import { refreshAccountToken } from '#helpers/epic/auth/tokenRefresh.ts';
import { getFriendsWithNames } from '#helpers/epic/friends/friendsList.ts';
import { MAX_WATCHED_FRIENDS } from '#helpers/epic/friends/friendAlertsLimits.ts';
import {
  addToWatchlist,
  getAllBrCosmetics,
  removeFromWatchlist,
  searchCosmetics,
  type BrCosmetic,
} from '#helpers/commands/br/autobuy/brData.ts';
import { addReminderItemForAi, deleteReminderItemForAi } from '#helpers/commands/br/reminder/reminder.ts';
import { ALL_DAILY_QUEST_KEYS } from '#helpers/commands/stw/daily/reroll.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import AutoSAC from '#models/AutoSAC.ts';
import AutoExpediciones, { expeditionPreferences, isSuccessMinimum, type ExpeditionStrategy } from '#models/AutoExpediciones.ts';
import AutoRecycle, { type IRecycleCategoryConfig } from '#models/AutoRecycle.ts';
import AutoBuySTW from '#models/AutoBuySTW.ts';
import AutoKick, { AUTOKICK_KICK_MODES, createAutoconfigAutoKickEntry, resolveKickMode } from '#models/AutoKick.ts';
import AutoReroll from '#models/AutoReroll.ts';
import { AUTO_PASS_KINDS, updateAutoBattlePass } from '#models/AutoBattlePass.ts';
import AutoFriendAlerts from '#models/AutoFriendAlerts.ts';
import { plainAccountEntry } from '#helpers/epic/automation/accountEntry.ts';
import {
  IDS,
  KICK_FIELDS,
  REROLL_MAX,
  REROLL_PAGE_SIZE,
  STATUS_PLATFORMS,
  STATUS_PRESENCES,
  type DashSession,
  type KickField,
} from './pages.ts';
import { RECYCLE_CATEGORIES, type DashState, type RecycleCategory, type SystemKey } from './state.ts';

import { handleBackpackConfig } from './backpack.ts';

const MODAL_TIMEOUT_MS = 5 * 60_000;

export interface ConfigDeps {
  discordId: string;
  accountId: string;
  displayName: string;
  lang: SupportedLanguage;
  locale: string | null;
  apiLang: () => Promise<string>;
  state: DashState;
}

const tr = (d: { lang: SupportedLanguage }, key: string, vars?: Record<string, string | number>) => translate(key, d.lang, vars);

function saved(session: DashSession, d: ConfigDeps) {
  session.notice = { kind: 'success', text: tr(d, 'dashboard.saved') };
}

function fail(session: DashSession, d: ConfigDeps, err: unknown, where: string) {
  log.commands.error({ error: (err as Error)?.message ?? String(err), where }, '[DASHBOARD] config action failed');
  session.notice = { kind: 'error', text: tr(d, 'dashboard.error') };
}

async function awaitModal(i: MessageComponentInteraction, customId: string): Promise<ModalSubmitInteraction | null> {
  try {
    return await i.awaitModalSubmit({
      filter: (m) => m.customId === customId && m.user.id === i.user.id,
      time: MODAL_TIMEOUT_MS,
    });
  } catch {
    return null;
  }
}

// ─── SAC (also used by the activate toggle) ─────────────────────────────────

async function applySacNow(discordId: string, accountId: string, sacCode: string): Promise<void> {
  try {
    const userInfo = await UsuarioInfo.findOne({ id: discordId });
    if (!userInfo) return;
    const { account } = await refreshAccountToken(userInfo, accountId);
    if (!account) return;
    await composeMCP({
      profile: 'common_core',
      operation: 'SetAffiliateName',
      accountId: account.accountId,
      accessToken: account.accessToken,
      body: { affiliateName: sacCode },
    });
  } catch (error: any) {
    log.commands.warn({ discordId, accountId, error: error?.message }, '[DASHBOARD] AutoSAC immediate apply failed');
  }
}

/** Shows the SAC modal, saves + activates. Returns true when the user submitted. */
export async function sacModalFlow(i: MessageComponentInteraction, d: ConfigDeps, session: DashSession): Promise<boolean> {
  const customId = `dash:modal:sac:${i.id}`;
  const input = new TextInputBuilder()
    .setCustomId('sac_code')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder(tr(d, 'autoconfig.sac.modalPlaceholder'))
    .setRequired(true)
    .setMaxLength(50);
  if (d.state.sacCode && d.state.sacCode.length <= 50) input.setValue(d.state.sacCode);

  await i.showModal(
    new ModalBuilder()
      .setCustomId(customId)
      .setTitle(tr(d, 'autoconfig.sac.modalTitle').slice(0, 45))
      .addLabelComponents(new LabelBuilder().setLabel(tr(d, 'autoconfig.sac.modalLabel')).setTextInputComponent(input)),
  );

  const submit = await awaitModal(i, customId);
  if (!submit) return false;
  await submit.deferUpdate();

  try {
    const sacCode = submit.fields.getTextInputValue('sac_code').trim();
    if (!sacCode) throw new Error('Empty SAC code');
    let doc = await AutoSAC.findOne({ discordId: d.discordId });
    if (!doc) doc = new AutoSAC({ discordId: d.discordId, accounts: new Map() });
    doc.accounts.set(d.accountId, { isActive: true, sacToSet: sacCode, accountId: d.accountId });
    doc.markModified('accounts');
    await doc.save();
    await applySacNow(d.discordId, d.accountId, sacCode);
    log.commands.info({ discordId: d.discordId, accountId: d.accountId, sacCode }, '[DASHBOARD] AutoSAC saved');
    saved(session, d);
  } catch (err) {
    fail(session, d, err, 'sac');
  }
  return true;
}

// ─── Status (also used by the activate toggle) ──────────────────────────────

export async function statusModalFlow(i: MessageComponentInteraction, d: ConfigDeps, session: DashSession): Promise<boolean> {
  const customId = `dash:modal:status:${i.id}`;
  const current = d.state.status;
  const msg = new TextInputBuilder()
    .setCustomId('status_message')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder(tr(d, 'autoconfig.statusFn.modalPlaceholder'))
    .setRequired(true)
    .setMaxLength(100);
  if (current?.mensaje && current.mensaje.length <= 100) msg.setValue(current.mensaje);

  const platform = new StringSelectMenuBuilder()
    .setCustomId('status_platform')
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(STATUS_PLATFORMS.map((p) =>
      new StringSelectMenuOptionBuilder()
        .setLabel(tr(d, `status.platforms.${p}`))
        .setValue(p)
        .setDefault((current?.plataforma ?? 'WIN') === p),
    ));
  const presence = new StringSelectMenuBuilder()
    .setCustomId('status_presence')
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(STATUS_PRESENCES.map((p) =>
      new StringSelectMenuOptionBuilder()
        .setLabel(tr(d, `status.presences.${p}`).slice(0, 100))
        .setValue(p)
        .setDefault((current?.presenceMode ?? 'online') === p),
    ));

  await i.showModal(
    new ModalBuilder()
      .setCustomId(customId)
      .setTitle(tr(d, 'autoconfig.systems.status.name').slice(0, 45))
      .addLabelComponents(
        new LabelBuilder().setLabel(tr(d, 'autoconfig.statusFn.modalLabel')).setTextInputComponent(msg),
        new LabelBuilder().setLabel(tr(d, 'dashboard.status.platform')).setStringSelectMenuComponent(platform),
        new LabelBuilder().setLabel(tr(d, 'dashboard.status.presence')).setStringSelectMenuComponent(presence),
      ),
  );

  const submit = await awaitModal(i, customId);
  if (!submit) return false;
  await submit.deferUpdate();

  try {
    const message = submit.fields.getTextInputValue('status_message').trim();
    if (!message) throw new Error('Empty status message');
    const result = await callCoreWithTimeout<{ success: boolean; reason?: string }>('status.activate', 60_000, {
      userId: d.discordId,
      accountId: d.accountId,
      message,
      platform: submit.fields.getStringSelectValues('status_platform')[0] ?? 'WIN',
      presence: submit.fields.getStringSelectValues('status_presence')[0] ?? 'online',
    });
    if (!result.success) throw new Error(result.reason ?? 'Status activation failed');
    saved(session, d);
  } catch (err) {
    fail(session, d, err, 'status');
  }
  return true;
}

// ─── simple saves ───────────────────────────────────────────────────────────

async function saveExpeditions(d: ConfigDeps, patch: {
  rewardTypes?: string[]; minSuccessPct?: number; strategy?: ExpeditionStrategy;
}) {
  let doc = await AutoExpediciones.findOne({ discordId: d.discordId });
  if (!doc) doc = new AutoExpediciones({ discordId: d.discordId, accounts: new Map() });
  const prev = doc.accounts.get(d.accountId);
  const update = { ...patch, ...(patch.rewardTypes ? { isActive: true } : {}),
    lastActivity: new Date(), displayName: d.displayName };
  if (prev) Object.assign(prev, update);
  else doc.accounts.set(d.accountId, {
    isActive: false, rewardTypes: [], createdAt: new Date(), ...expeditionPreferences(), ...update,
  });
  await doc.save();
}

async function editExpeditionMinimum(i: MessageComponentInteraction, d: ConfigDeps, session: DashSession) {
  const id = `dash:modal:exp:${i.id}`;
  const title = tr(d, 'dashboard.exp.minimum').slice(0, 45);
  const input = new TextInputBuilder().setCustomId('minimum').setRequired(true)
    .setStyle(TextInputStyle.Short).setMaxLength(3).setValue(String(d.state.expPreferences.minSuccessPct));
  await i.showModal(new ModalBuilder().setCustomId(id).setTitle(title)
    .addLabelComponents(new LabelBuilder().setLabel('0 – 100 (%)').setTextInputComponent(input)));
  const submit = await awaitModal(i, id);
  if (!submit) return;
  await submit.deferUpdate();
  const raw = submit.fields.getTextInputValue('minimum').trim();
  if (!/^\d{1,3}$/.test(raw) || !isSuccessMinimum(Number(raw))) {
    session.notice = { kind: 'error', text: `${title} · 0 – 100 (%)` };
    return;
  }
  await saveExpeditions(d, { minSuccessPct: Number(raw) });
  saved(session, d);
}

async function saveRecycle(d: ConfigDeps, cat: RecycleCategory, patch: Partial<IRecycleCategoryConfig>) {
  let doc = await AutoRecycle.findOne({ discordId: d.discordId });
  if (!doc) doc = new AutoRecycle({ discordId: d.discordId, accounts: new Map() });
  const prev: any = doc.accounts.get(d.accountId);
  const copy = (c: RecycleCategory): IRecycleCategoryConfig => ({
    enabled: Boolean(prev?.[c]?.enabled),
    rarities: [...(prev?.[c]?.rarities ?? [])],
    duplicatesOnly: Boolean(prev?.[c]?.duplicatesOnly),
  });
  const cats = Object.fromEntries(RECYCLE_CATEGORIES.map((c) => [c, copy(c)])) as Record<RecycleCategory, IRecycleCategoryConfig>;
  cats[cat] = { ...cats[cat], ...patch };
  cats[cat].enabled = cats[cat].rarities.length > 0;
  // Clearing every category turns the system off; any rarity turns it on.
  const isActive = RECYCLE_CATEGORIES.some((c) => cats[c].enabled);

  doc.accounts.set(d.accountId, {
    isActive,
    accountId: d.accountId,
    ...cats,
    createdAt: prev?.createdAt ?? new Date(),
    lastActivity: new Date(),
    lastRecycledCount: prev?.lastRecycledCount ?? 0,
  });
  doc.markModified('accounts');
  await doc.save();
}

async function saveBuyStw(d: ConfigDeps, items: string[]) {
  let doc = await AutoBuySTW.findOne({ discordId: d.discordId });
  if (!doc) doc = new AutoBuySTW({ discordId: d.discordId, accounts: new Map() });
  const prev: any = doc.accounts.get(d.accountId);
  doc.accounts.set(d.accountId, {
    isActive: items.length > 0,
    accountId: d.accountId,
    selectedItems: items,
    createdAt: prev?.createdAt ?? new Date(),
    lastActivity: new Date(),
    lastPurchaseCount: prev?.lastPurchaseCount ?? 0,
    lastGoldSpent: prev?.lastGoldSpent ?? 0,
  });
  doc.markModified('accounts');
  await doc.save();
}

async function toggleKick(d: ConfigDeps, field: KickField) {
  let doc = await AutoKick.findOne({ discordId: d.discordId });
  if (!doc) doc = new AutoKick({ discordId: d.discordId, accounts: new Map() });
  const prev = doc.accounts.get(d.accountId);
  const cfg = prev ? plainAccountEntry(prev) : createAutoconfigAutoKickEntry(d.displayName, false);

  switch (field) {
    case 'materials': cfg.transferMaterials = !cfg.transferMaterials; break;
    case 'rewards':
      cfg.collectRewards = cfg.collectRewards === false;
      if (!cfg.collectRewards) cfg.embedRewards = false;
      break;
    case 'embed': cfg.embedRewards = cfg.embedRewards === false; break;
    case 'reinvite': cfg.autoReinvite = !cfg.autoReinvite; break;
    case 'mode': {
      const mode = resolveKickMode(cfg);
      cfg.kickMode = AUTOKICK_KICK_MODES[(AUTOKICK_KICK_MODES.indexOf(mode) + 1) % AUTOKICK_KICK_MODES.length];
      cfg.autoLeave = cfg.kickMode !== 'never';
      break;
    }
  }
  cfg.lastActivity = new Date();
  doc.accounts.set(d.accountId, cfg);
  doc.markModified('accounts');
  await doc.save();

  try {
    if (typeof (global as any).updateAutoKick === 'function') (global as any).updateAutoKick();
  } catch { /* best effort */ }
}

async function saveReroll(d: ConfigDeps, quests: string[]) {
  let doc = await AutoReroll.findOne({ discordId: d.discordId });
  if (!doc) doc = new AutoReroll({ discordId: d.discordId, accounts: new Map() });
  const prev = doc.accounts.get(d.accountId);
  doc.accounts.set(d.accountId, {
    isActive: prev?.isActive ?? true,
    accountId: d.accountId,
    unwantedQuests: quests,
    createdAt: prev?.createdAt ?? new Date(),
    lastActivity: new Date(),
  });
  doc.markModified('accounts');
  await doc.save();
}

// ─── friend alerts ──────────────────────────────────────────────────────────

async function addWatchedFriend(
  d: ConfigDeps,
  session: DashSession,
  friend: { accountId: string; displayName: string },
  notify: { online: boolean; offline: boolean },
) {
  let doc = await AutoFriendAlerts.findOne({ discordId: d.discordId });
  if (!doc) doc = new AutoFriendAlerts({ discordId: d.discordId, accounts: new Map() });
  let cfg = doc.accounts.get(d.accountId);
  if (!cfg) {
    cfg = { isActive: true, accountId: d.accountId, friends: [], createdAt: new Date(), lastActivity: new Date() } as any;
    doc.accounts.set(d.accountId, cfg!);
    cfg = doc.accounts.get(d.accountId)!;
  }

  const existing = cfg.friends.find((f) => f.accountId === friend.accountId);
  if (!existing && cfg.friends.length >= MAX_WATCHED_FRIENDS) {
    session.notice = { kind: 'error', text: tr(d, 'dashboard.friends.limit', { max: MAX_WATCHED_FRIENDS }) };
    return;
  }
  if (existing) {
    existing.displayName = friend.displayName;
    existing.notifyOnline = notify.online;
    existing.notifyOffline = notify.offline;
  } else {
    cfg.friends.push({
      accountId: friend.accountId,
      displayName: friend.displayName,
      notifyOnline: notify.online,
      notifyOffline: notify.offline,
    });
  }
  cfg.lastActivity = new Date();
  doc.markModified('accounts');
  await doc.save();
  await callCore('automation.autoFriendAlerts.sync', d.discordId, d.accountId).catch(() => {});
  session.notice = { kind: 'success', text: tr(d, 'dashboard.friends.added', { name: friend.displayName }) };
}

async function removeWatchedFriend(d: ConfigDeps, session: DashSession, accountId: string) {
  const doc = await AutoFriendAlerts.findOne({ discordId: d.discordId });
  const cfg = doc?.accounts.get(d.accountId);
  const idx = cfg?.friends.findIndex((f) => f.accountId === accountId) ?? -1;
  if (!doc || !cfg || idx === -1) return;
  const [removed] = cfg.friends.splice(idx, 1);
  cfg.lastActivity = new Date();
  doc.markModified('accounts');
  await doc.save();
  await callCore('automation.autoFriendAlerts.sync', d.discordId, d.accountId).catch(() => {});
  session.notice = { kind: 'success', text: tr(d, 'dashboard.friends.removed', { name: removed.displayName }) };
}

async function friendsAddFlow(i: ButtonInteraction, d: ConfigDeps, session: DashSession) {
  const customId = `dash:modal:fa:${i.id}`;
  await i.showModal(
    new ModalBuilder()
      .setCustomId(customId)
      .setTitle(tr(d, 'dashboard.friends.modalTitle').slice(0, 45))
      .addLabelComponents(
        new LabelBuilder().setLabel(tr(d, 'dashboard.friends.nameLabel')).setTextInputComponent(
          new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(50),
        ),
        new LabelBuilder().setLabel(tr(d, 'dashboard.friends.notifyLabel').slice(0, 45)).setStringSelectMenuComponent(
          new StringSelectMenuBuilder()
            .setCustomId('notify')
            .setMinValues(1)
            .setMaxValues(2)
            .addOptions(
              new StringSelectMenuOptionBuilder().setLabel(tr(d, 'friendalerts.list.online')).setValue('online').setDefault(true),
              new StringSelectMenuOptionBuilder().setLabel(tr(d, 'friendalerts.list.offline')).setValue('offline').setDefault(true),
            ),
        ),
      ),
  );

  const submit = await awaitModal(i, customId);
  if (!submit) return;
  await submit.deferUpdate();

  const query = submit.fields.getTextInputValue('name').trim();
  const notifyValues = submit.fields.getStringSelectValues('notify');
  const notify = { online: notifyValues.includes('online'), offline: notifyValues.includes('offline') };

  const userInfo = await UsuarioInfo.findOne({ id: d.discordId });
  const { account } = userInfo ? await refreshAccountToken(userInfo, d.accountId) : { account: null };
  if (!account) {
    session.notice = { kind: 'error', text: tr(d, 'dashboard.error') };
    return;
  }

  const friends = await getFriendsWithNames(account.accountId, account.accessToken);
  const lower = query.toLowerCase();
  if (!lower) {
    session.notice = { kind: 'error', text: tr(d, 'dashboard.friends.notFound', { query }) };
    return;
  }
  const exact = friends.filter((f) => f.displayName.toLowerCase() === lower);
  const partial = exact.length ? exact : friends.filter((f) => f.displayName.toLowerCase().includes(lower));

  if (partial.length === 0) {
    session.notice = { kind: 'error', text: tr(d, 'dashboard.friends.notFound', { query }) };
    return;
  }
  if (partial.length === 1) {
    await addWatchedFriend(d, session, partial[0], notify);
    return;
  }
  session.pick = {
    system: 'autofriendalerts',
    options: partial.slice(0, 25).map((f) => ({ label: f.displayName, value: `${f.accountId}` })),
    meta: { notify, names: Object.fromEntries(partial.slice(0, 25).map((f) => [f.accountId, f.displayName])) },
  };
  session.notice = { kind: 'info', text: tr(d, 'autobuy_cmd.panel.br.matches', { query, count: partial.length }) };
}

// ─── cosmetic lists (reminder / autobuy BR) ─────────────────────────────────

async function addCosmetic(d: ConfigDeps, session: DashSession, system: SystemKey, cosmetic: BrCosmetic) {
  if (system === 'reminder') {
    const res = await addReminderItemForAi(d.discordId, cosmetic, d.locale, d.accountId);
    session.notice = { kind: res.ok ? 'success' : 'error', text: res.text.split('\n')[0] };
    return;
  }
  const res = await addToWatchlist(d.discordId, d.accountId, cosmetic.id, cosmetic);
  if (res.ok) {
    session.notice = { kind: 'success', text: tr(d, 'autobuy_cmd.panel.br.added', { item: res.displayName }) };
    return;
  }
  const key = res.reason === 'already' ? 'autobuy_cmd.errors.alreadyWatched'
    : res.reason === 'full' ? 'autobuy_cmd.errors.watchlistFull' : 'autobuy_cmd.errors.generic';
  session.notice = { kind: 'error', text: tr(d, key, { item: res.displayName ?? cosmetic.name }) };
}

async function cosmeticAddFlow(i: ButtonInteraction, d: ConfigDeps, session: DashSession, system: SystemKey) {
  const customId = `dash:modal:cos:${i.id}`;
  await i.showModal(
    new ModalBuilder()
      .setCustomId(customId)
      .setTitle(tr(d, 'autobuy_cmd.panel.br.modalTitle').slice(0, 45))
      .addLabelComponents(new LabelBuilder().setLabel(tr(d, 'autobuy_cmd.panel.br.modalLabel')).setTextInputComponent(
        new TextInputBuilder().setCustomId('query').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100),
      )),
  );

  const submit = await awaitModal(i, customId);
  if (!submit) return;
  await submit.deferUpdate();

  const query = submit.fields.getTextInputValue('query');
  const cosmetics = await getAllBrCosmetics(await d.apiLang());
  const search = searchCosmetics(cosmetics, query);
  if (search.kind === 'none') {
    session.notice = { kind: 'error', text: tr(d, 'autobuy_cmd.panel.br.notFound', { query }) };
    return;
  }
  if (search.kind === 'single') {
    await addCosmetic(d, session, system, search.cosmetic);
    return;
  }
  session.pick = {
    system,
    options: search.matches.map((c) => ({ label: `${c.name} (${c.type})`, value: c.id, description: c.id })),
  };
  session.notice = { kind: 'info', text: tr(d, 'autobuy_cmd.panel.br.matches', { query, count: search.matches.length }) };
}

async function dashboardAccount(d: ConfigDeps) {
  const user = await UsuarioInfo.findOne({ id: d.discordId });
  return user ? (await refreshAccountToken(user, d.accountId)).account : null;
}

async function savePresetFlow(i: ButtonInteraction, d: ConfigDeps, session: DashSession) {
  const customId = `dash:modal:preset:${i.id}`;
  await i.showModal(new ModalBuilder().setCustomId(customId)
    .setTitle(tr(d, 'dashboard.survivors.save').slice(0, 45))
    .addLabelComponents(new LabelBuilder().setLabel(tr(d, 'survivors.save.presetLabel').slice(0, 45))
      .setTextInputComponent(new TextInputBuilder().setCustomId('preset').setStyle(TextInputStyle.Short)
        .setRequired(true).setMaxLength(32))));
  const submit = await awaitModal(i, customId);
  if (!submit) return;
  await submit.deferUpdate();

  const name = submit.fields.getTextInputValue('preset').trim();
  if (!name || name.includes('.') || name.startsWith('$') || ['__proto__', 'constructor', 'prototype'].includes(name)) {
    session.notice = { kind: 'error', text: tr(d, 'survivors.errors.invalidName') };
    return;
  }
  const account = await dashboardAccount(d);
  if (!account) throw new Error('Missing dashboard account');
  const workers = await fetchSurvivorSquads(account.accountId, account.accessToken);
  if (!workers.length) {
    session.notice = { kind: 'error', text: tr(d, 'survivors.errors.noSurvivors') };
    return;
  }
  if (await saveSurvivorPreset(d.discordId, d.accountId, name, workers)) saved(session, d);
  else session.notice = { kind: 'error', text: tr(d, 'survivors.errors.maxPresets', { max: MAX_PRESETS }) };
}

async function editAssignment(
  i: MessageComponentInteraction, system: 'autoloadout' | 'autosurvivors', d: ConfigDeps, session: DashSession,
) {
  const id = i.customId;
  if (id === IDS.presetSave && system === 'autosurvivors' && i.isButton()) {
    await savePresetFlow(i, d, session);
    return true;
  }
  const value = i.isStringSelectMenu() ? i.values[0] : undefined;
  if (id === IDS.mission && value && MISSION_TYPES.includes(value)) {
    await i.deferUpdate();
    if (system === 'autoloadout') {
      const account = await dashboardAccount(d);
      if (!account) throw new Error('Missing dashboard account');
      const loadouts = (await fetchLoadouts(account.accountId, account.accessToken, d.lang))
        .filter((loadout) => loadout.commanderTemplateId);
      session.assignment = { mission: value, loadouts };
      if (!loadouts.length) session.notice = { kind: 'info', text: tr(d, 'autoloadout.autocomplete.noLoadouts') };
    } else session.assignment = { mission: value };
    return true;
  }

  const mission = session.assignment?.mission;
  if (id === IDS.presetDelete && system === 'autosurvivors' && value && d.state.survivorPresets.includes(value)) {
    await i.deferUpdate();
    const doc = await AutoSurvivors.findOne({ discordId: d.discordId });
    const cfg = doc?.accounts.get(d.accountId);
    if (!doc || !cfg?.presets.delete(value)) return true;
    for (const [type, name] of cfg.missionMappings) {
      if (name === value) cfg.missionMappings.delete(type);
    }
    await doc.save();
  } else if (mission && id === IDS.assignmentRemove && i.isButton()) {
    await i.deferUpdate();
    if (system === 'autoloadout') {
      const doc = await AutoLoadout.findOne({ discordId: d.discordId });
      if (doc?.accounts.get(d.accountId)?.loadouts.delete(mission)) await doc.save();
    } else {
      const doc = await AutoSurvivors.findOne({ discordId: d.discordId });
      if (doc?.accounts.get(d.accountId)?.missionMappings.delete(mission)) await doc.save();
    }
  } else if (mission && value && id.startsWith(IDS.assignment)) {
    await i.deferUpdate();
    if (system === 'autoloadout') {
      const loadout = session.assignment?.loadouts?.find((candidate) => candidate.guid === value);
      if (!loadout) return true;
      await saveLoadoutAssignment(d.discordId, d.accountId, mission, loadout);
    } else if (!await saveSurvivorMapping(d.discordId, d.accountId, mission, value)) {
      session.notice = { kind: 'error', text: tr(d, 'survivors.errors.presetNotFound', { name: value }) };
      return true;
    }
  } else return false;

  saved(session, d);
  return true;
}

// ─── router for config components ───────────────────────────────────────────

/** Returns true when the interaction belonged to a config page. */
export async function handleConfigInteraction(
  i: MessageComponentInteraction,
  system: SystemKey,
  session: DashSession,
  d: ConfigDeps,
): Promise<boolean> {
  const id = i.customId;
  const values = i.isStringSelectMenu() ? (i as StringSelectMenuInteraction).values : [];

  try {
    if (id.startsWith('dash:backpack:')) {
      return system === 'recyclebackpack' && await handleBackpackConfig(i, d, session);
    }
    if (system === 'autoloadout' || system === 'autosurvivors') {
      return await editAssignment(i, system, d, session);
    }
    const listPage = system === 'autofriendalerts' || system === 'reminder' || system === 'autobuyselected';
    if ((id.startsWith('dash:exp:') && system !== 'autoexpediciones')
      || (id.startsWith('dash:pass:') && system !== 'autobattlepass')
      || (id.startsWith('dash:rec:') && system !== 'autorecycle')
      || (id.startsWith('dash:stw:') && system !== 'autobuystw')
      || (id.startsWith(IDS.kick) && system !== 'autokick')
      || (id.startsWith(IDS.reroll) && system !== 'autoreroll')
      || (id.startsWith('dash:list:') && !listPage)) return false;

    if (system === 'autosac' && id === IDS.sacEdit && i.isButton()) {
      await sacModalFlow(i, d, session);
      return true;
    }
    if (system === 'status' && id === IDS.statusEdit && i.isButton()) {
      await statusModalFlow(i, d, session);
      return true;
    }
    if (id === IDS.listAdd && i.isButton()) {
      session.pick = undefined;
      if (system === 'autofriendalerts') await friendsAddFlow(i, d, session);
      else await cosmeticAddFlow(i, d, session, system);
      return true;
    }

    if (id === IDS.expMinimum && values[0] === 'custom') {
      await editExpeditionMinimum(i, d, session);
      return true;
    }

    // Everything below is a plain update.
    if (!id.startsWith('dash:exp:') && !id.startsWith('dash:pass:') && !id.startsWith('dash:rec:') && !id.startsWith('dash:stw:')
      && !id.startsWith(IDS.kick) && !id.startsWith(IDS.reroll)
      && !id.startsWith(IDS.listDel) && id !== IDS.listPick && id !== IDS.pickCancel) {
      return false;
    }
    await i.deferUpdate();

    if (id === IDS.expTypes) {
      await saveExpeditions(d, { rewardTypes: values });
      saved(session, d);
    } else if (id === IDS.expMinimum && /^\d{1,3}$/.test(values[0]) && isSuccessMinimum(Number(values[0]))) {
      await saveExpeditions(d, { minSuccessPct: Number(values[0]) });
      saved(session, d);
    } else if (id === IDS.expStrategy && (values[0] === 'seguras' || values[0] === 'cantidad')) {
      await saveExpeditions(d, { strategy: values[0] });
      saved(session, d);
    } else if (id === IDS.passFrequency && (values[0] === 'daily' || values[0] === 'weekly')) {
      await updateAutoBattlePass(d.discordId, d.accountId, { frequency: values[0] });
      saved(session, d);
    } else if (id === IDS.passKinds) {
      const passes = AUTO_PASS_KINDS.filter((kind) => values.includes(kind));
      if (passes.length) {
        await updateAutoBattlePass(d.discordId, d.accountId, { passes });
        saved(session, d);
      }
    } else if (id.startsWith(IDS.recRarity)) {
      await saveRecycle(d, id.slice(IDS.recRarity.length) as RecycleCategory, {
        rarities: values as IRecycleCategoryConfig['rarities'],
      });
      saved(session, d);
    } else if (id.startsWith(IDS.recDupes)) {
      const cat = id.slice(IDS.recDupes.length) as RecycleCategory;
      await saveRecycle(d, cat, { duplicatesOnly: !d.state.recycle?.[cat]?.duplicatesOnly });
      saved(session, d);
    } else if ((id === IDS.stwItems && i.isStringSelectMenu()) || (id === IDS.stwClear && i.isButton())) {
      await saveBuyStw(d, id === IDS.stwClear ? [] : values);
      saved(session, d);
    } else if (id.startsWith(IDS.kick)) {
      const field = id.slice(IDS.kick.length) as KickField;
      if ((KICK_FIELDS as readonly string[]).includes(field)) {
        await toggleKick(d, field);
        saved(session, d);
      }
    } else if (id.startsWith(IDS.reroll)) {
      const page = Number(id.slice(IDS.reroll.length)) || 0;
      const pageKeys = new Set(ALL_DAILY_QUEST_KEYS.slice(page * REROLL_PAGE_SIZE, (page + 1) * REROLL_PAGE_SIZE));
      const kept = d.state.rerollQuests.map((q) => q.toLowerCase()).filter((q) => !pageKeys.has(q));
      const next = [...new Set([...kept, ...values])];
      if (next.length > REROLL_MAX) {
        session.notice = { kind: 'error', text: tr(d, 'dailyCmd.reroll.listFull') };
      } else {
        await saveReroll(d, next);
        saved(session, d);
      }
    } else if (id === IDS.pickCancel) {
      session.pick = undefined;
    } else if (id === IDS.listPick) {
      const pick = session.pick;
      session.pick = undefined;
      const value = values[0];
      if (!pick || pick.system !== system || !pick.options.some((option) => option.value === value)) return true;
      if (pick.system === 'autofriendalerts') {
        const names = (pick.meta?.names ?? {}) as Record<string, string>;
        const notify = (pick.meta?.notify ?? { online: true, offline: true }) as { online: boolean; offline: boolean };
        await addWatchedFriend(d, session, { accountId: value, displayName: names[value] ?? value }, notify);
      } else {
        const cosmetics = await getAllBrCosmetics(await d.apiLang());
        const cosmetic = cosmetics.find((c) => c.id === value);
        if (cosmetic) await addCosmetic(d, session, pick.system, cosmetic);
      }
    } else if (id.startsWith(IDS.listDel)) {
      const value = values[0];
      if (!value) return true;
      if (system === 'autofriendalerts') {
        await removeWatchedFriend(d, session, value);
      } else if (system === 'reminder') {
        const res = await deleteReminderItemForAi(d.discordId, value, d.locale, d.accountId);
        session.notice = { kind: res.ok ? 'success' : 'error', text: res.text.split('\n')[0] };
      } else {
        const cosmetics = await getAllBrCosmetics(await d.apiLang());
        const res = await removeFromWatchlist(d.discordId, d.accountId, value, cosmetics.find((c) => c.id === value));
        session.notice = res.ok
          ? { kind: 'success', text: tr(d, 'autobuy_cmd.panel.br.removed', { item: res.displayName }) }
          : { kind: 'error', text: tr(d, 'autobuy_cmd.errors.notInWatchlist') };
      }
    }
  } catch (err) {
    fail(session, d, err, id);
  }
  return true;
}
