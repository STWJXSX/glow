import cron from 'node-cron';

import { cleanupWorldInfoCache } from '#managers/images/stw/world-info/worldInfoCache.ts';
import { log } from '#helpers/core/logger.ts';
import { runMonitoredEpicEvent } from '#helpers/epic/automation/epicEventMonitor.ts';
import { prewarmDailyAlertsAndEmojis } from '#helpers/epic/stw/alerts/alertsHelper.ts';
import { isEmojiServiceInitialized, waitForFixedEmojiSync } from '#helpers/core/emojiService.ts';
import type { BotEvent, ExtendedClient } from '#structures/types.ts';

let registered = false;
let worldInfoClient: ExtendedClient | null = null;

function setupWorldInfoCacheCron(client: ExtendedClient): void {
  worldInfoClient = client;
  cron.schedule(
    '0 0 * * *',
    async () => {
      if (!worldInfoClient) return;
      await runMonitoredEpicEvent(worldInfoClient, {
        system: 'worldInfoCache',
        title: 'WorldInfo Cache Cleanup',
        category: 'System',
        schedule: '00:00 UTC',
      }, async () => {
        const removed = cleanupWorldInfoCache();
        log.epic.info({ removed }, '[WorldInfoCache] Daily cleanup (00:00 UTC)');
        return { success: true, stats: { Eliminados: removed } };
      });
    },
    { timezone: 'UTC' },
  );
  log.epic.info('[WorldInfoCache] Cron registered — purge dist cache at 00:00 UTC');

  // Daily 00:02 UTC: fetch fresh STW mission alerts and pre-upload today's dynamic emojis
  cron.schedule(
    '2 0 * * *',
    async () => {
      if (!worldInfoClient) return;
      await runMonitoredEpicEvent(worldInfoClient, {
        system: 'dailyAlertEmojis',
        title: 'Daily Alert Emojis Prewarm',
        category: 'System',
        schedule: '00:02 UTC',
      }, async () => {
        const res = await prewarmDailyAlertsAndEmojis(true);
        log.epic.info(res, '[AlertsEmojis] Daily prewarm (00:02 UTC) completed');
        return {
          success: true,
          stats: {
            Misiones: res.missions,
            Emojis: `${res.dynamicReady}/${res.dynamicTotal}`,
          },
        };
      });
    },
    { timezone: 'UTC' },
  );
  log.epic.info('[AlertsEmojis] Cron registered — daily alerts & dynamic emojis at 00:02 UTC');

  // Startup prewarm (runs in background after core + fixed pools finish syncing)
  void (async () => {
    try {
      const deadline = Date.now() + 60_000;
      while (!isEmojiServiceInitialized() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1_000));
      }
      await waitForFixedEmojiSync();
      const res = await prewarmDailyAlertsAndEmojis(false);
      log.epic.info(res, '[AlertsEmojis] Startup prewarm completed');
    } catch (err) {
      log.epic.warn(
        { err: err instanceof Error ? err.message : String(err) },
        '[AlertsEmojis] Startup prewarm failed',
      );
    }
  })();
}

const event: BotEvent = {
  name: 'ready',
  once: false,
  async execute(client: ExtendedClient, ..._args: unknown[]) {
    if (registered) return;
    registered = true;
    setupWorldInfoCacheCron(client);
  },
};

export default event;
