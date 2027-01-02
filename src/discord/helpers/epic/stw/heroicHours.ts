/**
 * Epic Communities client for Save the World Heroic Hours (/overdrive)
 * and official first-party community highlights.
 *
 * Public endpoints — no Epic OAuth token required.
 */

import { Endpoints } from '#helpers/core/endpoints.ts';
import { log } from '#helpers/core/logger.ts';

export interface HeroicHourWindow {
  startUnix: number;
  endUnix: number;
  labelEt: string;
}

export interface HeroicClassSection {
  key: 'soldier' | 'constructor' | 'outlander' | 'ninja';
  title: string;
  bonus: string | null;
  penalty: string | null;
}

export interface HeroicHoursData {
  title: string;
  url: string;
  firstParty: boolean;
  pinned: boolean;
  updatedAt: string | null;
  updatedUnix: number | null;
  intro: string | null;
  scheduleLines: string[];
  nextWindows: HeroicHourWindow[];
  classes: HeroicClassSection[];
}

export interface CommunityHighlight {
  hashId: string;
  title: string;
  slug: string;
  url: string;
  firstParty: boolean;
  publishedAt: string | null;
  publishedUnix: number | null;
  updatedAt: string | null;
}

const CACHE_TTL_MS = 5 * 60_000;
const FETCH_TIMEOUT_MS = 10_000;
const NY_TZ = 'America/New_York';

let heroicCache: { value: HeroicHoursData; expiresAt: number } | null = null;
let highlightsCache: { value: CommunityHighlight[]; expiresAt: number } | null = null;

/**
 * Decodes React Router single-fetch / turbo-stream arrays into plain JS objects.
 */
export function decodeTurboStream(raw: unknown[]): unknown {
  const memo = new Map<number, unknown>();

  const resolve = (idx: unknown): unknown => {
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= raw.length) {
      return idx;
    }
    if (memo.has(idx)) return memo.get(idx);

    const val = raw[idx];
    if (val === null || typeof val !== 'object') return val;

    if (Array.isArray(val)) {
      if (val[0] === 'SingleFetchRedirect') return val;
      if (val[0] === 'D' && typeof val[1] === 'number') {
        return new Date(val[1]).toISOString();
      }
      if (val[0] === 'M' && Array.isArray(val[1])) return val[1];

      const out: unknown[] = [];
      memo.set(idx, out);
      for (const item of val) out.push(resolve(item));
      return out;
    }

    const out: Record<string, unknown> = {};
    memo.set(idx, out);
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      let key = k;
      if (k.startsWith('_')) {
        const keyIdx = Number(k.slice(1));
        const resolvedKey = raw[keyIdx];
        if (typeof resolvedKey === 'string') key = resolvedKey;
      }
      out[key] = resolve(v);
    }
    return out;
  };

  return resolve(0);
}

function stripHtml(input: string): string {
  return input
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&gt;/gi, '>')
    .replace(/&lt;/gi, '<')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function parseIsoUnix(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/**
 * Returns the UTC offset (ms) of America/New_York at the given UTC instant.
 * Positive when NY is behind UTC (e.g. +5h in EST, +4h in EDT).
 */
function getTimeZoneOffsetBehindUtcMs(utcMs: number, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = dtf.formatToParts(new Date(utcMs));
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = Number(p.value);
  }
  const hour = map.hour === 24 ? 0 : (map.hour ?? 0);
  const asUtc = Date.UTC(
    map.year ?? 1970,
    (map.month ?? 1) - 1,
    map.day ?? 1,
    hour,
    map.minute ?? 0,
    map.second ?? 0,
  );
  return utcMs - asUtc;
}

function nyWallClockToUnix(year: number, month: number, day: number, hour24: number, minute = 0): number {
  const naiveUtc = Date.UTC(year, month - 1, day, hour24, minute, 0);
  const offset1 = getTimeZoneOffsetBehindUtcMs(naiveUtc, NY_TZ);
  const guess = naiveUtc + offset1;
  const offset2 = getTimeZoneOffsetBehindUtcMs(guess, NY_TZ);
  return Math.floor((naiveUtc + offset2) / 1000);
}

function getNextSaturdayNyParts(nowMs = Date.now()): { year: number; month: number; day: number } {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: NY_TZ,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = dtf.formatToParts(new Date(nowMs));
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const dow = weekdayMap[map.weekday ?? 'Sun'] ?? 0;
  let daysToSat = (6 - dow + 7) % 7;

  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);

  // If it's already Saturday after the 9 PM ET window ends, roll to next week's Saturday.
  if (daysToSat === 0) {
    const endSecond = nyWallClockToUnix(year, month, day, 21, 0);
    if (Math.floor(nowMs / 1000) >= endSecond) {
      daysToSat = 7;
    }
  }

  const target = new Date(Date.UTC(year, month - 1, day + daysToSat));
  return {
    year: target.getUTCFullYear(),
    month: target.getUTCMonth() + 1,
    day: target.getUTCDate(),
  };
}

function parseHourEt(hourStr: string, mer: string): number {
  let h = Number(hourStr);
  const upper = mer.toUpperCase();
  if (upper === 'PM' && h < 12) h += 12;
  if (upper === 'AM' && h === 12) h = 0;
  return h;
}

function computeNextWindows(scheduleLines: string[], nowMs = Date.now()): HeroicHourWindow[] {
  const { year, month, day } = getNextSaturdayNyParts(nowMs);
  const windows: HeroicHourWindow[] = [];

  for (const line of scheduleLines) {
    const m = line.match(/(\d{1,2})(?::(\d{2}))?\s*(AM|PM)\s*ET\s*[-–]\s*(\d{1,2})(?::(\d{2}))?\s*(AM|PM)\s*ET/i);
    if (!m) continue;
    const startH = parseHourEt(m[1]!, m[3]!);
    const startM = m[2] ? Number(m[2]) : 0;
    const endH = parseHourEt(m[4]!, m[6]!);
    const endM = m[5] ? Number(m[5]) : 0;

    windows.push({
      startUnix: nyWallClockToUnix(year, month, day, startH, startM),
      endUnix: nyWallClockToUnix(year, month, day, endH, endM),
      labelEt: `${m[1]}${m[2] ? `:${m[2]}` : ''} ${m[3]!.toUpperCase()} – ${m[4]}${m[5] ? `:${m[5]}` : ''} ${m[6]!.toUpperCase()} ET`,
    });
  }

  if (windows.length === 0) {
    // Default known Heroic Hours schedule if Epic changes phrasing
    windows.push(
      {
        startUnix: nyWallClockToUnix(year, month, day, 11, 0),
        endUnix: nyWallClockToUnix(year, month, day, 13, 0),
        labelEt: '11 AM – 1 PM ET',
      },
      {
        startUnix: nyWallClockToUnix(year, month, day, 19, 0),
        endUnix: nyWallClockToUnix(year, month, day, 21, 0),
        labelEt: '7 PM – 9 PM ET',
      },
    );
  }

  return windows;
}

function classifyHeading(text: string): HeroicClassSection['key'] | null {
  const lower = text.toLowerCase();
  if (lower.includes('soldier')) return 'soldier';
  if (lower.includes('constructor')) return 'constructor';
  if (lower.includes('outlander')) return 'outlander';
  if (lower.includes('ninja')) return 'ninja';
  return null;
}

function stripLeadingIcon(text: string): string {
  return text.replace(/^[^\p{L}\p{N}]+/u, '').trim();
}

interface CommunityBlock {
  type?: string;
  content?: string;
  items?: CommunityBlock[][];
}

function parseHeroicBlocks(blocks: CommunityBlock[]): {
  intro: string | null;
  scheduleLines: string[];
  classes: HeroicClassSection[];
} {
  let intro: string | null = null;
  const scheduleLines: string[] = [];
  const classes: HeroicClassSection[] = [];
  let current: HeroicClassSection | null = null;

  for (const block of blocks) {
    if (block.type === 'list' && Array.isArray(block.items)) {
      for (const item of block.items) {
        const joined = item
          .map((sub) => (sub.content ? stripHtml(sub.content) : ''))
          .filter(Boolean)
          .join(' ');
        if (joined) scheduleLines.push(joined);
      }
      continue;
    }

    if (block.type !== 'paragraph' || typeof block.content !== 'string') continue;
    const text = stripHtml(block.content);
    if (!text) continue;

    if (!intro && !block.content.includes('<strong>')) {
      intro = text;
      continue;
    }

    const headingKey = block.content.includes('<strong>') ? classifyHeading(text) : null;
    if (headingKey) {
      current = {
        key: headingKey,
        title: text.replace(/[^\p{L}\p{N}\s\-']/gu, '').trim(),
        bonus: null,
        penalty: null,
      };
      classes.push(current);
      continue;
    }

    if (!current) continue;

    const cleaned = stripLeadingIcon(text);
    if (text.startsWith('⚠️')) {
      current.penalty = cleaned;
    } else if (
      (current.key === 'soldier' && /^soldiers?:/i.test(cleaned)) ||
      (current.key === 'constructor' && /^constructors?:/i.test(cleaned)) ||
      (current.key === 'outlander' && /^outlanders?:/i.test(cleaned)) ||
      (current.key === 'ninja' && /^ninjas?:/i.test(cleaned))
    ) {
      current.bonus = cleaned.replace(/^[A-Za-z]+:\s*/i, '');
    }
  }

  return { intro, scheduleLines, classes };
}

export async function fetchHeroicHours(): Promise<HeroicHoursData | null> {
  if (heroicCache && heroicCache.expiresAt > Date.now()) {
    return heroicCache.value;
  }

  try {
    const res = await fetch(Endpoints.COMMUNITIES_HEROIC_HOURS, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      log.api.warn({ status: res.status }, '[heroicHours] Failed fetching Heroic Hours thread');
      return null;
    }

    const raw = (await res.json()) as unknown;
    if (!Array.isArray(raw)) return null;

    const decoded = decodeTurboStream(raw) as {
      thread?: {
        data?: {
          dehydratedState?: {
            queries?: Array<{
              state?: {
                data?: {
                  hashId?: string;
                  title?: string;
                  slug?: string;
                  firstParty?: boolean;
                  pinned?: boolean;
                  updatedAt?: string;
                  paginatedPosts?: Array<{ blocks?: CommunityBlock[] }>;
                };
              };
            }>;
          };
        };
      };
    };

    const thread = decoded?.thread?.data?.dehydratedState?.queries?.[0]?.state?.data;
    if (!thread) return null;

    const blocks = thread.paginatedPosts?.[0]?.blocks ?? [];
    const { intro, scheduleLines, classes } = parseHeroicBlocks(blocks);
    const updatedAt = typeof thread.updatedAt === 'string' ? thread.updatedAt : null;
    const slug = thread.slug ?? 'heroic-hours-every-saturday';
    const hashId = thread.hashId ?? '8jFv';

    const value: HeroicHoursData = {
      title: thread.title ?? 'Heroic Hours Every Saturday',
      url: `${Endpoints.COMMUNITIES_THREAD_BASE}/${slug}/${hashId}`,
      firstParty: Boolean(thread.firstParty),
      pinned: Boolean(thread.pinned),
      updatedAt,
      updatedUnix: parseIsoUnix(updatedAt),
      intro,
      scheduleLines,
      nextWindows: computeNextWindows(scheduleLines),
      classes,
    };

    heroicCache = { value, expiresAt: Date.now() + CACHE_TTL_MS };
    return value;
  } catch (err) {
    log.api.error({ err }, '[heroicHours] Failed to fetch Heroic Hours');
    return null;
  }
}

export async function fetchCommunityHighlights(limit = 8): Promise<CommunityHighlight[] | null> {
  if (highlightsCache && highlightsCache.expiresAt > Date.now()) {
    return highlightsCache.value.slice(0, limit);
  }

  try {
    const res = await fetch(Endpoints.COMMUNITIES_HIGHLIGHTS, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      log.api.warn({ status: res.status }, '[heroicHours] Failed fetching community highlights');
      return null;
    }

    const body = (await res.json()) as {
      items?: Array<{
        hashId?: string;
        title?: string;
        fortniteTitle?: string;
        slug?: string;
        firstParty?: boolean;
        publishedAt?: string;
        updatedAt?: string;
      }>;
    };

    const items = Array.isArray(body?.items) ? body.items : [];
    const official: CommunityHighlight[] = [];
    for (const item of items) {
      if (!item.firstParty || !item.hashId || !item.slug) continue;
      const title = (item.fortniteTitle || item.title || '').trim();
      if (!title) continue;
      const publishedAt = typeof item.publishedAt === 'string' ? item.publishedAt : null;
      official.push({
        hashId: item.hashId,
        title,
        slug: item.slug,
        url: `${Endpoints.COMMUNITIES_THREAD_BASE}/${item.slug}/${item.hashId}`,
        firstParty: true,
        publishedAt,
        publishedUnix: parseIsoUnix(publishedAt),
        updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : null,
      });
    }

    highlightsCache = { value: official, expiresAt: Date.now() + CACHE_TTL_MS };
    return official.slice(0, limit);
  } catch (err) {
    log.api.error({ err }, '[heroicHours] Failed to fetch community highlights');
    return null;
  }
}
