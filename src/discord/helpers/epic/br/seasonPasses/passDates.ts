import axios from 'axios';
import { Endpoints } from '#helpers/core/endpoints.ts';
import type { SeasonPassKind } from './seasonPassCatalog.ts';

interface Flag { eventType: string; activeSince: string; activeUntil: string }
interface State {
  validFrom: string;
  state?: { seasonNumber?: number; seasonDisplayedEnd?: string; seasonEnd?: string };
  activeEvents?: Flag[];
}

export interface PassDates {
  ends: Partial<Record<SeasonPassKind, number>>;
  windows: Map<string, { start: number; end: number }>;
}

export function parsePassDates(states: State[], now: number): PassDates {
  const active = states.filter(s => Date.parse(s.validFrom) <= now)
    .sort((a, b) => Date.parse(b.validFrom) - Date.parse(a.validFrom))[0];
  const windows: PassDates['windows'] = new Map();
  for (const e of active?.activeEvents ?? []) {
    const start = Date.parse(e.activeSince);
    const end = Date.parse(e.activeUntil);
    if (start < end && now < end) windows.set(e.eventType, { start, end });
  }
  const ends: PassDates['ends'] = {};
  const season = active?.state;
  const patterns: Partial<Record<SeasonPassKind, RegExp[]>> = {
    battle: [
      new RegExp(`^EventFlag\\.(?:Mastery)?ProgressionTrack_S${season?.seasonNumber}$`, 'i'),
      /SeasonStartEnd$/i,
    ],
    music: [/^EventFlag\.(?:Event_)?SparksS\d+$/i],
    lego: [/^EventFlag\.(?:Event_)?Juno_S\d+$/i],
    og: [/^EventFlag\.(?:Event_)?(?:Figment|OG)_?S\d+$/i],
  };
  for (const [kind, matches] of Object.entries(patterns)) {
    for (const re of matches) {
      const match = [...windows].find(([name, window]) => window.start <= now && re.test(name));
      if (match) { ends[kind as SeasonPassKind] = match[1].end; break; }
    }
  }
  // Skip the one-year placeholder sometimes sent for the lobby season.
  const fallback = Date.parse(season?.seasonDisplayedEnd || season?.seasonEnd || '');
  if (fallback > now && fallback - now < 180 * 86_400_000) ends.battle ??= fallback;
  return { ends, windows };
}

let cached: { until: number; states: State[] } | undefined;

export async function fetchPassDates(accessToken: string): Promise<PassDates> {
  const now = Date.now();
  if (!cached || cached.until <= now) {
    const result = await axios.get(Endpoints.BR_EVENT_FLAGS, {
      headers: { Authorization: `Bearer ${accessToken}` }, timeout: 7_000,
    });
    const states = result.data?.channels?.['client-events']?.states;
    if (!Array.isArray(states)) throw new Error('Missing calendar');
    cached = { states, until: now + 300_000 };
  }
  return parsePassDates(cached.states, now);
}

export function passWindow(dates: PassDates, kind: SeasonPassKind, flags: string[], personalEnd?: number) {
  const ends = [personalEnd, dates.ends[kind]].filter((n): n is number => n !== undefined);
  let start = 0;
  let unknown = false;
  for (const flag of flags) {
    const time = dates.windows.get(flag);
    if (!time) { unknown = true; continue; }
    start = Math.max(start, time.start);
    ends.push(time.end);
  }
  const deadline = ends.length ? Math.min(...ends) : undefined;
  return { start, deadline, unknown, blocked: deadline !== undefined && start >= deadline };
}
