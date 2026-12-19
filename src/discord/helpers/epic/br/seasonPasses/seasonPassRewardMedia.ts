/**
 * Season pass reward display data (localized name + dynamic Discord emoji).
 *
 * Icons come from the SlurpDB export (`/api/br/season-passes`, served at `/media/season-passes/…`)
 * or the SlurpDB cosmetics catalog; they are uploaded on demand to the dynamic emoji pool.
 */

import { log } from '#helpers/core/logger.ts';
import { ensureDynamicEmojiFromUrl } from '#helpers/core/emojiService.ts';
import {
  SLURPDB_PUBLIC_BASE,
  ensureSlurpCatalog,
  fetchSlurpJson,
  getSlurpCosmeticByIdSync,
  getSlurpCosmeticImage,
  getSlurpLocalizedName,
  type SlurpCosmetic,
} from '#helpers/core/slurpdbApi.ts';
import type { ClaimedReward } from './seasonPassClaim.ts';

interface ExportedReward {
  offerId: string;
  templateId?: string | null;
  name?: string | null;
  icon?: string | null;
  tileIcon?: string | null;
}

const MEDIA_TTL_MS = 10 * 60 * 1000;
const EMOJI_BUDGET_MS = 4_000;

let media: { byOffer: Map<string, ExportedReward>; loadedAt: number } | null = null;
let mediaInFlight: Promise<Map<string, ExportedReward>> | null = null;

function collectRewards(node: unknown, out: Map<string, ExportedReward>): void {
  if (Array.isArray(node)) {
    for (const child of node) collectRewards(child, out);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const obj = node as Record<string, unknown>;
  if (typeof obj.offerId === 'string' && 'cost' in obj) out.set(obj.offerId, obj as unknown as ExportedReward);
  for (const value of Object.values(obj)) {
    if (value && typeof value === 'object') collectRewards(value, out);
  }
}

async function loadExportedRewards(): Promise<Map<string, ExportedReward>> {
  if (media && Date.now() - media.loadedAt < MEDIA_TTL_MS) return media.byOffer;
  if (!mediaInFlight) {
    mediaInFlight = fetchSlurpJson<unknown>('/api/br/season-passes', 10_000)
      .then((doc) => {
        const byOffer = new Map<string, ExportedReward>();
        collectRewards(doc, byOffer);
        media = { byOffer, loadedAt: Date.now() };
        return byOffer;
      })
      .catch((err) => {
        log.epic.warn({ err: err?.message }, '[battlepass] SlurpDB season pass media unavailable');
        return media?.byOffer ?? new Map<string, ExportedReward>();
      })
      .finally(() => { mediaInFlight = null; });
  }
  return mediaInFlight;
}

function exportedMediaUrl(rel?: string | null): string | null {
  const file = rel?.match(/^icons\/([a-f0-9]{24}\.webp)$/)?.[1];
  return file ? `${SLURPDB_PUBLIC_BASE}/media/season-passes/${file}` : null;
}

/** Emotes in passes are often emoticons/sprays stored under AthenaDance. */
function catalogCosmetic(templateId: string | null | undefined): SlurpCosmetic | null {
  if (!templateId) return null;
  const colon = templateId.indexOf(':');
  const type = colon >= 0 ? templateId.slice(0, colon) : '';
  const slug = (colon >= 0 ? templateId.slice(colon + 1) : templateId).toLowerCase();
  const candidates = [templateId];
  if (type === 'AthenaDance' && slug.startsWith('emoticon_')) candidates.unshift(`AthenaEmoji:${slug}`);
  if (type === 'AthenaDance' && slug.startsWith('spray_')) candidates.unshift(`AthenaSpray:${slug}`);
  for (const id of candidates) {
    const hit = getSlurpCosmeticByIdSync(id);
    if (hit) return hit;
  }
  return null;
}

export interface RewardDisplay {
  emoji: string | null;
  name: string;
}

/**
 * Resolves a localized name and an emoji for every claimed reward. Emoji uploads share a
 * short time budget; anything still uploading shows without an emoji this time.
 */
export async function resolveRewardDisplays(
  rewards: ClaimedReward[],
  lang: string,
  unnamedSongLabel: string,
): Promise<RewardDisplay[]> {
  const [exported] = await Promise.all([
    loadExportedRewards(),
    ensureSlurpCatalog().catch(() => null),
  ]);

  return Promise.all(rewards.map(async (reward) => {
    const extra = exported.get(reward.offerId);
    const templateId = reward.templateId ?? extra?.templateId ?? null;
    const cosmetic = catalogCosmetic(templateId);

    const name = (cosmetic ? getSlurpLocalizedName(cosmetic, lang) : null)
      || reward.name
      || extra?.name
      || (templateId?.startsWith('SparksSong:') ? unnamedSongLabel : null)
      || reward.offerId;

    const imageUrl = (cosmetic ? getSlurpCosmeticImage(cosmetic) : null)
      ?? exportedMediaUrl(extra?.icon)
      ?? exportedMediaUrl(extra?.tileIcon);

    const emoji = imageUrl
      ? await ensureDynamicEmojiFromUrl(`bp_${(templateId ?? reward.offerId).split(':').pop()}`, imageUrl, EMOJI_BUDGET_MS)
      : null;

    return { emoji, name };
  }));
}
