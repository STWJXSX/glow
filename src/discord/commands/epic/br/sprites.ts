/**
 * /sprites collection — Spirit collection image.
 */

import axios from 'axios';
import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  type AutocompleteInteraction,
  AttachmentBuilder,
  EmbedBuilder,
} from 'discord.js';
import type { Command } from '#structures/types.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import { endpoints } from '#helpers/core/endpoints.ts';
import { buildDiscordLocalizations, getUserLanguage, translateForUser } from '#helpers/locales/index.ts';
import { getMainAccountAuthor } from '#helpers/epic/account/avatarHandler.ts';
import { buildInfoReplyPayload } from '#helpers/commands/discord/info/infoEmbedHelper.ts';
import {
  replyEpicCredentialError,
  replyWithEpicEmbed,
} from '#helpers/commands/epic/epicEmbedHelper.ts';
import { log } from '#helpers/core/logger.ts';
import { callCore, callCoreWithTimeout } from '#api/glowCore.ts';
import { buildGlowhavenLinkRow } from '#helpers/core/glowhavenLinks.ts';

const SPRITE_COLLECTION_FILE_NAME = 'sprite-collection.webp';

interface TimelineEvent {
  eventType?: string;
  activeUntil?: string;
}

async function fetchNextSpriteRotationUnix(accessToken: string): Promise<number | null> {
  try {
    const res = await axios.get<{
      channels?: { 'client-events'?: { states?: Array<{ activeEvents?: TimelineEvent[] }> } };
    }>(endpoints.BR_EVENT_FLAGS, {
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 6_000,
    });
    const events = res.data?.channels?.['client-events']?.states?.[0]?.activeEvents ?? [];
    const now = Date.now();
    let earliest: number | null = null;
    for (const ev of events) {
      const type = ev?.eventType ?? '';
      if (!/sprites_(?:rotating|drop)/i.test(type)) continue;
      const endMs = ev.activeUntil ? Date.parse(ev.activeUntil) : NaN;
      if (!Number.isFinite(endMs) || endMs <= now) continue;
      if (earliest === null || endMs < earliest) earliest = endMs;
    }
    return earliest !== null ? Math.floor(earliest / 1000) : null;
  } catch {
    return null;
  }
}

interface SpriteCollectionSuccess {
  ok: true;
  buffer: string;
  fileName?: string;
  displayName: string;
  season?: string;
  seasonLabel?: string;
}

interface SpriteSeasonOption {
  id: string;
  label: string;
  isCurrent: boolean;
}

interface SpriteCollectionFailure {
  ok: false;
  errorKey: string;
  message: string;
}

type SpriteCollectionResult = SpriteCollectionSuccess | SpriteCollectionFailure;

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('sprites')
    .setDescription('View your Fortnite spirit collection')
    .setNameLocalizations(buildDiscordLocalizations('sprites.cmd.name'))
    .setDescriptionLocalizations(buildDiscordLocalizations('sprites.cmd.description'))
    .addSubcommand((sub) =>
      sub
        .setName('collection')
        .setDescription('Generate an image of your spirit collection')
        .setNameLocalizations(buildDiscordLocalizations('sprites.cmd.collection.name'))
        .setDescriptionLocalizations(buildDiscordLocalizations('sprites.cmd.collection.description'))
        .addStringOption((opt) =>
          opt
            .setName('season')
            .setDescription('Sprite season to show (default: current season)')
            .setDescriptionLocalizations(buildDiscordLocalizations('sprites.cmd.collection.options.season.description'))
            .setAutocomplete(true)
            .setRequired(false),
        ),
    )
    .setDMPermission(true),

  auth: true,
  cooldown: 30,

  async autocomplete(interaction: AutocompleteInteraction) {
    const focused = interaction.options.getFocused().trim().toLowerCase();
    let seasons: SpriteSeasonOption[] = [];
    try {
      seasons = await callCore<SpriteSeasonOption[]>('sprites.seasons');
    } catch (err: unknown) {
      log.commands.warn({ err }, '[sprites] Season list unavailable');
    }
    const currentTag = await translateForUser(interaction.user.id, 'sprites.cmd.collection.options.season.current', undefined, interaction.locale);
    await interaction.respond(
      seasons
        .filter((s) => !focused || s.id.toLowerCase().includes(focused) || s.label.toLowerCase().includes(focused))
        .slice(0, 25)
        .map((s) => ({ name: s.isCurrent ? `${s.label} (${currentTag})` : s.label, value: s.id })),
    ).catch(() => undefined);
  },

  async execute(interaction: ChatInputCommandInteraction) {
    const userId = interaction.user.id;
    const locale = interaction.locale;

    if (interaction.options.getSubcommand() !== 'collection') return;

    const user = await UsuarioInfo.findOne({ id: userId });
    if (!user?.deviceAuths?.length) {
      await replyEpicCredentialError(interaction, userId, 'noCuenta');
      return;
    }

    const mainAccount = user.deviceAuths.find((acc) => acc.cuentaMain);
    if (!mainAccount) {
      await replyEpicCredentialError(interaction, userId, 'noMain');
      return;
    }

    const lang = await getUserLanguage(userId, locale);
    const season = interaction.options.getString('season')?.trim() || null;

    let result: SpriteCollectionResult;
    let nextRotationUnix: number | null = null;
    try {
      [result, nextRotationUnix] = await Promise.all([
        callCoreWithTimeout<SpriteCollectionResult>(
          'sprites.collection',
          10 * 60_000,
          {
            accountId: mainAccount.accountId,
            accessToken: mainAccount.accessToken,
            displayName: mainAccount.displayName,
            lang,
            discordUserId: userId,
            season,
          },
        ),
        fetchNextSpriteRotationUnix(mainAccount.accessToken),
      ]);
    } catch (err: unknown) {
      log.commands.error({ err }, '[sprites] Collection generation failed');
      await replyWithEpicEmbed(interaction, userId, {
        style: 'error',
        description: await translateForUser(userId, 'sprites.errors.renderFailed', undefined, locale),
        footerKey: 'brand',
      });
      return;
    }

    if (!result.ok) {
      await replyWithEpicEmbed(interaction, userId, {
        style: 'error',
        description: await translateForUser(userId, result.errorKey, undefined, locale),
        footerKey: 'brand',
      });
      return;
    }

    const attachment = new AttachmentBuilder(
      Buffer.from(result.buffer, 'base64'),
      { name: result.fileName || SPRITE_COLLECTION_FILE_NAME },
    );
    const authorData = await getMainAccountAuthor(userId, {
      accountId: mainAccount.accountId,
      accessToken: mainAccount.accessToken,
      displayName: result.displayName,
    });

    const logoPayload = await buildInfoReplyPayload(userId, { style: 'info' }, interaction, locale);
    const embed = logoPayload.embeds[0]?.data
      ? EmbedBuilder.from(logoPayload.embeds[0])
      : new EmbedBuilder();

    embed.setImage(`attachment://${attachment.name ?? SPRITE_COLLECTION_FILE_NAME}`);
    if (nextRotationUnix !== null) {
      const label = await translateForUser(
        userId,
        'sprites.nextRotation',
        { time: `<t:${nextRotationUnix}:R> (<t:${nextRotationUnix}:d>)` },
        locale,
      );
      embed.setDescription(`> ${label}`);
    }

    if (authorData) {
      embed.setAuthor({ name: authorData.name, iconURL: authorData.iconURL });
    }

    const resolvedSeason = result.season ?? season ?? undefined;
    await interaction.editReply({
      embeds: [embed],
      files: [attachment],
      components: [buildGlowhavenLinkRow('sprites', lang, { query: resolvedSeason ? { season: resolvedSeason } : undefined })],
    });
  },
};

export default command;
