/**
 * Panel of /locker: an embed with the value of the locker and how many cosmetics of each type it has,
 * and the filters and buttons below it. After generating, the image goes under that information.
 */

import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, StringSelectMenuOptionBuilder,
  type AttachmentBuilder, type EmbedBuilder,
} from 'discord.js';
import { createEmbed, type EmbedStyle } from '#helpers/core/embedHelper.ts';
import { getEmoji, getEmojiByShortName } from '#helpers/core/emojis.ts';
import { cosmeticTypeEmoji, emojiComponent } from '#helpers/epic/br/cosmeticTypeEmoji.ts';
import type { AuthorData } from '#helpers/epic/account/avatarHandler.ts';
import { translate } from '#helpers/locales/index.ts';
import type { SupportedLanguage } from '#helpers/locales/languages.ts';
import { TYPE_ORDER } from '#managers/images/br/locker/lockerConstants.ts';
import { getCategoryLabel } from '#managers/images/br/locker/lockerLabels.ts';
import type { LockerFilters } from '#managers/images/br/locker/cosmeticFilters.ts';
import type { LockerCosmeticType } from '#managers/images/br/locker/types.ts';

export interface LockerOverview {
  counts: Partial<Record<LockerCosmeticType, number>>;
  total: number;
  exclusive: number;
  /** Estimated V-Bucks; null when the catalog is not available. */
  value: number | null;
}

export interface LockerPanelView {
  lang: SupportedLanguage;
  userId: string;
  displayName: string;
  author: AuthorData | null;
  /** Null when Epic did not answer: the panel works the same, without numbers. */
  overview: LockerOverview | null;
  filters: LockerFilters;
}

interface Choice {
  value: string;
  label: string;
  emoji?: string;
  description?: string;
}

const RARITIES: [value: string, emoji: string][] = [
  ['legendary', '🟧'], ['epic', '🟪'], ['rare', '🟦'], ['uncommon', '🟩'], ['common', '⬜'],
];
/** Epic's own names, the same in every language. */
const SERIES: [value: string, emoji: string, label: string][] = [
  ['marvel', '🔴', 'Marvel'], ['dc', '🔵', 'DC'], ['starwars', '⭐', 'Star Wars'], ['icon', '🎤', 'Icon Series'],
  ['gaminglegends', '🎮', 'Gaming Legends'], ['dark', '🟣', 'Dark Series'], ['shadow', '🌑', 'Shadow Series'],
  ['slurp', '🧪', 'Slurp Series'], ['frozen', '❄️', 'Frozen Series'], ['lava', '🌋', 'Lava Series'],
];
const CHAPTERS = 7;
const COUNTS_PER_LINE = 5;

const numbers = (lang: SupportedLanguage) => new Intl.NumberFormat(lang, { numberingSystem: 'latn' });

export function lockerText(
  lang: SupportedLanguage, key: string, vars?: Record<string, string | number>,
): string {
  return translate(`locker.panel.${key}`, lang, vars);
}

/** Choosing "all" clears the rest, and choosing anything else clears "all". */
export function mergeSelection(previous: string[], selected: string[]): string[] {
  if (!selected.includes('all') || selected.length === 1) return selected;
  return previous.includes('all') ? selected.filter((value) => value !== 'all') : ['all'];
}

function select(customId: string, choices: Choice[], selected: string[]): ActionRowBuilder<StringSelectMenuBuilder> {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(choices[0]!.label)
      .setMinValues(1)
      .setMaxValues(choices.length)
      .addOptions(choices.map((choice) => {
        const option = new StringSelectMenuOptionBuilder()
          .setLabel(choice.label).setValue(choice.value).setDefault(selected.includes(choice.value));
        if (choice.description) option.setDescription(choice.description);
        const emoji = choice.emoji && (emojiComponent(choice.emoji) ?? (choice.emoji.startsWith('<') ? null : choice.emoji));
        if (emoji) option.setEmoji(emoji);
        return option;
      })),
  );
}

function ownedTypes(overview: LockerOverview | null): LockerCosmeticType[] {
  return overview?.total ? TYPE_ORDER.filter((type) => overview.counts[type]) : [...TYPE_ORDER];
}

function controls({ lang, overview, filters }: LockerPanelView) {
  const format = numbers(lang);
  const text = (key: string, vars?: Record<string, string | number>) => lockerText(lang, key, vars);
  const amount = (count: number | undefined) => (overview && count ? { description: format.format(count) } : {});

  const generate = new ButtonBuilder()
    .setCustomId('locker_generate').setLabel(text('generate')).setStyle(ButtonStyle.Primary);
  const mostUsed = new ButtonBuilder()
    .setCustomId('locker_most_used').setLabel(translate('locker.mostUsed.button', lang)).setStyle(ButtonStyle.Secondary);
  const exclusive = new ButtonBuilder()
    .setCustomId('locker_exclusive')
    .setLabel(overview ? `${text('exclusive')} (${format.format(overview.exclusive)})` : text('exclusive'))
    .setStyle(filters.exclusive ? ButtonStyle.Success : ButtonStyle.Secondary)
    .setDisabled(overview?.exclusive === 0 && !filters.exclusive);
  for (const [button, name] of [[generate, 'ct_all'], [mostUsed, 'br_crown'], [exclusive, 'grieta']] as const) {
    const emoji = emojiComponent(getEmojiByShortName(name));
    if (emoji) button.setEmoji(emoji);
  }

  return [
    select('locker_type', [
      { value: 'all', label: text('allTypes'), emoji: getEmojiByShortName('ct_all'), ...amount(overview?.total) },
      ...ownedTypes(overview).map((type) => ({
        value: type, label: getCategoryLabel(type, lang), emoji: cosmeticTypeEmoji(type), ...amount(overview?.counts[type]),
      })),
    ], filters.types),
    select('locker_filter', [
      { value: 'all', label: text('allRarities'), emoji: '🌈' },
      ...RARITIES.map(([value, emoji]) => ({ value, label: text(value), emoji })),
      ...SERIES.map(([value, emoji, label]) => ({ value, label, emoji })),
    ], filters.rarities),
    select('locker_chapter', [
      { value: 'all', label: text('allChapters') },
      ...Array.from({ length: CHAPTERS }, (_, i) => ({ value: String(i + 1), label: text('chapter', { number: i + 1 }) })),
    ], filters.chapters),
    new ActionRowBuilder<ButtonBuilder>().addComponents(generate, mostUsed, exclusive),
  ];
}

/** Icon and number of each type, padded so the columns line up. */
function countGrid({ lang, overview }: LockerPanelView): string | null {
  if (!overview?.total) return null;
  const format = numbers(lang);
  const cells = ownedTypes(overview).map((type) => ({
    icon: cosmeticTypeEmoji(type) || getCategoryLabel(type, lang), count: format.format(overview.counts[type]!),
  }));
  const width = Math.max(...cells.map((cell) => cell.count.length));
  const lines: string[] = [];
  for (let i = 0; i < cells.length; i += COUNTS_PER_LINE) {
    lines.push(cells.slice(i, i + COUNTS_PER_LINE)
      .map((cell) => `${cell.icon} \`${cell.count.padStart(width)}\``).join('\u2003'));
  }
  return lines.join('\n');
}

function summary(view: LockerPanelView): string {
  const { lang, overview } = view;
  if (!overview) return '';
  const format = numbers(lang);
  const lines = [
    `> **${lockerText(lang, 'cosmetics')}:** ${format.format(overview.total)}`,
    `> **${lockerText(lang, 'exclusives')}:** ${format.format(overview.exclusive)}`,
  ];
  if (overview.value !== null) {
    lines.push(`> **${lockerText(lang, 'value')}:** ${getEmoji(null, 'vbucks')} ≈ ${format.format(overview.value)}`);
  }
  return [lines.join('\n'), countGrid(view)].filter(Boolean).join('\n\n');
}

export interface LockerPanelResult {
  style: EmbedStyle;
  /** Line added under the information. */
  content: string;
  /** Shown inside the embed: an `attachment://` name or a public URL. */
  imageUrl?: string;
  file?: AttachmentBuilder;
}

export interface LockerPanelMessage {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[];
  /** Drops the image of the previous result, which would otherwise stay outside the embed. */
  attachments: [];
  files: AttachmentBuilder[];
}

export async function buildLockerPanel(view: LockerPanelView, result?: LockerPanelResult): Promise<LockerPanelMessage> {
  const embed = await createEmbed({
    style: result?.style ?? 'info', userId: view.userId, author: view.author,
    description: [summary(view), result?.content].filter(Boolean).join('\n\n'),
    ...(result?.imageUrl ? { image: result.imageUrl } : {}),
    ...(view.overview?.value ? { footer: { text: lockerText(view.lang, 'valueNote') } } : {}),
  });
  // Set apart: createEmbed drops plain titles from success and error embeds.
  embed.setTitle(lockerText(view.lang, 'title'));
  return { embeds: [embed], components: controls(view), attachments: [], files: result?.file ? [result.file] : [] };
}
