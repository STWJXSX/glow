import { SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import type { Command } from '#structures/types.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import { log } from '#helpers/core/logger.ts';
import { buildDiscordLocalizations, getUserLanguage, translate } from '#helpers/locales/index.ts';
import {
  buildEpicReplyPayload, getEpicAuthor, replyEpicApiError, replyEpicCredentialError,
} from '#helpers/commands/epic/epicEmbedHelper.ts';
import { lookupAccountDisplayNames } from '#helpers/commands/discord/matchmaking/mmSession.ts';
import { applyTournamentsAction, buildTournamentsPanel, type TournamentsView } from '#helpers/commands/br/tournamentsPanel.ts';
import { loadTournamentHistory, TOURNAMENT_REGIONS, type TournamentRegion } from '#helpers/epic/br/tournaments/tournamentHistory.ts';
import { loadTournamentPages } from '#helpers/epic/br/tournaments/tournamentNames.ts';

const REGION_NAMES: Record<TournamentRegion, string> = {
  EU: 'Europe', NAC: 'NA Central', NAE: 'NA East', NAW: 'NA West', BR: 'Brazil', ASIA: 'Asia', ME: 'Middle East', OCE: 'Oceania',
};
const PANEL_MS = 5 * 60_000;

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('tournaments')
    .setDescription('Your results in Fortnite tournaments: rank, points and every match')
    .setNameLocalizations(buildDiscordLocalizations('tournaments.cmd.name'))
    .setDescriptionLocalizations(buildDiscordLocalizations('tournaments.cmd.description'))
    .setDMPermission(true)
    .addStringOption((option) => option
      .setName('region')
      .setDescription('Region where you played (detected if you leave it empty)')
      .setNameLocalizations(buildDiscordLocalizations('tournaments.cmd.region.name'))
      .setDescriptionLocalizations(buildDiscordLocalizations('tournaments.cmd.region.description'))
      .addChoices(...TOURNAMENT_REGIONS.map((region) => ({ name: `${REGION_NAMES[region]} (${region})`, value: region })))),

  auth: true,
  cooldown: 10,

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    const userId = interaction.user.id;
    const user = await UsuarioInfo.findOne({ id: userId });
    const account = user?.deviceAuths.find((entry) => entry.cuentaMain);
    if (!account) {
      await replyEpicCredentialError(interaction, userId, user?.deviceAuths.length ? 'noMain' : 'noCuenta');
      return;
    }
    const { accountId, accessToken, displayName } = account;

    try {
      const lang = await getUserLanguage(userId, interaction.locale);
      // The first time asks Epic for hundreds of tournaments; afterwards it is almost instant.
      let loading: Promise<unknown> | undefined;
      const timer = setTimeout(() => {
        loading = buildEpicReplyPayload(userId, {
          style: 'info', description: translate('tournaments.searching', lang), footerKey: 'brand', loading: true,
        }, interaction, interaction.locale).then((message) => interaction.editReply(message)).catch(() => undefined);
      }, 1500);
      const [history, pages, author] = await Promise.all([
        loadTournamentHistory({ accountId, accessToken }, interaction.options.getString('region') as TournamentRegion | null),
        loadTournamentPages(lang),
        getEpicAuthor(userId, { accountId, accessToken, displayName }),
      ]).finally(() => clearTimeout(timer));
      await loading;

      const view: TournamentsView = {
        lang, userId, author: author ?? null, history, pages, page: 0, selected: null, names: new Map(),
      };
      const reply = await interaction.editReply(await buildTournamentsPanel(view));
      if (!history.results.length) return;

      const collector = reply.createMessageComponentCollector({ time: PANEL_MS });
      collector.on('collect', async (component) => {
        try {
          if (component.user.id !== userId) {
            await component.reply({ content: translate('epic.errors.onlyAuthor', lang), ephemeral: true });
            return;
          }
          if (!applyTournamentsAction(view, component.customId, component.isStringSelectMenu() ? component.values[0] : undefined)) return;
          await component.deferUpdate();
          const mates = view.selected === null ? [] : history.results[view.selected]!.teammates.filter((id) => !view.names.has(id));
          if (mates.length) {
            for (const [id, name] of await lookupAccountDisplayNames(mates, accessToken)) view.names.set(id, name);
          }
          await component.editReply(await buildTournamentsPanel(view));
        } catch (error: any) {
          log.commands.error({ error: error?.message }, '[tournaments] Panel interaction failed');
        }
      });
      collector.on('end', async () => {
        await interaction.editReply(await buildTournamentsPanel(view, true)).catch(() => undefined);
      });
    } catch (error: any) {
      log.epic.error({ error: error?.message, status: error?.response?.status }, '[tournaments] History failed');
      await replyEpicApiError(interaction, userId, error);
    }
  },
};

export default command;
