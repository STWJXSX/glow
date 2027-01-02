/**
 * Standalone /island command
 * Subcommands:
 *   /island info <code> — Lookup island versions (/all) and related links (/related).
 *   /island mine        — List your own published islands (/author/{ownAccountId}).
 */

import axios from 'axios';
import { SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import type { Command } from '#structures/types.ts';
import { endpoints } from '#helpers/core/endpoints.ts';
import { getEmoji } from '#helpers/core/emojis.ts';
import { log } from '#helpers/core/logger.ts';
import { createGenericErrorEmbed } from '#helpers/core/embedHelper.ts';
import { getMainAccountAuthor } from '#helpers/epic/account/avatarHandler.ts';
import { buildDiscordLocalizations, translateForUser } from '#helpers/locales/index.ts';
import {
  accountSection,
  replyWithAccountEmbed,
} from '#helpers/commands/epic/account/accountEmbedHelper.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';

interface LinkEntry {
  mnemonic?: string;
  creatorName?: string;
  linkType?: string;
  version?: number;
  active?: boolean;
  published?: string;
  updated?: string;
  moderationStatus?: string;
  metadata?: {
    title?: string;
    tagline?: string;
    image_url?: string;
  };
}

interface RelatedResponse {
  parentLinks?: unknown[];
  links?: Record<string, LinkEntry>;
}

const MAX_VERSIONS_SHOWN = 5;
const MAX_MINE_SHOWN = 15;

function quoteLines(lines: string[]): string {
  return lines.map((l) => `> ${l}`).join('\n');
}

function discordDate(iso: string | undefined, fallback: string): string {
  if (!iso) return fallback;
  const ts = Math.floor(Date.parse(iso) / 1000);
  return Number.isNaN(ts) ? fallback : `<t:${ts}:d>`;
}

function normalizeIslandCode(raw: string): string {
  return raw.trim().replace(/\s+/g, '');
}

async function handleIslandInfo(
  interaction: ChatInputCommandInteraction,
  userId: string,
  account: { accountId: string; accessToken: string; displayName: string },
): Promise<void> {
  const client = interaction.client;
  const locale = interaction.locale;
  const code = normalizeIslandCode(interaction.options.getString('code', true));

  const authorData = await getMainAccountAuthor(userId, account);
  const headers = {
    Authorization: `Bearer ${account.accessToken}`,
    'User-Agent': 'EpicGamesLauncher/16.0.0-0+UE5',
  };

  const [relatedRes, allRes] = await Promise.all([
    axios.get<RelatedResponse>(
      `${endpoints.CREATIVE_ISLAND_LOOKUP}/${encodeURIComponent(code)}/related`,
      { headers, timeout: 10_000, validateStatus: () => true },
    ),
    axios.get<LinkEntry[]>(
      `${endpoints.CREATIVE_ISLAND_LOOKUP}/${encodeURIComponent(code)}/all`,
      { headers, timeout: 10_000, validateStatus: () => true },
    ),
  ]);

  const versions = Array.isArray(allRes.data) ? allRes.data : [];
  const relatedLinks = relatedRes.data?.links && typeof relatedRes.data.links === 'object'
    ? Object.values(relatedRes.data.links)
    : [];
  const parentLinks = Array.isArray(relatedRes.data?.parentLinks) ? relatedRes.data.parentLinks : [];

  if (versions.length === 0 && relatedLinks.length === 0) {
    await replyWithAccountEmbed(interaction, userId, {
      style: 'error',
      title: await translateForUser(userId, 'island.info.title', undefined, locale),
      description: `${getEmoji(client, 'error')} ${(await translateForUser(userId, 'island.errors.notFound', undefined, locale)).replace('{code}', code)}`,
      author: authorData,
      footerKey: 'brand',
    });
    return;
  }

  const primary = versions[0] ?? relatedLinks[0]!;
  const unknown = await translateForUser(userId, 'account.info.values.unknownDate', undefined, locale);

  const lCreator = await translateForUser(userId, 'island.fields.creator', undefined, locale);
  const lCode = await translateForUser(userId, 'island.fields.code', undefined, locale);
  const lType = await translateForUser(userId, 'island.fields.type', undefined, locale);
  const lStatus = await translateForUser(userId, 'island.fields.moderation', undefined, locale);
  const lPublished = await translateForUser(userId, 'island.fields.published', undefined, locale);
  const lUpdated = await translateForUser(userId, 'island.fields.updated', undefined, locale);
  const lActive = await translateForUser(userId, 'island.fields.active', undefined, locale);

  const infoLines = [
    `**${lCode}:** \`${primary.mnemonic ?? code}\``,
    primary.creatorName ? `**${lCreator}:** ${primary.creatorName}` : null,
    primary.linkType ? `**${lType}:** \`${primary.linkType}\`` : null,
    primary.moderationStatus ? `**${lStatus}:** ${primary.moderationStatus}` : null,
    `**${lPublished}:** ${discordDate(primary.published, unknown)}`,
    `**${lUpdated}:** ${discordDate(primary.updated, unknown)}`,
  ].filter(Boolean) as string[];

  const blocks: string[] = [
    primary.metadata?.title ? `**${primary.metadata.title}**` : `**\`${primary.mnemonic ?? code}\`**`,
    primary.metadata?.tagline ? primary.metadata.tagline : '',
    '',
    accountSection(await translateForUser(userId, 'island.sections.details', undefined, locale)),
    quoteLines(infoLines),
  ].filter((x, i, arr) => !(x === '' && arr[i - 1] === ''));

  if (versions.length > 0) {
    const versionLines = versions.slice(0, MAX_VERSIONS_SHOWN).map((v) => {
      const activeBadge = v.active ? ` · ${getEmoji(client, 'success')} ${lActive}` : '';
      return `\`v${v.version ?? '?'}\` · ${discordDate(v.updated, unknown)}${activeBadge}`;
    });
    const versionsTitle = (await translateForUser(userId, 'island.sections.versions', undefined, locale))
      .replace('{count}', String(versions.length));
    blocks.push('', accountSection(versionsTitle), quoteLines(versionLines));
  }

  const otherRelated = relatedLinks.filter((r) => r.mnemonic && r.mnemonic !== (primary.mnemonic ?? code));
  const relatedLines = [
    `**${await translateForUser(userId, 'island.fields.relatedCount', undefined, locale)}:** ${otherRelated.length}`,
    `**${await translateForUser(userId, 'island.fields.parentCount', undefined, locale)}:** ${parentLinks.length}`,
    ...otherRelated.slice(0, 5).map((r) => `\`${r.mnemonic}\`${r.metadata?.title ? ` — ${r.metadata.title}` : ''}`),
  ];
  blocks.push(
    '',
    accountSection(await translateForUser(userId, 'island.sections.related', undefined, locale)),
    quoteLines(relatedLines),
  );

  await replyWithAccountEmbed(interaction, userId, {
    style: 'info',
    title: await translateForUser(userId, 'island.info.title', undefined, locale),
    description: blocks.join('\n'),
    author: authorData,
    footerKey: 'brand',
    timestamp: false,
  });
}

async function handleIslandMine(
  interaction: ChatInputCommandInteraction,
  userId: string,
  account: { accountId: string; accessToken: string; displayName: string },
): Promise<void> {
  const client = interaction.client;
  const locale = interaction.locale;
  const authorData = await getMainAccountAuthor(userId, account);

  const res = await axios.get<LinkEntry[]>(
    `${endpoints.CREATIVE_ISLAND_AUTHOR}/${encodeURIComponent(account.accountId)}`,
    {
      headers: {
        Authorization: `Bearer ${account.accessToken}`,
        'User-Agent': 'EpicGamesLauncher/16.0.0-0+UE5',
      },
      timeout: 10_000,
    },
  );

  const items = Array.isArray(res.data) ? res.data : [];
  const title = await translateForUser(userId, 'island.mine.title', undefined, locale);

  if (items.length === 0) {
    await replyWithAccountEmbed(interaction, userId, {
      style: 'info',
      title,
      description: quoteLines([await translateForUser(userId, 'island.mine.empty', undefined, locale)]),
      author: authorData,
      footerKey: 'brand',
      timestamp: false,
    });
    return;
  }

  const unknown = await translateForUser(userId, 'account.info.values.unknownDate', undefined, locale);
  const lines = items.slice(0, MAX_MINE_SHOWN).map((item) => {
    const activeEmoji = item.active ? getEmoji(client, 'success') : getEmoji(client, 'alert');
    const name = item.metadata?.title ?? item.mnemonic ?? '?';
    return `${activeEmoji} \`${item.mnemonic ?? '?'}\` — **${name}** · ${discordDate(item.updated, unknown)}`;
  });

  const section = (await translateForUser(userId, 'island.mine.section', undefined, locale))
    .replace('{count}', String(items.length));

  await replyWithAccountEmbed(interaction, userId, {
    style: 'info',
    title,
    description: [accountSection(section), quoteLines(lines)].join('\n'),
    author: authorData,
    footerKey: 'brand',
    timestamp: false,
  });
}

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('island')
    .setDescription('Inspect Fortnite Creative/UEFN islands and your published maps')
    .setNameLocalizations(buildDiscordLocalizations('island.cmd.name'))
    .setDescriptionLocalizations(buildDiscordLocalizations('island.cmd.description'))
    .setDMPermission(true)
    .addSubcommand((sub) =>
      sub
        .setName('info')
        .setDescription('Show island versions and related links')
        .setNameLocalizations(buildDiscordLocalizations('island.cmd.subcommands.info.name'))
        .setDescriptionLocalizations(buildDiscordLocalizations('island.cmd.subcommands.info.description'))
        .addStringOption((opt) =>
          opt
            .setName('code')
            .setDescription('Island code (e.g. 4590-4493-7113)')
            .setNameLocalizations(buildDiscordLocalizations('island.cmd.subcommands.info.options.code.name'))
            .setDescriptionLocalizations(buildDiscordLocalizations('island.cmd.subcommands.info.options.code.description'))
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('mine')
        .setDescription('List islands published by your Epic account')
        .setNameLocalizations(buildDiscordLocalizations('island.cmd.subcommands.mine.name'))
        .setDescriptionLocalizations(buildDiscordLocalizations('island.cmd.subcommands.mine.description')),
    ) as SlashCommandBuilder,

  auth: true,
  cooldown: 5,

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    const userId = interaction.user.id;
    try {
      const user = await UsuarioInfo.findOne({ id: userId });
      if (!user) throw new Error('User not found');
      const mainAccount = user.deviceAuths.find((acc) => acc.cuentaMain);
      if (!mainAccount) throw new Error('Main account not found');

      const account = {
        accountId: mainAccount.accountId,
        accessToken: mainAccount.accessToken,
        displayName: mainAccount.displayName,
      };

      const sub = interaction.options.getSubcommand();
      if (sub === 'info') {
        await handleIslandInfo(interaction, userId, account);
      } else if (sub === 'mine') {
        await handleIslandMine(interaction, userId, account);
      }
    } catch (error: unknown) {
      log.epic.error({ error }, 'Error executing /island');
      const embed = await createGenericErrorEmbed(error, interaction);
      await interaction.editReply({ embeds: [embed] });
    }
  },
};

export default command;
