/** Official names and posters of the tournaments, from the page that the game itself reads. */

import axios from 'axios';
import { log } from '#helpers/core/logger.ts';
import type { SupportedLanguage } from '#helpers/locales/languages.ts';

const PAGE_URL = 'https://fortnitecontent-website-prod07.ol.epicgames.com/content/api/pages/fortnite-game/tournamentinformation';
const TTL_MS = 6 * 60 * 60_000;

export interface TournamentPage { title: string; image: string | null }
export type TournamentPages = Map<string, TournamentPage>;

const cache = new Map<string, { pages: TournamentPages; loadedAt: number }>();

const clean = (value: unknown) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');

export function parseTournamentPages(data: any): TournamentPages {
  const pages: TournamentPages = new Map();
  const rows = [
    ...(data?.tournament_info?.tournaments ?? []),
    ...Object.values(data ?? {}).map((page: any) => page?.tournament_info ?? page),
  ];
  for (const row of rows) {
    const id = clean(row?.tournament_display_id).toLowerCase();
    if (!id) continue;
    const title = clean(row.long_format_title) || clean(`${clean(row.title_line_1)} ${clean(row.title_line_2)}`);
    const image = [row.square_poster_image, row.poster_front_image].find((url) => clean(url).startsWith('https://')) ?? null;
    if (title) pages.set(id, { title, image });
  }
  return pages;
}

export async function loadTournamentPages(lang: SupportedLanguage): Promise<TournamentPages> {
  const cached = cache.get(lang);
  if (cached && Date.now() - cached.loadedAt < TTL_MS) return cached.pages;
  try {
    const { data } = await axios.get(PAGE_URL, { params: { lang }, timeout: 10_000 });
    const pages = parseTournamentPages(data);
    cache.set(lang, { pages, loadedAt: Date.now() });
    return pages;
  } catch (error: any) {
    log.epic.warn({ error: error?.message }, '[Tournaments] Names unavailable');
    return cached?.pages ?? new Map();
  }
}

/** `S25_GalaxyCup4` -> `Galaxy Cup 4`, for the ones without a page. */
export function readableName(name: string): string {
  return name.replace(/^S\d+_/, '')
    .replace(/_?ZB(?=_|$)/, '_ZeroBuild')
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z\d])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/\s+/g, ' ').trim();
}
