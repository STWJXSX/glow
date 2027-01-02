/**
 * /dashboard: Components V2 page renderers (home, category, per-system config).
 *
 * Budget: Discord allows 40 components per V2 message (every container, text,
 * separator, section, row, button and select counts). The largest page here
 * (category with 5 systems) uses ~26.
 */

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  SectionBuilder,
  SeparatorBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
  type Client,
} from 'discord.js';
import { translate, type SupportedLanguage } from '#helpers/locales/index.ts';
import { getEmoji, getEmojiButtonComponent, type EMOJI_IDS } from '#helpers/core/emojis.ts';
import { EMBED_COLORS } from '#helpers/core/embedHelper.ts';
import { MISSION_TYPES, type LoadoutInfo } from '#helpers/commands/stw/loadoutAssignments.ts';
import { resolveKickMode } from '#models/AutoKick.ts';
import { AUTO_PASS_FREQUENCIES, AUTO_PASS_KINDS } from '#models/AutoBattlePass.ts';
import { ALL_BUYABLE_KEYS, getBuyableItemLabel, ITEM_EMOJI_MAP } from '#helpers/epic/stw/stwBuyableItems.ts';
import { translateStwQuestName } from '#helpers/epic/stw/shop/stwShopTranslations.ts';
import { ALL_DAILY_QUEST_KEYS } from '#helpers/commands/stw/daily/reroll.ts';
import { MAX_WATCHED_FRIENDS } from '#helpers/epic/friends/friendAlertsLimits.ts';
import {
  CONFIGURABLE_SYSTEMS,
  PANEL_SECTIONS,
  RECYCLE_CATEGORIES,
  RECYCLE_RARITIES,
  SECTION_KEYS,
  type DashState,
  type SectionKey,
  type SystemKey,
} from './state.ts';

import { renderBackpackConfig } from './backpack.ts';

export const EXP_TYPES = ['Heroes', 'Survivors', 'Supplies', 'Resources', 'Traps', 'Weapons'] as const;
export const STATUS_PLATFORMS = ['WIN', 'AND', 'PSN', 'XBL', 'SWT', 'IOS', 'MAC'] as const;
export const STATUS_PRESENCES = ['online', 'dnd', 'away'] as const;
export const REROLL_PAGE_SIZE = 25;
export const REROLL_MAX = 25;
export const LIST_MAX = 50;
const LIST_PREVIEW = 15;

export const IDS = {
  nav: 'dash:nav',
  home: 'dash:home',
  back: 'dash:back',
  toggle: 'dash:toggle:',
  configure: 'dash:cfg',
  sync: 'dash:sync',
  expTypes: 'dash:exp:types',
  expMinimum: 'dash:exp:minimum',
  expStrategy: 'dash:exp:strategy',
  passFrequency: 'dash:pass:frequency',
  passKinds: 'dash:pass:kinds',
  recRarity: 'dash:rec:rar:',
  recDupes: 'dash:rec:dup:',
  stwItems: 'dash:stw:items',
  stwClear: 'dash:stw:clear',
  sacEdit: 'dash:sac:edit',
  statusEdit: 'dash:status:edit',
  kick: 'dash:kick:',
  reroll: 'dash:reroll:',
  listAdd: 'dash:list:add',
  listDel: 'dash:list:del:',
  listPick: 'dash:list:pick',
  pickCancel: 'dash:pick:cancel',
  mission: 'dash:mission',
  assignment: 'dash:assignment:',
  assignmentRemove: 'dash:assignment:remove',
  presetSave: 'dash:preset:save',
  presetDelete: 'dash:preset:delete',
} as const;

export type DashView =
  | { kind: 'home' }
  | { kind: 'category'; section: SectionKey }
  | { kind: 'config'; system: SystemKey };

export interface DashNotice {
  kind: 'success' | 'error' | 'info';
  text: string;
}

export interface DashPickOption {
  label: string;
  value: string;
  description?: string;
}

export interface DashPick {
  system: SystemKey;
  options: DashPickOption[];
  meta?: Record<string, unknown>;
}

export interface DashSession {
  view: DashView;
  notice?: DashNotice;
  pick?: DashPick;
  loading?: SystemKey;
  activateBackpackOnSelection?: boolean;
  assignment?: { mission: string; loadouts?: LoadoutInfo[] };
}

export interface DashCtx {
  client: Client;
  lang: SupportedLanguage;
  displayName: string;
  avatarUrl: string | null;
  canUse: (system: SystemKey) => boolean;
  tierEmojiKey: (system: SystemKey) => keyof typeof EMOJI_IDS | null;
  /** cosmeticId → "Name (Type)" for the AutoBuy BR list. */
  cosmeticNames?: Map<string, string>;
}

// ─── small helpers ──────────────────────────────────────────────────────────

const t = (ctx: DashCtx, key: string, vars?: Record<string, string | number>) => translate(key, ctx.lang, vars);
const clip = (s: string, max = 100) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);
const text = (content: string) => new TextDisplayBuilder().setContent(content);

export function systemName(ctx: DashCtx, system: SystemKey): string {
  return t(ctx, `autoconfig.systems.${system}.name`);
}

export function sectionName(ctx: DashCtx, section: SectionKey): string {
  return t(ctx, `autoconfig.sections.${section}`);
}

function tierBadge(ctx: DashCtx, system: SystemKey): string {
  const key = ctx.tierEmojiKey(system);
  return key ? `${getEmoji(ctx.client, key)} ` : '';
}

function statusEmoji(ctx: DashCtx, st: DashState, session: DashSession, system: SystemKey): string {
  if (session.loading === system) return getEmoji(ctx.client, 'loading');
  return getEmoji(ctx.client, st.active[system] ? 'active' : 'inactive');
}

function withEmoji(btn: ButtonBuilder, key: keyof typeof EMOJI_IDS | null): ButtonBuilder {
  if (!key) return btn;
  const emoji = getEmojiButtonComponent(key);
  if (emoji) btn.setEmoji(emoji);
  return btn;
}

function noticeLine(ctx: DashCtx, notice: DashNotice): string {
  const key = notice.kind === 'success' ? 'success' : notice.kind === 'error' ? 'error' : 'importante';
  return `${getEmoji(ctx.client, key)} ${notice.text}`;
}

export function expTypeLabel(ctx: DashCtx, type: string): string {
  return t(ctx, `autoconfig.expediciones.types.${type.toLowerCase()}`);
}

function recycleLabel(ctx: DashCtx, cat: string): string {
  return t(ctx, `recycleArmory.cmd.categories.${cat}`);
}

function platformLabel(ctx: DashCtx, p: string): string {
  return t(ctx, `status.platforms.${p}`);
}

function presenceLabel(ctx: DashCtx, p: string): string {
  return t(ctx, `status.presences.${p}`);
}

/** One-line config summary shown under the system name ('' when nothing to say). */
export function systemSummary(ctx: DashCtx, st: DashState, system: SystemKey): string {
  switch (system) {
    case 'autosac':
      return st.active.autosac && st.sacCode ? `\`${st.sacCode}\`` : '';
    case 'status':
      return st.active.status && st.status
        ? `\`${clip(st.status.mensaje, 40)}\` · ${platformLabel(ctx, st.status.plataforma)}`
        : '';
    case 'autoexpediciones':
      return st.expTypes.length ? [st.expTypes.map(x => expTypeLabel(ctx, x)).join(', '),
        `${st.expPreferences.minSuccessPct}%`, t(ctx, `dashboard.exp.${st.expPreferences.strategy}`)].join(' · ') : '';
    case 'autobattlepass':
      return [t(ctx, `dashboard.pass.${st.battlePass.frequency}`),
        ...st.battlePass.passes.map((kind) => t(ctx, `battlepass.kinds.${kind}`))].join(' · ');
    case 'autorecycle': {
      if (!st.recycle) return '';
      const cats = RECYCLE_CATEGORIES.filter((c) => st.recycle![c].enabled && st.recycle![c].rarities.length);
      return cats.map((c) => recycleLabel(ctx, c)).join(', ');
    }
    case 'autobuystw':
      return st.stwItems.length ? t(ctx, 'dashboard.summary.items', { count: st.stwItems.length }) : '';
    case 'autokick':
      return st.kick ? t(ctx, `party.autokick.configurar.buttons.kickMode.${resolveKickMode(st.kick)}`) : '';
    case 'autoreroll':
      return st.rerollQuests.length ? t(ctx, 'dashboard.summary.quests', { count: st.rerollQuests.length }) : '';
    case 'reminder':
      return st.reminderItems.length ? t(ctx, 'dashboard.summary.items', { count: st.reminderItems.length }) : '';
    case 'autobuyselected':
      return st.watchedIds.length ? t(ctx, 'dashboard.summary.items', { count: st.watchedIds.length }) : '';
    case 'autofriendalerts':
      return st.friends.length
        ? t(ctx, 'dashboard.summary.friends', { count: st.friends.length, max: MAX_WATCHED_FRIENDS })
        : '';
    case 'autoloadout':
    case 'autosurvivors': {
      const count = Object.keys(system === 'autoloadout' ? st.loadouts : st.survivorMappings).length;
      return count ? t(ctx, 'dashboard.summary.configured', { count }) : '';
    }
    default:
      return '';
  }
}

function toggleButton(ctx: DashCtx, st: DashState, session: DashSession, system: SystemKey, disabled: boolean): ButtonBuilder {
  const btn = new ButtonBuilder().setCustomId(`${IDS.toggle}${system}`);
  const isOn = st.active[system];
  if (!isOn && !ctx.canUse(system)) {
    return withEmoji(
      btn.setLabel(t(ctx, 'autoconfig.status.requiresPremium')).setStyle(ButtonStyle.Secondary).setDisabled(true),
      ctx.tierEmojiKey(system),
    );
  }
  if (session.loading === system) {
    return withEmoji(
      btn.setLabel(t(ctx, 'autoconfig.status.processing')).setStyle(ButtonStyle.Secondary).setDisabled(true),
      'loading',
    );
  }
  btn
    .setLabel(t(ctx, isOn ? 'autoconfig.status.active' : 'autoconfig.status.inactive'))
    .setStyle(isOn ? ButtonStyle.Success : ButtonStyle.Danger)
    .setDisabled(disabled || Boolean(session.loading));
  return withEmoji(btn, ctx.tierEmojiKey(system));
}

function navSelect(ctx: DashCtx, st: DashState, current: SectionKey | null, disabled: boolean) {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(IDS.nav)
    .setPlaceholder(t(ctx, 'dashboard.nav.placeholder'))
    .setDisabled(disabled)
    .addOptions(SECTION_KEYS.map((s) => {
      const systems = PANEL_SECTIONS[s] as SystemKey[];
      const activeCount = systems.filter((x) => st.active[x]).length;
      return new StringSelectMenuOptionBuilder()
        .setLabel(clip(sectionName(ctx, s)))
        .setValue(s)
        .setDescription(clip(t(ctx, 'dashboard.nav.activeCount', { active: activeCount, total: systems.length })))
        .setDefault(s === current);
    }));
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

function syncButton(ctx: DashCtx, disabled: boolean): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(IDS.sync)
    .setLabel(t(ctx, 'autoconfig.bulkSync.button'))
    .setStyle(ButtonStyle.Primary)
    .setDisabled(disabled);
}

function backButton(ctx: DashCtx, customId: string, disabled: boolean): ButtonBuilder {
  return withEmoji(
    new ButtonBuilder().setCustomId(customId).setLabel(t(ctx, 'dashboard.back')).setStyle(ButtonStyle.Secondary).setDisabled(disabled),
    'page_prev',
  );
}

function baseContainer(): ContainerBuilder {
  return new ContainerBuilder().setAccentColor(EMBED_COLORS.info);
}

// ─── home ───────────────────────────────────────────────────────────────────

export function renderHome(ctx: DashCtx, st: DashState, session: DashSession, inactive = false): ContainerBuilder {
  const c = baseContainer();
  const blocks: string[] = [];
  for (const s of SECTION_KEYS) {
    const lines = (PANEL_SECTIONS[s] as SystemKey[]).map(
      (sys) => `> ${tierBadge(ctx, sys)}${statusEmoji(ctx, st, session, sys)} ${systemName(ctx, sys)}`,
    );
    blocks.push(`__${sectionName(ctx, s)}__\n${lines.join('\n')}`);
  }

  const header = `**\`${ctx.displayName}\`**`;
  if (ctx.avatarUrl) {
    c.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(text(header), text(blocks.join('\n\n')))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(ctx.avatarUrl)),
    );
  } else {
    c.addTextDisplayComponents(text(`${header}\n\n${blocks.join('\n\n')}`));
  }

  if (session.notice) c.addTextDisplayComponents(text(noticeLine(ctx, session.notice)));

  if (inactive) {
    c.addTextDisplayComponents(text(t(ctx, 'epic.inactivePanel')));
    return c;
  }

  c.addTextDisplayComponents(text(`-# ${getEmoji(ctx.client, 'importante')} ${t(ctx, 'autoconfig.panelDisclaimer')}`));
  c.addActionRowComponents(navSelect(ctx, st, null, false));
  c.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(syncButton(ctx, Boolean(session.loading))));
  return c;
}

// ─── category ───────────────────────────────────────────────────────────────

export function renderCategory(ctx: DashCtx, st: DashState, session: DashSession, section: SectionKey): ContainerBuilder {
  const c = baseContainer();
  const systems = PANEL_SECTIONS[section] as SystemKey[];
  const activeCount = systems.filter((x) => st.active[x]).length;

  c.addTextDisplayComponents(text(
    `__${sectionName(ctx, section)}__\n-# \`${ctx.displayName}\` · ${t(ctx, 'dashboard.nav.activeCount', { active: activeCount, total: systems.length })}`,
  ));
  if (session.notice) c.addTextDisplayComponents(text(noticeLine(ctx, session.notice)));
  c.addActionRowComponents(navSelect(ctx, st, section, false));
  c.addSeparatorComponents(new SeparatorBuilder());

  for (const sys of systems) {
    const summary = systemSummary(ctx, st, sys);
    const line = `${tierBadge(ctx, sys)}${statusEmoji(ctx, st, session, sys)} **${systemName(ctx, sys)}**${summary ? `\n-# ${summary}` : ''}`;
    c.addSectionComponents(
      new SectionBuilder().addTextDisplayComponents(text(line)).setButtonAccessory(toggleButton(ctx, st, session, sys, false)),
    );
  }

  const configurable = systems.filter((s) => CONFIGURABLE_SYSTEMS.has(s) && ctx.canUse(s));
  c.addSeparatorComponents(new SeparatorBuilder());
  if (configurable.length) {
    c.addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(IDS.configure)
        .setPlaceholder(t(ctx, 'dashboard.configure.placeholder'))
        .setDisabled(Boolean(session.loading))
        .addOptions(configurable.map((s) => {
          const opt = new StringSelectMenuOptionBuilder().setLabel(clip(systemName(ctx, s))).setValue(s);
          const summary = systemSummary(ctx, st, s).replace(/`/g, '');
          if (summary) opt.setDescription(clip(summary));
          return opt;
        })),
    ));
  }
  c.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(
    backButton(ctx, IDS.home, Boolean(session.loading)),
    syncButton(ctx, Boolean(session.loading)),
  ));
  return c;
}

// ─── config pages ───────────────────────────────────────────────────────────

export function renderConfig(ctx: DashCtx, st: DashState, session: DashSession, system: SystemKey): ContainerBuilder {
  const c = baseContainer();
  const summary = systemSummary(ctx, st, system);
  c.addSectionComponents(
    new SectionBuilder()
      .addTextDisplayComponents(text(
        `${tierBadge(ctx, system)}__${systemName(ctx, system)}__\n-# \`${ctx.displayName}\`${summary ? ` · ${summary}` : ''}`,
      ))
      .setButtonAccessory(toggleButton(ctx, st, session, system, false)),
  );
  if (session.notice) c.addTextDisplayComponents(text(noticeLine(ctx, session.notice)));
  c.addSeparatorComponents(new SeparatorBuilder());

  const busy = Boolean(session.loading);
  switch (system) {
    case 'autoexpediciones': configExpeditions(ctx, st, c, busy); break;
    case 'recyclebackpack': renderBackpackConfig(ctx.lang, st.backpack, c, busy); break;
    case 'autobattlepass': configBattlePass(ctx, st, c, busy); break;
    case 'autorecycle': configRecycle(ctx, st, c, busy); break;
    case 'autobuystw': configBuyStw(ctx, st, c, busy); break;
    case 'autosac': configSac(ctx, st, c, busy); break;
    case 'status': configStatus(ctx, st, c, busy); break;
    case 'autokick': configKick(ctx, st, c, busy); break;
    case 'autoreroll': configReroll(ctx, st, c, busy); break;
    case 'reminder': configReminder(ctx, st, session, c, busy); break;
    case 'autobuyselected': configBuySelected(ctx, st, session, c, busy); break;
    case 'autofriendalerts': configFriends(ctx, st, session, c, busy); break;
    case 'autoloadout':
    case 'autosurvivors': configAssignments(ctx, st, session, c, system, busy); break;
    default:
      break;
  }

  c.addSeparatorComponents(new SeparatorBuilder());
  c.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(backButton(ctx, IDS.back, busy)));
  return c;
}

function configAssignments(
  ctx: DashCtx, st: DashState, session: DashSession, c: ContainerBuilder,
  system: 'autoloadout' | 'autosurvivors', busy: boolean,
) {
  const survivors = system === 'autosurvivors';
  const assignments = survivors ? st.survivorMappings : Object.fromEntries(
    Object.entries(st.loadouts).map(([mission, loadout]) => [
      mission, `#${loadout.loadoutIndex} · ${loadout.commanderDisplayName}`,
    ]),
  );
  const lines = Object.entries(assignments).map(([mission, name]) => `> **${mission}** · ${name}`);
  if (lines.length) c.addTextDisplayComponents(text(listLines(lines, ctx)));

  const menu = (id: string, label: string, options: DashPickOption[], current?: string) =>
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(clip(label, 150)).setDisabled(busy)
        .addOptions(options.map(({ label, value }) =>
          new StringSelectMenuOptionBuilder().setLabel(clip(label)).setValue(value).setDefault(value === current))),
    );

  const mission = session.assignment?.mission;
  const missionLabel = t(ctx, survivors ? 'survivors.config.missionLabel' : 'autoloadout.add.missionLabel');
  if (!survivors || st.survivorPresets.length || lines.length) {
    c.addActionRowComponents(menu(IDS.mission, missionLabel, MISSION_TYPES.map((name) => ({ label: name, value: name })), mission));
  }

  if (mission) {
    const choices = survivors
      ? st.survivorPresets.map((name) => ({ label: name, value: name }))
      : (session.assignment?.loadouts ?? []).map((l) => ({ label: `#${l.index} · ${l.commanderDisplayName}`, value: l.guid }));
    const current = survivors ? assignments[mission] : st.loadouts[mission]?.loadoutGUID;
    const label = t(ctx, survivors ? 'survivors.config.presetLabel' : 'autoloadout.add.loadoutLabel');
    for (let offset = 0; offset < choices.length; offset += 25) {
      c.addActionRowComponents(menu(`${IDS.assignment}${offset}`, label, choices.slice(offset, offset + 25), current));
    }
    if (assignments[mission]) {
      c.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(IDS.assignmentRemove).setLabel(clip(t(ctx, 'dashboard.assignment.remove'), 80))
          .setStyle(ButtonStyle.Danger).setDisabled(busy),
      ));
    }
  }

  if (survivors) {
    c.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(IDS.presetSave).setLabel(clip(t(ctx, 'dashboard.survivors.save'), 80))
        .setStyle(ButtonStyle.Primary).setDisabled(busy),
    ));
    if (st.survivorPresets.length) {
      c.addActionRowComponents(menu(IDS.presetDelete, t(ctx, 'dashboard.survivors.delete'),
        st.survivorPresets.map((name) => ({ label: name, value: name }))));
    }
  }
}

function configExpeditions(ctx: DashCtx, st: DashState, c: ContainerBuilder, busy: boolean) {
  const { minSuccessPct, strategy } = st.expPreferences;
  c.addTextDisplayComponents(text(`> ${t(ctx, 'dashboard.exp.hint')}`));
  c.addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(IDS.expTypes)
      .setPlaceholder(t(ctx, 'autoconfig.expediciones.footer'))
      .setMinValues(1)
      .setMaxValues(EXP_TYPES.length)
      .setDisabled(busy)
      .addOptions(EXP_TYPES.map((type) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(clip(expTypeLabel(ctx, type)))
          .setDescription(clip(t(ctx, `autoconfig.expediciones.types.${type.toLowerCase()}_desc`)))
          .setValue(type)
          .setDefault(st.expTypes.includes(type)),
      )),
  ));
  const presets = [...new Set([0, 10, 25, 50, 75, 90, 100, minSuccessPct])].sort((a, b) => a - b);
  const minimum = t(ctx, 'dashboard.exp.minimum');
  c.addTextDisplayComponents(text(`**${minimum}** · ${minSuccessPct}%\n-# ${t(ctx, 'dashboard.exp.explain')}`));
  c.addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(IDS.expMinimum).setDisabled(busy)
      .setPlaceholder(clip(minimum))
      .addOptions(...presets.map(pct => new StringSelectMenuOptionBuilder()
        .setLabel(pct === 0 ? t(ctx, 'dashboard.exp.none') : `${pct}%`)
        .setValue(String(pct)).setDefault(minSuccessPct === pct)),
        new StringSelectMenuOptionBuilder().setLabel(t(ctx, 'dashboard.exp.custom')).setValue('custom')),
  ));
  c.addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(IDS.expStrategy).setDisabled(busy)
      .addOptions(...(['seguras', 'cantidad'] as const).map(mode => new StringSelectMenuOptionBuilder()
        .setLabel(clip(t(ctx, `dashboard.exp.${mode}`))).setValue(mode).setDefault(strategy === mode))),
  ));
}

function configBattlePass(ctx: DashCtx, st: DashState, c: ContainerBuilder, busy: boolean) {
  const { frequency, passes } = st.battlePass;
  c.addTextDisplayComponents(text(`> ${t(ctx, 'dashboard.pass.hint')}`));
  c.addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(IDS.passFrequency).setDisabled(busy)
      .addOptions(AUTO_PASS_FREQUENCIES.map((value) => new StringSelectMenuOptionBuilder()
        .setLabel(clip(t(ctx, `dashboard.pass.${value}`))).setValue(value).setDefault(frequency === value))),
  ));
  c.addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(IDS.passKinds).setDisabled(busy)
      .setMinValues(1).setMaxValues(AUTO_PASS_KINDS.length)
      .addOptions(AUTO_PASS_KINDS.map((kind) => new StringSelectMenuOptionBuilder()
        .setLabel(clip(t(ctx, `battlepass.kinds.${kind}`))).setValue(kind).setDefault(passes.includes(kind)))),
  ));
}

function configRecycle(ctx: DashCtx, st: DashState, c: ContainerBuilder, busy: boolean) {
  c.addTextDisplayComponents(text(`> ${t(ctx, 'dashboard.recycle.hint')}\n-# ${t(ctx, 'autoconfig.recycleWizard.footer')}`));
  for (const cat of RECYCLE_CATEGORIES) {
    const cfg = st.recycle?.[cat];
    const selected = cfg?.enabled ? cfg.rarities : [];
    c.addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`${IDS.recRarity}${cat}`)
        .setPlaceholder(clip(`${recycleLabel(ctx, cat)}: ${t(ctx, 'dashboard.recycle.none')}`, 150))
        .setMinValues(0)
        .setMaxValues(RECYCLE_RARITIES.length)
        .setDisabled(busy)
        .addOptions(RECYCLE_RARITIES.map((r) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(clip(`${recycleLabel(ctx, cat)} · ${t(ctx, `autoconfig.recycleWizard.${r}`)}`))
            .setValue(r)
            .setDefault(selected.includes(r)),
        )),
    ));
  }
  c.addTextDisplayComponents(text(`-# ${t(ctx, 'dashboard.recycle.dupesHint')}`));
  c.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(
    RECYCLE_CATEGORIES.map((cat) => {
      const dupes = Boolean(st.recycle?.[cat]?.duplicatesOnly);
      return new ButtonBuilder()
        .setCustomId(`${IDS.recDupes}${cat}`)
        .setLabel(clip(recycleLabel(ctx, cat), 80))
        .setStyle(dupes ? ButtonStyle.Primary : ButtonStyle.Secondary)
        .setDisabled(busy);
    }),
  ));
}

function configBuyStw(ctx: DashCtx, st: DashState, c: ContainerBuilder, busy: boolean) {
  c.addTextDisplayComponents(text(`> ${t(ctx, 'dashboard.stw.hint')}\n-# ${t(ctx, 'autoconfig.stwWizard.footer')}`));
  const cache = (ctx.client.application as any)?.emojis?.cache;
  const options = ALL_BUYABLE_KEYS.slice(0, 25).map((key) => {
    const opt = new StringSelectMenuOptionBuilder()
      .setLabel(clip(getBuyableItemLabel(key, ctx.lang)))
      .setValue(key)
      .setDefault(st.stwItems.includes(key));
    const emojiName = ITEM_EMOJI_MAP[key];
    if (emojiName && cache) {
      for (const emoji of cache.values()) {
        if (emoji.name === emojiName) { opt.setEmoji({ id: emoji.id }); break; }
      }
    }
    return opt;
  });
  c.addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(IDS.stwItems)
      .setPlaceholder(t(ctx, 'autoconfig.stwWizard.selectPlaceholder'))
      .setMinValues(0)
      .setMaxValues(options.length)
      .setDisabled(busy)
      .addOptions(options),
  ));
  if (st.stwItems.length) {
    c.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(IDS.stwClear)
        .setLabel(clip(t(ctx, 'autobuy_cmd.panel.stw.cleanButton'), 80))
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(busy),
    ));
  }
}

function configSac(ctx: DashCtx, st: DashState, c: ContainerBuilder, busy: boolean) {
  const line = st.sacCode ? `> ${t(ctx, 'autoconfig.sac.modalLabel')}: \`${st.sacCode}\`` : `> ${t(ctx, 'autoconfig.sac.modalPlaceholder')}`;
  c.addTextDisplayComponents(text(line));
  c.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(IDS.sacEdit).setLabel(t(ctx, 'dashboard.sac.edit')).setStyle(ButtonStyle.Primary).setDisabled(busy),
  ));
}

function configStatus(ctx: DashCtx, st: DashState, c: ContainerBuilder, busy: boolean) {
  if (st.status && st.active.status) {
    c.addTextDisplayComponents(text([
      `> \`${st.status.mensaje}\``,
      `> ${t(ctx, 'dashboard.status.platform')}: ${platformLabel(ctx, st.status.plataforma)}`,
      `> ${t(ctx, 'dashboard.status.presence')}: ${presenceLabel(ctx, st.status.presenceMode)}`,
    ].join('\n')));
  } else {
    c.addTextDisplayComponents(text(`> ${t(ctx, 'dashboard.status.hint')}`));
  }
  c.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(IDS.statusEdit).setLabel(t(ctx, 'dashboard.status.edit')).setStyle(ButtonStyle.Primary).setDisabled(busy),
  ));
}

export const KICK_FIELDS = ['materials', 'rewards', 'embed', 'mode', 'reinvite'] as const;
export type KickField = typeof KICK_FIELDS[number];

function configKick(ctx: DashCtx, st: DashState, c: ContainerBuilder, busy: boolean) {
  const k = st.kick;
  const states = {
    materials: k ? Boolean(k.transferMaterials) : true,
    rewards: k ? k.collectRewards !== false : true,
    embed: k ? k.embedRewards !== false : true,
    reinvite: k ? Boolean(k.autoReinvite) : true,
  };
  const mode = k ? resolveKickMode(k) : 'always';
  const base = 'party.autokick.configurar.embed.sections';
  const strip = (s: string) => s.replace(/__/g, '').replace(/\{emoji\}\s*/g, '').trim();

  const row = (field: KickField, titleKey: string, on: boolean, descOverride?: string) => {
    const title = strip(t(ctx, `${base}.${titleKey}.title`));
    const desc = descOverride ?? t(ctx, `${base}.${titleKey}.${on ? 'enabled' : 'disabled'}`);
    const btn = new ButtonBuilder()
      .setCustomId(`${IDS.kick}${field}`)
      .setLabel(t(ctx, on ? 'autoconfig.status.active' : 'autoconfig.status.inactive'))
      .setStyle(on ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setDisabled(busy);
    c.addSectionComponents(
      new SectionBuilder().addTextDisplayComponents(text(`**${title}**\n-# ${strip(desc)}`)).setButtonAccessory(btn),
    );
  };

  row('materials', 'transferMaterials', states.materials);
  row('rewards', 'collectRewards', states.rewards);
  row(
    'embed',
    'embedRewards',
    states.embed,
    states.embed && !states.rewards ? t(ctx, `${base}.embedRewards.enabledRequirement`) : undefined,
  );

  const modeTitle = strip(t(ctx, `${base}.autoLeave.title`));
  const modeDesc = strip(t(ctx, `${base}.autoLeave.mode.${mode}`, { emoji: '' }));
  c.addSectionComponents(
    new SectionBuilder()
      .addTextDisplayComponents(text(`**${modeTitle}**\n-# ${modeDesc}`))
      .setButtonAccessory(
        new ButtonBuilder()
          .setCustomId(`${IDS.kick}mode`)
          .setLabel(t(ctx, `party.autokick.configurar.buttons.kickMode.${mode}`))
          .setStyle(mode === 'always' ? ButtonStyle.Success : mode === 'noPartyMates' ? ButtonStyle.Primary : ButtonStyle.Secondary)
          .setDisabled(busy),
      ),
  );
  row('reinvite', 'autoReinvite', states.reinvite);
}

function configReroll(ctx: DashCtx, st: DashState, c: ContainerBuilder, busy: boolean) {
  const selected = new Set(st.rerollQuests.map((q) => q.toLowerCase()));
  const names = st.rerollQuests.map((q) => `> ${translateStwQuestName(q.toLowerCase(), ctx.lang)}`);
  const head = `-# ${t(ctx, 'dailyCmd.reroll.count', { count: st.rerollQuests.length })}`;
  c.addTextDisplayComponents(text(
    names.length ? `${names.join('\n')}\n${head}` : `> ${t(ctx, 'dashboard.reroll.hint')}\n${head}`,
  ));

  const pages = Math.ceil(ALL_DAILY_QUEST_KEYS.length / REROLL_PAGE_SIZE);
  for (let p = 0; p < pages; p++) {
    const keys = ALL_DAILY_QUEST_KEYS.slice(p * REROLL_PAGE_SIZE, (p + 1) * REROLL_PAGE_SIZE);
    if (!keys.length) continue;
    c.addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`${IDS.reroll}${p}`)
        .setPlaceholder(t(ctx, 'dashboard.reroll.placeholder', { page: p + 1, pages }))
        .setMinValues(0)
        .setMaxValues(keys.length)
        .setDisabled(busy)
        .addOptions(keys.map((key) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(clip(translateStwQuestName(key, ctx.lang)))
            .setValue(key)
            .setDefault(selected.has(key)),
        )),
    ));
  }
}

function listLines(lines: string[], ctx: DashCtx): string {
  const shown = lines.slice(0, LIST_PREVIEW);
  const more = lines.length - shown.length;
  return shown.join('\n') + (more > 0 ? `\n-# ${t(ctx, 'dashboard.list.more', { count: more })}` : '');
}

function pickOrRemove(
  ctx: DashCtx,
  session: DashSession,
  system: SystemKey,
  c: ContainerBuilder,
  busy: boolean,
  removeOptions: DashPickOption[],
  removePlaceholder: string,
  addLabel: string,
) {
  if (session.pick && session.pick.system === system) {
    c.addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(IDS.listPick)
        .setPlaceholder(t(ctx, system === 'autofriendalerts' ? 'dashboard.friends.pickPlaceholder' : 'autobuy_cmd.panel.br.pickPlaceholder'))
        .setDisabled(busy)
        .addOptions(session.pick.options.slice(0, 25).map((o) => {
          const opt = new StringSelectMenuOptionBuilder().setLabel(clip(o.label)).setValue(o.value);
          if (o.description) opt.setDescription(clip(o.description));
          return opt;
        })),
    ));
    c.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(IDS.pickCancel).setLabel(t(ctx, 'autoconfig.bulkSync.cancelButton')).setStyle(ButtonStyle.Secondary).setDisabled(busy),
    ));
    return;
  }

  for (let offset = 0; offset < removeOptions.length; offset += 25) {
    const suffix = removeOptions.length > 25 ? ` (${offset + 1}–${Math.min(offset + 25, removeOptions.length)})` : '';
    c.addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`${IDS.listDel}${offset}`)
        .setPlaceholder(clip(removePlaceholder + suffix, 150))
        .setDisabled(busy)
        .addOptions(removeOptions.slice(offset, offset + 25).map((o) => {
          const opt = new StringSelectMenuOptionBuilder().setLabel(clip(o.label)).setValue(o.value);
          if (o.description) opt.setDescription(clip(o.description));
          return opt;
        })),
    ));
  }
  c.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(
    withEmoji(new ButtonBuilder().setCustomId(IDS.listAdd).setLabel(addLabel).setStyle(ButtonStyle.Success).setDisabled(busy), 'add'),
  ));
}

function configReminder(ctx: DashCtx, st: DashState, session: DashSession, c: ContainerBuilder, busy: boolean) {
  const items = st.reminderItems;
  c.addTextDisplayComponents(text(
    items.length
      ? `${listLines(items.map((i) => `> **${i.cosmeticName}** · ${i.cosmeticType}`), ctx)}\n-# ${items.length}/${LIST_MAX}`
      : `> ${t(ctx, 'autobuy_cmd.panel.br.empty')}`,
  ));
  pickOrRemove(
    ctx, session, 'reminder', c, busy,
    [...items].reverse().map((i) => ({ label: `${i.cosmeticName} (${i.cosmeticType})`, value: i.cosmeticId })),
    t(ctx, 'autobuy_cmd.panel.br.removePlaceholder'),
    t(ctx, 'autobuy_cmd.panel.br.addButton'),
  );
}

function configBuySelected(ctx: DashCtx, st: DashState, session: DashSession, c: ContainerBuilder, busy: boolean) {
  const ids = st.watchedIds;
  const name = (id: string) => ctx.cosmeticNames?.get(id) ?? id;
  c.addTextDisplayComponents(text(
    ids.length
      ? `${listLines(ids.map((id) => `> **${name(id)}**`), ctx)}\n-# ${ids.length}/${LIST_MAX}`
      : `> ${t(ctx, 'autobuy_cmd.panel.br.empty')}`,
  ));
  pickOrRemove(
    ctx, session, 'autobuyselected', c, busy,
    [...ids].reverse().map((id) => ({ label: name(id), value: id, description: id })),
    t(ctx, 'autobuy_cmd.panel.br.removePlaceholder'),
    t(ctx, 'autobuy_cmd.panel.br.addButton'),
  );
}

function configFriends(ctx: DashCtx, st: DashState, session: DashSession, c: ContainerBuilder, busy: boolean) {
  const on = t(ctx, 'friendalerts.list.on');
  const off = t(ctx, 'friendalerts.list.off');
  const onlineL = t(ctx, 'friendalerts.list.online');
  const offlineL = t(ctx, 'friendalerts.list.offline');
  const friends = st.friends;
  c.addTextDisplayComponents(text(
    friends.length
      ? `${listLines(friends.map((f) =>
          `> \`${f.displayName}\` · ${onlineL}: ${f.notifyOnline ? on : off} · ${offlineL}: ${f.notifyOffline ? on : off}`), ctx)}\n-# ${friends.length}/${MAX_WATCHED_FRIENDS}`
      : `> ${t(ctx, 'dashboard.friends.empty')}`,
  ));
  pickOrRemove(
    ctx, session, 'autofriendalerts', c, busy,
    friends.map((f) => ({ label: f.displayName, value: f.accountId })),
    t(ctx, 'dashboard.friends.removePlaceholder'),
    t(ctx, 'autobuy_cmd.panel.br.addButton'),
  );
}

/** Picks the renderer for the current view. */
export function renderView(ctx: DashCtx, st: DashState, session: DashSession): ContainerBuilder {
  const v = session.view;
  if (v.kind === 'category') return renderCategory(ctx, st, session, v.section);
  if (v.kind === 'config') return renderConfig(ctx, st, session, v.system);
  return renderHome(ctx, st, session);
}
