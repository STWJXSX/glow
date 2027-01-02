/** What the Crew includes this season and how to manage it in each store, from the page the game itself reads. */

import axios from 'axios';
import { log } from '#helpers/core/logger.ts';
import { Endpoints } from '#helpers/core/endpoints.ts';
import type { SupportedLanguage } from '#helpers/locales/languages.ts';

const TTL_MS = 6 * 60 * 60_000;

export interface CrewPage {
  includes: string[];
  image: string | null;
  /** Steps by store: `cancellation` stops the renewal and `rejoin` turns it back on. */
  steps: Record<'cancellation' | 'rejoin', Record<string, string[]>>;
}

const cache = new Map<string, { page: CrewPage; loadedAt: number }>();
const clean = (value: unknown) => (typeof value === 'string' ? value.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim() : '');

export function parseCrewPage(data: any): CrewPage {
  // After the blank line there is only a "more coming soon".
  const [includes = ''] = String(data?.defaultData?.description ?? '').split(/\n\s*\n/);
  const tile = (data?.itemShopData?.tileEntries ?? []).find((entry: any) => entry?.tileType === 'Subscription');
  const image = clean(tile?.tileData?.itemShopTileImages?.tileImageURL);
  const steps: CrewPage['steps'] = { cancellation: {}, rejoin: {} };
  for (const modal of data?.subModals?.modals ?? []) {
    const byStore = steps[modal?.modalId as keyof CrewPage['steps']];
    if (byStore && modal.platformId && Array.isArray(modal.entries)) byStore[modal.platformId] = modal.entries.map(clean).filter(Boolean);
  }
  // Epic ends the PS5 steps to cancel with one that turns the renewal back on.
  if (steps.cancellation.PlayStation5Store) steps.cancellation.PlayStation5Store.splice(4);
  return { includes: includes.split('\n').map(clean).filter(Boolean), image: image.startsWith('https://') ? image : null, steps };
}

export async function loadCrewPage(lang: SupportedLanguage): Promise<CrewPage | null> {
  const cached = cache.get(lang);
  if (cached && Date.now() - cached.loadedAt < TTL_MS) return cached.page;
  try {
    const { data } = await axios.get(`${Endpoints.BR_NEWS}/crewscreendata`, {
      params: { lang: lang === 'es' ? 'es-ES' : lang }, timeout: 5_000,
    });
    const page = parseCrewPage(data);
    cache.set(lang, { page, loadedAt: Date.now() });
    return page;
  } catch (error: any) {
    log.epic.warn({ error: error?.message }, '[crew] Page not available');
    return cached?.page ?? null;
  }
}
