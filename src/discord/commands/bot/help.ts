import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ButtonInteraction,
  ComponentType,
} from 'discord.js';
import type { Command, ExtendedClient } from '#structures/types.ts';
import { getEmoji } from '#helpers/core/emojis.ts';
import { forEachUniqueCommand } from '#handlers/loadCommands.ts';
import {
  buildDiscordLocalizations,
  buildLocalizedChoices,
  getUserLanguage,
  resolveSlashLocalization,
  translate,
  translateForUser,
  type SupportedLanguage,
} from '#helpers/locales/index.ts';
import { PREMIUM_GOLD } from '#helpers/core/embedHelper.ts';
import { isAutomationCommandGated } from '#helpers/epic/automation/config.ts';
import { isPremiumCheckBypassed } from '#helpers/core/client/premium.ts';

interface HelpEntry {
  rawPath: string;
  displayPath: string;
  commandName: string;
  description: string;
  isPremium: boolean;
}

const COMMANDS_PER_PAGE = 5;
const MAX_DESCRIPTION_LENGTH = 4096;

function isPremiumCommand(cmd: Command): boolean {
  if (isPremiumCheckBypassed()) return false;
  if (cmd.automationSystem && !isAutomationCommandGated(cmd.automationSystem)) return false;
  return !!(
    cmd.automationSystem
    || cmd.prem
    || cmd.premPaid
    || cmd.premPro
    || cmd.premMonthly
    || cmd.premUltimate
    || cmd.premYearly
    || cmd.premImmortal
    || cmd.premBooster
  );
}

function extractSubcommandEntries(
  commandData: Record<string, unknown>,
  rawCommandName: string,
  localizedCommandName: string,
  isPremium: boolean,
  lang: SupportedLanguage,
): HelpEntry[] {
  const entries: HelpEntry[] = [];
  const seen = new Set<string>();
  const options = commandData.options as Array<Record<string, unknown>> | undefined;

  if (!options?.length) return entries;

  const pushEntry = (rawPath: string, displayPath: string, description: string) => {
    if (seen.has(rawPath)) return;
    seen.add(rawPath);
    entries.push({
      rawPath,
      displayPath,
      commandName: rawCommandName,
      description: description?.trim() || '',
      isPremium,
    });
  };

  for (const option of options) {
    if (option.type === 1) {
      const rawSub = option.name as string;
      const locSub = resolveSlashLocalization(
        rawSub,
        option.name_localizations as Record<string, string> | undefined,
        lang,
      );
      const desc = resolveSlashLocalization(
        option.description as string,
        option.description_localizations as Record<string, string> | undefined,
        lang,
      );
      pushEntry(`${rawCommandName} ${rawSub}`, `${localizedCommandName} ${locSub}`, desc);
    } else if (option.type === 2 && Array.isArray(option.options)) {
      const rawGroup = option.name as string;
      const locGroup = resolveSlashLocalization(
        rawGroup,
        option.name_localizations as Record<string, string> | undefined,
        lang,
      );
      for (const subOption of option.options as Array<Record<string, unknown>>) {
        if (subOption.type !== 1) continue;
        const rawSub = subOption.name as string;
        const locSub = resolveSlashLocalization(
          rawSub,
          subOption.name_localizations as Record<string, string> | undefined,
          lang,
        );
        const desc = resolveSlashLocalization(
          subOption.description as string,
          subOption.description_localizations as Record<string, string> | undefined,
          lang,
        );
        pushEntry(
          `${rawCommandName} ${rawGroup} ${rawSub}`,
          `${localizedCommandName} ${locGroup} ${locSub}`,
          desc,
        );
      }
    }
  }

  return entries;
}

function loadHelpEntries(
  client: ExtendedClient,
  lang: SupportedLanguage,
  filterPremium?: boolean,
): { entries: HelpEntry[]; totalCommands: number; totalSubcommands: number } {
  const entries: HelpEntry[] = [];
  let totalCommands = 0;
  let totalSubcommands = 0;

  forEachUniqueCommand(client, (command) => {
    if (command.devOnly) return;

    const commandData = command.data.toJSON() as unknown as Record<string, unknown>;
    if (!commandData.description) return;

    const premium = isPremiumCommand(command);
    if (filterPremium && !premium) return;

    const rawName = commandData.name as string;
    const locName = resolveSlashLocalization(
      rawName,
      commandData.name_localizations as Record<string, string> | undefined,
      lang,
    );
    const locDesc = resolveSlashLocalization(
      commandData.description as string,
      commandData.description_localizations as Record<string, string> | undefined,
      lang,
    );

    totalCommands += 1;

    const subEntries = extractSubcommandEntries(commandData, rawName, locName, premium, lang);
    if (subEntries.length > 0) {
      totalSubcommands += subEntries.length;
      entries.push(...subEntries);
    } else {
      entries.push({
        rawPath: rawName,
        displayPath: locName,
        commandName: rawName,
        description: locDesc?.trim() || '',
        isPremium: premium,
      });
    }
  });

  entries.sort((a, b) => a.displayPath.localeCompare(b.displayPath, lang));
  return { entries, totalCommands, totalSubcommands };
}

async function resolveCommandIdMap(interaction: ChatInputCommandInteraction): Promise<Map<string, string>> {
  const idMap = new Map<string, string>();
  const app = interaction.client.application;

  if (app && app.commands.cache.size === 0) {
    await app.commands.fetch().catch(() => null);
  }

  app?.commands.cache.forEach((cmd) => {
    idMap.set(cmd.name, cmd.id);
  });

  interaction.guild?.commands.cache.forEach((cmd) => {
    if (!idMap.has(cmd.name)) {
      idMap.set(cmd.name, cmd.id);
    }
  });

  return idMap;
}

function formatCommandMention(entry: HelpEntry, idMap: Map<string, string>): string {
  const id = idMap.get(entry.commandName);
  if (id) return `</${entry.rawPath}:${id}>`;
  return `**/${entry.displayPath}**`;
}

const FILTER_CHOICES = buildLocalizedChoices('help.cmd.filter.choices', [{ value: 'premium' }]);

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Shows all available commands and how to use the bot')
    .setNameLocalizations(buildDiscordLocalizations('help.cmd.name'))
    .setDescriptionLocalizations(buildDiscordLocalizations('help.cmd._1'))
    .addStringOption(option =>
      option
        .setName('filter')
        .setDescription('Filter commands by category')
        .setNameLocalizations(buildDiscordLocalizations('help.cmd.filter.name'))
        .setDescriptionLocalizations(buildDiscordLocalizations('help.cmd.filter._1'))
        .addChoices(...FILTER_CHOICES),
    ),

  cooldown: 5,
  auth: false,

  async execute(interaction: ChatInputCommandInteraction) {
    const client = interaction.client as ExtendedClient;
    const userId = interaction.user.id;
    const locale = interaction.locale;
    const lang = await getUserLanguage(userId, locale) as SupportedLanguage;
    const filter = interaction.options.getString('filter');
    const filterPremium = filter === 'premium';

    const botName = client.user?.username ?? 'Glow';
    const botAvatarUrl = client.user?.displayAvatarURL();
    const premiumEmoji = getEmoji(client, 'premium');
    const clockEmoji = getEmoji(client, 'clock');
    const slashEmoji = getEmoji(client, 'slash');
    const arrowEmoji = getEmoji(client, 'arrow');

    const [{ entries }, idMap] = await Promise.all([
      Promise.resolve(loadHelpEntries(client, lang, filterPremium || undefined)),
      resolveCommandIdMap(interaction),
    ]);

    const totalPages = Math.max(1, Math.ceil(entries.length / COMMANDS_PER_PAGE));

    const authorName = translate(
      filterPremium ? 'help.authorPremium' : 'help.author',
      lang,
      { bot: botName },
    );

    const legendPremium = translate('help.legend.premium', lang);
    const legendRegularCooldown = translate('help.legend.regularCooldown', lang);
    const legendPremiumCooldown = translate('help.legend.premiumCooldown', lang);

    const headerLines = [
      `> • ${premiumEmoji ? `${premiumEmoji} ` : ''}${legendPremium}`,
      `> • ${clockEmoji} ${legendRegularCooldown}`,
      `> • ${clockEmoji} ${legendPremiumCooldown}`,
    ];

    const pages: EmbedBuilder[] = [];

    for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
      const chunk = entries.slice(pageIdx * COMMANDS_PER_PAGE, (pageIdx + 1) * COMMANDS_PER_PAGE);

      const commandBlocks = chunk.map((entry) => {
        const mention = formatCommandMention(entry, idMap);
        const badge = entry.isPremium && premiumEmoji ? ` ${premiumEmoji}` : '';
        const desc = entry.description ? `\n${arrowEmoji} ${entry.description}` : '';
        return `${slashEmoji} ${mention}${badge}${desc}`;
      });

      const pageFooter = `**${translate('help.pageLabel', lang, {
        page: String(pageIdx + 1),
        total: String(totalPages),
      })}**`;

      let description = [
        headerLines.join('\n'),
        '',
        commandBlocks.join('\n\n'),
        '',
        pageFooter,
      ].join('\n');

      if (description.length > MAX_DESCRIPTION_LENGTH) {
        description = `${description.slice(0, MAX_DESCRIPTION_LENGTH - 1)}…`;
      }

      const embed = new EmbedBuilder()
        .setColor(PREMIUM_GOLD)
        .setAuthor({ name: authorName, iconURL: botAvatarUrl })
        .setDescription(description);

      pages.push(embed);
    }

    let currentPage = 0;

    const getNavRow = (page: number): ActionRowBuilder<ButtonBuilder> =>
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId('help_prev')
          .setLabel('◀')
          .setStyle(ButtonStyle.Primary)
          .setDisabled(page === 0),
        new ButtonBuilder()
          .setCustomId('help_next')
          .setLabel('▶')
          .setStyle(ButtonStyle.Primary)
          .setDisabled(page >= pages.length - 1),
      );

    const buildComponents = (page: number): ActionRowBuilder<ButtonBuilder>[] =>
      pages.length > 1 ? [getNavRow(page)] : [];

    const replyPayload = {
      embeds: [pages[currentPage]],
      components: buildComponents(currentPage),
    };

    const response = interaction.deferred || interaction.replied
      ? await interaction.editReply(replyPayload)
      : await interaction.reply(replyPayload);

    if (pages.length <= 1) return;

    const onlyAuthorMsg = await translateForUser(userId, 'help.onlyAuthor', undefined, locale);

    const collector = response.createMessageComponentCollector({
      componentType: ComponentType.Button,
      time: 300000,
    });

    collector.on('collect', async (buttonInteraction: ButtonInteraction) => {
      if (buttonInteraction.user.id !== userId) {
        await buttonInteraction.reply({
          content: `**${onlyAuthorMsg}**`,
          ephemeral: true,
        });
        return;
      }

      if (buttonInteraction.customId === 'help_prev') {
        currentPage = Math.max(0, currentPage - 1);
      } else if (buttonInteraction.customId === 'help_next') {
        currentPage = Math.min(pages.length - 1, currentPage + 1);
      }

      await buttonInteraction.update({
        embeds: [pages[currentPage]],
        components: buildComponents(currentPage),
      });
    });

    collector.on('end', async () => {
      try {
        await interaction.editReply({ components: [] });
      } catch {
        // Message deleted or interaction expired
      }
    });
  },
};

export default command;
