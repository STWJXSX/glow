import { Events, type Message } from 'discord.js';
import type { BotEvent, ExtendedClient } from '#structures/types.ts';
import { log } from '#helpers/core/logger.ts';
import { CHANNEL_ID, EMOJI, OWNER_ID } from './newsAnnouncement.ts';

/** Leaves the 📣 ready on the owner's messages; nothing is sent until the owner presses it. */
const event: BotEvent<'messageCreate'> = {
  name: Events.MessageCreate,

  async execute(_client: ExtendedClient, message: Message) {
    if (message.channelId !== CHANNEL_ID || message.author.id !== OWNER_ID || message.system) return;
    await message.react(EMOJI).catch((err) => log.events.warn({ err, messageId: message.id }, '[GlowNews] No se pudo reaccionar'));
  },
};

export default event;
