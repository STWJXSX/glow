/** Panel of /pirateshop: token, activation with confirmation, and getting the whole shop for 0 while it is open. */

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown, type EmbedBuilder } from 'discord.js';
import { createEmbed } from '#helpers/core/embedHelper.ts';
import { getEmoji, getEmojiButtonComponent } from '#helpers/core/emojis.ts';
import { translate } from '#helpers/locales/index.ts';
import type { SupportedLanguage } from '#helpers/locales/languages.ts';
import type { AuthorData } from '#helpers/epic/account/avatarHandler.ts';
import { tokenYear, type PirateStatus } from '#helpers/epic/br/pirate/pirateStatus.ts';
import { PIRATE_KINDS, type PirateOffer } from '#helpers/epic/br/pirate/pirateOffers.ts';
import type { PirateRun, PirateRunItem } from '#helpers/epic/br/pirate/pirateRun.ts';

const MAX_LISTED = 10;
const OPEN_DAYS = 14;
const BAR = 12;

export const PIRATE_IDS = {
  open: 'pirate_open:', confirm: 'pirate_confirm', cancel: 'pirate_cancel',
  all: 'pirate_all', stop: 'pirate_stop', daily: 'pirate_daily',
} as const;

export interface PirateView {
  lang: SupportedLanguage;
  userId: string;
  author: AuthorData | null;
  status: PirateStatus;
  /** What is missing from today's shop; null when it could not be read. */
  offers: PirateOffer[] | null;
  /** Token waiting for confirmation. */
  confirming: string | null;
  /** Result of the last action, already translated. */
  notice: string;
  /** Waiting for Epic: no controls. */
  busy: boolean;
  /** Current or just finished run. */
  run: PirateRun | null;
  /** New items are taken every day. */
  daily: boolean;
}

export interface PirateMessage {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
  attachments: [];
}

type Lang = Pick<PirateView, 'lang'>;
export const pirateText = ({ lang }: Lang, key: string, vars?: Record<string, string | number>) =>
  translate(`pirateshop.${key}`, lang, vars);
const number = ({ lang }: Lang, value: number) => new Intl.NumberFormat(lang, { numberingSystem: 'latn' }).format(value);
const vbucks = () => getEmoji(null, 'vbucks');

// House style: `__Section__` and quoted lines below.
const section = (title: string, lines: string[]) => [`__${title}__`, ...lines.map((line) => `> ${line}`)].join('\n');
const row = (view: Lang, key: string, value: string) => `**${pirateText(view, key)}:** ${value}`;
const total = (items: { price: number }[]) => items.reduce((sum, item) => sum + item.price, 0);
const free = (view: Lang, price: number) => `~~${number(view, price)}~~ **0** ${vbucks()}`;

function itemList(view: Lang, items: PirateRunItem[]): string[] {
  const lines = items.slice(0, MAX_LISTED).map((item) => `${escapeMarkdown(item.name)} · ${free(view, item.price)}`);
  return items.length > MAX_LISTED ? [...lines, `+${number(view, items.length - MAX_LISTED)}`] : lines;
}

function accountLines(view: PirateView): string[] {
  const { status } = view;
  const lines: string[] = [];
  if (status.until) {
    const end = Math.floor(status.until / 1000);
    lines.push(row(view, 'openUntil', `<t:${end}:f> (<t:${end}:R>)`));
  } else {
    lines.push(row(view, 'tokens', status.tokens.length ? status.tokens.map((id) => `\`${tokenYear(id)}\``).join(' ') : '`0`'));
  }
  lines.push(row(view, 'balance', `${vbucks()} \`${number(view, status.vbucks)}\``));
  return lines;
}

function shopSection(view: PirateView, list: boolean): string {
  const { offers } = view;
  const title = pirateText(view, 'today');
  if (offers === null) return section(title, [pirateText(view, 'shopUnavailable')]);
  if (!offers.length) return section(title, [pirateText(view, 'nothingLeft')]);
  const kinds = PIRATE_KINDS.flatMap((kind) => {
    const count = offers.filter((offer) => offer.kind === kind).length;
    return count ? [`${pirateText(view, `kinds.${kind}`)} \`${number(view, count)}\``] : [];
  });
  const lines = [
    row(view, 'missing', `\`${number(view, offers.length)}\``),
    row(view, 'price', free(view, total(offers))),
    kinds.join(' · '),
  ];
  return section(title, list ? [...lines, '', ...itemList(view, offers)] : lines);
}

/** What a finished run got. Shared by the panel and the DM. */
export function runSummary(view: Lang, run: PirateRun): string {
  const parts: string[] = [];
  if (run.claimed.length) {
    parts.push(section(pirateText(view, 'claimed', { count: number(view, run.claimed.length) }), [
      row(view, 'price', free(view, total(run.claimed))), '', ...itemList(view, run.claimed),
    ]));
  }
  if (run.failed.length) {
    parts.push(section(pirateText(view, 'failed', { count: number(view, run.failed.length) }),
      run.failed.slice(0, 5).map((item) => escapeMarkdown(item.name)).concat(run.failed.length > 5 ? [`+${number(view, run.failed.length - 5)}`] : [])));
  }
  if (run.stopped) parts.push(`> ${pirateText(view, `stopped.${run.stopped}`)}`);
  if (!parts.length) parts.push(`> ${pirateText(view, 'nothingLeft')}`);
  return parts.join('\n\n');
}

function progressSection(view: PirateView, run: PirateRun): string {
  const filled = run.total ? Math.min(BAR, Math.floor((run.done / run.total) * BAR)) : 0;
  return section(pirateText(view, 'getting'), [
    `\`${'█'.repeat(filled)}${'░'.repeat(BAR - filled)}\` **${number(view, run.done)}/${number(view, run.total)}**`,
    row(view, 'price', free(view, total(run.claimed))),
    ...(run.last ? [row(view, 'last', escapeMarkdown(run.last))] : []),
  ]);
}

const note = (view: PirateView, key: string) => `-# ${pirateText(view, key)}`;

function description(view: PirateView): string {
  const { status, run, offers } = view;
  const account = accountLines(view).map((line) => `> ${line}`).join('\n');
  const parts: string[] = [account];
  const notes: string[] = [];
  if (view.notice) parts.push(view.notice.split('\n').map((line) => `> ${line}`).join('\n'));

  if (run && !run.finished) {
    parts.push(progressSection(view, run));
    notes.push(note(view, 'background'));
  } else if (view.confirming) {
    const end = Math.floor(Date.now() / 1000) + OPEN_DAYS * 86_400;
    parts.push(section(pirateText(view, 'confirmTitle'), [
      row(view, 'tokens', `\`${tokenYear(view.confirming)}\``),
      row(view, 'openUntil', `<t:${end}:f>`),
      '',
      `${getEmoji(null, 'importante')} ${pirateText(view, 'confirm')}`,
    ]));
    if (offers?.length) parts.push(shopSection(view, false));
  } else if (run) {
    parts.push(runSummary(view, run));
  } else {
    if (!status.until && !status.tokens.length) parts.push(section(pirateText(view, 'tokenTitle'), [pirateText(view, 'noToken')]));
    parts.push(shopSection(view, !!status.until));
    if (status.until && offers?.length) notes.push(note(view, 'risk'));
    if (!status.until && status.tokens.length) notes.push(note(view, 'ready'));
  }
  if (view.daily && status.until) notes.push(note(view, 'dailyOn'));
  notes.push(note(view, 'safe'));
  return [...parts, notes.join('\n')].join('\n\n').slice(0, 4096);
}

function button(id: string, label: string, style: ButtonStyle, emojiKey?: Parameters<typeof getEmojiButtonComponent>[0]): ButtonBuilder {
  const result = new ButtonBuilder().setCustomId(id).setLabel(label.slice(0, 80)).setStyle(style);
  const emoji = emojiKey && getEmojiButtonComponent(emojiKey);
  return emoji ? result.setEmoji(emoji) : result;
}

function controls(view: PirateView): PirateMessage['components'] {
  const { status, offers, run } = view;
  const buttons = (...items: ButtonBuilder[]) => [new ActionRowBuilder<ButtonBuilder>().addComponents(items)];
  if (view.busy) return [];
  if (run && !run.finished) return buttons(button(PIRATE_IDS.stop, pirateText(view, 'stop'), ButtonStyle.Danger));
  if (view.confirming) {
    return buttons(
      button(PIRATE_IDS.confirm, pirateText(view, 'confirmButton'), ButtonStyle.Success, 'warning'),
      button(PIRATE_IDS.cancel, pirateText(view, 'cancel'), ButtonStyle.Secondary),
    );
  }
  if (!status.until) {
    if (!status.tokens.length) return [];
    return buttons(...status.tokens.slice(0, 5).map((id) =>
      button(`${PIRATE_IDS.open}${id}`, pirateText(view, 'open', { year: tokenYear(id) }), ButtonStyle.Success)));
  }
  return buttons(
    button(PIRATE_IDS.all, pirateText(view, 'getAll', { count: number(view, offers?.length ?? 0) }), ButtonStyle.Success, 'vbucks')
      .setDisabled(!offers?.length),
    button(PIRATE_IDS.daily, pirateText(view, 'daily'), view.daily ? ButtonStyle.Success : ButtonStyle.Secondary, 'premium'),
  );
}

/** Applies a click that only changes the screen. False when it needs Epic or is not from the panel. */
export function applyPirateAction(view: PirateView, customId: string): boolean {
  if (customId.startsWith(PIRATE_IDS.open)) {
    const token = customId.slice(PIRATE_IDS.open.length);
    if (view.status.until || !view.status.tokens.includes(token)) return false;
    view.confirming = token;
  } else if (customId === PIRATE_IDS.cancel) view.confirming = null;
  else return false;
  view.notice = '';
  return true;
}

export async function buildPiratePanel(view: PirateView, closed = false): Promise<PirateMessage> {
  const embed = await createEmbed({ style: 'info', userId: view.userId, author: view.author, description: description(view) });
  embed.setTitle(pirateText(view, 'title'));
  return { embeds: [embed], components: closed ? [] : controls(view), attachments: [] };
}

/** DM sent when a run ends. */
export async function buildPirateDm(
  view: Pick<PirateView, 'lang' | 'userId' | 'author'>, run: PirateRun,
): Promise<{ embeds: EmbedBuilder[] }> {
  const wallet = run.vbucks === null ? '' : `> ${row(view, 'balance', `${vbucks()} \`${number(view, run.vbucks)}\``)}`;
  const embed = await createEmbed({
    style: 'info', userId: view.userId, author: view.author,
    description: [wallet, runSummary(view, run)].filter(Boolean).join('\n\n').slice(0, 4096),
  });
  embed.setTitle(pirateText(view, 'title'));
  return { embeds: [embed] };
}
