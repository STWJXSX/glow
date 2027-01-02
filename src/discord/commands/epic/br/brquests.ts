import { SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import type { Command } from '#structures/types.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import { log } from '#helpers/core/logger.ts';
import { buildDiscordLocalizations, getUserLanguage, translate } from '#helpers/locales/index.ts';
import {
  buildEpicReplyPayload, getEpicAuthor, replyEpicApiError, replyEpicCredentialError,
} from '#helpers/commands/epic/epicEmbedHelper.ts';
import { applyQuestsAction, buildQuestsPanel, type QuestsView } from '#helpers/commands/br/questsPanel.ts';
import { loadQuestLog, QuestCatalogError } from '#helpers/epic/br/quests/questLog.ts';

const PANEL_MS = 5 * 60_000;

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('brquests')
    .setDescription('Your Fortnite quests in every mode: progress, XP left and when they end')
    .setNameLocalizations(buildDiscordLocalizations('brquests.cmd.name'))
    .setDescriptionLocalizations(buildDiscordLocalizations('brquests.cmd.description'))
    .setDMPermission(true),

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
    const lang = await getUserLanguage(userId, interaction.locale);

    try {
      const [modes, author] = await Promise.all([
        loadQuestLog({ accountId, accessToken }, lang),
        getEpicAuthor(userId, { accountId, accessToken, displayName }),
      ]);
      const view: QuestsView = { lang, userId, author: author ?? null, modes, mode: null, tab: null, page: 0 };
      const reply = await interaction.editReply(await buildQuestsPanel(view));
      if (!modes.length) return;

      const collector = reply.createMessageComponentCollector({ time: PANEL_MS });
      collector.on('collect', async (component) => {
        try {
          if (component.user.id !== userId) {
            await component.reply({ content: translate('epic.errors.onlyAuthor', lang), ephemeral: true });
            return;
          }
          if (!applyQuestsAction(view, component.customId, component.isStringSelectMenu() ? component.values[0] : undefined)) return;
          await component.deferUpdate();
          await component.editReply(await buildQuestsPanel(view));
        } catch (error: any) {
          log.commands.error({ error: error?.message }, '[brquests] Panel interaction failed');
        }
      });
      collector.on('end', async () => {
        await interaction.editReply(await buildQuestsPanel(view, true)).catch(() => undefined);
      });
    } catch (error: any) {
      log.epic.error({ error: error?.message, status: error?.response?.status }, '[brquests] Quests failed');
      if (error instanceof QuestCatalogError) {
        await interaction.editReply(await buildEpicReplyPayload(userId, {
          style: 'warning', description: translate('brquests.unavailable', lang), footerKey: 'brand',
        }, interaction, interaction.locale));
        return;
      }
      await replyEpicApiError(interaction, userId, error);
    }
  },
};

export default command;
