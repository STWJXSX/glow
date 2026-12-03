/**
 * LAUNCHER DOWNLOADS
 *
 * One live Components V2 message in the launcher stats channel: GitHub download totals,
 * a per-version line chart, a cumulative chart and direct-download buttons per platform.
 * Refreshed on startup and once a day; recognizes its own message by MARKER so restarts edit it.
 */

import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  Events,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  type Message,
} from 'discord.js';
import type { BotEvent, ExtendedClient } from '#structures/types.ts';
import { log } from '#helpers/core/logger.ts';
import { PREMIUM_GOLD } from '#helpers/core/embedHelper.ts';
import {
  fetchLauncherDownloadStats,
  renderPerVersionChart,
  renderTotalsChart,
  PLATFORMS,
  PLATFORM_LABEL,
  RELEASES_PAGE,
  type LauncherDownloadStats,
  type Platform,
} from '#helpers/launcher/launcherDownloadStats.ts';

export const LAUNCHER_DOWNLOADS_CHANNEL_ID = '1462557185094451210';

const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const INITIAL_DELAY_MS = 45 * 1000;
const MARKER = 'GLOW Launcher · Downloads';
const PER_VERSION_FILE = 'downloads-per-version.png';
const TOTALS_FILE = 'downloads-total.png';

const PLATFORM_EMOJI: Record<Platform, string> = { windows: '💻', android: '📱', linux: '🐧' };
const n = (v: number) => v.toLocaleString('en-US');

let messageId: string | null = null;

function separator(divider = true) {
  return new SeparatorBuilder().setDivider(divider).setSpacing(SeparatorSpacingSize.Large);
}

function buildMessage(stats: LauncherDownloadStats) {
  const newest = stats.releases[stats.releases.length - 1];
  const released = newest ? Math.floor(Date.parse(newest.publishedAt) / 1000) : null;

  const breakdown = PLATFORMS
    .filter(p => stats.totals[p] > 0 || stats.latest[p])
    .map(p => `${PLATFORM_EMOJI[p]} ${PLATFORM_LABEL[p]} **${n(stats.totals[p])}**`)
    .join('  ·  ');

  const container = new ContainerBuilder()
    .setAccentColor(PREMIUM_GOLD)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🚀 ${MARKER}`,
      ),
    )
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `> ## ${n(stats.total)} downloads\n` +
        `> ${breakdown}` +
        (newest ? `\n> Latest release **v${newest.version}**${released ? ` · <t:${released}:R>` : ''}` : ''),
      ),
    )
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('### __Downloads per version__'))
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${PER_VERSION_FILE}`)),
    )
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('### __Total downloads__'))
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(`attachment://${TOTALS_FILE}`)),
    )
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent('### __Download__'),
    );

  const buttons = PLATFORMS.flatMap(p => {
    const latest = stats.latest[p];
    if (!latest) return [];
    return [
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel(`${PLATFORM_LABEL[p]} · v${latest.version}`)
        .setEmoji(PLATFORM_EMOJI[p])
        .setURL(latest.url),
    ];
  });
  buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('All releases').setURL(RELEASES_PAGE));
  container.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(buttons) as any);
  container
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent('-# Developed with ❤️ by jxsx'));

  const files = [
    new AttachmentBuilder(renderPerVersionChart(stats), { name: PER_VERSION_FILE }),
    new AttachmentBuilder(renderTotalsChart(stats), { name: TOTALS_FILE }),
  ];
  return { flags: MessageFlags.IsComponentsV2 as const, components: [container], files };
}

function isOwnMessage(m: Message, botId: string | undefined): boolean {
  if (m.author.id !== botId) return false;
  try {
    return JSON.stringify(m.components.map(c => c.toJSON())).includes(MARKER);
  } catch {
    return false;
  }
}

export async function syncLauncherDownloadsMessage(client: ExtendedClient): Promise<void> {
  const channel = await client.channels.fetch(LAUNCHER_DOWNLOADS_CHANNEL_ID);
  if (!channel?.isTextBased() || !('send' in channel)) {
    log.bot.warn('[LAUNCHER-DOWNLOADS] Channel not found or not text-based');
    return;
  }

  const stats = await fetchLauncherDownloadStats();
  if (!stats.releases.length) {
    log.bot.warn('[LAUNCHER-DOWNLOADS] No releases returned by GitHub; keeping current message');
    return;
  }
  const payload = buildMessage(stats);

  if (!messageId) {
    const recent = await channel.messages.fetch({ limit: 50 });
    messageId = recent.find(m => isOwnMessage(m, client.user?.id))?.id ?? null;
  }

  if (messageId) {
    try {
      await channel.messages.edit(messageId, { ...payload, attachments: [] });
      log.bot.info({ total: stats.total }, '[LAUNCHER-DOWNLOADS] Message updated');
      return;
    } catch (err) {
      log.bot.warn({ err }, '[LAUNCHER-DOWNLOADS] Edit failed; posting a new message');
      messageId = null;
    }
  }

  const sent = await channel.send(payload);
  messageId = sent.id;
  log.bot.info({ total: stats.total }, '[LAUNCHER-DOWNLOADS] Message posted');
}

const event: BotEvent<'clientReady'> = {
  name: Events.ClientReady,
  once: true,

  async execute(client: ExtendedClient) {
    if (!IS_PRODUCTION) {
      log.bot.info('[LAUNCHER-DOWNLOADS] Skipped (NODE_ENV is not production)');
      return;
    }
    const run = () =>
      syncLauncherDownloadsMessage(client).catch(err => log.bot.error({ err }, '[LAUNCHER-DOWNLOADS] Update failed'));
    setTimeout(run, INITIAL_DELAY_MS);
    setInterval(run, UPDATE_INTERVAL_MS);
  },
};

export default event;
