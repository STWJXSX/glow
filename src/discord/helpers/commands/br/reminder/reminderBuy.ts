/** Purchase from the reminder DM: the button of the DM and the private panel that asks for the account and confirms. */

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, escapeMarkdown, type EmbedBuilder } from 'discord.js';
import { createEmbed } from '#helpers/core/embedHelper.ts';
import { getEmoji } from '#helpers/core/emojis.ts';
import { getSlurpCosmeticById, getSlurpCosmeticImage, getSlurpLocalizedName } from '#helpers/core/slurpdbApi.ts';
import { translate, type SupportedLanguage } from '#helpers/locales/index.ts';
import type { AuthorData } from '#helpers/epic/account/avatarHandler.ts';
import type { PurchaseResult, Quote, QuoteResult } from '#helpers/epic/br/checkout/singlePurchase.ts';

/** In the DM, so they must keep working after a restart: the cosmetic travels in the component. */
export const REMINDER_BUY_PREFIX = 'reminder_buy:';
export const REMINDER_PICK_ID = 'reminder_pick';
export const PANEL_IDS = { account: 'rbuy_account', confirm: 'rbuy_confirm', cancel: 'rbuy_cancel' } as const;
const MAX_OPTIONS = 25;

type Row = ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>;
const clip = (value: string, max = 100) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const text = (lang: SupportedLanguage, key: string, vars?: Record<string, string | number>) => translate(`remindbuy.${key}`, lang, vars);
const number = (lang: SupportedLanguage, value: number) => new Intl.NumberFormat(lang, { numberingSystem: 'latn' }).format(value);

/** Controls of the DM: a button for one cosmetic, a menu for several. */
export function buildReminderBuyRow(items: Array<{ cosmeticId: string; itemName: string }>, lang: SupportedLanguage): Row | null {
  const valid = items.filter((item) => item.cosmeticId && REMINDER_BUY_PREFIX.length + item.cosmeticId.length <= 100);
  if (!valid.length) return null;
  const row = new ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>();
  if (valid.length === 1) {
    return row.addComponents(new ButtonBuilder().setCustomId(REMINDER_BUY_PREFIX + valid[0]!.cosmeticId)
      .setStyle(ButtonStyle.Success).setLabel(clip(text(lang, 'button'), 80)));
  }
  return row.addComponents(new StringSelectMenuBuilder().setCustomId(REMINDER_PICK_ID).setPlaceholder(clip(text(lang, 'pick'), 150))
    .addOptions(valid.slice(0, MAX_OPTIONS).map((item) => ({ label: clip(item.itemName || item.cosmeticId), value: item.cosmeticId }))));
}

/** Cosmetic of a click in the DM, or null when the click belongs to something else. */
export function reminderBuyTarget(customId: string, value?: string): string | null {
  if (customId.startsWith(REMINDER_BUY_PREFIX)) return customId.slice(REMINDER_BUY_PREFIX.length) || null;
  return customId === REMINDER_PICK_ID ? value || null : null;
}

export interface BuyView {
  lang: SupportedLanguage;
  userId: string;
  cosmeticId: string;
  accounts: Array<{ accountId: string; displayName: string }>;
  /** Chosen account; null while asking. */
  accountId: string | null;
  author: AuthorData | null;
  quote: QuoteResult | null;
  busy?: boolean;
  notice?: 'changed' | 'session' | 'error';
  /** Final screens. */
  result?: PurchaseResult | 'cancelled';
}

export const canBuy = (view: BuyView): view is BuyView & { accountId: string; quote: { state: 'ready'; quote: Quote } } =>
  !view.busy && !view.result && !!view.accountId && view.quote?.state === 'ready' && view.quote.quote.balance >= view.quote.quote.price;

function body(view: BuyView, name: string): string[] {
  const { lang, quote, result, notice } = view;
  const vbucks = getEmoji(null, 'vbucks');
  const title = `__${escapeMarkdown(name)}__`;
  const account = view.accounts.find((entry) => entry.accountId === view.accountId);
  const owner = escapeMarkdown(account?.displayName ?? '');
  if (result === 'cancelled') return [title, `> ${text(lang, 'cancelled')}`];
  if (result === 'done') return [title, `> ${text(lang, 'done', { account: owner })}`];
  if (result === 'failed') return [title, `> ${text(lang, 'failed')}`];
  if (!account) return [title, `> ${text(lang, view.accounts.length ? 'chooseAccount' : 'session')}`];
  const lines = [title, `> **${text(lang, 'account')}:** ${owner}`];
  if (view.busy) return [...lines, `> ${text(lang, 'working')}`];
  if (notice === 'session' || notice === 'error') return [...lines, `> ${text(lang, notice)}`];
  if (!quote) return lines;
  if (quote.state !== 'ready') return [...lines, `> ${text(lang, quote.state)}`];
  const { price, balance, bundle, name: offer } = quote.quote;
  if (bundle) lines.push(`> **${text(lang, 'bundle')}:** ${escapeMarkdown(offer)}`);
  lines.push(`> **${text(lang, 'price')}:** ${vbucks} \`${number(lang, price)}\``, `> **${text(lang, 'balance')}:** ${vbucks} \`${number(lang, balance)}\``);
  if (balance < price) return [...lines, '', `> ${text(lang, 'short', { amount: number(lang, price - balance) })}`];
  lines.push(`> **${text(lang, 'after')}:** ${vbucks} \`${number(lang, balance - price)}\``);
  return [...lines, '', ...(notice === 'changed' ? [`> ${text(lang, 'changed')}`] : []), `> ${text(lang, 'sure')}`];
}

function controls(view: BuyView, disabled: boolean): Row[] {
  if (view.result || view.busy || !view.accounts.length) return [];
  const rows: Row[] = [];
  if (view.accounts.length > 1) {
    rows.push(new ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>().addComponents(new StringSelectMenuBuilder()
      .setCustomId(PANEL_IDS.account).setPlaceholder(clip(text(view.lang, 'selectAccount'), 150)).setDisabled(disabled)
      .addOptions(view.accounts.slice(0, MAX_OPTIONS).map((entry) => ({
        label: clip(entry.displayName || entry.accountId), value: entry.accountId, default: entry.accountId === view.accountId,
      })))));
  }
  const buttons = new ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>();
  if (canBuy(view)) {
    buttons.addComponents(new ButtonBuilder().setCustomId(PANEL_IDS.confirm).setStyle(ButtonStyle.Success)
      .setLabel(clip(text(view.lang, 'confirm', { price: number(view.lang, view.quote.quote.price) }), 80)).setDisabled(disabled));
  }
  buttons.addComponents(new ButtonBuilder().setCustomId(PANEL_IDS.cancel).setStyle(ButtonStyle.Secondary)
    .setLabel(clip(text(view.lang, 'cancel'), 80)).setDisabled(disabled));
  return [...rows, buttons];
}

export async function buildReminderBuyPanel(view: BuyView, disabled = false): Promise<{ embeds: EmbedBuilder[]; components: Row[] }> {
  const item = await getSlurpCosmeticById(view.cosmeticId).catch(() => null);
  const image = getSlurpCosmeticImage(item);
  const embed = await createEmbed({
    style: view.result === 'done' ? 'success' : 'info', userId: view.userId, author: view.author,
    description: body(view, item ? getSlurpLocalizedName(item, view.lang) : view.cosmeticId).join('\n'),
    ...(image ? { thumbnail: image } : {}),
  });
  embed.setTitle(text(view.lang, 'title'));
  return { embeds: [embed], components: controls(view, disabled) };
}
