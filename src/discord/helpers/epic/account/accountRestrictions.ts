/**
 * Launcher GraphQL account security (cabinedMode, externalAuths)
 * and KWS parental control effective settings.
 *
 * Only fetches fields not already provided by ACCOUNT_PUBLIC
 * (country, emailVerified, tfaEnabled stay in ACCOUNT_PUBLIC).
 */

import axios from 'axios';
import crypto from 'node:crypto';
import { endpoints } from '#helpers/core/endpoints.ts';
import { log } from '#helpers/core/logger.ts';

const KWS_USER_AGENT = 'EpicGamesLauncher/16.0.0-0+UE5';
const KWS_REQUEST_TIMEOUT_MS = 10_000;

export interface LauncherAccountSecurity {
  cabinedMode: boolean | null;
  externalAuths: string[];
}

export interface KwsParentalSetting {
  namespace: string;
  settingName: string;
  effectiveValue: unknown;
  effectiveSource: string | null;
  denyReason: string | null;
}

const MY_ACCOUNT_QUERY = `
  query MyAccount {
    Account {
      myAccount {
        cabinedMode
        externalAuths {
          type
        }
      }
    }
  }
`;

/**
 * Fetches `cabinedMode` and linked `externalAuths` platform types
 * from Launcher Store GraphQL. Requires a Launcher-scoped `eg1` token.
 */
export async function fetchLauncherAccountSecurity(
  launcherToken: string,
): Promise<LauncherAccountSecurity | null> {
  try {
    const res = await axios.post(
      endpoints.LAUNCHER_GRAPHQL,
      { query: MY_ACCOUNT_QUERY },
      {
        headers: {
          Authorization: `Bearer ${launcherToken}`,
          'Content-Type': 'application/json',
          'User-Agent': KWS_USER_AGENT,
        },
        timeout: KWS_REQUEST_TIMEOUT_MS,
      },
    );

    const account = res.data?.data?.Account?.myAccount;
    if (!account || typeof account !== 'object') return null;

    const cabinedMode =
      typeof account.cabinedMode === 'boolean' ? account.cabinedMode : null;
    const rawAuths = Array.isArray(account.externalAuths) ? account.externalAuths : [];
    const externalAuths = rawAuths
      .map((entry: unknown) =>
        entry && typeof entry === 'object' && 'type' in entry
          ? String((entry as { type?: unknown }).type ?? '').trim()
          : '',
      )
      .filter(Boolean);

    return { cabinedMode, externalAuths };
  } catch (err) {
    log.epic.warn({ err }, 'Failed to fetch Launcher GraphQL account security');
    return null;
  }
}

interface RawKwsEntry {
  namespace?: unknown;
  settingName?: unknown;
  effectiveValue?: unknown;
  effectiveSource?: unknown;
  denyReason?: unknown;
}

async function fetchKwsScope(
  accountId: string,
  launcherToken: string,
  params: Record<string, string>,
): Promise<KwsParentalSetting[] | null> {
  const query = new URLSearchParams(params).toString();
  const url = `${endpoints.KWS_SETTINGS_BASE}/${encodeURIComponent(accountId)}/values?${query}`;

  try {
    const res = await axios.get(url, {
      headers: {
        Authorization: `Bearer ${launcherToken}`,
        'X-Epic-Agent': 'epic-social',
        'X-EPIC-CORRELATION-ID': crypto.randomUUID(),
        'User-Agent': KWS_USER_AGENT,
      },
      timeout: KWS_REQUEST_TIMEOUT_MS,
    });

    const data = res.data;
    const rawList: RawKwsEntry[] = Array.isArray(data)
      ? data
      : Array.isArray(data?.response?.settings)
        ? data.response.settings
        : Array.isArray(data?.settings)
          ? data.settings
          : Array.isArray(data?.values)
            ? data.values
            : [];

    return rawList
      .filter((item): item is RawKwsEntry => Boolean(item && typeof item === 'object'))
      .map((item) => ({
        namespace: String(item.namespace ?? ''),
        settingName: String(item.settingName ?? ''),
        effectiveValue: item.effectiveValue,
        effectiveSource:
          typeof item.effectiveSource === 'string' && item.effectiveSource.length > 0
            ? item.effectiveSource
            : null,
        denyReason:
          typeof item.denyReason === 'string' && item.denyReason.length > 0
            ? item.denyReason
            : null,
      }))
      .filter((item) => item.settingName.length > 0);
  } catch (err) {
    log.epic.warn({ err, scope: params.namespace }, 'Failed to fetch KWS parental settings');
    return null;
  }
}

/**
 * Fetches effective KWS parental control settings for both Fortnite (`game=fn`)
 * and general Epic account scopes. Uses `effectiveValue` / `effectiveSource` /
 * `denyReason` (never `preferredValue`).
 */
export async function fetchKwsParentalSettings(
  accountId: string,
  launcherToken: string,
): Promise<KwsParentalSetting[] | null> {
  const [fnSettings, generalSettings] = await Promise.all([
    fetchKwsScope(accountId, launcherToken, {
      game: 'fn',
      namespace: 'chat,party',
      settingName:
        'text,enhanced-text-reporting,filter-out-mature-language,filter-out-pii,party-joinability,voice,enhanced-voice-reporting',
    }),
    fetchKwsScope(accountId, launcherToken, {
      namespace: 'profile,chat,communications',
      settingName: 'require-pin-to-add-friend,curtain-tower',
    }),
  ]);

  if (!fnSettings && !generalSettings) return null;

  const merged = [...(fnSettings ?? []), ...(generalSettings ?? [])];
  return merged.length > 0 ? merged : null;
}

/**
 * Fetches age gate requirement status from Epic Account Service.
 * Works with Game `eg1` or Launcher `eg1` tokens.
 */
export async function fetchAccountAgeGate(
  accessToken: string,
): Promise<boolean | null> {
  try {
    const res = await axios.get<{ ageGateRequired?: unknown }>(
      endpoints.ACCOUNT_AGE_GATE,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'User-Agent': KWS_USER_AGENT,
        },
        timeout: KWS_REQUEST_TIMEOUT_MS,
      },
    );
    return typeof res.data?.ageGateRequired === 'boolean'
      ? res.data.ageGateRequired
      : null;
  } catch (err) {
    log.epic.warn({ err }, 'Failed to fetch account ageGate status');
    return null;
  }
}

export interface FortnitePrivacyStatus {
  optOutOfPublicLeaderboards: boolean | null;
}

/**
 * Fetches Fortnite privacy settings (`optOutOfPublicLeaderboards`).
 * Works with Game `eg1` tokens.
 */
export async function fetchFortnitePrivacy(
  accessToken: string,
  accountId: string,
): Promise<FortnitePrivacyStatus | null> {
  try {
    const res = await axios.get<{ optOutOfPublicLeaderboards?: unknown }>(
      `${endpoints.FN_PRIVACY_ACCOUNT}/${encodeURIComponent(accountId)}`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'User-Agent': KWS_USER_AGENT,
        },
        timeout: KWS_REQUEST_TIMEOUT_MS,
      },
    );
    return {
      optOutOfPublicLeaderboards:
        typeof res.data?.optOutOfPublicLeaderboards === 'boolean'
          ? res.data.optOutOfPublicLeaderboards
          : null,
    };
  } catch (err) {
    log.epic.warn({ err }, 'Failed to fetch Fortnite privacy settings');
    return null;
  }
}

export const DEFAULT_EULA_KEYS = [
  'fn',
  'epicgames_tos',
  'egstore',
  'uefn',
  'unreal_engine',
  'fallguys',
] as const;

export type EulaAgreementState = 'accepted' | 'pending' | 'notFound' | 'error';

export interface EulaAgreementStatus {
  key: string;
  state: EulaAgreementState;
  version: number | null;
  title: string | null;
}

/**
 * Checks whether a single EULA agreement key is pending (HTTP 200),
 * accepted (HTTP 204), or not found (HTTP 404).
 */
export async function fetchEulaAgreementStatus(
  launcherToken: string,
  accountId: string,
  key: string,
  locale = 'en',
): Promise<EulaAgreementStatus> {
  const safeKey = key.trim().toLowerCase();
  try {
    const res = await axios.get(
      `${endpoints.EULA_AGREEMENTS_BASE}/${encodeURIComponent(safeKey)}/account/${encodeURIComponent(accountId)}?locale=${encodeURIComponent(locale)}`,
      {
        headers: {
          Authorization: `Bearer ${launcherToken}`,
          'User-Agent': KWS_USER_AGENT,
        },
        timeout: KWS_REQUEST_TIMEOUT_MS,
        validateStatus: () => true,
      },
    );

    if (res.status === 204) {
      return { key: safeKey, state: 'accepted', version: null, title: null };
    }
    if (res.status === 200 && res.data && typeof res.data === 'object') {
      const data = res.data as Record<string, unknown>;
      return {
        key: safeKey,
        state: 'pending',
        version: typeof data.version === 'number' ? data.version : null,
        title: typeof data.title === 'string' && data.title.length > 0 ? data.title : null,
      };
    }
    if (res.status === 404) {
      return { key: safeKey, state: 'notFound', version: null, title: null };
    }
    return { key: safeKey, state: 'error', version: null, title: null };
  } catch (err) {
    log.epic.warn({ err, key: safeKey }, 'Failed to fetch EULA agreement status');
    return { key: safeKey, state: 'error', version: null, title: null };
  }
}

export interface EpicWalletSummary {
  walletBalance: string | null;
  epicRewardsBalance: string | null;
  couponsCount: number | null;
}

/**
 * Fetches Epic Games Store wallet balance, Epic Rewards balance, and coupon count.
 * Requires a Launcher-scoped `eg1` token (Game `eg1` returns 401).
 */
export async function fetchEpicWallet(
  launcherToken: string,
): Promise<EpicWalletSummary | null> {
  try {
    const res = await axios.get<{
      wallet?: { balance?: unknown } | null;
      epicRewards?: { balance?: unknown } | null;
      coupons?: { count?: unknown } | null;
    }>(`${endpoints.EGS_WALLET}?locale=en-US&store=EGS`, {
      headers: {
        Authorization: `Bearer ${launcherToken}`,
        'User-Agent': KWS_USER_AGENT,
      },
      timeout: KWS_REQUEST_TIMEOUT_MS,
    });

    const data = res.data;
    if (!data || typeof data !== 'object') return null;

    const walletBalance =
      typeof data.wallet?.balance === 'string' && data.wallet.balance.length > 0
        ? data.wallet.balance
        : null;
    const epicRewardsBalance =
      typeof data.epicRewards?.balance === 'string' && data.epicRewards.balance.length > 0
        ? data.epicRewards.balance
        : null;
    const couponsCount =
      typeof data.coupons?.count === 'number' && Number.isFinite(data.coupons.count)
        ? data.coupons.count
        : null;

    if (walletBalance === null && epicRewardsBalance === null && couponsCount === null) {
      return null;
    }

    return { walletBalance, epicRewardsBalance, couponsCount };
  } catch (err) {
    log.epic.warn({ err }, 'Failed to fetch Epic wallet summary');
    return null;
  }
}
