/**
 * Check Ban Subcommand Handler
 */

import { ChatInputCommandInteraction } from 'discord.js';
import { log } from '#helpers/core/logger.ts';
import { translateForUser } from '#helpers/locales/index.ts';
import { createGenericErrorEmbed } from '#helpers/core/embedHelper.ts';
import { getMainAccountAuthor } from '#helpers/epic/account/avatarHandler.ts';
import { getLauncherToken } from '#helpers/epic/auth/tokenRefresh.ts';
import { composeMCP } from '#helpers/epic/utils/mcp.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import { replyWithAccountEmbed } from './accountEmbedHelper.ts';
import {
  fetchEosSocialBans,
  fetchFortniteSanctionFlags,
  fetchSocialBanPublicService,
  mergeSocialBanStatuses,
  type EosSocialBanEntry,
} from '#helpers/epic/account/fortniteSanctions.ts';

function formatDiscordDate(iso: string | null): string | null {
  if (!iso) return null;
  const ts = Math.floor(Date.parse(iso) / 1000);
  return Number.isNaN(ts) ? iso : `<t:${ts}:d>`;
}

function formatSocialBanLine(
  entry: EosSocialBanEntry,
  permanentLabel: string,
  unknownLabel: string,
): string {
  const features = entry.features.length > 0 ? entry.features.join(', ') : unknownLabel;
  const start = formatDiscordDate(entry.startsAt) ?? unknownLabel;
  const end = formatDiscordDate(entry.endsAt) ?? permanentLabel;
  return `> \`${features}\` · ${start} → ${end}`;
}

export async function handleCheckBanSubcommand(interaction: ChatInputCommandInteraction): Promise<void> {
  const userId = interaction.user.id;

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

    let commonAttributes: Record<string, unknown> | undefined;
    try {
      log.epic.info({ userId }, 'Checking ban status');
      const commonData = await composeMCP({
        profile: 'common_core',
        operation: 'QueryProfile',
        accountId: mainAccount.accountId,
        accessToken: mainAccount.accessToken,
      });
      commonAttributes = commonData?.profileChanges?.[0]?.profile?.stats?.attributes as Record<string, unknown>;
    } catch (err: unknown) {
      log.epic.error({ err }, 'Error fetching common_core for ban check');
      const embed = await createGenericErrorEmbed(err, interaction);
      await interaction.editReply({ embeds: [embed] });
      return;
    }

    const [sanctions, launcherToken, socialBanLegacy] = await Promise.all([
      fetchFortniteSanctionFlags(
        mainAccount.accessToken,
        mainAccount.accountId,
        commonAttributes,
      ),
      getLauncherToken(mainAccount.accessToken),
      fetchSocialBanPublicService(mainAccount.accessToken, mainAccount.accountId),
    ]);

    const socialBanEos = launcherToken
      ? await fetchEosSocialBans(launcherToken, mainAccount.accountId)
      : null;

    const socialBans = mergeSocialBanStatuses(socialBanEos, socialBanLegacy);

    const hasActiveSocialBan = (socialBans?.bans.length ?? 0) > 0;
    const hasSocialWarnings = (socialBans?.warnings.length ?? 0) > 0;

    const hasRestriction =
      sanctions.activeSanctions
      || sanctions.fnEntitlementBan
      || sanctions.epicSocialBan
      || sanctions.fnMatchmakingBan
      || hasActiveSocialBan;

    const locale = interaction.locale;
    const statusLine = hasRestriction
      ? await translateForUser(userId, 'account.checkban.restricted', undefined, locale)
      : await translateForUser(userId, 'account.checkban.notBanned', undefined, locale);

    const yes = await translateForUser(userId, 'account.info.values.yes', undefined, locale);
    const no = await translateForUser(userId, 'account.info.values.no', undefined, locale);
    const yn = (ok: boolean) => (ok ? yes : no);

    const sections: string[] = [
      statusLine,
      '',
      [
        await translateForUser(userId, 'account.checkban.restrictionsHeader', undefined, locale),
        `> ${await translateForUser(userId, 'account.checkban.neverSanctioned', undefined, locale)}: ${yn(!sanctions.activeSanctions)}`,
        `> ${await translateForUser(userId, 'account.checkban.fnEntitlementAccess', undefined, locale)}: ${yn(!sanctions.fnEntitlementBan)}`,
        `> ${await translateForUser(userId, 'account.checkban.epicSocialAccess', undefined, locale)}: ${yn(!sanctions.epicSocialBan)}`,
        `> ${await translateForUser(userId, 'account.checkban.fnMatchmakingAccess', undefined, locale)}: ${yn(!sanctions.fnMatchmakingBan)}`,
      ].join('\n'),
    ];

    if (socialBans) {
      const socialHeader = await translateForUser(userId, 'account.checkban.socialBansHeader', undefined, locale);
      const activeBansLabel = await translateForUser(userId, 'account.checkban.socialBansActive', undefined, locale);
      const warningsLabel = await translateForUser(userId, 'account.checkban.socialWarnings', undefined, locale);
      const permanentLabel = await translateForUser(userId, 'account.checkban.permanent', undefined, locale);
      const unknownDate = await translateForUser(userId, 'account.info.values.unknownDate', undefined, locale);

      const socialLines = [
        socialHeader,
        `> ${activeBansLabel}: ${socialBans.bans.length} · ${warningsLabel}: ${socialBans.warnings.length}`,
        ...socialBans.bans.map((entry) => formatSocialBanLine(entry, permanentLabel, unknownDate)),
        ...socialBans.warnings.map((entry) => `> ⚠️ ${formatSocialBanLine(entry, permanentLabel, unknownDate).slice(2)}`),
      ];
      sections.push('', socialLines.join('\n'));
    }

    const embedStyle = hasRestriction ? 'error' : hasSocialWarnings ? 'warning' : 'success';

    await replyWithAccountEmbed(interaction, userId, {
      style: embedStyle,
      title: await translateForUser(userId, 'account.checkban.title', undefined, locale),
      description: sections.join('\n'),
      footerKey: 'brand',
      author: authorData,
    });

    log.epic.info({ userId, sanctions, socialBansCount: socialBans?.bans.length ?? null }, 'Ban check completed');
  } catch (error: unknown) {
    log.epic.error({ error }, 'Error handling checkban subcommand');
    const errorMsg = await translateForUser(userId, 'account.checkban.errors.unexpected');
    const embed = await createGenericErrorEmbed({ message: errorMsg }, interaction);
    await interaction.editReply({ embeds: [embed] });
  }
}
