/**
 * EOS Quest v3 progress reader.
 * Provides:
 *   - XP-only extras for /profile xp (active boosters, dynamic XP booster bucket, bank XP, weekly excess multiplier).
 *   - Tracked/pinned HUD quest IDs for /brquests (resolved against both itemId and templateId).
 */

import axios from 'axios';
import { endpoints } from '#helpers/core/endpoints.ts';
import { createEosConnectSession, EOS_DEPLOYMENT_ID } from '#helpers/epic/auth/eosConnect.ts';
import { getEosUserAgent } from '#helpers/epic/auth/epicUserAgent.ts';
import { log } from '#helpers/core/logger.ts';

export interface ActiveXpBooster {
  templateId: string;
  label: string;
  expiryTime: string | null;
}

export interface DynamicXpDetails {
  bucketXp: number;
  boosterBucketXp: number;
  boosterXpMult: number;
  bankXp: number;
  bankXpMult: number;
  weeklyExcessXpMult: number;
}

export interface EosQuestProgressSummary {
  boosters: ActiveXpBooster[];
  dynamicXp: DynamicXpDetails | null;
  /** Lowercase normalized IDs (includes resolved short templateIds when matched against questProgress.quests). */
  trackedQuestKeys: Set<string>;
}

interface RawQuestProgressResponse {
  accountXp?: {
    boosters?: Array<{ templateId?: string; expiryTime?: string | null }>;
    dynamicXp?: {
      bucketXp?: number;
      boosterBucketXp?: number;
      boosterXpMult?: number;
      bankXp?: number;
      bankXpMult?: number;
      weeklyExcessXpMult?: number;
    };
  };
  questProgress?: {
    trackedQuestIds?: string[];
    quests?: Array<{ itemId?: string; templateId?: string }>;
  };
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function formatXpBoosterLabel(templateId: string): string {
  const cleaned = templateId
    .replace(/^XpBooster:/i, '')
    .replace(/^xpbooster_/i, '')
    .replace(/_/g, ' ')
    .trim();
  if (!cleaned) return templateId;
  return cleaned
    .split(/\s+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function shortTemplateId(templateId: string): string {
  const idx = templateId.indexOf(':');
  return (idx >= 0 ? templateId.slice(idx + 1) : templateId).toLowerCase();
}

export async function fetchEosQuestProgress(
  accountId: string,
  fortniteEg1AccessToken: string,
  timeout = 10_000,
): Promise<EosQuestProgressSummary | null> {
  try {
    const session = await createEosConnectSession(fortniteEg1AccessToken, timeout);
    if (!session) return null;

    const url = `${endpoints.EOS_QUEST_V3}/${EOS_DEPLOYMENT_ID}/progress/account/${encodeURIComponent(accountId)}`;
    const res = await axios.get<RawQuestProgressResponse>(url, {
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
        Accept: 'application/json',
        'User-Agent': getEosUserAgent(),
      },
      timeout,
    });

    const data = res.data;
    if (!data || typeof data !== 'object') return null;

    const boosters: ActiveXpBooster[] = [];
    for (const raw of data.accountXp?.boosters ?? []) {
      if (typeof raw?.templateId !== 'string' || !raw.templateId) continue;
      boosters.push({
        templateId: raw.templateId,
        label: formatXpBoosterLabel(raw.templateId),
        expiryTime: typeof raw.expiryTime === 'string' && raw.expiryTime ? raw.expiryTime : null,
      });
    }

    const rawDyn = data.accountXp?.dynamicXp;
    const dynamicXp: DynamicXpDetails | null = rawDyn && typeof rawDyn === 'object'
      ? {
          bucketXp: num(rawDyn.bucketXp),
          boosterBucketXp: num(rawDyn.boosterBucketXp),
          boosterXpMult: num(rawDyn.boosterXpMult, 1),
          bankXp: num(rawDyn.bankXp),
          bankXpMult: num(rawDyn.bankXpMult, 1),
          weeklyExcessXpMult: num(rawDyn.weeklyExcessXpMult, 1),
        }
      : null;

    const trackedQuestKeys = new Set<string>();
    const rawTracked = Array.isArray(data.questProgress?.trackedQuestIds)
      ? data.questProgress.trackedQuestIds
      : [];

    if (rawTracked.length > 0) {
      const trackedSet = new Set(
        rawTracked
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
          .map((id) => id.toLowerCase()),
      );
      for (const id of trackedSet) {
        trackedQuestKeys.add(id);
        trackedQuestKeys.add(shortTemplateId(id));
      }
      for (const q of data.questProgress?.quests ?? []) {
        const itemId = typeof q?.itemId === 'string' ? q.itemId.toLowerCase() : '';
        const templateId = typeof q?.templateId === 'string' ? q.templateId : '';
        if (itemId && trackedSet.has(itemId) && templateId) {
          trackedQuestKeys.add(templateId.toLowerCase());
          trackedQuestKeys.add(shortTemplateId(templateId));
        }
      }
    }

    return { boosters, dynamicXp, trackedQuestKeys };
  } catch (err: unknown) {
    log.epic.warn({ err: (err as Error)?.message }, '[questProgress] EOS quest v3 fetch failed');
    return null;
  }
}
