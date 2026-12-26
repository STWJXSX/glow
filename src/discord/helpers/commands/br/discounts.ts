import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown,
  type ChatInputCommandInteraction, type Client,
} from 'discord.js';
import { buildEpicEmbed, epicQuote, epicSection } from '#helpers/commands/epic/epicEmbedHelper.ts';
import { EmojiHelper } from '#helpers/core/emojis.ts';
import { translate, type SupportedLanguage } from '#helpers/locales/index.ts';
import type { AuthorData } from '#helpers/epic/account/avatarHandler.ts';
import { cosmeticTypeEmoji } from '#helpers/epic/br/cosmeticTypeEmoji.ts';
import { shareKey, type DealShop } from '#helpers/epic/br/checkout/dealShop.ts';
import type { Deal } from '#helpers/epic/br/checkout/deals.ts';
import type { Offer } from '#helpers/epic/br/checkout/planner.ts';
import { dealImage } from './dealImage.ts';

export const PER_PAGE = 4;
export const SHARE_PREFIX = 'chollos:price:';
const clean = (s: string) => escapeMarkdown(s.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 74)).slice(0, 86);
const stamp = (ms: number) => `<t:${Math.floor(ms / 1000)}:R>`;
const context = (client: Client) => ({ client } as ChatInputCommandInteraction);

export const dealTranslator = (language: SupportedLanguage) =>
  (key: string, vars?: Record<string, string | number>) => translate('discounts.' + key, language, vars);

export interface DealPage {
  author: AuthorData | null;
  deals: Deal[];
  detail?: boolean;
  page?: number;
  pages?: number;
  notice?: string;
  fallback?: boolean;
  empty?: string;
  alert?: boolean;
}

export function dealText(shop: DealShop, page: DealPage, emoji: Pick<EmojiHelper, 'vbucks' | 'warning'>) {
  const { deals, detail } = page;
  const t = dealTranslator(shop.language);
  const fmt = new Intl.NumberFormat(shop.language, { useGrouping: true }).format;
  const money = (n: number) => `**${fmt(n)}** ${emoji.vbucks}`;
  const name = (id: string) => clean(shop.pieces.get(id)!.name);
  const piece = (id: string) => `${cosmeticTypeEmoji(shop.pieces.get(id)!.type)} ${name(id)}`.trim();
  const heading = t(page.alert ? 'headingAlert' : 'heading');
  const count = (page.pages ?? 1) > 1 ? ` (${(page.page ?? 0) + 1}/${page.pages})` : '';
  const title = detail && deals.length ? clean(deals[0].offer.name) : heading + count;
  const sections: string[] = [];
  if (page.notice) sections.push(page.notice);
  if (!deals.length) sections.push(page.empty ?? t('empty'));
  for (const d of deals) {
    const { offer, price, missing, credited, savings } = d;
    const time = offer.ends ? t('ends', { time: stamp(offer.ends) }) : '';
    const cost = `**${price === 0 ? t('free') : fmt(price)}**`;
    const saving = savings ? t('saves', { amount: money(savings) }) : '';
    const costLine = d.estimated ? t('estimatedPrice', { price: cost }) : cost;
    const lines = [`${emoji.vbucks} ${costLine}`, saving, time].filter(Boolean).join('  ');
    const included = missing.slice(0, detail ? 14 : 4).map(piece);
    if (missing.length > included.length) included.push(t('more', { count: missing.length - included.length }));
    if (detail) {
      sections.push(lines);
      sections.push(epicSection(t('youGet')) + '\n' + epicQuote(included.join('\n')));
      if (credited.length && price < offer.price) {
        const owned = credited.map(name).join(', ');
        sections.push(epicSection(t('owned')) + '\n' + epicQuote(
          (owned.length > 650 ? owned.slice(0, 647) + '…' : owned) + '\n' + t('priceDrop', { from: money(offer.price), to: money(price) })));
      }
      if (savings) sections.push(t('separately', { amount: money(price + savings) }));
    } else {
      const label = clean(offer.name);
      const extras = included.length === 1 && name(missing[0]) === label ? '' : '\n' + included.join('\n');
      sections.push(epicSection(label) + '\n' + epicQuote(lines + extras));
    }
  }
  if (deals.some(d => d.estimated)) sections.push(`${emoji.warning} ${t('estimatedWarning')}`);
  else if (page.fallback) sections.push(`${emoji.warning} ${t('unverified')}`);
  return { title, description: sections.join('\n\n') };
}

export async function dealPayload(client: Client, userId: string, shop: DealShop, page: DealPage) {
  const body = dealText(shop, page, new EmojiHelper(client));
  const image = await dealImage(shop, page.deals).catch(() => null);
  const first = page.deals[0]?.missing[0];
  const embed = await buildEpicEmbed(userId, {
    ...body, author: page.author, footerKey: 'brand',
    image: image ? 'attachment://discounts.png' : undefined,
    thumbnail: !image && first ? shop.pieces.get(first)?.image : undefined,
  }, context(client), shop.language);
  return { embeds: [embed], files: image ? [new AttachmentBuilder(image, { name: 'discounts.png' })] : [],
    allowedMentions: { parse: [] as never[] } };
}

// No author, owned pieces, personal artwork or personal price on a public share.
export async function sharedCard(client: Client, userId: string, shop: DealShop, offer: Offer) {
  const t = dealTranslator(shop.language);
  const expiry = offer.ends ? ' ' + t('ends', { time: stamp(offer.ends) }) : '';
  const embed = await buildEpicEmbed(userId, {
    title: clean(offer.name),
    description: t('shareText') + expiry,
    thumbnail: shop.images.get(offer.id),
  }, context(client), shop.language);
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder()
    .setStyle(ButtonStyle.Primary).setCustomId(SHARE_PREFIX + shareKey(offer.id))
    .setLabel(t('shareButton')));
  return { embeds: [embed], components: [row], allowedMentions: { parse: [] as never[] } };
}
