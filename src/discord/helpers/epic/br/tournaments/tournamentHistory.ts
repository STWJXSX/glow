/**
 * Results of an account in every known tournament of a region.
 *
 * Epic answers per tournament and only to the player's own session, and it lists just the current
 * season. Older ones come from PAST_TOURNAMENTS and from the ones stored while they were listed.
 */

import axios from 'axios';
import { Endpoints } from '#helpers/core/endpoints.ts';
import { log } from '#helpers/core/logger.ts';
import TournamentEvent from '#models/TournamentEvent.ts';
import TournamentHistory from '#models/TournamentHistory.ts';
import { PAST_TOURNAMENTS } from './pastTournaments.ts';

export const TOURNAMENT_REGIONS = ['EU', 'NAC', 'NAE', 'NAW', 'BR', 'ASIA', 'ME', 'OCE'] as const;
export type TournamentRegion = (typeof TOURNAMENT_REGIONS)[number];

export interface TournamentMatch {
  endedAt: number;
  placement: number | null;
  eliminations: number;
  seconds: number;
  won: boolean;
}

export interface TournamentResult {
  /** Event id without prefix and region. */
  name: string;
  windowId: string;
  displayId: string;
  rank: number;
  /** 0 is the best, 1 the worst. */
  percentile: number;
  points: number;
  teammates: string[];
  matches: TournamentMatch[];
}

export interface TournamentHistoryView {
  region: TournamentRegion;
  /** Newest first. */
  results: TournamentResult[];
  /** Epic did not answer for some tournaments: the next run asks for them. */
  partial: boolean;
}

type Account = { accountId: string; accessToken: string };
interface EpicEvent {
  eventId: string;
  displayDataId?: string;
  beginTime?: string;
  endTime?: string;
  eventWindows?: { beginTime: string; endTime: string }[];
}

const CONCURRENCY = 8;
const DEADLINE_MS = 90_000;
/** Scores can still be corrected right after a tournament ends. */
const SETTLED_MS = 24 * 60 * 60_000;

const SUFFIX = new RegExp(`_(${TOURNAMENT_REGIONS.join('|')})$`);

/** The region in most of the tokens of the player: Epic does not say which one they use. */
export function guessRegion(tokens: readonly string[]): TournamentRegion {
  const seen = new Map<TournamentRegion, number>();
  for (const token of tokens) {
    const region = token.match(SUFFIX)?.[1] as TournamentRegion | undefined;
    if (region) seen.set(region, (seen.get(region) ?? 0) + 1);
  }
  return [...seen].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'EU';
}

export function parseResults(name: string, displayId: string, accountId: string, entries: any): TournamentResult[] {
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry): TournamentResult[] => {
    const matches = (entry.sessionHistory ?? []).map((session: any): TournamentMatch => ({
      endedAt: Date.parse(session.endTime),
      placement: session.trackedStats?.PLACEMENT_STAT_INDEX ?? null,
      eliminations: session.trackedStats?.TEAM_ELIMS_STAT_INDEX ?? 0,
      seconds: session.trackedStats?.TIME_ALIVE_STAT ?? 0,
      won: (session.trackedStats?.VICTORY_ROYALE_STAT ?? 0) > 0,
    })).filter((match: TournamentMatch) => Number.isFinite(match.endedAt))
      .sort((a: TournamentMatch, b: TournamentMatch) => a.endedAt - b.endedAt);
    if (!matches.length) return [];
    return [{
      name, displayId, matches,
      windowId: entry.scoreKey?.eventWindowId ?? entry.eventWindowId ?? name,
      rank: entry.rank ?? 0, percentile: entry.percentile ?? 1, points: entry.pointsEarned ?? 0,
      teammates: (entry.teamAccountIds ?? []).filter((id: string) => id !== accountId),
    }];
  });
}

export const resultDate = (result: TournamentResult): number => result.matches.at(-1)!.endedAt;

const headers = (account: Account) => ({ Authorization: `Bearer ${account.accessToken}` });

async function listedEvents(account: Account, region: TournamentRegion): Promise<{ tokens: string[]; events: EpicEvent[] }> {
  const { data } = await axios.get(`${Endpoints.BR_TOURNAMENTS_DOWNLOAD}/${account.accountId}`, {
    params: { region, platform: 'Windows', teamAccountIds: account.accountId },
    headers: headers(account), timeout: 20_000,
  });
  return { tokens: data?.player?.tokens ?? [], events: data?.events ?? [] };
}

/** `undefined` when Epic could not answer; an empty list when the account did not play it. */
async function fetchResults(account: Account, region: TournamentRegion, name: string, displayId: string) {
  const eventId = encodeURIComponent(`epicgames_${name}_${region}`);
  const url = `${Endpoints.BR_TOURNAMENTS.replace(/\/data$/, '')}/${eventId}/history/${account.accountId}`;
  try {
    const { data } = await axios.get(url, { headers: headers(account), timeout: 12_000 });
    return parseResults(name, displayId, account.accountId, data);
  } catch (error: any) {
    const status = error?.response?.status;
    // It never existed in this region, or it kept no leaderboard.
    if (status === 404 || status === 400) return [];
    if (status === 401 || status === 403) throw error;
    return undefined;
  }
}

export async function loadTournamentHistory(account: Account, chosen?: TournamentRegion | null): Promise<TournamentHistoryView> {
  const now = Date.now();
  let listed = await listedEvents(account, chosen ?? 'EU');
  const region = chosen ?? guessRegion(listed.tokens);
  if (!chosen && region !== 'EU') listed = await listedEvents(account, region);

  const [stored, archive] = await Promise.all([
    TournamentHistory.findOne({ accountId: account.accountId, region }).lean(),
    TournamentEvent.find({}).lean(),
  ]);

  const displayIds = new Map<string, string>(Object.entries(PAST_TOURNAMENTS));
  for (const event of archive) displayIds.set(event.name, event.displayId);
  const open = new Set<string>();
  const upcoming = new Set<string>();
  const news: { name: string; displayId: string }[] = [];
  for (const event of listed.events) {
    if (!event.eventId?.startsWith('epicgames_') || !event.eventId.endsWith(`_${region}`)) continue;
    const name = event.eventId.slice('epicgames_'.length, -region.length - 1);
    const displayId = (event.displayDataId ?? '').trim().toLowerCase();
    if (displayIds.get(name) !== displayId) news.push({ name, displayId });
    displayIds.set(name, displayId);
    const windows = event.eventWindows ?? [];
    const begin = Math.min(...windows.map((window) => Date.parse(window.beginTime)));
    const end = Math.max(...windows.map((window) => Date.parse(window.endTime)));
    if (begin > now) upcoming.add(name);
    else if (!(end < now - SETTLED_MS)) open.add(name);
  }
  if (news.length) {
    await TournamentEvent.bulkWrite(news.map(({ name, displayId }) => ({
      updateOne: { filter: { name }, update: { $set: { displayId } }, upsert: true },
    })), { ordered: false }).catch((error) => log.epic.warn({ error: error?.message }, '[Tournaments] Could not store new events'));
  }

  const checked = new Set(stored?.checked ?? []);
  const queue = [...displayIds.keys()].filter((name) => !checked.has(name) && !upcoming.has(name));
  const settled: TournamentResult[] = [...stored?.results ?? []];
  const current: TournamentResult[] = [];
  const done: string[] = [];
  let failed = 0;
  const worker = async () => {
    while (queue.length && Date.now() - now < DEADLINE_MS) {
      const name = queue.shift()!;
      const found = await fetchResults(account, region, name, displayIds.get(name) ?? '');
      if (!found) { failed++; continue; }
      if (open.has(name)) { current.push(...found); continue; }
      settled.push(...found);
      done.push(name);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  if (done.length) {
    await TournamentHistory.updateOne({ accountId: account.accountId, region }, {
      $set: { results: settled, checked: [...checked, ...done] },
    }, { upsert: true }).catch((error) => log.epic.warn({ error: error?.message }, '[Tournaments] Could not store the history'));
  }

  return {
    region, partial: failed > 0 || queue.length > 0,
    results: [...settled, ...current].sort((a, b) => resultDate(b) - resultDate(a)),
  };
}
