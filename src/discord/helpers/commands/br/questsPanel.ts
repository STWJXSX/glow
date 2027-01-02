/** Panel of /brquests: a summary of every mode, the tabs of each mode and the quests of each tab. */

import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, escapeMarkdown, type EmbedBuilder,
} from 'discord.js';
import { createEmbed } from '#helpers/core/embedHelper.ts';
import { getEmojiButtonComponent, getEmojiByShortName } from '#helpers/core/emojis.ts';
import {
  getSlurpCosmeticById, getSlurpCosmeticImage, getSlurpLocalizedName, type SlurpCosmetic,
} from '#helpers/core/slurpdbApi.ts';
import { translate } from '#helpers/locales/index.ts';
import type { SupportedLanguage } from '#helpers/locales/languages.ts';
import type { AuthorData } from '#helpers/epic/account/avatarHandler.ts';
import type { Quest, QuestMode, QuestTab } from '#helpers/epic/br/quests/questLog.ts';

export const QUESTS_PER_PAGE = 8;
const BAR = 10;
const NEARLY = 5;
const SOON = 3;
const SOON_MS = 7 * 86_400_000;
/** Some quests have a far away date that means "no end". */
const FAR_MS = 120 * 86_400_000;
const MAX_OPTIONS = 25;

export const QUEST_IDS = {
  mode: 'brquests_mode', tab: 'brquests_tab', prev: 'brquests_prev', next: 'brquests_next', back: 'brquests_back',
} as const;

export interface QuestsView {
  lang: SupportedLanguage;
  userId: string;
  author: AuthorData | null;
  modes: QuestMode[];
  /** Open mode and tab; null in the summary and in the list of tabs. */
  mode: string | null;
  tab: string | null;
  /** Page of the quests of the tab, from 0. */
  page: number;
}

export interface QuestsMessage {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[];
}

const icon = (name: string) => getEmojiByShortName(`br_${name}`);
const line = (...parts: string[]) => `> ${parts.filter(Boolean).join(' ')}`;
const text = (view: QuestsView, key: string, vars?: Record<string, string | number>) => translate(`brquests.${key}`, view.lang, vars);
const number = (view: QuestsView, value: number) => new Intl.NumberFormat(view.lang, { numberingSystem: 'latn' }).format(value);
const clip = (value: string, max = 100) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const when = (ms: number) => `<t:${Math.floor(ms / 1000)}:R>`;
const xp = (view: QuestsView, value: number) => (value ? text(view, 'xp', { xp: number(view, value) }) : '');
const dots = (...parts: string[]) => parts.filter(Boolean).join(' · ');

const modeName = (view: QuestsView, mode: QuestMode) => mode.name || text(view, 'several');
const tabName = (view: QuestsView, tab: QuestTab) => tab.name || text(view, 'other');
const questsOf = (modes: QuestMode[]) => modes.flatMap((mode) => mode.tabs.flatMap((tab) => tab.quests));
const pendingXp = (quests: Quest[]) => quests.reduce((total, quest) => total + (quest.done ? 0 : quest.xp), 0);
const count = (view: QuestsView, quests: Quest[]) =>
  `${number(view, quests.filter((quest) => quest.done).length)}/${number(view, quests.length)}`;

function bar(value: number, goal: number): string {
  const filled = Math.min(BAR, Math.floor((value / goal) * BAR));
  return `\`${'█'.repeat(filled)}${'░'.repeat(BAR - filled)}\``;
}

/** First pending quest of the tab to go away. */
function tabEnd(tab: QuestTab, now = Date.now()): number | null {
  const ends = tab.quests.flatMap((quest) => (!quest.done && quest.end && quest.end - now < FAR_MS ? [quest.end] : []));
  return ends.length ? Math.min(...ends) : null;
}

function tabTime(view: QuestsView, tab: QuestTab): string {
  if (tab.renews) return text(view, 'renews', { when: when(tab.renews) });
  const end = tabEnd(tab);
  return end ? text(view, 'ends', { when: when(end) }) : '';
}

function totals(view: QuestsView, quests: Quest[]): string[] {
  const left = pendingXp(quests);
  return [
    line(icon('crown'), `**${text(view, 'completed')}:** \`${count(view, quests)}\``),
    ...(left ? [line(icon('level'), `**${text(view, 'xpLeft')}:** \`${number(view, left)}\``)] : []),
  ];
}

function summary(view: QuestsView): string {
  const quests = questsOf(view.modes);
  if (!quests.length) return `> ${text(view, 'empty')}`;
  const blocks = [totals(view, quests).join('\n')];

  const tracked = quests.filter((quest) => !quest.done && quest.tracked).slice(0, NEARLY);
  if (tracked.length) {
    blocks.push(`__${text(view, 'trackedSection')}__\n${tracked.map((quest) => questLines(view, quest).join('\n')).join('\n')}`);
  }

  const nearly = quests.filter((quest) => !quest.done && quest.value > 0 && !quest.tracked)
    .sort((a, b) => b.value / b.goal - a.value / a.goal).slice(0, NEARLY);
  if (nearly.length) blocks.push(`__${text(view, 'nearly')}__\n${nearly.map((quest) => questLines(view, quest).join('\n')).join('\n')}`);

  const soon = view.modes.flatMap((mode) => mode.tabs.flatMap((tab) => {
    const end = tab.renews ? null : tabEnd(tab);
    return end && end - Date.now() < SOON_MS ? [{ mode, tab, end }] : [];
  })).sort((a, b) => a.end - b.end).slice(0, SOON);
  if (soon.length) {
    blocks.push(`__${text(view, 'soon')}__\n${soon.map(({ mode, tab, end }) => line(
      icon('time'), dots(`**${escapeMarkdown(tabName(view, tab))}**`, escapeMarkdown(modeName(view, mode)), `\`${count(view, tab.quests)}\``, when(end)),
    )).join('\n')}`);
  }

  blocks.push(`__${text(view, 'modes')}__\n${view.modes.map((mode) => {
    const list = questsOf([mode]);
    return line(dots(`**${escapeMarkdown(modeName(view, mode))}**`, `\`${count(view, list)}\``, xp(view, pendingXp(list))));
  }).join('\n')}`);
  return blocks.join('\n\n');
}

function modeScreen(view: QuestsView, mode: QuestMode): string {
  const tabs = mode.tabs.map((tab) => {
    const done = tab.quests.filter((quest) => quest.done).length;
    return [
      line(`**${escapeMarkdown(tabName(view, tab))}**`),
      line(dots(`${bar(done, tab.quests.length)} \`${count(view, tab.quests)}\``, xp(view, pendingXp(tab.quests)), tabTime(view, tab))),
    ].join('\n');
  });
  return `__${escapeMarkdown(modeName(view, mode))}__\n${totals(view, questsOf([mode])).join('\n')}\n\n${tabs.join('\n\n')}`.slice(0, 4096);
}

function questLines(view: QuestsView, quest: Quest, rewards?: ReadonlyMap<string, SlurpCosmetic>): string[] {
  const name = escapeMarkdown(quest.text.replace(/\s+/g, ' ').trim());
  if (quest.done) return [line(`~~${name}~~`)];
  const names = quest.cosmetics.flatMap((id) => rewards?.get(id) ?? []).map((item) => escapeMarkdown(getSlurpLocalizedName(item, view.lang)));
  return [
    line(`**${name}**${quest.tracked ? ` \`${text(view, 'tracked')}\`` : ''}`),
    line(dots(`${bar(quest.value, quest.goal)} \`${number(view, quest.value)}/${number(view, quest.goal)}\``, xp(view, quest.xp))),
    ...(quest.missing.length && rewards ? [line(`-# ${text(view, 'missing')}: ${escapeMarkdown(clip(quest.missing.join(', '), 160))}`)] : []),
    ...(names.length ? [line(`-# ${text(view, 'reward')}: ${names.join(', ')}`)] : []),
  ];
}

function tabScreen(view: QuestsView, mode: QuestMode, tab: QuestTab, rewards: ReadonlyMap<string, SlurpCosmetic>): string {
  const time = tabTime(view, tab);
  const rows: string[] = [];
  // With a single quest in each section, its title only repeats the quest.
  const sections = tab.quests.flatMap((quest) => quest.section ?? []);
  const titled = sections.length > new Set(sections).size;
  let heading: string | null = null;
  for (const quest of pageQuests(view, tab)) {
    const section = quest.done ? text(view, 'completed') : titled ? quest.section : null;
    if (section && section !== heading) rows.push(`__${escapeMarkdown(section)}__\n${questLines(view, quest, rewards).join('\n')}`);
    // The finished ones take a single line each.
    else if (quest.done) rows[rows.length - 1] += `\n${questLines(view, quest).join('\n')}`;
    else rows.push(questLines(view, quest, rewards).join('\n'));
    heading = section;
  }
  return [
    `__${escapeMarkdown(modeName(view, mode))} · ${escapeMarkdown(tabName(view, tab))}__`,
    ...totals(view, tab.quests), ...(time ? [line(icon('time'), time)] : []), '', rows.join('\n\n'),
  ].join('\n').slice(0, 4096);
}

function open(view: QuestsView): { mode?: QuestMode | undefined; tab?: QuestTab | undefined } {
  const mode = view.modes.find((entry) => entry.id === view.mode);
  return { mode, tab: mode?.tabs.find((entry) => entry.id === view.tab) };
}

const pageCount = (tab: QuestTab) => Math.max(1, Math.ceil(tab.quests.length / QUESTS_PER_PAGE));
const pageQuests = (view: QuestsView, tab: QuestTab) => tab.quests.slice(view.page * QUESTS_PER_PAGE, (view.page + 1) * QUESTS_PER_PAGE);

function pageButton(customId: string, emojiKey: 'page_prev' | 'page_next', fallback: string, disabled: boolean): ButtonBuilder {
  const button = new ButtonBuilder().setCustomId(customId).setStyle(ButtonStyle.Secondary).setDisabled(disabled);
  const emoji = getEmojiButtonComponent(emojiKey);
  return emoji ? button.setEmoji(emoji) : button.setLabel(fallback);
}

function controls(view: QuestsView, disabled: boolean): QuestsMessage['components'] {
  if (!view.modes.length) return [];
  const { mode, tab } = open(view);
  const menu = (customId: string, placeholder: string, options: Array<{ id: string; name: string; quests: Quest[] }>, selected: string | null) =>
    new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder()
      .setCustomId(customId).setPlaceholder(clip(text(view, placeholder), 150)).setDisabled(disabled)
      .addOptions(options.slice(0, MAX_OPTIONS).map(({ id, name, quests }) => ({
        label: clip(name), value: id, description: clip(dots(count(view, quests), xp(view, pendingXp(quests)))), default: id === selected,
      }))));
  const rows: QuestsMessage['components'] = [
    menu(QUEST_IDS.mode, 'selectMode', view.modes.map((entry) => ({ id: entry.id, name: modeName(view, entry), quests: questsOf([entry]) })), view.mode),
  ];
  if (!mode) return rows;
  rows.push(menu(QUEST_IDS.tab, 'selectTab', mode.tabs.map((entry) => ({ id: entry.id, name: tabName(view, entry), quests: entry.quests })), view.tab));
  const buttons: ButtonBuilder[] = [];
  const pages = tab ? pageCount(tab) : 1;
  if (pages > 1) {
    buttons.push(
      pageButton(QUEST_IDS.prev, 'page_prev', '‹', disabled || view.page === 0),
      new ButtonBuilder().setCustomId('brquests_page').setStyle(ButtonStyle.Secondary).setLabel(`${view.page + 1}/${pages}`).setDisabled(true),
      pageButton(QUEST_IDS.next, 'page_next', '›', disabled || view.page === pages - 1),
    );
  }
  buttons.push(new ButtonBuilder().setCustomId(QUEST_IDS.back).setStyle(ButtonStyle.Secondary).setLabel(clip(text(view, 'back'), 80)).setDisabled(disabled));
  rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(buttons));
  return rows;
}

/** Applies a click. False when it does not belong to the panel. */
export function applyQuestsAction(view: QuestsView, customId: string, value?: string): boolean {
  const { mode, tab } = open(view);
  if (customId === QUEST_IDS.mode && view.modes.some((entry) => entry.id === value)) Object.assign(view, { mode: value, tab: null, page: 0 });
  else if (customId === QUEST_IDS.tab && mode?.tabs.some((entry) => entry.id === value)) Object.assign(view, { tab: value, page: 0 });
  else if (customId === QUEST_IDS.back) Object.assign(view, tab ? { tab: null, page: 0 } : { mode: null, page: 0 });
  else if (customId === QUEST_IDS.prev && tab) view.page = Math.max(0, view.page - 1);
  else if (customId === QUEST_IDS.next && tab) view.page = Math.min(pageCount(tab) - 1, view.page + 1);
  else return false;
  return true;
}

/** Cosmetics given by the pending quests of the page. The panel also works without them. */
async function pageRewards(view: QuestsView, tab: QuestTab): Promise<Map<string, SlurpCosmetic>> {
  const ids = [...new Set(pageQuests(view, tab).filter((quest) => !quest.done).flatMap((quest) => quest.cosmetics))];
  const items = await Promise.all(ids.map(async (id) => [id, await getSlurpCosmeticById(id).catch(() => null)] as const));
  return new Map(items.flatMap(([id, item]) => (item ? [[id, item] as const] : [])));
}

export async function buildQuestsPanel(view: QuestsView, disabled = false): Promise<QuestsMessage> {
  const { mode, tab } = open(view);
  const rewards = tab ? await pageRewards(view, tab) : new Map<string, SlurpCosmetic>();
  const image = getSlurpCosmeticImage([...rewards.values()][0]);
  const embed = await createEmbed({
    style: 'info', userId: view.userId, author: view.author,
    description: mode && tab ? tabScreen(view, mode, tab, rewards) : mode ? modeScreen(view, mode) : summary(view),
    ...(image ? { thumbnail: image } : {}),
  });
  embed.setTitle(mode ? null : text(view, 'title'));
  return { embeds: [embed], components: controls(view, disabled) };
}
