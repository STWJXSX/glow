/**
 * Battle Royale seasonal accolades via EOS Inventory v3.
 * Uses EOS Connect token (productUserId, NOT Epic accountId) and `%2Fbr`.
 */

import axios from 'axios';
import { endpoints } from '#helpers/core/endpoints.ts';
import { createEosConnectSession, EOS_DEPLOYMENT_ID } from '#helpers/epic/auth/eosConnect.ts';
import { getEosUserAgent } from '#helpers/epic/auth/epicUserAgent.ts';
import { log } from '#helpers/core/logger.ts';

export interface BrAccoladeEntry {
  rawName: string;
  label: string;
  count: number;
}

export interface BrAccoladesSummary {
  season: number;
  uniqueCount: number;
  totalEarned: number;
  pendingCount: number;
  pinnedName: string | null;
  top: BrAccoladeEntry[];
}

function parseInventoryJson(raw: unknown): Record<string, any> | null {
  if (raw && typeof raw === 'object') return raw as Record<string, any>;
  if (typeof raw !== 'string') return null;

  try {
    return JSON.parse(raw) as Record<string, any>;
  } catch {
    // Epic returns backslash-escaped JSON strings inside inventory.contents.
    try {
      const unescaped = raw.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      return JSON.parse(unescaped) as Record<string, any>;
    } catch {
      return null;
    }
  }
}

export function formatAccoladeName(raw: string): string {
  const withoutPrefix = raw.replace(/^Accolade_(?:[A-Za-z]+_)?(?:[A-Za-z]+_)?/, '');
  const spaced = withoutPrefix
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim();
  return spaced || raw;
}

function extractSeasonNumber(key: string): number {
  const match = key.match(/accoladecollection(\d+)$/);
  return match ? Number(match[1]) : 0;
}

export async function fetchBrAccolades(fortniteEg1AccessToken: string): Promise<BrAccoladesSummary | null> {
  try {
    const session = await createEosConnectSession(fortniteEg1AccessToken);
    if (!session) return null;

    const invUrl = `${endpoints.EOS_INVENTORY_V3}/${EOS_DEPLOYMENT_ID}/players/${encodeURIComponent(session.productUserId)}/%2Fbr`;
    const invRes = await axios.get<{ inventory?: { contents?: Record<string, unknown> } }>(invUrl, {
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
        Accept: 'application/json',
        'User-Agent': getEosUserAgent(),
      },
      timeout: 10_000,
    });

    const contents = invRes.data?.inventory?.contents;
    if (!contents || typeof contents !== 'object') return null;

    const keys = Object.keys(contents)
      .filter((k) => /^\/accoladecollection\d+$/.test(k))
      .sort((a, b) => extractSeasonNumber(b) - extractSeasonNumber(a));

    const latestKey = keys[0];
    if (!latestKey) return null;

    const parsed = parseInventoryJson(contents[latestKey]);
    const componentData = parsed?.pfwaccoladecollection_module?.fortcontrollercomponent_accoladecollection?.data;
    if (!componentData || typeof componentData !== 'object') return null;

    const achievedObj = componentData.accoladecollection_achievedaccolades?.data;
    const entries: BrAccoladeEntry[] = [];
    let totalEarned = 0;

    if (achievedObj && typeof achievedObj === 'object') {
      for (const value of Object.values(achievedObj) as Array<{ accoladeName?: string; accoladeCount?: number }>) {
        const name = typeof value?.accoladeName === 'string' ? value.accoladeName : null;
        const count = typeof value?.accoladeCount === 'number' ? value.accoladeCount : 0;
        if (!name || count <= 0) continue;
        totalEarned += count;
        entries.push({
          rawName: name,
          label: formatAccoladeName(name),
          count,
        });
      }
    }

    entries.sort((a, b) => b.count - a.count);

    const pendingList = componentData.accoladecollection_unacknowledgedaccolades?.data?.accoladeNames;
    const pendingCount = Array.isArray(pendingList) ? pendingList.length : 0;

    const rawPinned = componentData.accoladecollection_pinnedaccolade?.data?.accoladeName;
    const pinnedName =
      typeof rawPinned === 'string' && rawPinned.length > 0 && rawPinned !== 'None'
        ? formatAccoladeName(rawPinned)
        : null;

    return {
      season: extractSeasonNumber(latestKey),
      uniqueCount: entries.length,
      totalEarned,
      pendingCount,
      pinnedName,
      top: entries.slice(0, 3),
    };
  } catch (err: unknown) {
    log.epic.warn({ err: (err as Error)?.message }, '[brAccolades] EOS inventory fetch failed');
    return null;
  }
}
