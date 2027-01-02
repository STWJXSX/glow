import { MessageFlags } from 'discord.js';
import type { BotEvent } from '#structures/types.ts';
import { checkBlacklist } from '#helpers/core/client/blacklistGate.ts';
import { log } from '#helpers/core/logger.ts';
import { getUserLanguage } from '#helpers/locales/index.ts';
import { getEpicAuthor } from '#helpers/commands/epic/epicEmbedHelper.ts';
import { buildReminderBuyPanel, canBuy, PANEL_IDS, reminderBuyTarget, type BuyView } from '#helpers/commands/br/reminder/reminderBuy.ts';
import { refreshAccountToken } from '#helpers/epic/auth/tokenRefresh.ts';
import { buyCosmetic, quoteCosmetic } from '#helpers/epic/br/checkout/singlePurchase.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';

const PANEL_MS = 5 * 60_000;

/** Session of an account that still belongs to the user. */
async function session(userId: string, accountId: string) {
  const user = await UsuarioInfo.findOne({ id: userId });
  return user?.aceptarTOS ? (await refreshAccountToken(user, accountId)).account : null;
}

async function choose(view: BuyView, accountId: string): Promise<void> {
  Object.assign(view, { accountId, author: null, quote: null, notice: undefined });
  try {
    const account = await session(view.userId, accountId);
    if (!account) {
      view.notice = 'session';
      return;
    }
    const [author, quote] = await Promise.all([
      getEpicAuthor(view.userId, account), quoteCosmetic(view.userId, view.lang, view.cosmeticId, account),
    ]);
    Object.assign(view, { author: author ?? null, quote });
  } catch (error: any) {
    log.epic.warn({ error: error?.message }, '[reminder] Price unavailable');
    view.notice = 'error';
  }
}

async function buy(view: BuyView & { accountId: string }, confirmed: Parameters<typeof buyCosmetic>[4]): Promise<void> {
  const account = await session(view.userId, view.accountId);
  if (!account) {
    view.notice = 'session';
    return;
  }
  const result = await buyCosmetic(view.userId, view.lang, view.cosmeticId, account, confirmed);
  log.epic.info({ accountId: view.accountId, offerId: confirmed.offerId, price: confirmed.price, result }, '[reminder] Purchase');
  if (result === 'done' || result === 'failed') view.result = result;
  else {
    // Nothing was bought: show how it is now, and let the user decide again.
    await choose(view, view.accountId);
    if (result === 'changed' && !view.notice) view.notice = 'changed';
  }
}

// The DM can be opened hours later, or after a restart: its button does not depend on a collector.
const event: BotEvent<'interactionCreate'> = {
  name: 'interactionCreate',
  async execute(_client, interaction) {
    if (!interaction.isButton() && !interaction.isStringSelectMenu()) return;
    const cosmeticId = reminderBuyTarget(interaction.customId, interaction.isStringSelectMenu() ? interaction.values[0] : undefined);
    if (!cosmeticId) return;
    const userId = interaction.user.id;
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const [lang, user, access] = await Promise.all([
        getUserLanguage(userId, interaction.locale), UsuarioInfo.findOne({ id: userId }), checkBlacklist(interaction),
      ]);
      const accounts = access.allowed && user?.aceptarTOS
        ? [...user.deviceAuths].sort((a, b) => Number(!!b.cuentaMain) - Number(!!a.cuentaMain))
          .map(({ accountId, displayName }) => ({ accountId, displayName: displayName ?? '' }))
        : [];
      const view: BuyView = { lang, userId, cosmeticId, accounts, accountId: null, author: null, quote: null };
      if (!accounts.length) {
        await interaction.editReply(await buildReminderBuyPanel(view));
        return;
      }
      if (accounts.length === 1) await choose(view, accounts[0]!.accountId);
      const message = await interaction.editReply(await buildReminderBuyPanel(view));

      const collector = message.createMessageComponentCollector({ time: PANEL_MS, filter: (component) => component.user.id === userId });
      collector.on('collect', async (component) => {
        try {
          if (view.busy || view.result) {
            await component.deferUpdate();
            return;
          }
          if (component.customId === PANEL_IDS.cancel) view.result = 'cancelled';
          else if (component.customId === PANEL_IDS.account && component.isStringSelectMenu()) {
            const [accountId] = component.values;
            if (!accounts.some((entry) => entry.accountId === accountId)) return;
            view.busy = true;
            await component.deferUpdate();
            await choose(view, accountId!);
          } else if (component.customId === PANEL_IDS.confirm && canBuy(view)) {
            const confirmed = view.quote.quote;
            view.busy = true;
            await component.update(await buildReminderBuyPanel(view));
            await buy(view, confirmed);
          } else return;
          view.busy = false;
          if (!component.deferred && !component.replied) await component.update(await buildReminderBuyPanel(view));
          else await interaction.editReply(await buildReminderBuyPanel(view));
          if (view.result) collector.stop('done');
        } catch (error: any) {
          view.busy = false;
          log.commands.error({ error: error?.message }, '[reminder] Purchase panel failed');
        }
      });
      collector.on('end', async (_collected, reason) => {
        if (reason !== 'done') await interaction.editReply(await buildReminderBuyPanel(view, true)).catch(() => undefined);
      });
    } catch (error: any) {
      log.commands.error({ error: error?.message }, '[reminder] Purchase panel failed');
    }
  },
};

export default event;
