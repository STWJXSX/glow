/**
 * Standalone /eula command
 * Checks pending vs accepted Epic Games EULA agreements via eulatracking.
 */

import { SlashCommandBuilder, ChatInputCommandInteraction } from 'discord.js';
import type { Command } from '#structures/types.ts';
import { buildDiscordLocalizations, translateForUser } from '#helpers/locales/index.ts';
import { log } from '#helpers/core/logger.ts';
import { getEmoji } from '#helpers/core/emojis.ts';
import { createGenericErrorEmbed } from '#helpers/core/embedHelper.ts';
import { getMainAccountAuthor } from '#helpers/epic/account/avatarHandler.ts';
import { getLauncherToken } from '#helpers/epic/auth/tokenRefresh.ts';
import {
  DEFAULT_EULA_KEYS,
  fetchEulaAgreementStatus,
  type EulaAgreementStatus,
} from '#helpers/epic/account/accountRestrictions.ts';
import {
  accountSection,
  replyWithAccountEmbed,
} from '#helpers/commands/epic/account/accountEmbedHelper.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';

const KNOWN_EULA_LABELS: Record<string, string> = {
  fn: 'Fortnite',
  epicgames_tos: 'Epic Games ToS',
  egstore: 'Epic Games Store',
  uefn: 'UEFN',
  unreal_engine: 'Unreal Engine',
  fallguys: 'Fall Guys',
};

function eulaLocaleParam(locale?: string | null): string {
  if (!locale) return 'en';
  const base = locale.split('-')[0]?.toLowerCase();
  if (!base) return 'en';
  return base;
}

function formatAgreementLine(
  client: ChatInputCommandInteraction['client'],
  entry: EulaAgreementStatus,
  labels: { accepted: string; pending: string; notFound: string; error: string; version: string },
): string {
  const displayName = KNOWN_EULA_LABELS[entry.key] ?? `\`${entry.key}\``;
  switch (entry.state) {
    case 'accepted':
      return `> ${getEmoji(client, 'success')} **${displayName}:** ${labels.accepted}`;
    case 'pending': {
      const ver = entry.version !== null ? ` (${labels.version} ${entry.version})` : '';
      return `> ${getEmoji(client, 'alert')} **${displayName}:** ${labels.pending}${ver}`;
    }
    case 'notFound':
      return `> ${getEmoji(client, 'error')} **${displayName}:** ${labels.notFound}`;
    default:
      return `> ${getEmoji(client, 'error')} **${displayName}:** ${labels.error}`;
  }
}

const command: Command = {
  data: new SlashCommandBuilder()
    .setName('eula')
    .setDescription('Check pending and accepted Epic Games EULA agreements')
    .setNameLocalizations(buildDiscordLocalizations('eula.cmd.name'))
    .setDescriptionLocalizations(buildDiscordLocalizations('eula.cmd.description'))
    .setDMPermission(true)
    .addStringOption((opt) =>
      opt
        .setName('key')
        .setDescription('Optional agreement key (e.g. fn, egstore, unreal_engine, fallguys)')
        .setNameLocalizations(buildDiscordLocalizations('eula.cmd.options.key.name'))
        .setDescriptionLocalizations(buildDiscordLocalizations('eula.cmd.options.key.description'))
        .setRequired(false),
    ) as SlashCommandBuilder,

  auth: true,
  cooldown: 10,

  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    const userId = interaction.user.id;
    const locale = interaction.locale;
    const client = interaction.client;

    try {
      const user = await UsuarioInfo.findOne({ id: userId });
      if (!user) throw new Error('User not found');

      const mainAccount = user.deviceAuths.find((acc) => acc.cuentaMain);
      if (!mainAccount) throw new Error('Main account not found');

      const authorData = await getMainAccountAuthor(userId, {
        accountId: mainAccount.accountId,
        accessToken: mainAccount.accessToken,
        displayName: mainAccount.displayName,
      });

      const launcherToken = await getLauncherToken(mainAccount.accessToken);
      if (!launcherToken) {
        const msg = await translateForUser(userId, 'eula.errors.launcherToken', undefined, locale);
        await replyWithAccountEmbed(interaction, userId, {
          style: 'error',
          title: await translateForUser(userId, 'eula.title', undefined, locale),
          description: msg,
          footerKey: 'brand',
          author: authorData,
        });
        return;
      }

      const requestedKey = interaction.options.getString('key')?.trim();
      const keysToCheck = requestedKey ? [requestedKey] : [...DEFAULT_EULA_KEYS];
      const apiLocale = eulaLocaleParam(locale);

      const results = await Promise.all(
        keysToCheck.map((key) =>
          fetchEulaAgreementStatus(launcherToken, mainAccount.accountId, key, apiLocale),
        ),
      );

      const pendingCount = results.filter((r) => r.state === 'pending').length;
      const acceptedCount = results.filter((r) => r.state === 'accepted').length;
      const errorCount = results.filter((r) => r.state === 'error' || r.state === 'notFound').length;

      const labels = {
        accepted: await translateForUser(userId, 'eula.states.accepted', undefined, locale),
        pending: await translateForUser(userId, 'eula.states.pending', undefined, locale),
        notFound: await translateForUser(userId, 'eula.states.notFound', undefined, locale),
        error: await translateForUser(userId, 'eula.states.error', undefined, locale),
        version: await translateForUser(userId, 'eula.states.version', undefined, locale),
      };

      const summary =
        pendingCount > 0
          ? (await translateForUser(userId, 'eula.summary.pending', undefined, locale)).replace('{count}', String(pendingCount))
          : errorCount === results.length
            ? await translateForUser(userId, 'eula.summary.noneFound', undefined, locale)
            : (await translateForUser(userId, 'eula.summary.allAccepted', undefined, locale)).replace('{count}', String(acceptedCount));

      const sectionTitle = await translateForUser(userId, 'eula.section', undefined, locale);

      const description = [
        summary,
        '',
        accountSection(sectionTitle),
        results.map((entry) => formatAgreementLine(client, entry, labels)).join('\n'),
      ].join('\n');

      const style = errorCount === results.length ? 'error' : 'info';

      await replyWithAccountEmbed(interaction, userId, {
        style,
        title: await translateForUser(userId, 'eula.title', undefined, locale),
        description,
        footerKey: 'brand',
        author: authorData,
        timestamp: false,
      });

      log.epic.info({ userId, checked: keysToCheck.length, pendingCount, acceptedCount }, 'EULA status checked');
    } catch (error: unknown) {
      log.epic.error({ error }, 'Error executing /eula');
      const embed = await createGenericErrorEmbed(error, interaction);
      await interaction.editReply({ embeds: [embed] });
    }
  },
};

export default command;
