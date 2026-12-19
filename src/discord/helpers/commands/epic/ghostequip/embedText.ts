import { type Client } from 'discord.js';
import { getEmoji } from '#helpers/core/emojis.ts';
import { translateForUser } from '#helpers/locales/index.ts';

/** Success description + important-emoji team-visibility reminder for ghostequip embeds. */
export async function ghostequipSuccessDescription(
  userId: string,
  descriptionKey: string,
  vars: Record<string, string> | undefined,
  locale?: string,
  client?: Client | null,
): Promise<string> {
  const main = await translateForUser(userId, descriptionKey, vars, locale);
  const reminder = await translateForUser(
    userId,
    'ghostequip.common.success.teamVisibilityReminder',
    undefined,
    locale,
  );
  const importantEmoji = getEmoji(client, 'importante');
  const reminderLine = importantEmoji ? `${importantEmoji} *${reminder}*` : `*${reminder}*`;
  return `${main}\n\n${reminderLine}`;
}
