import { escapeMarkdown } from 'discord.js';
import type { EmojiHelper } from '#helpers/core/emojis.ts';
import type { CheckoutRequest, CheckoutResult } from '#helpers/epic/br/checkout/checkout.ts';
import type { Offer } from '#helpers/epic/br/checkout/planner.ts';
import { fundingRoute } from '#helpers/epic/br/checkout/funds.ts';
import { translate, type SupportedLanguage } from '#helpers/locales/index.ts';

export const spanish = (text: string) => ({ 'es-ES': text, 'es-419': text });
export const checkoutTranslator = (language: SupportedLanguage) =>
  (key: string, vars?: Record<string, string | number>) => translate('checkout.' + key, language, vars);
const time = (ms: number) => `<t:${Math.floor(ms / 1000)}:R>`;
const safe = (text: string) => escapeMarkdown(text.replace(/\s+/g, ' ').replace(/[<>]/g, '').slice(0, 80));
const offerName = (o: Offer) => (o.number ? `#${o.number} ` : '') + safe(o.name);

export function checkoutPages(
  request: CheckoutRequest, result: CheckoutResult, emoji: Pick<EmojiHelper, 'vbucks' | 'warning'>,
) {
  const { gap, funds, basket, rewards, selection } = result;
  const t = checkoutTranslator(request.language);
  const fmt = new Intl.NumberFormat(request.language, { useGrouping: true }).format;
  const money = (amount: number) => translate('discounts.amount', request.language, { amount: fmt(amount) });
  const names = new Map(selection.targets.map(t => [t.id, safe(t.name)]));
  const name = (id: string) => names.get(id) ?? safe(id);
  const partial = basket.missing.length > 0 || selection.unresolved.length > 0;
  const header: string[] = [];
  const lines: string[] = [];
  const section = (label: string) => lines.push(`\n__${label}__`);
  function list(label: string, values: string[]) {
    if (!values.length) return;
    section(`${label} (${values.length})`);
    for (let i = 0; i < values.length; i += 4) lines.push('> ' + values.slice(i, i + 4).join(', '));
  }

  if (basket.steps.length && funds) {
    const platform = funds.platform === 'EpicPC' ? 'PC' : safe(funds.platform);
    const status = gap ? t('missingAmount', { amount: money(gap) })
      : t('left', { amount: money(funds.balance - basket.total) });
    const balance = money(funds.balance);
    if (partial) {
      header.push(`## ${emoji.vbucks} ${t('subtotal', { total: money(basket.total) })}`);
      header.push(t('balance', { balance, platform }) + ' ' + t('statusLine', { status }));
    } else {
      header.push(`## ${emoji.vbucks} ${status}`);
      header.push(t('balanceTotal', { balance, platform, total: fmt(basket.total) }));
    }
    if (request.reserve) header.push(t('reserved', { amount: money(request.reserve) }));
    if (funds.excluded) header.push(t('excluded', { amount: money(funds.excluded) }));
    if (basket.savings) header.push(t('savings', { amount: money(basket.savings) }));
    if (basket.deadline) {
      header.push(t(basket.steps.length > 1 ? 'firstEnds' : 'offerEnds', { time: time(basket.deadline) }));
    }
    const notices: string[] = [];
    const estimated = basket.steps.some(({ offer }) => offer.discount?.estimated) || basket.upgrade?.offer.discount?.estimated;
    if (estimated) notices.push(t('estimated'));
    else if (result.fallback || basket.publicOnly) notices.push(t('publicPrices'));
    if (basket.approximate) notices.push(t('approximate'));
    if (notices.length) header.push(`\n${emoji.warning} ${notices.join(' ')}`);

    section(t('order'));
    const seen = new Set(basket.owned);
    basket.steps.forEach(({ offer, price }, i) => {
      const covered = offer.grants.filter(id => names.has(id) && !seen.has(id));
      const date = offer.ends ? time(offer.ends) : t('noDate');
      const expiry = basket.steps.length > 1 || !offer.ends ? ` (${date})` : '';
      const detail = offer.bundle && covered.length ? `\n> ↳ ${covered.map(name).join(', ')}` : '';
      const discount = price < offer.price ? `~~${fmt(offer.price)}~~ ` : '';
      const step = t('step', { offer: offerName(offer), price: discount + money(price) });
      lines.push(`> ${i + 1}. ${step}${expiry}${detail.slice(0, 600)}`);
      offer.grants.forEach(id => seen.add(id));
    });

    if (rewards) {
      section(t('cover'));
      let projected = 0;
      const route = fundingRoute(rewards.income, gap);
      for (const option of route) {
        const amount = option.amount == null
          ? t('unknownAmount')
          : `**+${fmt(option.amount)}** ${emoji.vbucks}`;
        const end = option.deadline ? ` (${time(option.deadline)})` : '';
        lines.push(`> ${amount} ${t('task.' + option.kind, { label: safe(option.label) })}${end}`);
        projected += option.amount ?? 0;
      }
      if (projected >= gap) lines.push(t('ifClaimed', { amount: money(funds.balance + projected - basket.total) }));
      else if (projected) lines.push(t('stillShort', { amount: money(gap - projected) }));
      else lines.push(t('noAmounts'));
      if (route.some(o => o.kind === 'alert')) lines.push(t('checkZone'));
      if (route.some(o => o.kind === 'pass')) lines.push(t('checkPass'));
      if (rewards.problems.length) lines.push(`${emoji.warning} ${rewards.problems.map(key => t('problem.' + key)).join(' ')}`);
    }

    const upgrade = basket.upgrade;
    if (upgrade) {
      section(t('alternative'));
      const { offer, gains, replaces, extra } = upgrade;
      const previous = replaces.map(offerName).join(', ').slice(0, 350);
      const expiry = offer.ends ? ` (${time(offer.ends)})` : '';
      lines.push('> ' + t('swap', {
        previous, offer: offerName(offer), count: gains.length, extra: money(extra), total: money(basket.total + extra),
      }) + expiry);
      if (result.extras) lines.push('> ↳ ' + result.extras.map(safe).join(', ').slice(0, 550));
    }
  } else {
    header.push('## ' + t('basketTitle'));
    if (!names.size && !selection.unresolved.length) header.push(t('emptyList'));
    else if (!partial) header.push(t('allOwned'));
    else header.push(t('noOffers'));
  }

  list(t('owned'), basket.owned.map(name));
  list(t('unavailableItems'), basket.missing.map(name));
  list(t('unidentified'), selection.unresolved.map(safe));

  const summary = header.join('\n');
  const pages = [summary];
  for (const line of lines) {
    const last = pages.length - 1;
    if (pages[last].length + line.length > 3800) pages.push(summary);
    pages[pages.length - 1] += '\n' + line;
  }
  return pages;
}
