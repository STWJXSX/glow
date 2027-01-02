/** Records a piece of news and posts it in every server that asked for that type. */

import { RESTJSONErrorCodes } from 'discord.js';
import type { ExtendedClient } from '#structures/types.ts';
import { log } from '#helpers/core/logger.ts';
import { resolveLanguage } from '#helpers/locales/index.ts';
import GlowNews, { GlowNewsItem } from '#models/GlowNews.ts';
import { buildNewsMessage, type NewsItem } from './newsEmbeds.ts';

const DUPLICATE_KEY = 11000;

/** @returns false when that key was already published. */
export async function publishNews(client: ExtendedClient, key: string, item: NewsItem): Promise<boolean> {
  try {
    await GlowNewsItem.create({ key, type: item.type, data: item.data, at: new Date() });
  } catch (err) {
    if ((err as { code?: unknown }).code === DUPLICATE_KEY) return false;
    throw err;
  }

  const targets = await GlowNews.find({ types: item.type }).lean();
  log.events.info({ key, servers: targets.length }, '[GlowNews] Novedad publicada');
  if (!targets.length) return true;
  // Fills the cache that turns `/command` into a link.
  await client.application?.commands.fetch().catch(() => null);

  for (const target of targets) {
    const guild = client.guilds.cache.get(target.guildId);
    if (!guild) continue;
    try {
      const channel = await guild.channels.fetch(target.channelId);
      if (!channel?.isTextBased()) continue;
      const everyone = target.roleId === guild.id;
      await channel.send({
        ...buildNewsMessage(item, resolveLanguage(guild.preferredLocale), client),
        content: target.roleId ? (everyone ? '@everyone' : `<@&${target.roleId}>`) : undefined,
        allowedMentions: everyone ? { parse: ['everyone'] } : { roles: target.roleId ? [target.roleId] : [] },
      });
    } catch (err) {
      if ((err as { code?: unknown }).code === RESTJSONErrorCodes.UnknownChannel) {
        await GlowNews.deleteOne({ guildId: target.guildId, channelId: target.channelId }).catch(() => {});
      }
      log.events.warn({ err, guildId: target.guildId }, '[GlowNews] No se pudo enviar el aviso');
    }
  }
  return true;
}
