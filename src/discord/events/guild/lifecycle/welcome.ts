import {
  Events,
  ContainerBuilder,
  SectionBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  AttachmentBuilder,
} from 'discord.js';
import path from 'node:path';
import type { BotEvent, ExtendedClient } from '#structures/types.ts';
import { SERVER_CONFIG } from '../config/serverConfig.ts';
import { log } from '#helpers/core/logger.ts';
import { resolveGlowProjectRoot } from '#helpers/core/glowAssetPaths.ts';

// Dedup guard — stored on the client so it survives module reloads triggered by loadEvents.
// A module-level Set would be wiped every time require.cache is cleared and the file reimported.
function getWelcomedSet(client: ExtendedClient): Set<string> {
  const c = client as any;
  if (!c._recentlyWelcomed) c._recentlyWelcomed = new Set<string>();
  return c._recentlyWelcomed as Set<string>;
}

const event: BotEvent<'guildMemberAdd'> = {
  name: Events.GuildMemberAdd,

  async execute(_client: ExtendedClient, member) {
    if (member.guild.id !== SERVER_CONFIG.GUILD_ID) return;

    const welcomed = getWelcomedSet(_client);
    if (welcomed.has(member.id)) return;
    welcomed.add(member.id);
    setTimeout(() => welcomed.delete(member.id), 10_000);

    if (!member.roles.cache.has(SERVER_CONFIG.MEMBER_ROLE_ID)) {
      await member.roles.add(SERVER_CONFIG.MEMBER_ROLE_ID, 'Welcome: member role').catch((err: unknown) =>
        log.events.error({ err, userId: member.id }, '[welcome] Could not assign member role'),
      );
    }

    if (!member.user.bot && !member.roles.cache.has(SERVER_CONFIG.BOT_UPDATES_ROLE_ID)) {
      await member.roles.add(SERVER_CONFIG.BOT_UPDATES_ROLE_ID, 'Welcome: bot updates role').catch((err: unknown) =>
        log.events.error({ err, userId: member.id }, '[welcome] Could not assign bot updates role'),
      );
    }

    const channel = member.guild.channels.cache.get(SERVER_CONFIG.WELCOME_CHANNEL_ID);
    if (!channel?.isTextBased()) return;

    const guild = member.guild;
    const user  = member.user;
    const count = guild.memberCount;

    const linksRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setLabel('Rules')
        .setEmoji('📜')
        .setURL(SERVER_CONFIG.LINKS.RULES)
        .setStyle(ButtonStyle.Link),
      new ButtonBuilder()
        .setLabel('glowhaven.site')
        .setEmoji('🌐')
        .setURL(SERVER_CONFIG.LINKS.WEBSITE)
        .setStyle(ButtonStyle.Link),
    );

    const container = new ContainerBuilder()
      .setAccentColor(SERVER_CONFIG.COLORS.WELCOME)
      .addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `## 👋 Welcome to ${guild.name}!\n` +
              `Hey ${user.toString()}, glad to have you here.\n` +
              `You are our **${toOrdinal(count)}** member.`,
            ),
            new TextDisplayBuilder().setContent(
              `-# Read the rules before chatting and check out our website.`,
            ),
          )
          .setThumbnailAccessory(
            new ThumbnailBuilder().setURL(
              user.displayAvatarURL({ size: 256, extension: 'png' }),
            ),
          ),
      );

    const files: AttachmentBuilder[] = [];
    if (SERVER_CONFIG.WELCOME_BANNER_FILE) {
      const name = path.basename(SERVER_CONFIG.WELCOME_BANNER_FILE);
      files.push(new AttachmentBuilder(path.join(resolveGlowProjectRoot(), SERVER_CONFIG.WELCOME_BANNER_FILE), { name }));
      container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(
          new MediaGalleryItemBuilder().setURL(`attachment://${name}`),
        ),
      );
    }

    container
      .addSeparatorComponents(
        new SeparatorBuilder()
          .setDivider(true)
          .setSpacing(SeparatorSpacingSize.Small),
      )
      .addActionRowComponents(linksRow as any);

    // La mención dentro del container también hace ping (allowedMentions limitado al usuario).
    await (channel as any).send({
      flags:           MessageFlags.IsComponentsV2,
      components:      [container],
      files,
      allowedMentions: { users: [user.id] },
    }).catch((err: unknown) =>
      log.events.error({ err, userId: user.id }, '[welcome] Could not send welcome message'),
    );
  },
};

function toOrdinal(n: number): string {
  const s   = ['th', 'st', 'nd', 'rd'];
  const v   = n % 100;
  const sfx = s[(v - 20) % 10] ?? s[v] ?? s[0];
  return `${n.toLocaleString()}${sfx}`;
}

export default event;
