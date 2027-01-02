import axios from 'axios';
import crypto from 'node:crypto';
import { endpoints } from '#helpers/core/endpoints.ts';

export interface EosSocialBanEntry {
  startsAt: string | null;
  endsAt: string | null;
  durationSeconds: number | null;
  features: string[];
  acked: boolean | null;
}

export interface EosSocialBanStatus {
  bans: EosSocialBanEntry[];
  warnings: EosSocialBanEntry[];
}

export interface FortniteSanctionFlags {
  activeSanctions: boolean;
  fnEntitlementBan: boolean;
  epicSocialBan: boolean;
  fnMatchmakingBan: boolean;
}

export interface LightswitchFortniteStatus {
  banned?: boolean;
  allowedActions?: string[];
  status?: string;
  message?: string;
}

interface CommonCoreBanStatus {
  bBanHasStarted?: boolean;
  banDurationDays?: number;
  banStartTimeUtc?: string;
}

const EOS_SANCTIONS_ACTIVE = 'https://api.epicgames.dev/sanctions/v1/productUser';

export function isActiveCommonCoreMatchmakingBan(banStatus?: CommonCoreBanStatus | null): boolean {
  if (!banStatus?.bBanHasStarted) return false;
  const days = Number(banStatus.banDurationDays ?? 0);
  if (days <= 0) return false;
  const startRaw = banStatus.banStartTimeUtc;
  if (!startRaw) return true;
  const startMs = Date.parse(startRaw);
  if (Number.isNaN(startMs)) return true;
  return Date.now() < startMs + days * 86_400_000;
}

export async function fetchFortniteLightswitchStatus(
  accessToken: string,
): Promise<LightswitchFortniteStatus | null> {
  const { data } = await axios.get<LightswitchFortniteStatus>(endpoints.LIGHTSWITCH_STATUS, {
    headers: {
      Authorization: `bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    timeout: 10_000,
  });
  return data ?? null;
}

export async function fetchEosActiveSanctionActions(accessToken: string, accountId: string): Promise<string[]> {
  try {
    const { data } = await axios.get<{ elements?: Array<{ action?: string }> }>(
      `${EOS_SANCTIONS_ACTIVE}/${accountId}/active`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
        timeout: 8_000,
      },
    );
    if (!Array.isArray(data?.elements)) return [];
    return data.elements.map((e) => e.action).filter((a): a is string => typeof a === 'string' && a.length > 0);
  } catch {
    return [];
  }
}

export function deriveFortniteSanctionFlags(
  commonAttributes: Record<string, unknown> | undefined,
  lightswitch: LightswitchFortniteStatus | null,
  eosSanctionActions: string[] = [],
): FortniteSanctionFlags {
  const banStatus = commonAttributes?.ban_status as CommonCoreBanStatus | undefined;
  const profileMatchmakingBan = isActiveCommonCoreMatchmakingBan(banStatus);

  const eos = new Set(eosSanctionActions);
  const allowed = new Set((lightswitch?.allowedActions ?? []).map((a) => a.toUpperCase()));
  const lsBanned = lightswitch?.banned === true;

  const fnEntitlementBan = lsBanned || eos.has('fnEntitlementBan');
  const epicSocialBan = eos.has('epicSocialBan');
  const lightswitchMatchmakingBan = allowed.size > 0 && !allowed.has('PLAY');
  const fnMatchmakingBan =
    profileMatchmakingBan || eos.has('fnMatchmakingBan') || lightswitchMatchmakingBan;

  const activeSanctions =
    fnEntitlementBan || epicSocialBan || fnMatchmakingBan || eos.size > 0;

  return {
    activeSanctions,
    fnEntitlementBan,
    epicSocialBan,
    fnMatchmakingBan,
  };
}

export async function fetchFortniteSanctionFlags(
  accessToken: string,
  accountId: string,
  commonAttributes?: Record<string, unknown>,
): Promise<FortniteSanctionFlags> {
  const [lightswitch, eosActions] = await Promise.all([
    fetchFortniteLightswitchStatus(accessToken).catch(() => null),
    fetchEosActiveSanctionActions(accessToken, accountId),
  ]);
  return deriveFortniteSanctionFlags(commonAttributes, lightswitch, eosActions);
}

function normalizeEosBanEntry(raw: unknown): EosSocialBanEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const nameObj =
    item.name && typeof item.name === 'object' ? (item.name as Record<string, unknown>) : null;
  const rawFeatures = Array.isArray(nameObj?.features)
    ? nameObj.features
    : Array.isArray(item.features)
      ? item.features
      : [];
  const features = rawFeatures
    .map((f) => String(f ?? '').trim())
    .filter(Boolean);

  return {
    startsAt: typeof item.starts_at === 'string' && item.starts_at.length > 0 ? item.starts_at : null,
    endsAt: typeof item.ends_at === 'string' && item.ends_at.length > 0 ? item.ends_at : null,
    durationSeconds:
      typeof item.duration_s === 'number' && Number.isFinite(item.duration_s)
        ? item.duration_s
        : null,
    features,
    acked: typeof item.acked === 'boolean' ? item.acked : null,
  };
}

/**
 * Fetches social bans and warnings from EOS Ban v1 (`GET /epic/ban/v1/{accountId}`).
 * Requires a Launcher-scoped `eg1` token.
 */
export async function fetchEosSocialBans(
  launcherToken: string,
  accountId: string,
): Promise<EosSocialBanStatus | null> {
  try {
    const { data } = await axios.get<{ bans?: unknown; warnings?: unknown }>(
      `${endpoints.EOS_BAN_V1}/${encodeURIComponent(accountId)}`,
      {
        headers: {
          Authorization: `Bearer ${launcherToken}`,
          'X-Epic-Agent': 'epic-social',
          'X-EPIC-CORRELATION-ID': crypto.randomUUID(),
          'User-Agent': 'EpicGamesLauncher/16.0.0-0+UE5',
        },
        timeout: 8_000,
      },
    );

    const bans = Array.isArray(data?.bans)
      ? data.bans.map(normalizeEosBanEntry).filter((x): x is EosSocialBanEntry => x !== null)
      : [];
    const warnings = Array.isArray(data?.warnings)
      ? data.warnings.map(normalizeEosBanEntry).filter((x): x is EosSocialBanEntry => x !== null)
      : [];

    return { bans, warnings };
  } catch {
    return null;
  }
}

/**
 * Fetches social bans and warnings from `social-ban-public-service-prod`
 * (`GET /socialban/api/public/v1/{accountId}`). Works with Game `eg1` tokens.
 */
export async function fetchSocialBanPublicService(
  accessToken: string,
  accountId: string,
): Promise<EosSocialBanStatus | null> {
  try {
    const { data } = await axios.get<{ bans?: unknown; warnings?: unknown }>(
      `${endpoints.SOCIAL_BAN_V1}/${encodeURIComponent(accountId)}`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'User-Agent': 'EpicGamesLauncher/16.0.0-0+UE5',
        },
        timeout: 8_000,
      },
    );

    const bans = Array.isArray(data?.bans)
      ? data.bans.map(normalizeEosBanEntry).filter((x): x is EosSocialBanEntry => x !== null)
      : [];
    const warnings = Array.isArray(data?.warnings)
      ? data.warnings.map(normalizeEosBanEntry).filter((x): x is EosSocialBanEntry => x !== null)
      : [];

    return { bans, warnings };
  } catch {
    return null;
  }
}

function dedupeBanEntries(entries: EosSocialBanEntry[]): EosSocialBanEntry[] {
  const seen = new Set<string>();
  const out: EosSocialBanEntry[] = [];
  for (const entry of entries) {
    const key = `${entry.startsAt ?? ''}|${entry.endsAt ?? ''}|${entry.features.join(',')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

/** Merges and deduplicates social ban/warning results from EOS Ban v1 and social-ban public service. */
export function mergeSocialBanStatuses(
  primary: EosSocialBanStatus | null,
  secondary: EosSocialBanStatus | null,
): EosSocialBanStatus | null {
  if (!primary && !secondary) return null;
  return {
    bans: dedupeBanEntries([...(primary?.bans ?? []), ...(secondary?.bans ?? [])]),
    warnings: dedupeBanEntries([...(primary?.warnings ?? []), ...(secondary?.warnings ?? [])]),
  };
}
