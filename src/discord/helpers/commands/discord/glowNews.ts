/** /glow news: panel where an admin chooses the channel, the role and the types of Glow news. */

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  PermissionFlagsBits,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  type ChatInputCommandInteraction,
  type EmbedBuilder,
  type Guild,
  type MessageActionRowComponentBuilder,
} from 'discord.js';
import { createDescriptionEmbed, PREMIUM_GOLD } from '#helpers/core/embedHelper.ts';
import { getEmoji, getEmojiButtonComponent } from '#helpers/core/emojis.ts';
import { log } from '#helpers/core/logger.ts';
import { NEWS_EMOJI } from '#helpers/discord/bot/news/newsEmbeds.ts';
import { getUserLanguage, translate, type SupportedLanguage } from '#helpers/locales/index.ts';
import GlowNews, { DEFAULT_NEWS_TYPES, NEWS_TYPES, type IGlowNews, type NewsType } from '#models/GlowNews.ts';

const PANEL_MS = 5 * 60_000;
const IDS = { channel: 'glow_news_channel', role: 'glow_news_role', types: 'glow_news_types', off: 'glow_news_off' } as const;

export type NewsConfig = Pick<IGlowNews, 'channelId' | 'roleId' | 'types'>;

export function buildNewsPanel(config: NewsConfig | null, lang: SupportedLanguage, guildId: string, closed = false): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<MessageActionRowComponentBuilder>[];
} {
  const text = (key: string) => translate(`bot.news.${key}`, lang);
  const role = config?.roleId ? (config.roleId === guildId ? '@everyone' : `<@&${config.roleId}>`) : '—';
  const embed = createDescriptionEmbed('info', [
    text('intro'),
    [
      `> ${getEmoji(null, config ? 'active' : 'inactive')} **${text('channel')}:** ${config ? `<#${config.channelId}>` : '—'}`,
      `> **${text('role')}:** ${role}`,
    ].join('\n'),
    [
      `__${text('news')}__`,
      ...NEWS_TYPES.map((type) => `> ${getEmoji(null, config?.types.includes(type) ? 'active' : 'inactive')} ${text(`types.${type}`)}`),
    ].join('\n'),
  ].join('\n\n'), { title: 'Glow News' }).setColor(PREMIUM_GOLD);
  if (closed) return { embeds: [embed], components: [] };

  const channels = new ChannelSelectMenuBuilder().setCustomId(IDS.channel).setPlaceholder(text('channel'))
    .setChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);
  const rows: MessageActionRowComponentBuilder[][] = [[channels]];
  if (config) {
    channels.setDefaultChannels(config.channelId);
    const roles = new RoleSelectMenuBuilder().setCustomId(IDS.role).setPlaceholder(text('role')).setMinValues(0);
    if (config.roleId) roles.setDefaultRoles(config.roleId);
    const types = new StringSelectMenuBuilder().setCustomId(IDS.types).setPlaceholder(text('news'))
      .setMinValues(1).setMaxValues(NEWS_TYPES.length)
      .addOptions(NEWS_TYPES.map((type) => {
        const emoji = getEmojiButtonComponent(NEWS_EMOJI[type]);
        return { label: text(`types.${type}`), value: type, default: config.types.includes(type), ...(emoji ? { emoji } : {}) };
      }));
    rows.push([types], [roles], [new ButtonBuilder().setCustomId(IDS.off).setLabel(text('off')).setStyle(ButtonStyle.Danger)]);
  }
  return {
    embeds: [embed],
    components: rows.map((row) => new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(row)),
  };
}

/** Why the bot could not post there, or null. */
async function findProblem(guild: Guild, { channelId, roleId }: NewsConfig, lang: SupportedLanguage): Promise<string | null> {
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  const permissions = channel?.permissionsFor(guild.client.user);
  if (!permissions?.has(['ViewChannel', 'SendMessages', 'EmbedLinks'])) {
    return translate('feeds.activate.errors.noPermissions', lang, { emoji: getEmoji(null, 'error'), channel: `<#${channelId}>` });
  }
  const role = roleId ? guild.roles.cache.get(roleId) : null;
  if (role && !role.mentionable && !permissions.has('MentionEveryone')) {
    return `${getEmoji(null, 'error')} ${translate('bot.news.noMention', lang, { role: role.toString() })}`;
  }
  return null;
}

export async function handleNews(interaction: ChatInputCommandInteraction): Promise<void> {
  const lang = await getUserLanguage(interaction.user.id, interaction.locale);
  const fail = async (key: string): Promise<void> => {
    await interaction.editReply({ embeds: [createDescriptionEmbed('error', translate(key, lang))] });
  };
  // Not cached: a DM, or a server where the user has Glow but the bot is not a member.
  if (!interaction.inCachedGuild()) return fail('feeds.cmd.errors.guildOnly');
  const { guild, guildId } = interaction;
  if (guild.ownerId !== interaction.user.id && !interaction.memberPermissions.has(PermissionFlagsBits.Administrator)) {
    return fail('feeds.cmd.errors.noAdmin');
  }

  let config: NewsConfig | null = await GlowNews.findOne({ guildId }).lean();
  const reply = await interaction.editReply(buildNewsPanel(config, lang, guildId));
  const collector = reply.createMessageComponentCollector({ time: PANEL_MS });

  collector.on('collect', async (component) => {
    try {
      await component.deferUpdate();
      let next: NewsConfig | null = config;
      if (component.customId === IDS.off) next = null;
      else if (component.isChannelSelectMenu()) {
        next = { channelId: component.values[0], roleId: config?.roleId ?? null, types: config?.types ?? DEFAULT_NEWS_TYPES };
      } else if (config && component.isRoleSelectMenu()) next = { ...config, roleId: component.values[0] ?? null };
      else if (config && component.isStringSelectMenu()) next = { ...config, types: component.values as NewsType[] };

      const problem = next && await findProblem(guild, next, lang);
      if (problem) {
        await component.followUp({ embeds: [createDescriptionEmbed('error', problem)], ephemeral: true });
      } else {
        if (next) {
          const { channelId, roleId, types } = next;
          await GlowNews.updateOne({ guildId }, { $set: { channelId, roleId, types } }, { upsert: true });
        } else await GlowNews.deleteOne({ guildId });
        config = next;
      }
      await interaction.editReply(buildNewsPanel(config, lang, guildId));
    } catch (err) {
      log.commands.error({ err }, '[GlowNews] Error en el panel');
    }
  });
  collector.on('end', () => {
    void interaction.editReply(buildNewsPanel(config, lang, guildId, true)).catch(() => undefined);
  });
}
