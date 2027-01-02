// /survivors lists saved presets and renders the survivor collection.

import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  AttachmentBuilder,
} from 'discord.js';
import type { Command } from '#structures/types.ts';
import { buildDiscordLocalizations, getUserLanguage, translateForUser, toLegacyLanguage } from '#helpers/locales/index.ts';
import { checkCommandPremiumRequirements } from '#helpers/core/client/premium.ts';
import {
  fetchCampaignSurvivors,
  type CampaignSurvivorItem,
} from '#helpers/epic/stw/collection/stwCampaignSurvivors.ts';
import {
  buildSurvivorFilterHint,
  filterCampaignSurvivorsMulti,
  labelForSurvivorTypeMenuValue,
  SURVIVOR_TYPE_FILTER_CHOICES,
  type SurvivorTypeFilterOption,
  type SurvivorTypeMenuValue,
} from '#helpers/epic/stw/inventory/stwSurvivorFilters.ts';
import { generateStwCardsPanelResult } from '#managers/images/stw/index.ts';
import {
  runCollectionImagePanel,
  runCollectionImageBulk,
  type CollectionImagePanelConfig,
} from '#helpers/epic/stw/collection/stwCollectionImagePanel.ts';
import { guardBulkMode, addBulkOption } from '#helpers/core/client/bulkAccess.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import AutoSurvivors from '#models/AutoSurvivors.ts';
import {
  buildEpicEmbed,
  replyWithEpicEmbed,
  replyEpicCredentialError,
  replyEpicCustomError,
  getEpicAuthor,
  epicSection,
  epicQuote,
  epicEmojiLine,
} from '#helpers/commands/epic/epicEmbedHelper.ts';

// ── Squad display names ──────────────────────────────────────

const SQUAD_DISPLAY: Record<string, { en: string; es: string }> = {
  'squad_attribute_medicine_emtsquad': { en: 'EMT Squad', es: 'Escuadrón Médico' },
  'squad_attribute_arms_fireteamalpha': { en: 'Fire Team Alpha', es: 'Equipo de Fuego Alfa' },
  'squad_attribute_scavenging_gadgeteers': { en: 'Gadgeteers', es: 'Inventores' },
  'squad_attribute_synthesis_corpsofengineering': { en: 'Corps of Engineering', es: 'Cuerpo de Ingeniería' },
  'squad_attribute_medicine_trainingteam': { en: 'Training Team', es: 'Equipo de Entrenamiento' },
  'squad_attribute_arms_closeassaultsquad': { en: 'Close Assault Squad', es: 'Escuadrón de Asalto' },
  'squad_attribute_scavenging_scoutingparty': { en: 'Scouting Party', es: 'Grupo de Exploración' },
  'squad_attribute_synthesis_thethinktank': { en: 'The Think Tank', es: 'Grupo de Estrategia' },
};



// ── Helpers ──────────────────────────────────────────────────

function safeMapEntries<T>(map: Map<string, T> | Record<string, T> | undefined): [string, T][] {
  if (!map) return [];
  if (map instanceof Map) return [...map.entries()];
  if (typeof map === 'object') return Object.entries(map);
  return [];
}

function safeMapSize(map: Map<string, any> | Record<string, any> | undefined): number {
  if (!map) return 0;
  if (map instanceof Map) return map.size;
  if (typeof map === 'object') return Object.keys(map).length;
  return 0;
}

async function ensureMonthlyPremium(interaction: ChatInputCommandInteraction): Promise<boolean> {
  const result = await checkCommandPremiumRequirements(
    command,
    interaction.user.id,
    interaction.guildId,
    interaction.client,
  );
  if (result.allowed) return true;

  await replyEpicCustomError(
    interaction,
    interaction.user.id,
    `errors.${result.reason || 'monthly_premium_required'}`,
  );
  return false;
}

async function handleList(interaction: ChatInputCommandInteraction): Promise<void> {
  const discordId = interaction.user.id;
  const client = interaction.client;
  const locale = interaction.locale;

  if (!(await ensureMonthlyPremium(interaction))) return;

  const userInfo = await UsuarioInfo.findOne({ id: discordId });
  if (!userInfo?.deviceAuths?.length) {
    await replyEpicCredentialError(interaction, discordId, 'noCuenta');
    return;
  }

  const mainAccount = userInfo.deviceAuths.find((a: any) => a.cuentaMain);
  if (!mainAccount) {
    await replyEpicCredentialError(interaction, discordId, 'noMain');
    return;
  }

  const doc = await AutoSurvivors.findOne({ discordId });
  const accountData = doc?.accounts?.get(mainAccount.accountId);

  const authorData = await getEpicAuthor(discordId);
  const header = await translateForUser(discordId, 'survivors.list.header', undefined, locale);
  const lines: string[] = [epicSection(header)];

  if (!accountData || (safeMapSize(accountData.presets) === 0 && safeMapSize(accountData.missionMappings) === 0)) {
    lines.push('', await translateForUser(discordId, 'survivors.list.empty', undefined, locale));
    await replyWithEpicEmbed(interaction, discordId, {
      style: 'info',
      title: 'AutoSurvivors',
      description: lines.join('\n'),
      author: authorData,
      timestamp: true,
      footerKey: 'brand',
    });
    return;
  }

  if (safeMapSize(accountData.presets) > 0) {
    const presetsTitle = await translateForUser(discordId, 'survivors.list.presetsTitle', undefined, locale);
    const workersWord = await translateForUser(discordId, 'survivors.list.workers', undefined, locale);
    lines.push('', epicSection(presetsTitle));
    for (const [name, preset] of safeMapEntries(accountData.presets)) {
      const savedTime = `<t:${Math.floor(new Date(preset.savedAt).getTime() / 1000)}:R>`;
      lines.push(
        epicEmojiLine(client, 'active', `**${name}**`),
        epicQuote(`${preset.workers.length} ${workersWord} (${savedTime})`),
        '',
      );
    }
  }

  if (safeMapSize(accountData.missionMappings) > 0) {
    const mappingsTitle = await translateForUser(discordId, 'survivors.list.mappingsTitle', undefined, locale);
    lines.push(epicSection(mappingsTitle));
    for (const [missionType, presetName] of safeMapEntries(accountData.missionMappings)) {
      lines.push(
        epicEmojiLine(client, 'active', `**${missionType}**`),
        epicQuote(`→ ${presetName}`),
        '',
      );
    }
  }

  const lastRun = accountData.lastActivity
    ? `<t:${Math.floor(new Date(accountData.lastActivity).getTime() / 1000)}:R>`
    : '-';
  const lastActivityLabel = await translateForUser(discordId, 'survivors.list.lastActivity', undefined, locale);
  const totalPresets = await translateForUser(
    discordId,
    'survivors.save.total',
    { count: String(safeMapSize(accountData.presets)) },
    locale,
  );
  const totalMappings = await translateForUser(
    discordId,
    'survivors.config.total',
    { count: String(safeMapSize(accountData.missionMappings)) },
    locale,
  );
  const footer = await translateForUser(discordId, 'survivors.list.footer', undefined, locale);

  lines.push(
    epicQuote(`${lastActivityLabel}: ${lastRun} | ${totalPresets} | ${totalMappings}`),
    epicQuote(footer),
  );

  await replyWithEpicEmbed(interaction, discordId, {
    style: 'info',
    title: 'AutoSurvivors',
    description: lines.join('\n'),
    author: authorData,
    timestamp: true,
    footerKey: 'brand',
  });
}

const SURVIVORS_PANEL_CONFIG: CollectionImagePanelConfig<CampaignSurvivorItem, SurvivorTypeFilterOption> = {
  customIdPrefix: 'stw_sur',
  labels: {
    titleKey: 'stwCollection.survivors.title',
    itemKey: 'stwCollection.survivors.item',
    typePlaceholderKey: 'stwCollection.survivors.typePlaceholder',
    emptyKey: 'stwCollection.survivors.empty',
    noMatchKey: 'stwCollection.survivors.noMatch',
    loadingKey: 'stwCollection.survivors.loading',
    errorKey: 'stwCollection.survivors.error',
  },
  sortHintKey: 'stwCollection.panel.sortHint',
  typeChoices: SURVIVOR_TYPE_FILTER_CHOICES,
  labelTypeValue: labelForSurvivorTypeMenuValue,
  filterItems: (items, state) =>
    filterCampaignSurvivorsMulti(items, {
      types: state.types as SurvivorTypeMenuValue[],
      rarities: state.rarities,
    }),
  buildFilterHint: (lang, state) =>
    buildSurvivorFilterHint(lang, {
      types: state.types as SurvivorTypeMenuValue[],
      rarities: state.rarities,
    }),
  generate: ({ items, header, account, profileBody, discordUserId, userLanguage }) =>
    generateStwCardsPanelResult('survivors', { items, header, account, profileBody, discordUserId, lang: userLanguage }),
};

async function handleImageSurvivorsBulk(interaction: ChatInputCommandInteraction): Promise<void> {
  await runCollectionImageBulk(
    interaction,
    SURVIVORS_PANEL_CONFIG,
    fetchCampaignSurvivors,
    '[SURVIVORS] bulk image error',
  );
}

async function handleImageSurvivors(interaction: ChatInputCommandInteraction): Promise<void> {
  await runCollectionImagePanel(
    interaction,
    SURVIVORS_PANEL_CONFIG,
    fetchCampaignSurvivors,
    '[SURVIVORS] image error',
  );
}

// ── Autocomplete handlers ────────────────────────────────────

// ── Command ──────────────────────────────────────────────────

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('survivors')
    .setDescription('AutoSurvivors presets and survivor collection images')
    .setNameLocalizations(buildDiscordLocalizations('survivors.cmd.name'))
    .setDescriptionLocalizations(buildDiscordLocalizations('survivors.cmd._1'))
    .addSubcommand(sub =>
      sub
        .setName('list')
        .setDescription('Show all saved presets and mission mappings')
        .setNameLocalizations(buildDiscordLocalizations('survivors.cmd.list.name'))
        .setDescriptionLocalizations(buildDiscordLocalizations('survivors.cmd._8')),
    )
    .addSubcommand((sub) =>
      addBulkOption(
        sub
          .setName('image')
          .setDescription('All survivors in your account as image grid(s)')
          .setNameLocalizations(buildDiscordLocalizations('survivors.cmd.image.name'))
          .setDescriptionLocalizations(buildDiscordLocalizations('survivors.cmd._9')),
        'stwCollection.bulk.optionDescription',
      ),
    )
    .setDMPermission(true) as unknown as SlashCommandBuilder,

  auth: true,
  automationSystem: 'autosurvivors',
  nodefer: false,

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    const sub = interaction.options.getSubcommand(true);

    switch (sub) {
      case 'list':
      case 'lista':
        await handleList(interaction);
        break;
      case 'image':
      case 'imagen':
        if (interaction.options.getBoolean('bulk')) {
          if (!await guardBulkMode(interaction)) return;
          const user = await UsuarioInfo.findOne({ id: interaction.user.id });
          if (!user?.deviceAuths?.length) {
            await replyEpicCredentialError(interaction, interaction.user.id, 'noCuenta');
            return;
          }
          await handleImageSurvivorsBulk(interaction);
        } else {
          await handleImageSurvivors(interaction);
        }
        break;
    }
  },
};

export default command;
