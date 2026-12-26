/**
 * Battle Royale stats for /profile br: Epic statsv2 (lifetime + current season, split by input and
 * squad size) and Habanero ranked progress. Parsing mirrors SlurpDB's epicStatsParser so the bot
 * and the web count the same playlists.
 */

import axios from 'axios';
import { Endpoints } from '#helpers/core/endpoints.ts';
import { log } from '#helpers/core/logger.ts';

export type BrInput = 'keyboardmouse' | 'gamepad' | 'touch';
export type BrInputFilter = 'all' | BrInput;
export type BrSquad = 'solo' | 'duo' | 'trio' | 'squad';

export const BR_INPUTS: readonly BrInput[] = ['keyboardmouse', 'gamepad', 'touch'];
export const BR_SQUADS: readonly BrSquad[] = ['solo', 'duo', 'trio', 'squad'];

export interface BrAcc {
  wins: number;
  kills: number;
  matches: number;
  minutes: number;
}

export interface BrBreakdown {
  total: BrAcc;
  squads: Record<BrSquad, BrAcc>;
}

export type BrStatsByInput = Record<BrInputFilter, BrBreakdown>;

export interface BrStatsResult {
  /** null = Epic returned no data (stats hidden or account never played). */
  lifetime: BrStatsByInput | null;
  season: BrStatsByInput | null;
  lastPlayed: number | null;
}

const STAT_KEY_RE =
  /^br_(placetop1|kills|matchesplayed|minutesplayed|lastmodified)_([a-z]+)_m0_playlist_(.+)$/;

// Same exclusions as SlurpDB: bots, Creative, LEGO, Festival, Racing, Ballistic, PvE.
const EXCLUDED_PLAYLIST_RE =
  /(?:^|_)(?:bots|playground\w*|creative\w*|battlelab\w*|papaya\w*|delmar\w*|feral\w*|ballistic|sparks\w*|festival\w*|juno\w*|lego\w*|pve|campaign|tutorial|lfg|warmups?)(?:_|$)/;

function emptyAcc(): BrAcc {
  return { wins: 0, kills: 0, matches: 0, minutes: 0 };
}

function emptyBreakdown(): BrBreakdown {
  return { total: emptyAcc(), squads: { solo: emptyAcc(), duo: emptyAcc(), trio: emptyAcc(), squad: emptyAcc() } };
}

function squadOf(playlist: string): BrSquad | null {
  if (playlist.includes('solo')) return 'solo';
  if (playlist.includes('duo')) return 'duo';
  if (playlist.includes('trio')) return 'trio';
  if (playlist.includes('squad')) return 'squad';
  return null;
}

export function kd(acc: BrAcc): number {
  if (acc.matches <= 0) return 0;
  return acc.kills / Math.max(1, acc.matches - acc.wins);
}

export function winRate(acc: BrAcc): number {
  return acc.matches > 0 ? (acc.wins / acc.matches) * 100 : 0;
}

/** Parses a statsv2 `stats` object. Returns null when there is no BR data at all. */
export function parseBrStats(
  stats: Record<string, unknown> | null | undefined,
): { byInput: BrStatsByInput; lastPlayed: number | null } | null {
  if (!stats || typeof stats !== 'object') return null;
  const byInput: BrStatsByInput = {
    all: emptyBreakdown(),
    keyboardmouse: emptyBreakdown(),
    gamepad: emptyBreakdown(),
    touch: emptyBreakdown(),
  };
  let lastPlayed = 0;
  let any = false;

  for (const [rawKey, rawValue] of Object.entries(stats)) {
    if (typeof rawValue !== 'number' || !Number.isFinite(rawValue) || rawValue <= 0) continue;
    const m = STAT_KEY_RE.exec(rawKey.toLowerCase());
    if (!m) continue;
    const [, type, input, playlist] = m as unknown as [string, string, string, string];
    if (EXCLUDED_PLAYLIST_RE.test(playlist)) continue;
    if (type === 'lastmodified') {
      lastPlayed = Math.max(lastPlayed, rawValue);
      continue;
    }
    if (!(BR_INPUTS as readonly string[]).includes(input)) continue;

    const field: keyof BrAcc =
      type === 'placetop1' ? 'wins' : type === 'kills' ? 'kills' : type === 'matchesplayed' ? 'matches' : 'minutes';
    const squad = squadOf(playlist);
    for (const bucket of [byInput.all, byInput[input as BrInput]]) {
      bucket.total[field] += rawValue;
      if (squad) bucket.squads[squad][field] += rawValue;
    }
    any = true;
  }

  return any ? { byInput, lastPlayed: lastPlayed > 0 ? lastPlayed * 1000 : null } : null;
}

async function fetchStats(accountId: string, accessToken: string, startTime?: number): Promise<Record<string, unknown> | null> {
  const url = `${Endpoints.BR_STATS_V2}/account/${accountId}${startTime ? `?startTime=${startTime}` : ''}`;
  const res = await axios.get(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    timeout: 10_000,
    validateStatus: (s) => s === 200 || s === 204,
  });
  if (res.status === 204 || !res.data) return null;
  return (res.data as { stats?: Record<string, unknown> }).stats ?? null;
}

// ── Ranked (Habanero) ────────────────────────────────────────────────────────

const HABANERO_BASE = 'https://fn-service-habanero-live-public.ogs.live.on.epicgames.com/api/v1/games/fortnite';

/** 22-division ladder (since v40.20), Epic's division index is 0-based. */
export const RANK_SLUGS_22 = [
  'bronze_1', 'bronze_2', 'bronze_3',
  'silver_1', 'silver_2', 'silver_3',
  'gold_1', 'gold_2', 'gold_3',
  'platinum_1', 'platinum_2', 'platinum_3',
  'diamond_1', 'diamond_2', 'diamond_3',
  'elite_1', 'elite_2', 'elite_3',
  'champion_1', 'champion_2', 'champion_3',
  'unreal',
] as const;

export type RankSlug = (typeof RANK_SLUGS_22)[number];

const RANK_TIER_LABELS: Record<string, string> = {
  bronze: 'Bronze', silver: 'Silver', gold: 'Gold', platinum: 'Platinum',
  diamond: 'Diamond', elite: 'Elite', champion: 'Champion', unreal: 'Unreal',
};

export function rankLabel(slug: RankSlug): string {
  const [tier, div] = slug.split('_') as [string, string | undefined];
  const name = RANK_TIER_LABELS[tier] ?? tier;
  return div ? `${name} ${['I', 'II', 'III'][Number(div) - 1]}` : name;
}

/** Display order + names for the ranked tracks we show (22-division ladders only). */
const RANKED_TYPES: Array<{ type: string; label: string }> = [
  { type: 'ranked-br-combined', label: 'Battle Royale' },
  { type: 'ranked-br', label: 'Battle Royale' },
  { type: 'ranked-zb', label: 'Zero Build' },
  { type: 'ranked-blastberry-combined', label: 'Reload' },
  { type: 'ranked-figment-build', label: 'OG' },
  { type: 'ranked-figment-nobuild', label: 'OG Zero Build' },
  { type: 'ranked-feral', label: 'Ballistic' },
  { type: 'ranked-squareclub', label: 'Arenas' },
  { type: 'ranked-bling', label: 'Getaway' },
];

export interface RankedRow {
  type: string;
  label: string;
  slug: RankSlug | null;
  progress: number;
  ranking: number | null;
}

export interface RankedResult {
  rows: RankedRow[];
  /** Start of the current BR ranked season (≈ season start), unix seconds. */
  seasonStart: number | null;
}

interface RawTrack { trackguid?: string; trackGuid?: string; rankingType?: string; beginTime?: string; endTime?: string; divisionCount?: number }
interface RawProgress { trackguid?: string; trackGuid?: string; currentDivision?: number; promotionProgress?: number; lastUpdated?: string; currentPlayerRanking?: number }

export async function fetchRanked(accountId: string, accessToken: string): Promise<RankedResult> {
  const headers = { Authorization: `Bearer ${accessToken}` };
  const now = new Date().toISOString();
  const [tracksRes, progressRes] = await Promise.all([
    axios.get(`${HABANERO_BASE}/tracks/query?endsAfter=${encodeURIComponent(now)}`, { headers, timeout: 10_000 }),
    axios.get(`${HABANERO_BASE}/trackprogress/${accountId}`, { headers, timeout: 10_000 }),
  ]);
  const tracks: RawTrack[] = Array.isArray(tracksRes.data) ? tracksRes.data : [];
  const progress: RawProgress[] = Array.isArray(progressRes.data) ? progressRes.data : [];
  const progressByGuid = new Map(progress.map((p) => [String(p.trackguid ?? p.trackGuid ?? ''), p]));
  const nowMs = Date.now();

  const active = tracks.filter((t) => {
    const begin = t.beginTime ? Date.parse(t.beginTime) : 0;
    const end = t.endTime ? Date.parse(t.endTime) : Infinity;
    return begin <= nowMs && nowMs <= end && t.divisionCount === RANK_SLUGS_22.length;
  });

  const rows: RankedRow[] = [];
  const seenLabels = new Set<string>();
  for (const def of RANKED_TYPES) {
    const track = active.find((t) => t.rankingType === def.type);
    if (!track || seenLabels.has(def.label)) continue;
    const p = progressByGuid.get(String(track.trackguid ?? track.trackGuid ?? ''));
    const played = Boolean(p && p.lastUpdated && !p.lastUpdated.startsWith('1970'));
    const isMain = def.type.startsWith('ranked-br');
    if (!played && !isMain) continue;
    seenLabels.add(def.label);
    const div = played ? Math.min(RANK_SLUGS_22.length - 1, Math.max(0, Math.round(p!.currentDivision ?? 0))) : -1;
    rows.push({
      type: def.type,
      label: def.label,
      slug: div >= 0 ? RANK_SLUGS_22[div]! : null,
      progress: played ? Math.max(0, Math.min(1, p!.promotionProgress ?? 0)) : 0,
      ranking: played && typeof p!.currentPlayerRanking === 'number' ? p!.currentPlayerRanking : null,
    });
  }

  const brTrack = active.find((t) => t.rankingType === 'ranked-br-combined') ?? active.find((t) => t.rankingType === 'ranked-br');
  const seasonStart = brTrack?.beginTime ? Math.floor(Date.parse(brTrack.beginTime) / 1000) : null;
  return { rows, seasonStart };
}

/** Everything /profile br needs, fetched in parallel. Each part fails independently. */
export async function fetchBrProfileStats(
  accountId: string,
  accessToken: string,
): Promise<{ stats: BrStatsResult; ranked: RankedResult | null }> {
  const ranked = await fetchRanked(accountId, accessToken).catch((err) => {
    log.epic.warn({ err: (err as Error).message, accountId }, '[profile br] ranked fetch failed');
    return null;
  });

  const [lifetimeRaw, seasonRaw] = await Promise.all([
    fetchStats(accountId, accessToken).catch((err) => {
      log.epic.warn({ err: (err as Error).message, accountId }, '[profile br] lifetime stats failed');
      return null;
    }),
    ranked?.seasonStart
      ? fetchStats(accountId, accessToken, ranked.seasonStart).catch(() => null)
      : Promise.resolve(null),
  ]);

  const lifetime = parseBrStats(lifetimeRaw);
  const season = parseBrStats(seasonRaw);
  return {
    stats: {
      lifetime: lifetime?.byInput ?? null,
      season: season?.byInput ?? null,
      lastPlayed: lifetime?.lastPlayed ?? null,
    },
    ranked,
  };
}
