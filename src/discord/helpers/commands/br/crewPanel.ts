/** Panel of /crew: state of the subscription, what it includes, the DM switch and turning off the renewal. */

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown, type EmbedBuilder } from 'discord.js';
import { createEmbed } from '#helpers/core/embedHelper.ts';
import { getEmoji, getEmojiButtonComponent } from '#helpers/core/emojis.ts';
import { translate } from '#helpers/locales/index.ts';
import type { SupportedLanguage } from '#helpers/locales/languages.ts';
import type { AuthorData } from '#helpers/epic/account/avatarHandler.ts';
import { EPIC_STORE, type CrewCancelResult, type CrewStatus } from '#helpers/epic/br/crew/crewStatus.ts';
import type { CrewPage } from '#helpers/epic/br/crew/crewPage.ts';
import { WARN_DAYS, type CrewNoticeKind } from '#helpers/epic/br/crew/crewNotices.ts';

export const CREW_IDS = { notices: 'crew_notices', cancel: 'crew_cancel', confirm: 'crew_confirm', back: 'crew_back' } as const;
const EPIC_SUBSCRIPTIONS = 'https://www.epicgames.com/account/subscriptions';

type EmojiKey = Parameters<typeof getEmoji>[1];
const STORES: Record<string, [name: string, emoji: EmojiKey | null]> = {
  [EPIC_STORE]: ['Epic Games', 'epicgames'],
  PlayStation4Store: ['PlayStation Store', 'psn'], PlayStation5Store: ['PlayStation Store', 'psn'],
  MicrosoftStore: ['Microsoft Store', 'xbox'], NintendoEShop: ['Nintendo eShop', 'nintendo'],
  IOSAppStore: ['App Store', 'ios'], SamsungGalaxyAppStore: ['Galaxy Store', 'android'], OneStore: ['ONE Store', 'android'],
};

export interface CrewView {
  lang: SupportedLanguage;
  userId: string;
  author: AuthorData | null;
  /** null when the account never had it. */
  crew: CrewStatus | null;
  /** null when Epic's page could not be read. */
  page: CrewPage | null;
  notices: boolean;
  /** Asking before turning off the renewal. */
  confirming?: boolean;
  busy?: boolean;
  /** How the last attempt to turn it off went. */
  result?: CrewCancelResult | null;
}

export interface CrewMessage {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
}

const crewText = ({ lang }: Pick<CrewView, 'lang'>, key: string, vars?: Record<string, string | number>) =>
  translate(`crew.${key}`, lang, vars);
const section = (title: string, lines: string[]) => [`__${title}__`, ...lines.map((line) => `> ${line}`)].join('\n');
const date = (ms: number) => { const s = Math.floor(ms / 1000); return `<t:${s}:f> (<t:${s}:R>)`; };

/** Only a renewal that is on, bought from Epic, can be turned off from here. */
export const canCancelRenewal = ({ crew }: Pick<CrewView, 'crew'>) =>
  !!crew?.active && crew.autoRenew === true && crew.store === EPIC_STORE && !!crew.id;

function statusLines(view: CrewView): string[] {
  const { crew } = view;
  const row = (key: string, value: string) => `**${crewText(view, key)}:** ${value}`;
  const lines = [row('status', crew?.active
    ? `${getEmoji(null, 'active')} ${crewText(view, 'active')}` : `${getEmoji(null, 'inactive')} ${crewText(view, 'inactive')}`)];
  if (!crew) return lines;
  if (!crew.active) return [...lines, row('ended', date(crew.end))];
  if (crew.autoRenew !== null) lines.push(row('renewal', crewText(view, crew.autoRenew ? 'on' : 'off')));
  lines.push(row(crew.autoRenew ? 'renews' : 'ends', date(crew.end)));
  // Rewards after the end only arrive if it renews.
  if (crew.nextRewards && crew.nextRewards > Date.now() && (crew.autoRenew || crew.nextRewards < crew.end)) {
    lines.push(row('nextRewards', date(crew.nextRewards)));
  }
  const [name, emoji] = STORES[crew.store] ?? [escapeMarkdown(crew.store), null];
  if (name) lines.push(row('store', `${emoji ? `${getEmoji(null, emoji)} ` : ''}${name}`));
  return lines;
}

function description(view: CrewView, notice?: CrewNoticeKind): string {
  const { crew, page } = view;
  const parts: string[] = [];
  if (notice) parts.push(`> ${notice === 'rewards' ? '' : `${getEmoji(null, 'importante')} `}${crewText(view, `notice.${notice}`)}`);
  if (view.result && !notice) parts.push(`> ${crewText(view, `result.${view.result}`)}`);
  parts.push(statusLines(view).map((line) => `> ${line}`).join('\n'));
  if (crew?.active && crew.retrying) parts.push(`> ${getEmoji(null, 'importante')} ${crewText(view, 'retrying')}`);
  if (view.confirming) {
    parts.push(section(crewText(view, 'confirmTitle'), [`${getEmoji(null, 'importante')} ${crewText(view, 'confirm')}`]));
    return parts.join('\n\n').slice(0, 4096);
  }
  if (page?.includes.length && !notice) parts.push(section(crewText(view, 'includes'), page.includes.map((line) => escapeMarkdown(line))));
  if (crew?.active && crew.autoRenew !== null && crew.store !== EPIC_STORE && notice !== 'rewards') {
    // Bought in another store: Epic cannot change it, and explains how to do it there.
    const steps = page?.steps[crew.autoRenew ? 'cancellation' : 'rejoin'][crew.store];
    if (steps?.length) parts.push(section(crewText(view, crew.autoRenew ? 'howToCancel' : 'howToRejoin'), steps.map((step) => escapeMarkdown(step))));
  }
  const notes: string[] = [];
  if (crew?.active && crew.refreshed) notes.push(`-# ${crewText(view, 'asOf', { when: `<t:${Math.floor(crew.refreshed / 1000)}:R>` })}`);
  if (view.notices && !notice) notes.push(`-# ${crewText(view, 'noticesOn', { days: WARN_DAYS })}`);
  if (notes.length) parts.push(notes.join('\n'));
  return parts.join('\n\n').slice(0, 4096);
}

async function embedOf(view: CrewView, notice?: CrewNoticeKind): Promise<EmbedBuilder> {
  const embed = await createEmbed({
    style: 'info', userId: view.userId, author: view.author, description: description(view, notice),
    ...(view.page?.image ? { image: view.page.image } : {}),
  });
  return embed.setTitle(crewText(view, 'title'));
}

function button(id: string, label: string, style: ButtonStyle, emojiKey?: Parameters<typeof getEmojiButtonComponent>[0]): ButtonBuilder {
  const result = new ButtonBuilder().setCustomId(id).setLabel(label.slice(0, 80)).setStyle(style);
  const emoji = emojiKey && getEmojiButtonComponent(emojiKey);
  return emoji ? result.setEmoji(emoji) : result;
}

function controls(view: CrewView): ButtonBuilder[] {
  if (!view.crew?.active || view.busy) return [];
  if (view.confirming) {
    return [
      button(CREW_IDS.confirm, crewText(view, 'confirmButton'), ButtonStyle.Danger, 'warning'),
      button(CREW_IDS.back, crewText(view, 'back'), ButtonStyle.Secondary),
    ];
  }
  const buttons = [button(CREW_IDS.notices, crewText(view, 'notices'), view.notices ? ButtonStyle.Success : ButtonStyle.Secondary, 'premium')];
  if (canCancelRenewal(view)) buttons.push(button(CREW_IDS.cancel, crewText(view, 'cancelRenewal'), ButtonStyle.Danger));
  if (view.crew.store === EPIC_STORE) {
    buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(EPIC_SUBSCRIPTIONS).setLabel(crewText(view, 'manage').slice(0, 80)));
  }
  return buttons;
}

export async function buildCrewPanel(view: CrewView, closed = false): Promise<CrewMessage> {
  const buttons = closed ? [] : controls(view);
  return {
    embeds: [await embedOf(view)],
    components: buttons.length ? [new ActionRowBuilder<ButtonBuilder>().addComponents(buttons)] : [],
  };
}

export async function buildCrewDm(view: CrewView, notice: CrewNoticeKind): Promise<{ embeds: EmbedBuilder[] }> {
  return { embeds: [await embedOf(view, notice)] };
}
