/**
 * Grant Access Subcommand Handler (/account grantaccess)
 *
 * Checks Fortnite PLAY entitlement (Fortnite_Free) + Fortnite EULA status first.
 * Only calls POST storeaccess/v1/request_access/{id} (with game/v2/grant_access/{id}
 * fallback) when the account does not yet have Fortnite PLAY access.
 *
 * Note: GET /fortnite/api/entitlementCheck returns HTTP 404 on livefn as of 2026-12-31,
 * so we check entitlement-public-service-prod08 directly for Fortnite_Free.
 */

import type { ChatInputCommandInteraction } from 'discord.js';
import { log } from '#helpers/core/logger.ts';
import { getEmoji } from '#helpers/core/emojis.ts';
import { translateForUser } from '#helpers/locales/index.ts';
import { createGenericErrorEmbed } from '#helpers/core/embedHelper.ts';
import { endpoints } from '#helpers/core/endpoints.ts';
import { getMainAccountAuthor } from '#helpers/epic/account/avatarHandler.ts';
import { getLauncherToken } from '#helpers/epic/auth/tokenRefresh.ts';
import { fetchEulaAgreementStatus } from '#helpers/epic/account/accountRestrictions.ts';
import UsuarioInfo from '#models/UsuarioInfo.ts';
import {
  accountSection,
  replyWithAccountEmbed,
} from '#helpers/commands/epic/account/accountEmbedHelper.ts';

interface EntitlementEntry {
  entitlementName?: string;
  namespace?: string;
  grantDate?: string;
}

interface FortnitePlayCheck {
  ok: boolean;
  hasAccess: boolean;
  grantUnix: number | null;
}

const REQUEST_TIMEOUT_MS = 10_000;

async function checkFortnitePlayEntitlement(
  accessToken: string,
  accountId: string,
): Promise<FortnitePlayCheck> {
  try {
    const url = `${endpoints.ENTITLEMENTS}/${encodeURIComponent(accountId)}/entitlements?entitlementName=Fortnite_Free`;
    const res = await fetch(url, {
      headers: { Authorization: `bearer ${accessToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, hasAccess: false, grantUnix: null };
    const list = (await res.json()) as EntitlementEntry[];
    if (!Array.isArray(list)) return { ok: false, hasAccess: false, grantUnix: null };
    const entry = list.find(
      (e) => e.entitlementName === 'Fortnite_Free' || e.namespace === 'fn',
    );
    if (!entry) return { ok: true, hasAccess: false, grantUnix: null };
    const grantMs = entry.grantDate ? Date.parse(entry.grantDate) : NaN;
    return {
      ok: true,
      hasAccess: true,
      grantUnix: Number.isFinite(grantMs) ? Math.floor(grantMs / 1000) : null,
    };
  } catch (err) {
    log.epic.warn({ err }, '[grantaccess] Failed checking Fortnite_Free entitlement');
    return { ok: false, hasAccess: false, grantUnix: null };
  }
}

async function requestStoreAccess(
  accessToken: string,
  accountId: string,
): Promise<{ ok: boolean; via: 'storeaccess' | 'grant_access' | null; status: number | null }> {
  // Primary: POST /fortnite/api/storeaccess/v1/request_access/{id}
  try {
    const res = await fetch(`${endpoints.FN_STORE_ACCESS}/${encodeURIComponent(accountId)}`, {
      method: 'POST',
      headers: {
        Authorization: `bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.ok || res.status === 204) {
      return { ok: true, via: 'storeaccess', status: res.status };
    }
    log.epic.warn({ status: res.status }, '[grantaccess] storeaccess/v1/request_access returned non-OK');
  } catch (err) {
    log.epic.warn({ err }, '[grantaccess] storeaccess/v1/request_access failed');
  }

  // Fallback: POST /fortnite/api/game/v2/grant_access/{id}
  try {
    const res = await fetch(`${endpoints.INIT_GRANTACCESS}/${encodeURIComponent(accountId)}`, {
      method: 'POST',
      headers: {
        Authorization: `bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ accountId }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.ok || res.status === 204) {
      return { ok: true, via: 'grant_access', status: res.status };
    }
    return { ok: false, via: null, status: res.status };
  } catch (err) {
    log.epic.warn({ err }, '[grantaccess] game/v2/grant_access fallback failed');
    return { ok: false, via: null, status: null };
  }
}

export async function handleGrantAccessSubcommand(interaction: ChatInputCommandInteraction): Promise<void> {
  const userId = interaction.user.id;
  const locale = interaction.locale;
  const client = interaction.client;

  try {
    const user = await UsuarioInfo.findOne({ id: userId });
    if (!user) throw new Error('User not found');

    const mainAccount = user.deviceAuths.find((acc) => acc.cuentaMain);
    if (!mainAccount) {
      const errorMsg = await translateForUser(userId, 'account.grantaccess.errors.noAccount', undefined, locale);
      const embed = await createGenericErrorEmbed({ message: errorMsg }, interaction);
      await interaction.editReply({ embeds: [embed] });
      return;
    }

    const authorData = await getMainAccountAuthor(userId, {
      accountId: mainAccount.accountId,
      accessToken: mainAccount.accessToken,
      displayName: mainAccount.displayName,
    });

    const apiLocale = locale?.split('-')[0]?.toLowerCase() || 'en';
    const [playCheck, launcherToken] = await Promise.all([
      checkFortnitePlayEntitlement(mainAccount.accessToken, mainAccount.accountId),
      getLauncherToken(mainAccount.accessToken).catch(() => null),
    ]);

    const eulaStatus = launcherToken
      ? await fetchEulaAgreementStatus(launcherToken, mainAccount.accountId, 'fn', apiLocale)
      : null;

    const okEmoji = getEmoji(client, 'success');
    const alertEmoji = getEmoji(client, 'alert');
    const errEmoji = getEmoji(client, 'error');

    const statusSection = await translateForUser(userId, 'account.grantaccess.sections.status', undefined, locale);
    const playLabel = await translateForUser(userId, 'account.grantaccess.labels.play', undefined, locale);
    const eulaLabel = await translateForUser(userId, 'account.grantaccess.labels.eula', undefined, locale);
    const actionLabel = await translateForUser(userId, 'account.grantaccess.labels.action', undefined, locale);
    const activeText = await translateForUser(userId, 'account.grantaccess.labels.active', undefined, locale);
    const missingText = await translateForUser(userId, 'account.grantaccess.labels.missing', undefined, locale);
    const acceptedText = await translateForUser(userId, 'account.grantaccess.labels.accepted', undefined, locale);
    const pendingText = await translateForUser(userId, 'account.grantaccess.labels.pending', undefined, locale);
    const unknownText = await translateForUser(userId, 'account.grantaccess.labels.unknown', undefined, locale);

    const lines: string[] = [];

    if (playCheck.ok && playCheck.hasAccess) {
      const since = playCheck.grantUnix ? ` (<t:${playCheck.grantUnix}:d>)` : '';
      lines.push(`> ${okEmoji} **${playLabel}:** ${activeText}${since}`);
      if (eulaStatus?.state === 'accepted') {
        lines.push(`> ${okEmoji} **${eulaLabel}:** ${acceptedText}`);
      } else if (eulaStatus?.state === 'pending') {
        lines.push(`> ${alertEmoji} **${eulaLabel}:** ${pendingText}`);
      } else {
        lines.push(`> ${alertEmoji} **${eulaLabel}:** ${unknownText}`);
      }

      const desc = [
        await translateForUser(userId, 'account.grantaccess.notNeeded.description', undefined, locale),
        '',
        accountSection(statusSection),
        ...lines,
      ].join('\n');

      await replyWithAccountEmbed(interaction, userId, {
        style: 'info',
        title: await translateForUser(userId, 'account.grantaccess.notNeeded.title', undefined, locale),
        description: desc,
        footerKey: 'brand',
        author: authorData,
      });

      log.epic.info({ userId, displayName: mainAccount.displayName }, 'Grant access not needed (Fortnite_Free present)');
      return;
    }

    // Account does not appear to have Fortnite_Free — request access!
    const requestRes = await requestStoreAccess(mainAccount.accessToken, mainAccount.accountId);
    const recheck = requestRes.ok
      ? await checkFortnitePlayEntitlement(mainAccount.accessToken, mainAccount.accountId)
      : playCheck;

    const grantedNow = requestRes.ok || recheck.hasAccess;
    lines.push(
      `> ${grantedNow ? okEmoji : errEmoji} **${playLabel}:** ${grantedNow ? activeText : missingText}`,
    );
    if (eulaStatus?.state === 'accepted') {
      lines.push(`> ${okEmoji} **${eulaLabel}:** ${acceptedText}`);
    } else if (eulaStatus?.state === 'pending') {
      lines.push(`> ${alertEmoji} **${eulaLabel}:** ${pendingText}`);
    }
    if (requestRes.via) {
      lines.push(`> ${okEmoji} **${actionLabel}:** \`${requestRes.via}\``);
    }

    const titleKey = grantedNow
      ? 'account.grantaccess.success.title'
      : 'account.grantaccess.errors.requestFailedTitle';
    const descKey = grantedNow
      ? 'account.grantaccess.success.description'
      : 'account.grantaccess.errors.requestFailedDesc';

    const desc = [
      await translateForUser(
        userId,
        descKey,
        { displayName: mainAccount.displayName },
        locale,
      ),
      '',
      accountSection(statusSection),
      ...lines,
    ].join('\n');

    await replyWithAccountEmbed(interaction, userId, {
      style: grantedNow ? 'info' : 'error',
      title: await translateForUser(userId, titleKey, undefined, locale),
      description: desc,
      footerKey: 'brand',
      author: authorData,
    });

    log.epic.info(
      { userId, displayName: mainAccount.displayName, grantedNow, via: requestRes.via },
      'Grant access processed',
    );
  } catch (error: unknown) {
    log.epic.error({ error }, 'Error handling grant access subcommand');
    const embed = await createGenericErrorEmbed(error, interaction);
    await interaction.editReply({ embeds: [embed] });
  }
}
