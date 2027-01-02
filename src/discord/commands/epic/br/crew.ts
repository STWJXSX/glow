import { SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import type { Command } from '#structures/types.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import CrewNotice, { setCrewNotice } from '#models/CrewNotice.ts';
import { callCoreWithTimeout } from '#api/glowCore.ts';
import { hasPaidPremium } from '#helpers/core/client/premium.ts';
import { log } from '#helpers/core/logger.ts';
import { buildDiscordLocalizations, getUserLanguage, translate } from '#helpers/locales/index.ts';
import { getEpicAuthor, replyEpicApiError, replyEpicCredentialError } from '#helpers/commands/epic/epicEmbedHelper.ts';
import { loadCrewStatus, type CrewCancelResult } from '#helpers/epic/br/crew/crewStatus.ts';
import { loadCrewPage } from '#helpers/epic/br/crew/crewPage.ts';
import { buildCrewPanel, canCancelRenewal, CREW_IDS, type CrewView } from '#helpers/commands/br/crewPanel.ts';

const PANEL_MS = 5 * 60_000;

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('crew')
    .setDescription('See your Fortnite Crew: when it renews or ends, next rewards and what it includes')
    .setNameLocalizations(buildDiscordLocalizations('crew.cmd.name'))
    .setDescriptionLocalizations(buildDiscordLocalizations('crew.cmd.description'))
    .setDMPermission(true),

  auth: true,
  cooldown: 10,

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    const userId = interaction.user.id;
    const user = await UsuarioInfo.findOne({ id: userId });
    const main = user?.deviceAuths.find((entry) => entry.cuentaMain);
    if (!main) {
      await replyEpicCredentialError(interaction, userId, user?.deviceAuths.length ? 'noMain' : 'noCuenta');
      return;
    }
    const { accountId, accessToken, displayName } = main;

    try {
      const lang = await getUserLanguage(userId, interaction.locale);
      const [crew, page, author, notices] = await Promise.all([
        loadCrewStatus({ accountId, accessToken }), loadCrewPage(lang), getEpicAuthor(userId, { accountId, accessToken, displayName }),
        CrewNotice.exists({ discordId: userId, accountId }),
      ]);
      const view: CrewView = { lang, userId, author: author ?? null, crew, page, notices: !!notices };
      const message = await buildCrewPanel(view);
      const reply = await interaction.editReply(message);
      if (!message.components.length) return;

      const collector = reply.createMessageComponentCollector({ time: PANEL_MS });
      collector.on('collect', async (component) => {
        try {
          if (component.user.id !== userId) {
            await component.reply({ content: translate('epic.errors.onlyAuthor', lang), ephemeral: true });
            return;
          }
          const { customId } = component;
          if (view.busy) {
            await component.deferUpdate();
            return;
          }
          if (customId === CREW_IDS.cancel || customId === CREW_IDS.back) {
            view.confirming = customId === CREW_IDS.cancel && canCancelRenewal(view);
            view.result = null;
            await component.update(await buildCrewPanel(view));
            return;
          }
          if (customId === CREW_IDS.confirm) {
            if (!view.confirming) return;
            view.confirming = false;
            view.busy = true;
            try {
              await component.update(await buildCrewPanel(view));
              view.result = await callCoreWithTimeout<CrewCancelResult>('crew.cancelRenewal', 75_000, accountId, accessToken)
                .catch((): CrewCancelResult => 'failed');
              view.crew = await loadCrewStatus({ accountId, accessToken }).catch(() => view.crew);
            } finally {
              view.busy = false;
            }
            await interaction.editReply(await buildCrewPanel(view, collector.ended));
            return;
          }
          if (customId !== CREW_IDS.notices) return;
          if (!view.notices && !await hasPaidPremium(userId)) {
            await component.reply({ content: translate('errors.paid_premium_required', lang), ephemeral: true });
            return;
          }
          await component.deferUpdate();
          await setCrewNotice(userId, accountId, !view.notices);
          view.notices = !view.notices;
          await interaction.editReply(await buildCrewPanel(view));
        } catch (error: any) {
          log.commands.error({ error: error?.message }, '[crew] Panel interaction failed');
        }
      });
      collector.on('end', async () => {
        if (view.busy) return;
        view.confirming = false;
        await interaction.editReply(await buildCrewPanel(view, true)).catch(() => undefined);
      });
    } catch (error: any) {
      log.epic.error({ error: error?.message, status: error?.response?.status }, '[crew] Panel failed');
      await replyEpicApiError(interaction, userId, error);
    }
  },
};

export default command;
