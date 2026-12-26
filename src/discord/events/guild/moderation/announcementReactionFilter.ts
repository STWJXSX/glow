import { Events } from 'discord.js';
import type { BotEvent } from '#structures/types.ts';
import { log } from '#helpers/core/logger.ts';

const CHANNEL_ID = '1444045099721031752';
const flagOrRegionalIndicator = /[\u{1F1E6}-\u{1F1FF}\u{1F3C1}\u{1F3F3}\u{1F3F4}\u{1F38C}\u{1F6A9}]/u;
const letterEmoji = /^(?:[\p{L}\u{1F130}-\u{1F169}\u{1F170}-\u{1F189}]|🆎)[\uFE0E\uFE0F]?$/u;

export function isFlagOrLetterReaction(name: string | null, custom: boolean): boolean {
  if (!name) return false;
  if (!custom) return flagOrRegionalIndicator.test(name) || letterEmoji.test(name);

  return /(?:^|_)flags?(?:_|$)|^flags?[a-z]{2}$|^[a-z]{2}flags?$/.test(name.toLowerCase())
    || /^(?:(?:letter|alphabet|regional_indicator)_?)?[a-z]$|^[a-z]_(?:letter|alphabet)$/.test(name.toLowerCase());
}

const event: BotEvent<'messageReactionAdd'> = {
  name: Events.MessageReactionAdd,
  async execute(_client, reaction, user) {
    if (reaction.message.channelId !== CHANNEL_ID || !isFlagOrLetterReaction(reaction.emoji.name, Boolean(reaction.emoji.id))) return;
    try {
      await reaction.users.remove(user.id);
    } catch (error) {
      // The reaction or message may already have been deleted.
      if ((error as { status?: number }).status === 404) return;
      log.events.warn({ channelId: CHANNEL_ID, code: (error as { code?: number | string }).code }, '[AnnouncementReactions] Could not remove reaction');
    }
  },
};

export default event;
