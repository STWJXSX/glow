/** Panel of /tournaments: a summary with the latest results, a menu with all of them and the detail of each one. */

import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, escapeMarkdown, type EmbedBuilder,
} from 'discord.js';
import { createEmbed } from '#helpers/core/embedHelper.ts';
import { getEmojiButtonComponent, getEmojiByShortName } from '#helpers/core/emojis.ts';
import { translate } from '#helpers/locales/index.ts';
import type { SupportedLanguage } from '#helpers/locales/languages.ts';
import type { AuthorData } from '#helpers/epic/account/avatarHandler.ts';
import { resultDate, type TournamentHistoryView, type TournamentResult } from '#helpers/epic/br/tournaments/tournamentHistory.ts';
import { readableName, type TournamentPages } from '#helpers/epic/br/tournaments/tournamentNames.ts';

export const TOURNAMENTS_PER_PAGE = 25;
const LATEST = 5;
const MAX_MATCHES = 25;

export const TOURNAMENT_IDS = {
  select: 'tournaments_select', prev: 'tournaments_prev', next: 'tournaments_next', back: 'tournaments_back',
} as const;

export interface TournamentsView {
  lang: SupportedLanguage;
  userId: string;
  author: AuthorData | null;
  history: TournamentHistoryView;
  pages: TournamentPages;
  /** Page of the menu, from 0. */
  page: number;
  /** Index of the open result; null in the summary. */
  selected: number | null;
  /** Names of the teammates seen so far. */
  names: Map<string, string>;
}

export interface TournamentsMessage {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[];
  /** Drops the loading image. */
  attachments: [];
}

const icon = (name: string) => getEmojiByShortName(`br_${name}`);
const line = (...parts: string[]) => `> ${parts.filter(Boolean).join(' ')}`;
const text = (view: TournamentsView, key: string, vars?: Record<string, string | number>) =>
  translate(`tournaments.${key}`, view.lang, vars);
const number = (view: TournamentsView, value: number) =>
  new Intl.NumberFormat(view.lang, { numberingSystem: 'latn', maximumFractionDigits: 1 }).format(value);
const clip = (value: string, max = 100) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const day = (result: TournamentResult) => `<t:${Math.floor(resultDate(result) / 1000)}:D>`;
const sum = <T>(items: T[], value: (item: T) => number) => items.reduce((total, item) => total + value(item), 0);

/** Rounded up: nobody is told a better place than the real one. */
export const topPercent = (percentile: number) => Math.min(100, Math.max(0.1, Math.ceil(percentile * 1000) / 10));

function resultName(view: TournamentsView, result: TournamentResult): string {
  const name = view.pages.get(result.displayId)?.title ?? readableName(result.name);
  const round = result.windowId.match(/Round_?(\d+)/i)?.[1];
  // The round only matters when the same tournament appears more than once.
  const repeated = view.history.results.some((other) => other !== result && other.name === result.name);
  return round && repeated ? `${name} · ${text(view, 'round', { round })}` : name;
}

const top = (view: TournamentsView, result: TournamentResult) =>
  text(view, 'top', { top: number(view, topPercent(result.percentile)) });

function summary(view: TournamentsView): string {
  const { results, partial, region } = view.history;
  const notice = partial ? `\n\n-# ${text(view, 'partial')}` : '';
  if (!results.length) return `${text(view, 'empty', { region })}${notice}`;
  const matches = results.flatMap((result) => result.matches);
  const best = results.reduce((a, b) => (b.percentile < a.percentile ? b : a));
  const totals = ([
    ['crown', 'tournaments', results.length], ['matches', 'matches', matches.length],
    ['wins', 'wins', matches.filter((match) => match.won).length], ['kills', 'eliminations', sum(matches, (match) => match.eliminations)],
  ] as const).map(([emoji, key, value]) => line(icon(emoji), `**${text(view, key)}:** \`${number(view, value)}\``));
  totals.push(line(icon('top'), `**${text(view, 'best')}:** ${top(view, best)} · ${escapeMarkdown(resultName(view, best))}`));

  const latest = results.slice(0, LATEST).map((result) => [
    `**${escapeMarkdown(resultName(view, result))}** · ${day(result)}`,
    line(icon('top'), `\`#${number(view, result.rank)}\` · **${top(view, result)}** · ${text(view, 'pointsShort', { points: number(view, result.points) })}`),
    line(
      `${icon('matches')} \`${result.matches.length}\``, `· ${icon('kills')} \`${sum(result.matches, (match) => match.eliminations)}\``,
      `· ${icon('wins')} \`${result.matches.filter((match) => match.won).length}\``,
    ),
  ].join('\n'));
  return `${totals.join('\n')}\n\n__${text(view, 'latest')}__\n${latest.join('\n\n')}${notice}`;
}

function detail(view: TournamentsView, result: TournamentResult): string {
  const players = result.rank && result.percentile >= 0.01 ? Number((result.rank / result.percentile).toPrecision(2)) : null;
  const placements = result.matches.flatMap((match) => match.placement ?? []);
  const rank = `\`#${number(view, result.rank)}\``;
  const lines = [
    `__${escapeMarkdown(resultName(view, result))}__ · ${view.history.region} · ${day(result)}`,
    line(icon('top'), `**${text(view, 'rank')}:** ${players ? text(view, 'rankOf', { rank, players: number(view, players) }) : rank} · **${top(view, result)}**`),
    line(icon('crown'), `**${text(view, 'points')}:** \`${number(view, result.points)}\``),
    line(icon('kills'), `**${text(view, result.teammates.length ? 'teamEliminations' : 'eliminations')}:** \`${sum(result.matches, (match) => match.eliminations)}\``),
  ];
  if (placements.length) lines.push(line(icon('wins'), `**${text(view, 'bestPlacement')}:** \`#${Math.min(...placements)}\``));
  if (result.teammates.length) {
    lines.push(line(`**${text(view, 'teammates')}:**`, result.teammates.map((id) => escapeMarkdown(view.names.get(id) ?? id)).join(', ')));
  }
  const matches = result.matches.slice(0, MAX_MATCHES).map((match, index) => {
    const time = `${Math.floor(match.seconds / 60)}:${String(Math.floor(match.seconds % 60)).padStart(2, '0')}`;
    return line(
      `\`${String(index + 1).padStart(2)}\``, icon(match.won ? 'wins' : 'top'), `\`#${match.placement ?? '?'}\``,
      `· ${icon('kills')} \`${match.eliminations}\``, `· ${icon('time')} \`${time}\``,
    );
  });
  return `${lines.join('\n')}\n\n__${text(view, 'matches')}__\n${matches.join('\n')}`.slice(0, 4096);
}

function pageButton(customId: string, emojiKey: 'page_prev' | 'page_next', fallback: string, disabled: boolean): ButtonBuilder {
  const button = new ButtonBuilder().setCustomId(customId).setStyle(ButtonStyle.Secondary).setDisabled(disabled);
  const emoji = getEmojiButtonComponent(emojiKey);
  return emoji ? button.setEmoji(emoji) : button.setLabel(fallback);
}

function controls(view: TournamentsView, disabled: boolean): TournamentsMessage['components'] {
  const { results } = view.history;
  if (!results.length) return [];
  const pages = Math.ceil(results.length / TOURNAMENTS_PER_PAGE);
  const offset = view.page * TOURNAMENTS_PER_PAGE;
  const date = new Intl.DateTimeFormat(view.lang, { dateStyle: 'medium', timeZone: 'UTC', numberingSystem: 'latn' });
  const counter = pages > 1 ? ` (${view.page + 1}/${pages})` : '';
  const rows: TournamentsMessage['components'] = [
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder()
      .setCustomId(TOURNAMENT_IDS.select)
      .setPlaceholder(clip(`${text(view, 'select')}${counter}`, 150))
      .setDisabled(disabled)
      .addOptions(results.slice(offset, offset + TOURNAMENTS_PER_PAGE).map((result, index) => ({
        label: clip(resultName(view, result)),
        value: String(offset + index),
        description: clip(`${date.format(resultDate(result))} · #${number(view, result.rank)} · ${top(view, result)}`),
        default: offset + index === view.selected,
      })))),
  ];
  const buttons: ButtonBuilder[] = [];
  if (pages > 1) {
    buttons.push(
      pageButton(TOURNAMENT_IDS.prev, 'page_prev', '‹', disabled || view.page === 0),
      pageButton(TOURNAMENT_IDS.next, 'page_next', '›', disabled || view.page === pages - 1),
    );
  }
  if (view.selected !== null) {
    buttons.push(new ButtonBuilder().setCustomId(TOURNAMENT_IDS.back).setStyle(ButtonStyle.Secondary)
      .setLabel(clip(text(view, 'back'), 80)).setDisabled(disabled));
  }
  if (buttons.length) rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(buttons));
  return rows;
}

/** Applies a click. False when it does not belong to the panel. */
export function applyTournamentsAction(view: TournamentsView, customId: string, value?: string): boolean {
  const last = Math.max(0, Math.ceil(view.history.results.length / TOURNAMENTS_PER_PAGE) - 1);
  if (customId === TOURNAMENT_IDS.prev) view.page = Math.max(0, view.page - 1);
  else if (customId === TOURNAMENT_IDS.next) view.page = Math.min(last, view.page + 1);
  else if (customId === TOURNAMENT_IDS.back) view.selected = null;
  else if (customId === TOURNAMENT_IDS.select && view.history.results[Number(value)]) view.selected = Number(value);
  else return false;
  return true;
}

export async function buildTournamentsPanel(view: TournamentsView, disabled = false): Promise<TournamentsMessage> {
  const result = view.selected === null ? undefined : view.history.results[view.selected];
  const image = result && view.pages.get(result.displayId)?.image;
  const embed = await createEmbed({
    style: 'info', userId: view.userId, author: view.author,
    description: result ? detail(view, result) : summary(view),
    ...(image ? { thumbnail: image } : {}),
  });
  embed.setTitle(result ? null : `${text(view, 'title')} · ${view.history.region}`);
  return { embeds: [embed], components: controls(view, disabled), attachments: [] };
}
