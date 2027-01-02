/** News that has to be looked up: launcher releases, giveaways, Premium offers and the weekly recap. */

import mongoose from 'mongoose';
import type { ExtendedClient } from '#structures/types.ts';
import { getSupportServerId } from '#helpers/discord/dev/devAuth.ts';
import { fetchLatestLauncherRelease } from '#helpers/launcher/launcherDownloadStats.ts';
import Giveaway from '#models/Giveaway.ts';
import { GlowNewsItem } from '#models/GlowNews.ts';
import { cleanReleaseNotes, type NewsData, type NewsItem } from './newsEmbeds.ts';
import { publishNews } from './publishNews.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Older things are not news: nothing gets posted for them after a long downtime or on the first run. */
const FRESH_MS = 2 * DAY_MS;
const WEEKLY_DAY = 1; // Monday
const WEEKLY_HOUR = 15; // UTC

export async function checkLauncher(client: ExtendedClient, now = Date.now()): Promise<void> {
  const release = await fetchLatestLauncherRelease();
  if (!release || now - release.publishedAt.getTime() > FRESH_MS) return;
  // Files are uploaded after the release appears; the next check will find them.
  if (!Object.keys(release.downloads).length) return;
  const { version, url, downloads } = release;
  await publishNews(client, `launcher:${version}`, {
    type: 'launcher', data: { version, url, downloads, ...cleanReleaseNotes(release.body) },
  });
}

export async function checkGiveaways(client: ExtendedClient, now = Date.now()): Promise<void> {
  const guildId = getSupportServerId();
  if (!guildId) return;
  const giveaways = await Giveaway.find({
    guildId, ended: false, endsAt: { $gt: new Date(now) }, createdAt: { $gt: new Date(now - FRESH_MS) },
  }).select('-participants').lean();
  for (const { channelId, messageId, prize, description, imageUrl, endsAt } of giveaways) {
    await publishNews(client, `giveaways:${messageId}`, {
      type: 'giveaways',
      data: { prize, description, image: imageUrl, endsAt, url: `https://discord.com/channels/${guildId}/${channelId}/${messageId}` },
    });
  }
}

/** Codes are created in the web admin panel, which marks with `announce` the ones meant for everybody. */
export async function checkPremium(client: ExtendedClient, now = Date.now()): Promise<void> {
  const codes = await mongoose.connection.collection<NewsData['premium']>('premiumdiscountcodes').find({
    announce: true, active: true, createdAt: { $gt: new Date(now - FRESH_MS) },
    $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date(now) } }],
  }).toArray();
  for (const { code, percentOff, appliesTo, expiresAt, maxUses } of codes) {
    await publishNews(client, `premium:${code}`, { type: 'premium', data: { code, percentOff, appliesTo, expiresAt, maxUses } });
  }
}

export async function checkWeekly(client: ExtendedClient, now = Date.now()): Promise<void> {
  const date = new Date(now);
  if (date.getUTCDay() !== WEEKLY_DAY || date.getUTCHours() < WEEKLY_HOUR) return;
  const key = `weekly:${date.toISOString().slice(0, 10)}`;
  if (await GlowNewsItem.exists({ key })) return;
  const items = await GlowNewsItem.find({ type: { $ne: 'weekly' }, at: { $gt: new Date(now - 7 * DAY_MS) } }).sort({ at: 1 }).lean();
  if (!items.length) return;
  await publishNews(client, key, {
    type: 'weekly', data: { items: items.map(({ type, data }) => ({ type, data }) as NewsItem) },
  });
}
