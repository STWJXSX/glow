import { setTimeout as sleep } from 'node:timers/promises';
import { SlashCommandBuilder, escapeMarkdown, type ChatInputCommandInteraction } from 'discord.js';
import type { Command } from '#structures/types.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import PirateShopDaily, { setPirateShopDaily } from '#models/PirateShopDaily.ts';
import { hasPaidPremium } from '#helpers/core/client/premium.ts';
import { callCoreWithTimeout } from '#api/glowCore.ts';
import { log } from '#helpers/core/logger.ts';
import { buildDiscordLocalizations, getUserLanguage, translate } from '#helpers/locales/index.ts';
import { getEpicAuthor, replyEpicApiError, replyEpicCredentialError } from '#helpers/commands/epic/epicEmbedHelper.ts';
import { loadPirateStatus, type PirateAccount } from '#helpers/epic/br/pirate/pirateStatus.ts';
import { loadPirateOffers } from '#helpers/epic/br/pirate/pirateOffers.ts';
import type { PirateRun } from '#helpers/epic/br/pirate/pirateRun.ts';
import { applyPirateAction, buildPiratePanel, PIRATE_IDS, pirateText, type PirateView } from '#helpers/commands/br/piratePanel.ts';

// Discord stops accepting edits 15 minutes after the command.
const PANEL_MS = 13 * 60_000;
const POLL_MS = 5_000;

const loadOffers = (account: PirateAccount, lang: PirateView['lang']) => loadPirateOffers(account, lang).catch((error: any) => {
  log.epic.warn({ error: error?.message }, '[pirate] Shop not available');
  return null;
});

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('pirateshop')
    .setDescription('Use your Pirate Shop token and get the whole item shop without spending V-Bucks')
    .setNameLocalizations(buildDiscordLocalizations('pirateshop.cmd.name'))
    .setDescriptionLocalizations(buildDiscordLocalizations('pirateshop.cmd.description'))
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
    const account = { accountId: main.accountId, accessToken: main.accessToken };

    try {
      const lang = await getUserLanguage(userId, interaction.locale);
      const [status, offers, author, run, daily] = await Promise.all([
        loadPirateStatus(account), loadOffers(account, lang), getEpicAuthor(userId, { ...account, displayName: main.displayName }),
        callCoreWithTimeout<PirateRun | null>('pirate.progress', 10_000, account.accountId).catch(() => null),
        PirateShopDaily.exists({ discordId: userId, accountId: account.accountId }),
      ]);
      const view: PirateView = {
        lang, userId, author: author ?? null, status, offers, confirming: null, notice: '', busy: false,
        // A finished run was already told by DM.
        run: run && !run.finished ? run : null, daily: !!daily,
      };
      const reply = await interaction.editReply(await buildPiratePanel(view));
      if (!status.until && !status.tokens.length) return;

      let ended = false;
      let following = false;
      const show = async () => interaction.editReply(await buildPiratePanel(view, ended));
      const reload = async () => {
        const [nextStatus, nextOffers] = await Promise.all([
          loadPirateStatus(account).catch(() => view.status), loadOffers(account, lang),
        ]);
        view.status = nextStatus;
        view.offers = nextOffers;
      };
      /** The run goes on in the core whatever happens here. */
      const follow = async () => {
        if (following) return;
        following = true;
        try {
          while (!ended && view.run && !view.run.finished) {
            await sleep(POLL_MS);
            const next = await callCoreWithTimeout<PirateRun | null>('pirate.progress', 10_000, account.accountId).catch(() => view.run);
            // The core restarted and forgot it.
            if (!next) view.run = null;
            else view.run = next;
            if (!view.run || view.run.finished) await reload();
            if (!ended) await show();
          }
        } catch (error: any) {
          log.commands.warn({ error: error?.message }, '[pirate] Could not follow the run');
        } finally {
          following = false;
        }
      };

      const collector = reply.createMessageComponentCollector({ time: PANEL_MS });
      if (view.run) void follow();
      collector.on('collect', async (component) => {
        try {
          if (component.user.id !== userId) {
            await component.reply({ content: translate('epic.errors.onlyAuthor', lang), ephemeral: true });
            return;
          }
          if (component.customId === PIRATE_IDS.daily && !view.daily && !await hasPaidPremium(userId)) {
            await component.reply({ content: translate('errors.paid_premium_required', lang), ephemeral: true });
            return;
          }
          await component.deferUpdate();
          // A second click while Epic is being asked must not repeat anything.
          if (view.busy) return;
          if (applyPirateAction(view, component.customId)) {
            await show();
            return;
          }

          if (component.customId === PIRATE_IDS.confirm && view.confirming) {
            const token = view.confirming;
            view.busy = true;
            view.confirming = null;
            view.notice = pirateText(view, 'opening');
            await show();
            const result = await callCoreWithTimeout<{ ok: boolean; message?: string }>(
              'pirate.activate', 60_000, account.accountId, account.accessToken, token,
            ).catch((): { ok: boolean; message?: string } => ({ ok: false }));
            await reload();
            const detail = result.message ? `\n${escapeMarkdown(result.message)}` : '';
            view.notice = view.status.until ? pirateText(view, 'opened')
              : `${pirateText(view, result.ok ? 'openedPending' : 'openFailed')}${detail}`;
          } else if (component.customId === PIRATE_IDS.all && view.status.until) {
            view.busy = true;
            view.notice = '';
            view.run = await callCoreWithTimeout<PirateRun>('pirate.start', 60_000, userId, account.accountId, lang);
            void follow();
          } else if (component.customId === PIRATE_IDS.stop) {
            await callCoreWithTimeout('pirate.stop', 10_000, account.accountId);
            return;
          } else if (component.customId === PIRATE_IDS.daily && view.status.until) {
            await setPirateShopDaily(userId, account.accountId, view.daily ? null : view.status.until);
            view.daily = !view.daily;
          } else return;
          view.busy = false;
          await show();
        } catch (error: any) {
          view.busy = false;
          log.commands.error({ error: error?.message }, '[pirate] Panel interaction failed');
          view.notice = pirateText(view, 'shopUnavailable');
          await show().catch(() => undefined);
        }
      });
      collector.on('end', async () => {
        ended = true;
        await show().catch(() => undefined);
      });
    } catch (error: any) {
      log.epic.error({ error: error?.message, status: error?.response?.status }, '[pirate] Panel failed');
      await replyEpicApiError(interaction, userId, error);
    }
  },
};

export default command;
