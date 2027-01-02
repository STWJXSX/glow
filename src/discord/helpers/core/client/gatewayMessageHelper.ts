/**
 * Gateway messages — embeds for interactionCreate gates (cooldown, auth, premium, etc.).
 */

import { ChatInputCommandInteraction, EmbedBuilder, chatInputApplicationCommandMention } from 'discord.js';
import { EMBED_COLORS, PREMIUM_GOLD, type EmbedStyle } from '../embedHelper.ts';
import { translateForUser } from '#helpers/locales/index.ts';
import { getEmoji, EMOJI_IDS } from '../emojis.ts';
import type { ExtendedClient } from '#structures/types.ts';

export const PREMIUM_CHANNEL_URL = 'https://discord.com/channels/810129117260283915/1451337495680782367';
/** Where Premium is bought; purchases activate on the buyer's Discord account automatically. */
export const PREMIUM_WEB_URL = 'https://glowhaven.site/premium';

type Replacements = Record<string, string | number>;

const BACKTICK_COMMAND_RE = /`\/([a-z0-9-]+)`/g;
const commandIdCacheByClient = new WeakMap<ExtendedClient, Map<string, string>>();
const commandFetchInFlight = new WeakMap<ExtendedClient, Promise<Map<string, string>>>();

async function getCommandIdMap(client: ExtendedClient): Promise<Map<string, string>> {
  const existing = commandIdCacheByClient.get(client);
  if (existing && existing.size > 0) return existing;

  const inflight = commandFetchInFlight.get(client);
  if (inflight) return inflight;

  const task = (async () => {
    const map = new Map<string, string>();
    const appCommands = client.application?.commands;
    if (!appCommands) return map;

    const cached = appCommands.cache.size > 0
      ? appCommands.cache
      : await appCommands.fetch().catch(() => null);

    if (cached) {
      for (const cmd of cached.values()) {
        map.set(cmd.name, cmd.id);
      }
    }
    if (map.size > 0) {
      commandIdCacheByClient.set(client, map);
    }
    return map;
  })().finally(() => {
    commandFetchInFlight.delete(client);
  });

  commandFetchInFlight.set(client, task);
  return task;
}

function linkSlashCommands(text: string, commandIds: Map<string, string>): string {
  if (!commandIds.size || !text.includes('`/')) return text;
  return text.replace(BACKTICK_COMMAND_RE, (match, name: string) => {
    const id = commandIds.get(name);
    return id ? chatInputApplicationCommandMention(name, id) : match;
  });
}

function quoteBody(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return '';
      if (trimmed.startsWith('> ') || trimmed.startsWith('-#')) return line;
      return `> ${trimmed}`;
    })
    .filter(Boolean)
    .join('\n');
}

type EmojiKey = keyof typeof EMOJI_IDS;

type GatewayEmbedOptions = {
  emojiKey?: EmojiKey;
  titleKey: string;
  titleReplacements?: Replacements;
  bodyKey: string;
  bodyReplacements?: Replacements;
  /** Translation key with the steps to fix the problem; rendered under a "How to fix it" label. */
  solutionKey?: string;
  extraLines?: string[];
};

export async function buildGatewayEmbed(
  client: ExtendedClient,
  userId: string,
  locale: string | null | undefined,
  style: EmbedStyle,
  options: GatewayEmbedOptions,
): Promise<EmbedBuilder> {
  const emoji = options.emojiKey ? getEmoji(client, options.emojiKey) : '';
  const [titleText, rawBodyText, commandIds] = await Promise.all([
    translateForUser(
      userId,
      options.titleKey,
      options.titleReplacements,
      locale,
    ),
    translateForUser(
      userId,
      options.bodyKey,
      options.bodyReplacements,
      locale,
    ),
    getCommandIdMap(client),
  ]);
  const bodyText = linkSlashCommands(rawBodyText, commandIds);

  let solutionBlock = '';
  if (options.solutionKey) {
    const [label, rawSolution] = await Promise.all([
      translateForUser(userId, 'gateway.howToFix', undefined, locale),
      translateForUser(userId, options.solutionKey, options.bodyReplacements, locale),
    ]);
    const solution = linkSlashCommands(rawSolution, commandIds);
    solutionBlock = `**${label}**\n${solution}`;
  }

  const description = [quoteBody(bodyText), solutionBlock, ...(options.extraLines ?? [])]
    .filter(Boolean)
    .join('\n\n');

  return new EmbedBuilder()
    .setColor(EMBED_COLORS[style])
    .setTitle(emoji ? `${emoji} ${titleText}` : titleText)
    .setDescription(description);
}

export async function replyGatewayEmbed(
  interaction: ChatInputCommandInteraction,
  client: ExtendedClient,
  style: EmbedStyle,
  options: GatewayEmbedOptions,
): Promise<void> {
  const embed = await buildGatewayEmbed(
    client,
    interaction.user.id,
    interaction.locale,
    style,
    options,
  );

  if (interaction.deferred || interaction.replied) {
    await interaction.editReply({ content: null, embeds: [embed], components: [], files: [] });
  } else {
    await interaction.reply({ embeds: [embed], ephemeral: true });
  }
}

export async function buildPremiumRequiredEmbed(
  client: ExtendedClient | ChatInputCommandInteraction['client'],
  interaction: ChatInputCommandInteraction,
  reason: string,
): Promise<EmbedBuilder> {
  const userId = interaction.user.id;
  const premiumEmoji = getEmoji(client, 'premium');
  const errorMsg = await translateForUser(userId, `errors.${reason}`, undefined, interaction.locale);
  const premiumTitle = await translateForUser(userId, 'gateway.premium.title', undefined, interaction.locale);
  const premiumNote = await translateForUser(
    userId,
    'gateway.premium.note',
    { premium: premiumEmoji, premiumUrl: PREMIUM_WEB_URL },
    interaction.locale,
  );

  return new EmbedBuilder()
    .setColor(PREMIUM_GOLD)
    .setTitle(`${premiumEmoji} ${premiumTitle}`)
    .setDescription([quoteBody(errorMsg), premiumNote].join('\n\n'))
    .setThumbnail('https://cdn.discordapp.com/emojis/1380628531054248127.webp?size=96')
    .setAuthor({
      name: client.user?.username || 'Glow',
      iconURL: client.user?.displayAvatarURL() || undefined,
    });
}

/** Premium gate inside a command (after defer): same gold embed the global gate uses. */
export async function replyPremiumRequired(interaction: ChatInputCommandInteraction, reason: string): Promise<void> {
  const embed = await buildPremiumRequiredEmbed(interaction.client, interaction, reason);
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply({ content: null, embeds: [embed], components: [], files: [] });
  } else {
    await interaction.reply({ embeds: [embed] });
  }
}
