/**
 * The owner reacts with 📣 to one of their messages in the announcements channel and it is sent,
 * translated, to the servers that get official announcements (/glow news).
 * It is never automatic: that channel also has comments and promotions that are not Glow news.
 */

import { Events, type MessageReaction, type PartialMessageReaction, type PartialUser, type User } from 'discord.js';
import type { BotEvent, ExtendedClient } from '#structures/types.ts';
import { log } from '#helpers/core/logger.ts';
import { publishNews } from '#helpers/discord/bot/news/publishNews.ts';
import { protectInlineCode, restoreInlineCode, translateWithGoogle } from '#helpers/discord/guild/googleTranslatePublic.ts';
import { SUPPORTED_LANGUAGES, type SupportedLanguage } from '#helpers/locales/languages.ts';
import { GOOGLE_LANG_CODES } from './announcementTranslations.ts';

export const CHANNEL_ID = '1444045099721031752';
export const OWNER_ID = '807586817581908008';
export const EMOJI = '📣';
/** The text travels in the URL, which Google rejects when it is long. */
const MAX_CHUNK = 1200;

const sending = new Set<string>();

/** Without pings, nor the lines that only had one. */
export function withoutPings(text: string): string {
  return text
    .replace(/^[>\-#*_ \t]*@\u200b?(?:everyone|here)[*_ \t]*$/gm, '')
    .replace(/@\u200b?(?:everyone|here)\b/g, '')
    .trim();
}

function splitLines(text: string): string[] {
  const chunks: string[] = [];
  for (const line of text.split('\n')) {
    const last = chunks.at(-1);
    if (last !== undefined && last.length + line.length < MAX_CHUNK) chunks[chunks.length - 1] = `${last}\n${line}`;
    else chunks.push(line);
  }
  return chunks;
}

export async function translateNews(body: string): Promise<Partial<Record<SupportedLanguage, string>>> {
  const { safe, slots } = protectInlineCode(body);
  const chunks = splitLines(safe);
  const byCode = new Map<string, string>();
  const result: Partial<Record<SupportedLanguage, string>> = {};
  for (const lang of SUPPORTED_LANGUAGES) {
    const code = GOOGLE_LANG_CODES[lang];
    if (!byCode.has(code)) {
      const parts = await Promise.all(chunks.map((chunk) => translateWithGoogle(chunk, code).catch(() => chunk)));
      byCode.set(code, restoreInlineCode(parts.join('\n'), slots));
    }
    result[lang] = byCode.get(code)!;
  }
  return result;
}

const event: BotEvent<'messageReactionAdd'> = {
  name: Events.MessageReactionAdd,

  async execute(client: ExtendedClient, reaction: MessageReaction | PartialMessageReaction, user: User | PartialUser) {
    if (user.id !== OWNER_ID || reaction.emoji.name !== EMOJI || reaction.message.channelId !== CHANNEL_ID) return;
    const { id } = reaction.message;
    if (sending.has(id)) return;
    sending.add(id);
    try {
      const message = await reaction.message.fetch();
      // cleanContent turns mentions into names: their ids mean nothing in other servers.
      const body = withoutPings(message.cleanContent);
      if (message.author.id !== OWNER_ID || !body) return;
      const published = await publishNews(client, `announcements:${id}`, {
        type: 'announcements',
        data: {
          text: await translateNews(body),
          image: message.attachments.find((file) => file.contentType?.startsWith('image/'))?.url ?? null,
          url: message.url,
        },
      });
      if (published) await message.react('✅').catch(() => null);
    } catch (err) {
      log.events.error({ err, messageId: id }, '[GlowNews] Error publicando el anuncio');
    } finally {
      sending.delete(id);
    }
  },
};

export default event;
