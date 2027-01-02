import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  EmbedBuilder,
  ButtonBuilder,
  ButtonStyle,
  ActionRowBuilder,
  ComponentType,
  ButtonInteraction,
  ContainerBuilder,
  TextDisplayBuilder,
  MessageFlags,
  type MessageComponentInteraction,
} from 'discord.js';
import type { Command } from '#structures/types.ts';
import { log } from '#helpers/core/logger.ts';
import { translateForUser, translate, getUserLanguage, buildDiscordLocalizations } from '#helpers/locales/index.ts';
import type { SupportedLanguage } from '#helpers/locales/index.ts';
import { getFortniteApiLanguageCode } from '#helpers/locales/fortniteApi.ts';
import { getEmoji, getPremiumEmojiName, EMOJI_IDS } from '#helpers/core/emojis.ts';
import { EMBED_COLORS } from '#helpers/core/embedHelper.ts';
import { getMainAccountAuthor } from '#helpers/epic/account/avatarHandler.ts';
import { resolvePremiumAccess, isPremiumCheckBypassed } from '#helpers/core/client/premium.ts';
import {
  autoconfigRequiresPremium,
  automationPremiumEmojiTier,
  canAccessAutomationSystem,
  getAutomationConfigByPanel,
} from '#helpers/epic/automation/config.ts';
import { plainAccountEntry } from '#helpers/epic/automation/accountEntry.ts';
import { refreshAccountToken } from '#helpers/epic/auth/tokenRefresh.ts';
import { callCore, callCoreWithTimeout } from '#api/glowCore.ts';
import { getAllBrCosmetics } from '#helpers/commands/br/autobuy/brData.ts';
import {
  CONFIGURABLE_SYSTEMS,
  PANEL_SECTIONS,
  SECTION_KEYS,
  LIST_SYSTEMS,
  WIZARD_SYSTEMS,
  loadDashState,
  sectionOf,
  type DashState,
  type SectionKey,
  type SystemKey,
} from '#helpers/commands/epic/dashboard/state.ts';
import {
  IDS as DASH_IDS,
  renderHome,
  renderView,
  type DashCtx,
  type DashSession,
} from '#helpers/commands/epic/dashboard/pages.ts';
import {
  handleConfigInteraction,
  sacModalFlow,
  statusModalFlow,
  type ConfigDeps,
} from '#helpers/commands/epic/dashboard/configActions.ts';

// Models
import UsuarioInfo from '#models/UsuarioInfo.ts';
import AutoKick, { createAutoconfigAutoKickEntry } from '#models/AutoKick.ts';
import AutoSAC from '#models/AutoSAC.ts';
import AutoDaily from '#models/AutoDaily.ts';
import StatusFortnite from '#models/StatusFortnite.ts';
import AutoExpediciones, { expeditionPreferences } from '#models/AutoExpediciones.ts';
import AutoSecuritySystem from '#models/AutoSecuritySystem.ts';
import AutoBuyFreeItems from '#models/AutoBuyFreeItems.ts';
import AutoBuySelectedItems from '#models/AutoBuySelectedItems.ts';
import Reminder from '#models/Reminder.ts';
import AutoReroll from '#models/AutoReroll.ts';
import AutoAcceptFriends from '#models/AutoAcceptFriends.ts';
import { updateBackpackSettings } from '#helpers/commands/epic/dashboard/backpack.ts';
import AutoRecycle from '#models/AutoRecycle.ts';
import type { IRecycleCategoryConfig } from '#models/AutoRecycle.ts';
import AutoBuySTW from '#models/AutoBuySTW.ts';
import AutoLoadout from '#models/AutoLoadout.ts';
import type { IAccountSecuritySnapshot } from '#helpers/epic/automation/autoSecurity/types.ts';
import AutoSurvivors from '#models/AutoSurvivors.ts';
import AutoFreeLlamas from '#models/AutoFreeLlamas.ts';
import { setAutoWinterfest } from '#models/AutoWinterfest.ts';
import { setAutoFreeGames } from '#models/AutoFreeGames.ts';
import AutoBattlePass, { autoBattlePassConfig, setAutoBattlePass, updateAutoBattlePass } from '#models/AutoBattlePass.ts';
import AutoFriendAlerts from '#models/AutoFriendAlerts.ts';

type PremiumAccess = {
  paidTierLevel: number;
  canUsePremiumCommands: boolean;
};

function canUseSystem(system: SystemKey, access: PremiumAccess): boolean {
  return canAccessAutomationSystem(
    access.paidTierLevel,
    access.canUsePremiumCommands,
    system,
  );
}

function getSystemMinTierEmojiName(systemKey: SystemKey): keyof typeof EMOJI_IDS | null {
  if (isPremiumCheckBypassed()) return null;
  const emojiTier = automationPremiumEmojiTier(getAutomationConfigByPanel(systemKey).requiredTier);
  if (!emojiTier) return null;
  return getPremiumEmojiName(emojiTier);
}

function systemName(key: SystemKey, lang: SupportedLanguage): string {
  return translate(`autoconfig.systems.${key}.name`, lang);
}

/**
 * /dashboard: every automation in one message. Home → category (toggle per
 * system) → config page (lists, selects, modals) without leaving the panel.
 */
const command: Command = {
  data: new SlashCommandBuilder()
    .setName('dashboard')
    .setDescription('Configure all automatic systems for your main account')
    .setNameLocalizations(buildDiscordLocalizations('autoconfig.cmd.name'))
    .setDescriptionLocalizations(buildDiscordLocalizations('autoconfig.cmd._1')),

  cooldown: 10,
  auth: true,
  nodefer: false,

  async execute(interaction: ChatInputCommandInteraction) {
    try {
      const discordId = interaction.user.id;

      const userInfo = await UsuarioInfo.findOne({ id: discordId });
      if (!userInfo || !userInfo.deviceAuths || userInfo.deviceAuths.length === 0) {
        const errorMsg = await translateForUser(discordId, 'errors.no_account_found');
        await replyError(interaction, errorMsg);
        return;
      }

      const mainAccount = userInfo.deviceAuths.find((acc: any) => acc.cuentaMain);
      if (!mainAccount) {
        const errorMsg = await translateForUser(discordId, 'errors.no_main_account');
        await replyError(interaction, errorMsg);
        return;
      }

      let premiumAccess: PremiumAccess = { paidTierLevel: 0, canUsePremiumCommands: false };

      if (isPremiumCheckBypassed()) {
        premiumAccess = { paidTierLevel: 1, canUsePremiumCommands: true };
      } else {
        const access = await resolvePremiumAccess(discordId, interaction.client);
        premiumAccess = {
          paidTierLevel: access.paidTierLevel,
          canUsePremiumCommands: access.canUsePremiumCommands,
        };
      }

      await showDashboard(interaction, mainAccount, premiumAccess);
    } catch (error: any) {
      log.commands.error({ command: 'dashboard', error: error.message }, 'Error en dashboard');
      await replyError(interaction, error.message || 'Unexpected error.').catch(() => {});
    }
  },
};

export default command;

// ==================== FUNCIONES AUXILIARES ====================

/**
 * Edits the interaction reply as a V2 container.
 * Explicitly passes embeds:[] to clear any legacy deferred loading embed before
 * setting IS_COMPONENTS_V2, which Discord otherwise rejects.
 */
async function replyV2(interaction: ChatInputCommandInteraction, containers: ContainerBuilder[]): Promise<void> {
  await interaction.editReply({
    content: null,
    embeds: [],
    components: containers.map(c => c.toJSON() as any),
    flags: MessageFlags.IsComponentsV2,
  } as any);
}

/**
 * Sends a red error container via V2.
 */
async function replyError(interaction: ChatInputCommandInteraction, message: string): Promise<void> {
  const emojiError = getEmoji(interaction.client, 'error');
  const errContainer = new ContainerBuilder()
    .setAccentColor(0xFF0000)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`${emojiError} ${message}`));
  await replyV2(interaction, [errContainer]);
}

/** Active flag per system (one parallel read). */
async function checkAllSystemsStatus(discordId: string, accountId: string): Promise<Record<SystemKey, boolean>> {
  return (await loadDashState(discordId, accountId)).active;
}

const DASHBOARD_IDLE_MS = 10 * 60_000;

function listIsEmpty(state: DashState, system: SystemKey): boolean {
  switch (system) {
    case 'reminder': return state.reminderItems.length === 0;
    case 'autobuyselected': return state.watchedIds.length === 0;
    case 'autoreroll': return state.rerollQuests.length === 0;
    case 'autofriendalerts': return state.friends.length === 0;
    case 'autoloadout': return Object.keys(state.loadouts).length === 0;
    case 'autosurvivors': return Object.keys(state.survivorMappings).length === 0;
    default: return false;
  }
}

async function showDashboard(
  interaction: ChatInputCommandInteraction,
  mainAccount: any,
  premiumAccess: PremiumAccess,
): Promise<void> {
  const discordId = interaction.user.id;
  const accountId: string = mainAccount.accountId;
  const lang = await getUserLanguage(discordId, interaction.locale) as SupportedLanguage;
  const authorData = await getMainAccountAuthor(discordId);

  const ctx: DashCtx = {
    client: interaction.client,
    lang,
    displayName: authorData?.name ?? mainAccount.displayName,
    avatarUrl: authorData?.iconURL ?? null,
    canUse: (s) => canUseSystem(s, premiumAccess),
    tierEmojiKey: (s) => (autoconfigRequiresPremium(s) ? getSystemMinTierEmojiName(s) : null),
  };
  const session: DashSession = { view: { kind: 'home' } };
  let state = await loadDashState(discordId, accountId);

  let apiLangCache: string | null = null;
  const apiLang = async () => (apiLangCache ??= await getFortniteApiLanguageCode(discordId, interaction.locale));
  const deps = (): ConfigDeps => ({
    discordId,
    accountId,
    displayName: mainAccount.displayName,
    lang,
    locale: interaction.locale,
    apiLang,
    state,
  });
  const reload = async () => { state = await loadDashState(discordId, accountId); };

  const render = async (inactive = false) => {
    if (session.view.kind === 'config' && session.view.system === 'autobuyselected' && state.watchedIds.length) {
      const cosmetics = await getAllBrCosmetics(await apiLang()).catch(() => []);
      ctx.cosmeticNames = new Map(cosmetics.map((c) => [c.id, `${c.name} (${c.type})`]));
    }
    const container = inactive ? renderHome(ctx, state, session, true) : renderView(ctx, state, session);
    session.notice = undefined;
    await replyV2(interaction, [container]);
  };

  const premiumNotice = () => {
    session.notice = { kind: 'error', text: translate('autoconfig.errors.premiumRequired', lang) };
  };

  const wizardHasSettings = (system: SystemKey) => {
    switch (system) {
      case 'autoexpediciones': return state.expTypes.length > 0;
      case 'autorecycle': return Object.values(state.recycle ?? {}).some((category) => category.enabled && category.rarities.length);
      case 'recyclebackpack': return Boolean(state.backpack?.weapons.length || state.backpack?.traps.length);
      case 'autobuystw': return state.stwItems.length > 0;
      default: return false;
    }
  };

  const onToggle = async (i: ButtonInteraction, system: SystemKey) => {
    const wasActive = state.active[system];
    if (!wasActive && !canUseSystem(system, premiumAccess)) {
      await i.deferUpdate();
      premiumNotice();
      await render();
      return;
    }

    if (!wasActive && (WIZARD_SYSTEMS.has(system) || system === 'recyclebackpack') && !wizardHasSettings(system)) {
      await i.deferUpdate();
      session.view = { kind: 'config', system };
      session.activateBackpackOnSelection = system === 'recyclebackpack';
      session.notice = { kind: 'info', text: translate('dashboard.pickToActivate', lang) };
      await render();
      return;
    }

    if (!wasActive && (system === 'autosac' || system === 'status')) {
      const submitted = system === 'autosac'
        ? await sacModalFlow(i, deps(), session)
        : await statusModalFlow(i, deps(), session);
      if (!submitted) return;
      await reload();
      await render();
      return;
    }

    await i.deferUpdate();
    session.loading = system;
    await render().catch(() => {});
    try {
      if (system === 'recyclebackpack') {
        await updateBackpackSettings(discordId, accountId, { isActive: !wasActive });
        session.activateBackpackOnSelection = false;
      } else if (wasActive) await handleSystemDeactivation(i, system, mainAccount);
      else if (WIZARD_SYSTEMS.has(system)) {
        const change = { $set: { [`accounts.${accountId}.isActive`]: true } };
        if (system === 'autoexpediciones') await AutoExpediciones.updateOne({ discordId }, change);
        if (system === 'autorecycle') await AutoRecycle.updateOne({ discordId }, change);
        if (system === 'autobuystw') await AutoBuySTW.updateOne({ discordId }, change);
      } else await handleSystemActivation(i, system, mainAccount);
    } finally {
      session.loading = undefined;
    }
    await reload();

    if (state.active[system] === wasActive) {
      session.notice = { kind: 'error', text: translate('dashboard.error', lang) };
    } else if (!wasActive && LIST_SYSTEMS.has(system) && listIsEmpty(state, system)) {
      session.view = { kind: 'config', system };
      session.notice = { kind: 'info', text: translate('dashboard.addItemsHint', lang) };
    }
    await render();
  };

  const onCollect = async (i: MessageComponentInteraction) => {
    if (i.user.id !== discordId) {
      const otherLang = await getUserLanguage(i.user.id, i.locale) as SupportedLanguage;
      await i.reply({
        content: `${getEmoji(i.client, 'error')} ${translate('autoconfig.errors.onlyAuthor', otherLang)}`,
        ephemeral: true,
      });
      return;
    }

    const id = i.customId;
    const values = i.isStringSelectMenu() ? i.values : [];

    if (id === DASH_IDS.sync && i.isButton()) {
      await handleBulkSync(i, mainAccount);
      return;
    }

    if (id === DASH_IDS.nav) {
      await i.deferUpdate();
      const section = values[0] as SectionKey | undefined;
      if (!section || !SECTION_KEYS.includes(section)) return;
      session.view = { kind: 'category', section };
      session.activateBackpackOnSelection = false;
      session.pick = undefined;
      session.assignment = undefined;
      await reload();
      await render();
      return;
    }

    if (id === DASH_IDS.home || id === DASH_IDS.back) {
      await i.deferUpdate();
      const v = session.view;
      session.view = id === DASH_IDS.back && v.kind === 'config'
        ? { kind: 'category', section: sectionOf(v.system) }
        : { kind: 'home' };
      session.activateBackpackOnSelection = false;
      session.pick = undefined;
      session.assignment = undefined;
      await render();
      return;
    }

    if (id === DASH_IDS.configure) {
      await i.deferUpdate();
      const system = values[0] as SystemKey | undefined;
      const view = session.view;
      if (!system || view.kind !== 'category' || !CONFIGURABLE_SYSTEMS.has(system)
        || !PANEL_SECTIONS[view.section].some((candidate) => candidate === system) || !canUseSystem(system, premiumAccess)) return;
      session.view = { kind: 'config', system };
      session.activateBackpackOnSelection = false;
      session.pick = undefined;
      session.assignment = undefined;
      await reload();
      await render();
      return;
    }

    if (id.startsWith(DASH_IDS.toggle) && i.isButton()) {
      const system = id.slice(DASH_IDS.toggle.length) as SystemKey;
      const view = session.view;
      if ((view.kind === 'category' && PANEL_SECTIONS[view.section].some((candidate) => candidate === system))
        || (view.kind === 'config' && view.system === system)) {
        await onToggle(i, system);
      } else {
        await i.deferUpdate();
      }
      return;
    }

    if (session.view.kind === 'config') {
      const system = session.view.system;
      if (!canUseSystem(system, premiumAccess)) {
        await i.deferUpdate();
        premiumNotice();
        await render();
        return;
      }
      const handled = await handleConfigInteraction(i, system, session, deps());
      if (handled) {
        await reload();
        await render();
        return;
      }
    }

    // Component from a page that is no longer shown.
    if (!i.deferred && !i.replied) await i.deferUpdate().catch(() => {});
  };

  await render();
  const message = await interaction.fetchReply();
  const collector = message.createMessageComponentCollector({ idle: DASHBOARD_IDLE_MS });

  let pending: Promise<void> | undefined;
  collector.on('collect', (i) => {
    if (pending && i.user.id === discordId) {
      void i.deferUpdate().catch(() => {});
      return;
    }

    const task = onCollect(i).catch(async (error: unknown) => {
      log.commands.error({ error, customId: i.customId }, '[DASHBOARD] interaction failed');
      if (!i.deferred && !i.replied) await i.deferUpdate().catch(() => {});
      if (i.user.id === discordId) {
        session.notice = { kind: 'error', text: translate('dashboard.error', lang) };
        await render().catch(() => {});
      }
    });
    if (i.user.id === discordId) {
      pending = task.finally(() => { pending = undefined; });
    }
  });

  collector.on('end', async () => {
    try {
      await pending;
      session.view = { kind: 'home' };
      session.pick = undefined;
      session.assignment = undefined;
      session.loading = undefined;
      await reload();
      await render(true);
    } catch {}
  });
}

// ==================== HANDLERS DE ACTIVACIÓN ====================

/** Plain on/off activations. SAC/status (modal) and wizard systems are handled by the router. */
async function handleSystemActivation(
  interaction: ButtonInteraction,
  system: SystemKey,
  mainAccount: any,
): Promise<void> {
  switch (system) {
    case 'autokick':
      await handleAutoKickActivation(interaction, mainAccount);
      break;
    case 'autodaily':
      await handleAutoDailyActivation(interaction, mainAccount);
      break;
    case 'autosecurity':
      await handleAutoSecurityActivation(interaction, mainAccount);
      break;
    case 'autobuyfreeitems':
      await handleAutoBuyFreeItemsActivation(interaction, mainAccount);
      break;
    case 'autobuyselected':
      await handleAutoBuySelectedActivation(interaction, mainAccount);
      break;
    case 'reminder':
      await handleReminderActivation(interaction, mainAccount);
      break;
    case 'autoreroll':
      await handleAutoRerollActivation(interaction, mainAccount);
      break;
    case 'autoacceptfriends':
      await handleAutoAcceptFriendsActivation(interaction, mainAccount);
      break;
    case 'autoloadout':
      await handleAutoLoadoutActivation(interaction, mainAccount);
      break;
    case 'autosurvivors':
      await handleAutoSurvivorsActivation(interaction, mainAccount);
      break;
    case 'autofreellamas':
      await handleAutoFreeLlamasActivation(interaction, mainAccount);
      break;
    case 'autowinterfest':
      await setAutoWinterfest(interaction.user.id, mainAccount.accountId, true);
      break;
    case 'autofreegames':
      await setAutoFreeGames(interaction.user.id, mainAccount.accountId, true);
      break;
    case 'autobattlepass':
      await setAutoBattlePass(interaction.user.id, mainAccount.accountId, true);
      break;
    case 'autofriendalerts':
      await handleAutoFriendAlertsActivation(interaction, mainAccount);
      break;
    default:
      break;
  }
}

async function handleAutoKickActivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    const discordId = interaction.user.id;
    const accountId = mainAccount.accountId;

    // Buscar o crear entrada
    let autoKick = await AutoKick.findOne({ discordId });
    
    if (!autoKick) {
      autoKick = new AutoKick({
        discordId,
        accounts: new Map(),
      });
    }

    const existing = autoKick.accounts.get(accountId);
    autoKick.accounts.set(accountId, {
      ...(existing ? plainAccountEntry(existing) : createAutoconfigAutoKickEntry(mainAccount.displayName, true)),
      isActive: true,
      lastActivity: new Date(),
    });

    autoKick.markModified('accounts');
    await autoKick.save();
    
    log.commands.info({ discordId, accountId }, '[AUTOCONFIG] AutoKick activado');

    // Reconectar XMPP de AutoKick
    try {
      await callCore('automation.autoKick.reconnect', discordId, accountId);
      log.commands.info({ discordId, accountId }, '[AUTOCONFIG] AutoKick XMPP reconectado');
    } catch (xmppError: any) {
      log.commands.warn({ error: xmppError.message }, '[AUTOCONFIG] Error reconectando AutoKick XMPP');
    }
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error activando AutoKick');
  }
}


async function handleAutoDailyActivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    let autoDaily = await AutoDaily.findOne({ discordId: interaction.user.id });
    
    if (!autoDaily) {
      autoDaily = new AutoDaily({
        discordId: interaction.user.id,
        accounts: new Map(),
      });
    }

    autoDaily.accounts.set(mainAccount.accountId, {
      isActive: true,
      createdAt: new Date(),
      lastActivity: new Date(),
      accountId: mainAccount.accountId,
    });

    await autoDaily.save();
    
    log.commands.info({ 
      discordId: interaction.user.id, 
      accountId: mainAccount.accountId 
    }, '[AUTOCONFIG] AutoDaily activado');
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error activando AutoDaily');
  }
}



// ==================== HANDLERS DE DESACTIVACIÓN ====================

async function handleSystemDeactivation(
  interaction: ButtonInteraction,
  system: SystemKey,
  mainAccount: any
): Promise<void> {
  switch (system) {
    case 'autokick':
      await handleAutoKickDeactivation(interaction, mainAccount);
      break;
    case 'autosac':
      await handleAutoSACDeactivation(interaction, mainAccount);
      break;
    case 'autodaily':
      await handleAutoDailyDeactivation(interaction, mainAccount);
      break;
    case 'status':
      await handleStatusDeactivation(interaction, mainAccount);
      break;
    case 'autoexpediciones':
      await handleAutoExpedicionesDeactivation(interaction, mainAccount);
      break;
    case 'autosecurity':
      await handleAutoSecurityDeactivation(interaction, mainAccount);
      break;
    case 'autobuyfreeitems':
      await handleAutoBuyFreeItemsDeactivation(interaction, mainAccount);
      break;
    case 'autobuyselected':
      await handleAutoBuySelectedDeactivation(interaction, mainAccount);
      break;
    case 'reminder':
      await handleReminderDeactivation(interaction, mainAccount);
      break;
    case 'autoreroll':
      await handleAutoRerollDeactivation(interaction, mainAccount);
      break;
    case 'autoacceptfriends':
      await handleAutoAcceptFriendsDeactivation(interaction, mainAccount);
      break;
    case 'autorecycle':
      await handleAutoRecycleDeactivation(interaction, mainAccount);
      break;
    case 'autobuystw':
      await handleAutoBuySTWDeactivation(interaction, mainAccount);
      break;
    case 'autoloadout':
      await handleAutoLoadoutDeactivation(interaction, mainAccount);
      break;
    case 'autosurvivors':
      await handleAutoSurvivorsDeactivation(interaction, mainAccount);
      break;
    case 'autofreellamas':
      await handleAutoFreeLlamasDeactivation(interaction, mainAccount);
      break;
    case 'autowinterfest':
      await setAutoWinterfest(interaction.user.id, mainAccount.accountId, false);
      break;
    case 'autofreegames':
      await setAutoFreeGames(interaction.user.id, mainAccount.accountId, false);
      break;
    case 'autobattlepass':
      await setAutoBattlePass(interaction.user.id, mainAccount.accountId, false);
      break;
    case 'autofriendalerts':
      await handleAutoFriendAlertsDeactivation(interaction, mainAccount);
      break;
    default: {
      const deactLang: SupportedLanguage = await getUserLanguage(interaction.user.id, interaction.locale) as SupportedLanguage;
      await interaction.followUp({
        content: `${getEmoji(interaction.client, 'error')} ${translate('autoconfig.errors.notImplemented', deactLang)}`,
        ephemeral: true,
      });
    }
  }
}

async function handleAutoKickDeactivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    const autoKick = await AutoKick.findOne({ discordId: interaction.user.id });
    
    if (autoKick && autoKick.accounts.has(mainAccount.accountId)) {
      // Desactivar en la DB
      const accountData = autoKick.accounts.get(mainAccount.accountId)!;
      autoKick.accounts.set(mainAccount.accountId, {
        ...plainAccountEntry(accountData),
        isActive: false,
        lastActivity: new Date(),
      });
      autoKick.markModified('accounts');
      await autoKick.save();

      log.commands.info({ 
        discordId: interaction.user.id, 
        accountId: mainAccount.accountId 
      }, '[AUTOCONFIG] AutoKick desactivado');

      // Desconectar XMPP de AutoKick
      try {
        await callCore('automation.autoKick.disconnect', interaction.user.id, mainAccount.accountId);
        log.commands.info({ 
          discordId: interaction.user.id, 
          accountId: mainAccount.accountId 
        }, '[AUTOCONFIG] AutoKick XMPP desconectado');
      } catch (xmppError: any) {
        log.commands.warn({ error: xmppError.message }, '[AUTOCONFIG] Error desconectando AutoKick XMPP');
      }
    }
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error desactivando AutoKick');
  }
}

async function handleAutoSACDeactivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    const autoSAC = await AutoSAC.findOne({ discordId: interaction.user.id });
    if (autoSAC) {
      autoSAC.accounts.delete(mainAccount.accountId);
      await autoSAC.save();
    }
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error desactivando AutoSAC');
  }
}

async function handleAutoDailyDeactivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    const autoDaily = await AutoDaily.findOne({ discordId: interaction.user.id });
    if (autoDaily) {
      autoDaily.accounts.delete(mainAccount.accountId);
      await autoDaily.save();
    }
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error desactivando AutoDaily');
  }
}

async function handleStatusDeactivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    await callCoreWithTimeout('status.deactivate', 60_000, {
      userId: interaction.user.id,
      accountId: mainAccount.accountId,
    });
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error desactivando Status');
    await StatusFortnite.deleteOne({ discordId: interaction.user.id, accountId: mainAccount.accountId }).catch(() => {});
  }
}

async function handleAutoExpedicionesDeactivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    const autoExp = await AutoExpediciones.findOne({ discordId: interaction.user.id });
    const savedConfig = autoExp?.accounts.get(mainAccount.accountId);
    if (savedConfig) {
      savedConfig.isActive = false;
      await autoExp!.save();
    }
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error desactivando AutoExpediciones');
  }
}

async function handleAutoSecurityActivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    const discordId = interaction.user.id;
    const accountId = mainAccount.accountId;

    // Refresh token to get a valid access token for fetching current device auths
    const userInfo = await UsuarioInfo.findOne({ id: discordId });
    if (!userInfo) {
      log.commands.warn({ discordId }, '[AUTOCONFIG] AutoSecurity: user info not found');
      return;
    }

    const { account } = await refreshAccountToken(userInfo, accountId);

    let knownDeviceIds: string[] = [];
    let snapshotBaseline: IAccountSecuritySnapshot | undefined;
    if (account) {
      try {
        snapshotBaseline = await callCore<IAccountSecuritySnapshot>('automation.autoSecurity.captureBaseline', account.accountId, account.accessToken);
        knownDeviceIds = snapshotBaseline.knownDeviceIds;
        log.commands.info(
          { discordId, accountId, count: knownDeviceIds.length },
          '[AUTOCONFIG] AutoSecurity: captured full security baseline'
        );
      } catch (fetchErr: any) {
        log.commands.warn({ error: fetchErr.message }, '[AUTOCONFIG] AutoSecurity: could not fetch baseline, starting empty');
      }
    }

    let autoSec = await AutoSecuritySystem.findOne({ discordId });
    if (!autoSec) {
      autoSec = new AutoSecuritySystem({ discordId, accounts: new Map() });
    }

    autoSec.accounts.set(accountId, {
      isActive: true,
      accountId,
      knownDeviceIds,
      snapshot: snapshotBaseline,
      lastChecked: new Date(),
      createdAt: new Date(),
      lastActivity: new Date(),
      suspended: false,
      suspendedReason: '',
    });

    autoSec.markModified('accounts');
    await autoSec.save();

    log.commands.info({ discordId, accountId }, '[AUTOCONFIG] AutoSecurity activated');
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error activating AutoSecurity');
  }
}

async function handleAutoSecurityDeactivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    const autoSec = await AutoSecuritySystem.findOne({ discordId: interaction.user.id });
    if (autoSec) {
      autoSec.accounts.delete(mainAccount.accountId);
      autoSec.markModified('accounts');
      await autoSec.save();
    }
    log.commands.info(
      { discordId: interaction.user.id, accountId: mainAccount.accountId },
      '[AUTOCONFIG] AutoSecurity deactivated'
    );
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error deactivating AutoSecurity');
  }
}

async function handleAutoBuyFreeItemsActivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    const discordId = interaction.user.id;
    const accountId = mainAccount.accountId;

    let autoBuy = await AutoBuyFreeItems.findOne({ discordId });
    if (!autoBuy) {
      autoBuy = new AutoBuyFreeItems({ discordId, accounts: new Map() });
    }

    autoBuy.accounts.set(accountId, {
      isActive: true,
      createdAt: new Date(),
      lastActivity: new Date(),
      accountId,
    });

    autoBuy.markModified('accounts');
    await autoBuy.save();

    log.commands.info({ discordId, accountId }, '[AUTOCONFIG] AutoBuyFreeItems activated');
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error activating AutoBuyFreeItems');
  }
}

async function handleAutoBuyFreeItemsDeactivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    const autoBuy = await AutoBuyFreeItems.findOne({ discordId: interaction.user.id });
    if (autoBuy) {
      autoBuy.accounts.delete(mainAccount.accountId);
      autoBuy.markModified('accounts');
      await autoBuy.save();
    }
    log.commands.info(
      { discordId: interaction.user.id, accountId: mainAccount.accountId },
      '[AUTOCONFIG] AutoBuyFreeItems deactivated'
    );
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error deactivating AutoBuyFreeItems');
  }
}

async function handleAutoBuySelectedActivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    const discordId = interaction.user.id;
    const accountId = mainAccount.accountId;
    const lang: SupportedLanguage = await getUserLanguage(discordId, interaction.locale) as SupportedLanguage;

    let doc = await AutoBuySelectedItems.findOne({ discordId });
    if (!doc) {
      doc = new AutoBuySelectedItems({ discordId, accounts: new Map() });
    }

    const existing = doc.accounts.get(accountId);
    doc.accounts.set(accountId, {
      isActive: true,
      accountId,
      watchedCosmeticIds: existing?.watchedCosmeticIds ?? [],
      createdAt: existing?.createdAt ?? new Date(),
      lastActivity: new Date(),
    });

    doc.markModified('accounts');
    await doc.save();

    log.commands.info({ discordId, accountId }, '[AUTOCONFIG] AutoBuySelected activated');
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error activating AutoBuySelected');
  }
}

async function handleAutoBuySelectedDeactivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    const doc = await AutoBuySelectedItems.findOne({ discordId: interaction.user.id });
    const savedConfig = doc?.accounts.get(mainAccount.accountId);
    if (savedConfig) {
      savedConfig.isActive = false;
      await doc!.save();
    }
    log.commands.info(
      { discordId: interaction.user.id, accountId: mainAccount.accountId },
      '[AUTOCONFIG] AutoBuySelected deactivated'
    );
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error deactivating AutoBuySelected');
  }
}

async function handleReminderActivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    const discordId = interaction.user.id;
    const accountId = mainAccount.accountId;
    const lang: SupportedLanguage = await getUserLanguage(discordId, interaction.locale) as SupportedLanguage;

    let doc = await Reminder.findOne({ discordId });
    if (!doc) {
      doc = new Reminder({ discordId, accounts: new Map() });
    }

    const existing = doc.accounts.get(accountId);
    doc.accounts.set(accountId, {
      isActive: true,
      accountId,
      watchedItems: existing?.watchedItems ?? [],
      createdAt: existing?.createdAt ?? new Date(),
      lastActivity: new Date(),
    });

    doc.markModified('accounts');
    await doc.save();

    log.commands.info({ discordId, accountId }, '[AUTOCONFIG] Reminder activated');
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error activating Reminder');
  }
}

async function handleReminderDeactivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    const doc = await Reminder.findOne({ discordId: interaction.user.id });
    const savedConfig = doc?.accounts.get(mainAccount.accountId);
    if (savedConfig) {
      savedConfig.isActive = false;
      await doc!.save();
    }
    log.commands.info(
      { discordId: interaction.user.id, accountId: mainAccount.accountId },
      '[AUTOCONFIG] Reminder deactivated'
    );
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error deactivating Reminder');
  }
}

async function handleAutoRerollActivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    const discordId = interaction.user.id;
    const accountId = mainAccount.accountId;
    const lang: SupportedLanguage = await getUserLanguage(discordId, interaction.locale) as SupportedLanguage;

    let doc = await AutoReroll.findOne({ discordId });
    if (!doc) {
      doc = new AutoReroll({ discordId, accounts: new Map() });
    }

    const existing = doc.accounts.get(accountId);
    doc.accounts.set(accountId, {
      isActive: true,
      accountId,
      unwantedQuests: existing?.unwantedQuests ?? [],
      createdAt: existing?.createdAt ?? new Date(),
      lastActivity: new Date(),
    });

    doc.markModified('accounts');
    await doc.save();

    log.commands.info({ discordId, accountId }, '[AUTOCONFIG] AutoReroll activated');
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error activating AutoReroll');
  }
}

async function handleAutoRerollDeactivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    const doc = await AutoReroll.findOne({ discordId: interaction.user.id });
    const savedConfig = doc?.accounts.get(mainAccount.accountId);
    if (savedConfig) {
      savedConfig.isActive = false;
      await doc!.save();
    }
    log.commands.info(
      { discordId: interaction.user.id, accountId: mainAccount.accountId },
      '[AUTOCONFIG] AutoReroll deactivated',
    );
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error deactivating AutoReroll');
  }
}

async function handleAutoAcceptFriendsActivation(
  interaction: ButtonInteraction,
  mainAccount: any,
): Promise<void> {
  try {
    const discordId = interaction.user.id;
    const accountId = mainAccount.accountId;

    let doc = await AutoAcceptFriends.findOne({ discordId });
    if (!doc) {
      doc = new AutoAcceptFriends({ discordId, accounts: new Map() });
    }

    doc.accounts.set(accountId, {
      isActive: true,
      accountId,
      createdAt: doc.accounts.get(accountId)?.createdAt ?? new Date(),
      lastActivity: new Date(),
    });

    doc.markModified('accounts');
    await doc.save();

    // Connect XMPP and accept all pending
    const userInfo = await UsuarioInfo.findOne({ id: discordId });
    if (userInfo) {
      await callCore('automation.autoAcceptFriends.activate', discordId, accountId);
    }

    log.commands.info({ discordId, accountId }, '[AUTOCONFIG] AutoAcceptFriends activated');
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error activating AutoAcceptFriends');
  }
}

async function handleAutoAcceptFriendsDeactivation(
  interaction: ButtonInteraction,
  mainAccount: any,
): Promise<void> {
  try {
    const discordId = interaction.user.id;
    const accountId = mainAccount.accountId;

    const doc = await AutoAcceptFriends.findOne({ discordId });
    if (doc) {
      doc.accounts.delete(accountId);
      doc.markModified('accounts');
      await doc.save();
    }

    await callCore('automation.autoAcceptFriends.deactivate', discordId, accountId);

    log.commands.info({ discordId, accountId }, '[AUTOCONFIG] AutoAcceptFriends deactivated');
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error deactivating AutoAcceptFriends');
  }
}


async function handleAutoRecycleDeactivation(
  interaction: ButtonInteraction,
  mainAccount: any
): Promise<void> {
  try {
    const doc = await AutoRecycle.findOne({ discordId: interaction.user.id });
    const savedConfig = doc?.accounts.get(mainAccount.accountId);
    if (savedConfig) {
      savedConfig.isActive = false;
      await doc!.save();
    }
    log.commands.info(
      { discordId: interaction.user.id, accountId: mainAccount.accountId },
      '[AUTOCONFIG] Recycle Armory deactivated',
    );
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error deactivating Recycle Armory');
  }
}


async function handleAutoBuySTWDeactivation(
  interaction: ButtonInteraction,
  mainAccount: any,
): Promise<void> {
  try {
    const doc = await AutoBuySTW.findOne({ discordId: interaction.user.id });
    const savedConfig = doc?.accounts.get(mainAccount.accountId);
    if (savedConfig) {
      savedConfig.isActive = false;
      await doc!.save();
    }
    log.commands.info(
      { discordId: interaction.user.id, accountId: mainAccount.accountId },
      '[AUTOCONFIG] AutoBuySTW deactivated',
    );
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error deactivating AutoBuySTW');
  }
}

async function handleAutoLoadoutActivation(
  interaction: ButtonInteraction,
  mainAccount: any,
): Promise<void> {
  try {
    const discordId = interaction.user.id;
    const accountId = mainAccount.accountId;
    const lang: SupportedLanguage = await getUserLanguage(discordId, interaction.locale) as SupportedLanguage;

    let doc = await AutoLoadout.findOne({ discordId });
    if (!doc) {
      doc = new AutoLoadout({ discordId, accounts: new Map() });
    }

    const existing = doc.accounts.get(accountId);
    doc.accounts.set(accountId, {
      isActive: true,
      accountId,
      loadouts: existing?.loadouts ?? new Map(),
      createdAt: existing?.createdAt ?? new Date(),
      lastActivity: new Date(),
    });

    doc.markModified('accounts');
    await doc.save();

    const userInfo = await UsuarioInfo.findOne({ id: discordId });
    if (userInfo) {
      await callCore('automation.autoLoadout.activate', discordId, accountId);
    }

    log.commands.info({ discordId, accountId }, '[AUTOCONFIG] AutoLoadout activated');
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error activating AutoLoadout');
  }
}

async function handleAutoLoadoutDeactivation(
  interaction: ButtonInteraction,
  mainAccount: any,
): Promise<void> {
  try {
    const discordId = interaction.user.id;
    const accountId = mainAccount.accountId;

    const doc = await AutoLoadout.findOne({ discordId });
    const savedConfig = doc?.accounts.get(accountId);
    if (savedConfig) {
      savedConfig.isActive = false;
      await doc!.save();
    }

    await callCore('automation.autoLoadout.deactivate', discordId, accountId);

    log.commands.info({ discordId, accountId }, '[AUTOCONFIG] AutoLoadout deactivated');
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error deactivating AutoLoadout');
  }
}

async function handleAutoSurvivorsActivation(
  interaction: ButtonInteraction,
  mainAccount: any,
): Promise<void> {
  try {
    const discordId = interaction.user.id;
    const accountId = mainAccount.accountId;
    const lang: SupportedLanguage = await getUserLanguage(discordId, interaction.locale) as SupportedLanguage;

    let doc = await AutoSurvivors.findOne({ discordId });
    if (!doc) {
      doc = new AutoSurvivors({ discordId, accounts: new Map() });
    }

    const existing = doc.accounts.get(accountId);
    doc.accounts.set(accountId, {
      isActive: true,
      accountId,
      presets: existing?.presets ?? new Map(),
      missionMappings: existing?.missionMappings ?? new Map(),
      createdAt: existing?.createdAt ?? new Date(),
      lastActivity: new Date(),
    });

    doc.markModified('accounts');
    await doc.save();

    const userInfo = await UsuarioInfo.findOne({ id: discordId });
    if (userInfo) {
      await callCore('automation.autoSurvivors.activate', discordId, accountId);
    }

    log.commands.info({ discordId, accountId }, '[AUTOCONFIG] AutoSurvivors activated');
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error activating AutoSurvivors');
  }
}

async function handleAutoSurvivorsDeactivation(
  interaction: ButtonInteraction,
  mainAccount: any,
): Promise<void> {
  try {
    const discordId = interaction.user.id;
    const accountId = mainAccount.accountId;

    const doc = await AutoSurvivors.findOne({ discordId });
    const savedConfig = doc?.accounts.get(accountId);
    if (savedConfig) {
      savedConfig.isActive = false;
      await doc!.save();
    }

    await callCore('automation.autoSurvivors.deactivate', discordId, accountId);

    log.commands.info({ discordId, accountId }, '[AUTOCONFIG] AutoSurvivors deactivated');
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error deactivating AutoSurvivors');
  }
}

async function handleAutoFreeLlamasActivation(
  interaction: ButtonInteraction,
  mainAccount: any,
): Promise<void> {
  try {
    let doc = await AutoFreeLlamas.findOne({ discordId: interaction.user.id });

    if (!doc) {
      doc = new AutoFreeLlamas({
        discordId: interaction.user.id,
        accounts: new Map(),
      });
    }

    doc.accounts.set(mainAccount.accountId, {
      isActive: true,
      createdAt: new Date(),
      lastActivity: new Date(),
      accountId: mainAccount.accountId,
    });

    await doc.save();

    log.commands.info({
      discordId: interaction.user.id,
      accountId: mainAccount.accountId,
    }, '[AUTOCONFIG] AutoFreeLlamas activado');
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error activando AutoFreeLlamas');
  }
}

async function handleAutoFreeLlamasDeactivation(
  interaction: ButtonInteraction,
  mainAccount: any,
): Promise<void> {
  try {
    const doc = await AutoFreeLlamas.findOne({ discordId: interaction.user.id });
    if (doc) {
      doc.accounts.delete(mainAccount.accountId);
      await doc.save();
    }

    log.commands.info({
      discordId: interaction.user.id,
      accountId: mainAccount.accountId,
    }, '[AUTOCONFIG] AutoFreeLlamas desactivado');
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error desactivando AutoFreeLlamas');
  }
}

async function handleAutoFriendAlertsActivation(
  interaction: ButtonInteraction,
  mainAccount: any,
): Promise<void> {
  try {
    const discordId = interaction.user.id;
    const accountId = mainAccount.accountId;

    let doc = await AutoFriendAlerts.findOne({ discordId });
    if (!doc) {
      doc = new AutoFriendAlerts({ discordId, accounts: new Map() });
    }

    const existing = doc.accounts.get(accountId);
    doc.accounts.set(accountId, {
      isActive: true,
      accountId,
      // The user can add friends from the dashboard.
      friends: existing?.friends ?? [],
      createdAt: existing?.createdAt ?? new Date(),
      lastActivity: new Date(),
    });

    doc.markModified('accounts');
    await doc.save();

    // No-op (no XMPP connection) while the friend list is empty.
    await callCore('automation.autoFriendAlerts.sync', discordId, accountId);

    log.commands.info({ discordId, accountId }, '[AUTOCONFIG] AutoFriendAlerts activated');
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error activating AutoFriendAlerts');
  }
}

async function handleAutoFriendAlertsDeactivation(
  interaction: ButtonInteraction,
  mainAccount: any,
): Promise<void> {
  try {
    const discordId = interaction.user.id;
    const accountId = mainAccount.accountId;

    const doc = await AutoFriendAlerts.findOne({ discordId });
    const savedConfig = doc?.accounts.get(accountId);
    if (savedConfig) {
      savedConfig.isActive = false;
      await doc!.save();
    }

    await callCore('automation.autoFriendAlerts.deactivate', discordId, accountId);

    log.commands.info({ discordId, accountId }, '[AUTOCONFIG] AutoFriendAlerts deactivated');
  } catch (error: any) {
    log.commands.error({ error: error.message }, '[AUTOCONFIG] Error deactivating AutoFriendAlerts');
  }
}

// ==================== BULK SYNCHRONIZE ====================

/**
 * Systems that can NOT be bulk-synced because their data is per-account
 * (device IDs, loadout GUIDs, survivor item IDs).
 */
const UNSYNCABLE_SYSTEMS: ReadonlySet<SystemKey> = new Set(['autosecurity', 'autoloadout', 'autosurvivors', 'recyclebackpack']);

/**
 * Handles the Bulk Synchronize button.
 * Copies active configurations from the main account to all secondary accounts.
 */
async function handleBulkSync(
  interaction: ButtonInteraction,
  mainAccount: any,
): Promise<void> {
  await interaction.deferReply({ ephemeral: true });
  const lang: SupportedLanguage = await getUserLanguage(interaction.user.id, interaction.locale) as SupportedLanguage;
  const discordId = interaction.user.id;
  const mainAccountId = mainAccount.accountId;
  const emojiSuccess = getEmoji(interaction.client, 'success');
  const emojiError = getEmoji(interaction.client, 'error');

  // Get all accounts
  const userInfo = await UsuarioInfo.findOne({ id: discordId });
  if (!userInfo?.deviceAuths || userInfo.deviceAuths.length <= 1) {
    await interaction.editReply({
      embeds: [new EmbedBuilder()
        .setColor(0xFF0000)
        .setDescription(`${emojiError} ${translate('autoconfig.bulkSync.noSecondary', lang)}`)],
    });
    return;
  }

  const secondaryAccounts = userInfo.deviceAuths.filter((a: any) => !a.cuentaMain && a.accountId !== mainAccountId);
  if (secondaryAccounts.length === 0) {
    await interaction.editReply({
      embeds: [new EmbedBuilder()
        .setColor(0xFF0000)
        .setDescription(`${emojiError} ${translate('autoconfig.bulkSync.noSecondary', lang)}`)],
    });
    return;
  }

  // Check which systems are active on main
  const mainStatus = await checkAllSystemsStatus(discordId, mainAccountId);
  const activeSyncable = (Object.entries(mainStatus) as [SystemKey, boolean][])
    .filter(([sys, active]) => active && !UNSYNCABLE_SYSTEMS.has(sys))
    .map(([sys]) => sys);

  if (activeSyncable.length === 0) {
    await interaction.editReply({
      embeds: [new EmbedBuilder()
        .setColor(0xFF0000)
        .setDescription(`${emojiError} ${translate('autoconfig.bulkSync.noActive', lang)}`)],
    });
    return;
  }

  // Build confirmation embed
  const systemsList = activeSyncable
    .map(sys => `- **${systemName(sys, lang)}**`)
    .join('\n');

  const confirmEmbed = new EmbedBuilder()
    .setColor(EMBED_COLORS.info)
    .setTitle(translate('autoconfig.bulkSync.confirmTitle', lang))
    .setDescription(translate('autoconfig.bulkSync.confirmDescription', lang, {
      mainAccount: mainAccount.displayName,
      count: String(secondaryAccounts.length),
      systems: systemsList,
    }));

  const confirmRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId('bulksync_confirm')
      .setLabel(translate('autoconfig.bulkSync.confirmButton', lang))
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('bulksync_cancel')
      .setLabel(translate('autoconfig.bulkSync.cancelButton', lang))
      .setStyle(ButtonStyle.Secondary),
  );

  const confirmation = await interaction.editReply({ embeds: [confirmEmbed], components: [confirmRow] });

  // Wait for confirmation
  let confirmInteraction: ButtonInteraction;
  try {
    confirmInteraction = await confirmation.awaitMessageComponent({
      filter: (i) => (i.customId === 'bulksync_confirm' || i.customId === 'bulksync_cancel') && i.user.id === discordId,
      componentType: ComponentType.Button,
      time: 30000,
    }) as ButtonInteraction;
  } catch {
    await interaction.editReply({
      embeds: [new EmbedBuilder().setColor(0xFF0000).setDescription(`${emojiError} ${translate('autoconfig.bulkSync.timeout', lang)}`)],
      components: [],
    });
    return;
  }

  if (confirmInteraction.customId === 'bulksync_cancel') {
    await confirmInteraction.update({
      embeds: [new EmbedBuilder().setColor(0xFF0000).setDescription(`${emojiError} ${translate('autoconfig.bulkSync.cancelled', lang)}`)],
      components: [],
    });
    return;
  }

  // Confirmed — run synchronization
  await confirmInteraction.update({
    embeds: [new EmbedBuilder().setColor(EMBED_COLORS.info).setDescription(`${getEmoji(interaction.client, 'loading')} **${translate('autoconfig.status.processing', lang)}**`)],
    components: [],
  });

  try {
    const results = await executeBulkSync(discordId, mainAccountId, secondaryAccounts, activeSyncable);

    const successCount = results.filter(r => r.success).length;
    const accountLines = results.map(r => {
      const emoji = r.success ? emojiSuccess : emojiError;
      const statusText = r.success ? translate('autoconfig.bulkSync.accountSuccess', lang) : translate('autoconfig.bulkSync.accountError', lang);
      return `${emoji} \`${r.displayName}\` · ${statusText}`;
    }).join('\n');

    const syncedSystemsList = activeSyncable
      .map(sys => `**${systemName(sys, lang)}**`)
      .join(', ');

    const resultEmbed = new EmbedBuilder()
      .setColor(successCount === results.length ? 0x00FF00 : 0xFFFF00)
      .setTitle(`${emojiSuccess} ${translate('autoconfig.bulkSync.successTitle', lang)}`)
      .setDescription(
        translate('autoconfig.bulkSync.successDescription', lang, {
          successCount: String(successCount),
          totalCount: String(results.length),
          systems: syncedSystemsList,
        }) + `\n\n${accountLines}`
      );

    await interaction.editReply({ embeds: [resultEmbed], components: [] });
  } catch (error: any) {
    log.commands.error({ error: error.message, discordId }, '[AUTOCONFIG] Bulk sync error');
    await interaction.editReply({
      embeds: [new EmbedBuilder()
        .setColor(0xFF0000)
        .setTitle(`${emojiError} ${translate('autoconfig.bulkSync.errorTitle', lang)}`)
        .setDescription(translate('autoconfig.bulkSync.errorDescription', lang))],
      components: [],
    });
  }
}

/**
 * Executes the bulk sync for all secondary accounts.
 */
async function executeBulkSync(
  discordId: string,
  mainAccountId: string,
  secondaryAccounts: any[],
  systems: SystemKey[],
): Promise<{ accountId: string; displayName: string; success: boolean }[]> {
  const results: { accountId: string; displayName: string; success: boolean }[] = [];

  for (const account of secondaryAccounts) {
    try {
      for (const system of systems) {
        await syncSystem(discordId, mainAccountId, account.accountId, account.displayName, system);
      }
      results.push({ accountId: account.accountId, displayName: account.displayName, success: true });
    } catch (error: any) {
      log.commands.error(
        { error: error.message, discordId, accountId: account.accountId },
        '[AUTOCONFIG] Bulk sync failed for account',
      );
      results.push({ accountId: account.accountId, displayName: account.displayName, success: false });
    }
  }

  return results;
}

/**
 * Syncs a single system from the main account to a target account.
 */
async function syncSystem(
  discordId: string,
  mainAccountId: string,
  targetAccountId: string,
  targetDisplayName: string,
  system: SystemKey,
): Promise<void> {
  const now = new Date();

  switch (system) {
    case 'autokick': {
      const doc = await AutoKick.findOne({ discordId });
      const main = doc?.accounts?.get(mainAccountId);
      if (!main || !doc) return;
      doc.accounts.set(targetAccountId, {
        ...plainAccountEntry(main),
        displayName: targetDisplayName,
        createdAt: doc.accounts.get(targetAccountId)?.createdAt ?? now,
        lastActivity: now,
      });
      doc.markModified('accounts');
      await doc.save();
      break;
    }

    case 'autosac': {
      const doc = await AutoSAC.findOne({ discordId });
      const main = doc?.accounts?.get(mainAccountId);
      if (!main || !doc) return;
      doc.accounts.set(targetAccountId, {
        isActive: true,
        sacToSet: main.sacToSet,
        accountId: targetAccountId,
      });
      doc.markModified('accounts');
      await doc.save();
      break;
    }

    case 'autodaily': {
      const doc = await AutoDaily.findOne({ discordId });
      if (!doc) return;
      doc.accounts.set(targetAccountId, {
        isActive: true,
        createdAt: doc.accounts.get(targetAccountId)?.createdAt ?? now,
        lastActivity: now,
        accountId: targetAccountId,
      });
      doc.markModified('accounts');
      await doc.save();
      break;
    }

    case 'status': {
      const mainStatus = await StatusFortnite.findOne({ discordId, accountId: mainAccountId });
      if (!mainStatus) return;
      await StatusFortnite.findOneAndUpdate(
        { discordId, accountId: targetAccountId },
        {
          mensaje: mainStatus.mensaje,
          plataforma: mainStatus.plataforma,
          presenceMode: mainStatus.presenceMode,
          activo: true,
          lastUpdate: now,
        },
        { upsert: true },
      );
      break;
    }

    case 'autoexpediciones': {
      const doc = await AutoExpediciones.findOne({ discordId });
      const main = doc?.accounts?.get(mainAccountId);
      if (!main || !doc) return;
      doc.accounts.set(targetAccountId, {
        isActive: true,
        rewardTypes: [...(main.rewardTypes || [])],
        ...expeditionPreferences(main),
        createdAt: doc.accounts.get(targetAccountId)?.createdAt ?? now,
        lastActivity: now,
        displayName: targetDisplayName,
      });
      doc.markModified('accounts');
      await doc.save();
      break;
    }

    case 'autobuyfreeitems': {
      const doc = await AutoBuyFreeItems.findOne({ discordId });
      if (!doc) return;
      doc.accounts.set(targetAccountId, {
        isActive: true,
        createdAt: doc.accounts.get(targetAccountId)?.createdAt ?? now,
        lastActivity: now,
        accountId: targetAccountId,
      });
      doc.markModified('accounts');
      await doc.save();
      break;
    }

    case 'autobuyselected': {
      const doc = await AutoBuySelectedItems.findOne({ discordId });
      const main = doc?.accounts?.get(mainAccountId);
      if (!main || !doc) return;
      doc.accounts.set(targetAccountId, {
        isActive: true,
        accountId: targetAccountId,
        watchedCosmeticIds: [...(main.watchedCosmeticIds || [])],
        createdAt: doc.accounts.get(targetAccountId)?.createdAt ?? now,
        lastActivity: now,
      });
      doc.markModified('accounts');
      await doc.save();
      break;
    }

    case 'reminder': {
      const doc = await Reminder.findOne({ discordId });
      const main = doc?.accounts?.get(mainAccountId);
      if (!main || !doc) return;
      doc.accounts.set(targetAccountId, {
        isActive: true,
        accountId: targetAccountId,
        watchedItems: (main.watchedItems || []).map((item: any) => ({ ...item })),
        createdAt: doc.accounts.get(targetAccountId)?.createdAt ?? now,
        lastActivity: now,
      });
      doc.markModified('accounts');
      await doc.save();
      break;
    }

    case 'autoreroll': {
      const doc = await AutoReroll.findOne({ discordId });
      const main = doc?.accounts?.get(mainAccountId);
      if (!main || !doc) return;
      doc.accounts.set(targetAccountId, {
        isActive: true,
        accountId: targetAccountId,
        unwantedQuests: [...(main.unwantedQuests || [])],
        createdAt: doc.accounts.get(targetAccountId)?.createdAt ?? now,
        lastActivity: now,
      });
      doc.markModified('accounts');
      await doc.save();
      break;
    }

    case 'autoacceptfriends': {
      const doc = await AutoAcceptFriends.findOne({ discordId });
      if (!doc) return;
      doc.accounts.set(targetAccountId, {
        isActive: true,
        accountId: targetAccountId,
        createdAt: doc.accounts.get(targetAccountId)?.createdAt ?? now,
        lastActivity: now,
      });
      doc.markModified('accounts');
      await doc.save();
      break;
    }

    case 'autorecycle': {
      const doc = await AutoRecycle.findOne({ discordId });
      const main = doc?.accounts?.get(mainAccountId);
      if (!main || !doc) return;
      const copyCategory = (cat: any): IRecycleCategoryConfig => ({
        enabled: cat?.enabled ?? false,
        rarities: [...(cat?.rarities || [])],
        duplicatesOnly: cat?.duplicatesOnly ?? false,
      });
      doc.accounts.set(targetAccountId, {
        isActive: true,
        accountId: targetAccountId,
        schematics: copyCategory(main.schematics),
        heroes: copyCategory(main.heroes),
        survivors: copyCategory(main.survivors),
        defenders: copyCategory(main.defenders),
        createdAt: doc.accounts.get(targetAccountId)?.createdAt ?? now,
        lastActivity: now,
        lastRecycledCount: 0,
      });
      doc.markModified('accounts');
      await doc.save();
      break;
    }

    case 'autobuystw': {
      const doc = await AutoBuySTW.findOne({ discordId });
      const main = doc?.accounts?.get(mainAccountId);
      if (!main || !doc) return;
      doc.accounts.set(targetAccountId, {
        isActive: true,
        accountId: targetAccountId,
        selectedItems: [...(main.selectedItems || [])],
        createdAt: doc.accounts.get(targetAccountId)?.createdAt ?? now,
        lastActivity: now,
        lastPurchaseCount: 0,
        lastGoldSpent: 0,
      });
      doc.markModified('accounts');
      await doc.save();
      break;
    }

    case 'autofreellamas': {
      const doc = await AutoFreeLlamas.findOne({ discordId });
      if (!doc) return;
      doc.accounts.set(targetAccountId, {
        isActive: true,
        accountId: targetAccountId,
        createdAt: doc.accounts.get(targetAccountId)?.createdAt ?? now,
        lastActivity: now,
      });
      doc.markModified('accounts');
      await doc.save();
      break;
    }
    case 'autowinterfest':
      await setAutoWinterfest(discordId, targetAccountId, true);
      break;
    case 'autofreegames':
      await setAutoFreeGames(discordId, targetAccountId, true);
      break;
    case 'autobattlepass': {
      const main = (await AutoBattlePass.findOne({ discordId }))?.accounts.get(mainAccountId);
      await updateAutoBattlePass(discordId, targetAccountId, { ...autoBattlePassConfig(main), isActive: true });
      break;
    }

    // autosecurity, autoloadout, autosurvivors, autofriendalerts (friend list is per account) are unsyncable
  }
}
