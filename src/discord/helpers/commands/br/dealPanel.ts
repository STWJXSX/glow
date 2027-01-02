import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, StringSelectMenuBuilder,
  type ButtonInteraction, type ChatInputCommandInteraction,
} from 'discord.js';
import { canUseBulkMode } from '#helpers/core/client/premium.ts';
import { log } from '#helpers/core/logger.ts';
import { refreshAccountToken } from '#helpers/epic/auth/tokenRefresh.ts';
import { checkout, type CheckoutRequest } from '#helpers/epic/br/checkout/checkout.ts';
import type { DealShop } from '#helpers/epic/br/checkout/dealShop.ts';
import type { Deal } from '#helpers/epic/br/checkout/deals.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import { openCheckoutPanel } from '#commands/epic/br/checkout.ts';
import { translate } from '#helpers/locales/index.ts';
import { dealPayload, dealTranslator, PER_PAGE, sharedCard, type DealPage } from './discounts.ts';

export interface AccountDeals extends DealPage { accountId: string }

async function openBasket(button: ButtonInteraction, shop: DealShop, account: AccountDeals, deal: Deal, bulk: boolean) {
  const userId = button.user.id;
  const { accountId, author } = account;
  const user = await UsuarioInfo.findOne({ id: userId });
  if (!user?.aceptarTOS || !user.deviceAuths.some(d => d.accountId === accountId && (bulk || d.cuentaMain))
    || (bulk && !await canUseBulkMode(userId, button.client))) throw new Error('Account changed');
  const current = (await refreshAccountToken(user, accountId)).account;
  if (!current) throw new Error('Session unavailable');
  const request: CheckoutRequest = {
    userId, language: shop.language, source: 'manual', reserve: 0, extra: 0,
    input: deal.offer.number ? '#' + deal.offer.number : deal.offer.name.slice(0, 500),
  };
  // Bind to exact items, even if the shop's numbering or language subsequently changes.
  const targets = deal.missing.map(id => ({ id, name: shop.pieces.get(id)!.name }));
  const result = await checkout(request, current, { targets, unresolved: [] });
  await openCheckoutPanel(button, accountId, author, request, result, bulk);
}

export async function openDealPanel(
  interaction: ChatInputCommandInteraction | ButtonInteraction, shop: DealShop, results: AccountDeals[], bulk = false,
) {
  const { client, user: { id: userId } } = interaction;
  const t = dealTranslator(shop.language);
  const fmt = new Intl.NumberFormat(shop.language, { useGrouping: true }).format;
  const prefix = 'deal:' + interaction.id + ':';
  const pages = results.flatMap(account => Array.from(
    { length: Math.max(1, Math.ceil(account.deals.length / PER_PAGE)) },
    (_, i) => ({ account, deals: account.deals.slice(i * PER_PAGE, (i + 1) * PER_PAGE) }),
  ));
  let index = 0;
  let detail = results[0].detail ? results[0].deals[0] : undefined;
  let busy = false;
  const shared = new Set<string>();
  let nextCheckout = 0;

  async function render() {
    const { account, deals } = pages[index];
    const payload = await dealPayload(client, userId, shop, {
      ...account, deals: detail ? [detail] : deals, detail: !!detail, page: index, pages: pages.length,
    });
    const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];
    const buttons = new ActionRowBuilder<ButtonBuilder>();
    const add = (action: string, label: string, disabled = false, style = ButtonStyle.Secondary) =>
      buttons.addComponents(new ButtonBuilder().setStyle(style).setLabel(label).setCustomId(prefix + action).setDisabled(disabled));
    if (detail) {
      if (!account.detail) add('back', translate('dashboard.back', shop.language));
      add('checkout', t('openCheckout'), false, ButtonStyle.Primary);
      if (interaction.inGuild() && !account.detail) {
        add('share', t('shareChannel'), shared.has(detail.offer.id));
      }
    } else {
      if (deals.length) {
        const menu = new StringSelectMenuBuilder().setCustomId(prefix + 'offer:' + index)
          .setPlaceholder(t('viewOffer'))
          .addOptions(deals.map((d, n) => ({
            value: String(n), label: d.offer.name.slice(0, 100),
            description: (d.estimated ? '≈ ' : '') + (d.price ? t('amount', { amount: fmt(d.price) }) : t('free')),
          })));
        components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu));
      }
      if (pages.length > 1) {
        add('prev', '‹', index === 0);
        add('next', '›', index === pages.length - 1);
      }
    }
    if (buttons.components.length) components.push(buttons);
    return interaction.editReply({ ...payload, content: null, attachments: [], components });
  }

  const message = await render();
  if (!message.components.length) return;
  const collector = message.createMessageComponentCollector({
    time: Math.max(1, Math.min(12 * 60_000, shop.expires - Date.now())),
    filter: b => b.user.id === userId && b.customId.startsWith(prefix),
  });
  collector.on('collect', async button => {
    if (!button.isButton() && !button.isStringSelectMenu()) return;
    const action = button.customId.slice(prefix.length);
    if (busy || (action === 'checkout' && Date.now() < nextCheckout)) {
      await button.reply({ flags: MessageFlags.Ephemeral, content: t('wait') }).catch(() => {});
      return;
    }
    busy = true;
    try {
      if (Date.now() >= shop.expires) {
        collector.stop();
        await button.reply({ flags: MessageFlags.Ephemeral,
          content: t('expired') });
        return;
      }
      if (button.isButton() && action === 'checkout' && detail) {
        nextCheckout = Date.now() + 5000;
        await button.deferReply({ flags: MessageFlags.Ephemeral });
        await openBasket(button, shop, pages[index].account, detail, bulk);
        return;
      }
      await button.deferUpdate();
      if (button.isStringSelectMenu() && action === 'offer:' + index) detail = pages[index].deals[Number(button.values[0])];
      if (action === 'next' && index + 1 < pages.length) index++;
      if (action === 'prev' && index > 0) index--;
      if (action === 'back') detail = undefined;
      if (action === 'share' && detail && interaction.inGuild() && !shared.has(detail.offer.id)) {
        await button.followUp(await sharedCard(client, userId, shop, detail.offer));
        shared.add(detail.offer.id);
      }
      if (!collector.ended) await render();
    } catch {
      log.commands.warn('[discounts] Panel action failed');
      const content = t('updateFailed');
      if (action === 'checkout' && button.deferred) await button.editReply({ content }).catch(() => {});
      else await button.followUp({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
    } finally { busy = false; }
  });
  collector.once('end', () => { void interaction.editReply({ components: [] }).catch(() => {}); });
}
