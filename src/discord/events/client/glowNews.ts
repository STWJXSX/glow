import type { BotEvent, ExtendedClient } from '#structures/types.ts';
import { log } from '#helpers/core/logger.ts';
import { checkGiveaways, checkLauncher, checkPremium, checkWeekly } from '#helpers/discord/bot/news/newsSources.ts';
import { waitForMongoConnected } from '../db/mongodb.ts';

const CHECK_MS = 10 * 60 * 1000;

/** Looks for Glow news every ten minutes. New commands and announcements are published as they happen. */
const event: BotEvent<'clientReady'> = {
  name: 'clientReady',
  once: true,

  async execute(client: ExtendedClient) {
    await waitForMongoConnected(client);
    let running = false;
    const check = async (): Promise<void> => {
      if (running) return;
      running = true;
      // The recap goes last, so it includes what was just found.
      for (const source of [checkLauncher, checkGiveaways, checkPremium, checkWeekly]) {
        await source(client).catch((err) => log.events.warn({ err, source: source.name }, '[GlowNews] Error buscando novedades'));
      }
      running = false;
    };
    void check();
    setInterval(() => void check(), CHECK_MS).unref();
  },
};

export default event;
