/** Messages of the automatic Glow news, one look for every type. */

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, type Client } from 'discord.js';
import { formatCommandMention, linkifyCommandMentions } from '#helpers/core/commandMentions.ts';
import { PREMIUM_GOLD } from '#helpers/core/embedHelper.ts';
import { getEmoji } from '#helpers/core/emojis.ts';
import { GLOWHAVEN_BASE_URL } from '#helpers/core/glowhavenLinks.ts';
import { PLATFORMS, PLATFORM_LABEL, type Platform } from '#helpers/launcher/launcherDownloadStats.ts';
import { resolveSlashLocalization, translate, type SupportedLanguage } from '#helpers/locales/index.ts';
import { NEWS_TYPES, type NewsType } from '#models/GlowNews.ts';

const SUPPORT_INVITE = 'https://discord.gg/tR7XTnRnrD';
const MAX_COMMANDS = 15;
const MAX_NOTES = 2000;
const MAX_RECAP = 5;

export interface CommandEntry {
  /** `glow`, `glow news` or `feeds server activate`. */
  path: string;
  description: string;
  localizations?: Record<string, string> | null;
  /** Discord only links paths that can be executed, not a command that has subcommands. */
  runnable: boolean;
}

export interface NewsData {
  commands: { entries: CommandEntry[] };
  announcements: { text: Partial<Record<SupportedLanguage, string>>; image: string | null; url: string };
  launcher: { version: string; url: string; notes: string; image: string | null; downloads: Partial<Record<Platform, string>> };
  giveaways: { prize: string; description: string | null; image: string | null; endsAt: Date; url: string };
  premium: { code: string; percentOff: number; appliesTo: 'all' | 'monthly' | 'annual' | 'lifetime'; expiresAt: Date | null; maxUses: number | null };
  weekly: { items: NewsItem[] };
}

export type NewsItem = { [T in NewsType]: { type: T; data: NewsData[T] } }[NewsType];

export interface NewsMessage {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
}

export const NEWS_EMOJI = {
  commands: 'slash', announcements: 'importante', launcher: 'rayo', giveaways: 'gift', premium: 'prem', weekly: 'stats',
} as const satisfies Record<NewsType, Parameters<typeof getEmoji>[1]>;

const text = (lang: SupportedLanguage, key: string, vars?: Record<string, string | number>) => translate(`bot.news.${key}`, lang, vars);
const quote = (lines: string[]) => lines.map((line) => `> ${line}`).join('\n');
const when = (date: Date) => { const s = Math.floor(new Date(date).getTime() / 1000); return `<t:${s}:f> (<t:${s}:R>)`; };

/** Cuts at a line break, so no list item or link is left half written. */
function cut(value: string, max: number): string {
  if (value.length <= max) return value;
  const end = value.lastIndexOf('\n', max);
  return `${value.slice(0, end > max / 2 ? end : max).trimEnd()}\n…`;
}

/** GitHub release notes as Discord markdown, with the first image apart. */
export function cleanReleaseNotes(body: string): { notes: string; image: string | null } {
  const image = body.match(/<img\b[^>]*\bsrc="(https:[^"]+)"/i)?.[1] ?? body.match(/!\[[^\]]*\]\((https:[^)\s]+)/)?.[1] ?? null;
  const notes = body
    .replace(/\r/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/<\/?[a-z][a-z0-9]*(?:\s[^>]*)?\/?>/gi, '')
    .replace(/^#[ \t]+(.+)$/gm, '**$1**')
    .replace(/^#{2,6}[ \t]+/gm, '### ')
    .replace(/^([ \t]*)\*[ \t]+/gm, '$1- ')
    .replace(/\n{2,}(?=- )/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { notes, image };
}

function announcementText(data: NewsData['announcements'], lang: SupportedLanguage): string {
  return data.text[lang] ?? data.text.en ?? Object.values(data.text)[0] ?? '';
}

function commandLabel(entry: CommandEntry, client: Client): string {
  return entry.runnable ? formatCommandMention(client, entry.path) : `\`/${entry.path}\``;
}

/** One line of the weekly recap. */
function recapLines(item: NewsItem, lang: SupportedLanguage, client: Client): string[] {
  const link = (label: string, url: string) => `[${label.replace(/[[\]]/g, '')}](${url})`;
  switch (item.type) {
    case 'commands': return item.data.entries.map((entry) => commandLabel(entry, client));
    case 'announcements': {
      const line = announcementText(item.data, lang).split('\n').map((l) => l.replace(/[#*_`~>|]/g, '').trim()).find(Boolean) ?? '';
      return [link(line.length > 90 ? `${line.slice(0, 89).trimEnd()}…` : line || '…', item.data.url)];
    }
    case 'launcher': return [link(`v${item.data.version}`, item.data.url)];
    case 'giveaways': return [`${link(item.data.prize.split('\n')[0].slice(0, 90), item.data.url)} · <t:${Math.floor(new Date(item.data.endsAt).getTime() / 1000)}:R>`];
    case 'premium': return item.data.expiresAt && new Date(item.data.expiresAt) <= new Date()
      ? [] : [`**-${item.data.percentOff}%** · \`${item.data.code}\``];
    case 'weekly': return [];
  }
}

function recap(items: NewsItem[], lang: SupportedLanguage, client: Client): string {
  return NEWS_TYPES.flatMap((type) => {
    const lines = items.filter((item) => item.type === type).flatMap((item) => recapLines(item, lang, client));
    if (!lines.length) return [];
    const max = type === 'commands' ? MAX_COMMANDS : MAX_RECAP;
    const shown = lines.slice(0, max);
    if (lines.length > max) shown.push(text(lang, 'more', { count: lines.length - max }));
    return [`${getEmoji(client, NEWS_EMOJI[type])} __${text(lang, `types.${type}`)}__\n${quote(shown)}`];
  }).join('\n\n');
}

export function buildNewsMessage(item: NewsItem, lang: SupportedLanguage, client: Client): NewsMessage {
  let title = text(lang, `types.${item.type}`);
  let description = '';
  let image: string | null = null;
  const links: [label: string, url: string][] = [];

  switch (item.type) {
    case 'commands': {
      const { entries } = item.data;
      const blocks = entries.slice(0, MAX_COMMANDS).map((entry) =>
        `**${commandLabel(entry, client)}**\n> ${resolveSlashLocalization(entry.description, entry.localizations, lang)}`);
      if (entries.length > MAX_COMMANDS) blocks.push(text(lang, 'more', { count: entries.length - MAX_COMMANDS }));
      description = blocks.join('\n\n');
      break;
    }
    case 'announcements':
      description = cut(linkifyCommandMentions(announcementText(item.data, lang), client), 4000);
      image = item.data.image;
      links.push([text(lang, 'join'), SUPPORT_INVITE]);
      break;
    case 'launcher':
      title = `GLOW Launcher v${item.data.version}`;
      description = cut(item.data.notes, MAX_NOTES);
      image = item.data.image;
      for (const platform of PLATFORMS) {
        const url = item.data.downloads[platform];
        if (url) links.push([PLATFORM_LABEL[platform], url]);
      }
      links.push([text(lang, 'notes'), item.data.url]);
      break;
    case 'giveaways':
      description = [`**${item.data.prize}**`, item.data.description, quote([`**${text(lang, 'ends')}:** ${when(item.data.endsAt)}`])]
        .filter(Boolean).join('\n\n').slice(0, 4096);
      image = item.data.image;
      links.push([text(lang, 'enter'), item.data.url], [text(lang, 'join'), SUPPORT_INVITE]);
      break;
    case 'premium': {
      const { code, percentOff, appliesTo, expiresAt, maxUses } = item.data;
      title = `-${percentOff}% · Glow Premium`;
      const lines = [`**${text(lang, 'code')}:** \`${code}\``, `**${text(lang, 'plans')}:** ${text(lang, `plan.${appliesTo}`)}`];
      if (maxUses) lines.push(`**${text(lang, 'uses')}:** ${maxUses}`);
      if (expiresAt) lines.push(`**${text(lang, 'ends')}:** ${when(expiresAt)}`);
      description = quote(lines);
      links.push([text(lang, 'get'), `${GLOWHAVEN_BASE_URL}/premium`]);
      break;
    }
    case 'weekly':
      description = cut(recap(item.data.items, lang, client), 4000);
      break;
  }

  const embed = new EmbedBuilder()
    .setColor(PREMIUM_GOLD)
    .setAuthor({ name: 'Glow News', iconURL: client.user?.displayAvatarURL() })
    .setTitle(`${getEmoji(client, NEWS_EMOJI[item.type])} ${title}`.trim().slice(0, 256))
    .setDescription(description || '…')
    .setTimestamp();
  if (image) embed.setImage(image);

  return {
    embeds: [embed],
    components: links.length ? [new ActionRowBuilder<ButtonBuilder>().addComponents(links.map(([label, url]) =>
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label.slice(0, 80)).setURL(url)))] : [],
  };
}
