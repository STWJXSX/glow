import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import exclusivesMap from './map/exclusives.json' with { type: 'json' };

interface LockerExclusivesFile {
  exclusivos?: string[];
  cosmetics?: Array<{ templateId?: string }>;
}

const RIFT_EXCLUSIVES_PATH = path.resolve(
  import.meta.dirname ?? __dirname,
  'map',
  'rift_exclusives.txt',
);

const STORM_SPECIAL_ICONS_DIR = path.resolve(
  import.meta.dirname ?? __dirname,
  'assets',
  'storm',
  'special',
);

/**
 * 14 OG / Golden style rules (from RiftCheckerBot):
 * These cosmetics only count as exclusive (`mythic` gold background) when the
 * player actually owns the specific OG or fully-unlocked variant tag.
 */
const OG_VARIANT_REQUIREMENTS: Record<string, string> = {
  cid_029_athena_commando_f_halloween: 'mat3',        // Pink Ghoul Trooper
  cid_030_athena_commando_m_halloween: 'mat1',        // Purple Skull Trooper
  cid_017_athena_commando_m: 'stage2',                // OG Aerial Assault Trooper
  cid_028_athena_commando_f: 'mat3',                  // OG Renegade Raider
  pickaxe_lockjaw: 'stage2',                          // OG Raider's Revenge
  glider_id_001: 'stage2',                            // OG Aerial Assault One
  cid_116_athena_commando_m_carbideblack: 'stage5',   // Omega Lights (Stage 5)
  cid_694_athena_commando_m_catburglar: 'stage4',     // Gold Midas
  cid_693_athena_commando_m_buffcat: 'stage4',        // Gold Meowscles
  cid_691_athena_commando_f_tntina: 'stage7',         // Gold TNTina
  cid_690_athena_commando_f_photographer: 'stage4',   // Gold Skye
  cid_701_athena_commando_m_bananaagent: 'stage4',    // Gold Agent Peely
  cid_315_athena_commando_m_teriyakifish: 'stage3',   // World Cup Fishstick
  cid_971_athena_commando_m_jupiter_s0z6m: 'mat2',    // Matte Black Master Chief
};

const SPECIAL_OG_ICON_FILES: Record<string, string> = {
  cid_029_athena_commando_f_halloween: 'pink_ghoul.png',
  cid_030_athena_commando_m_halloween: 'purple_skull_old.png',
  cid_116_athena_commando_m_carbideblack: 'omega_max.png',
  cid_694_athena_commando_m_catburglar: 'gold_midas.png',
  cid_693_athena_commando_m_buffcat: 'gold_cat.png',
  cid_691_athena_commando_f_tntina: 'gold_tntina.png',
  cid_690_athena_commando_f_photographer: 'gold_skye.png',
  cid_701_athena_commando_m_bananaagent: 'gold_peely.png',
  cid_315_athena_commando_m_teriyakifish: 'worldcup_fish.png',
  cid_971_athena_commando_m_jupiter_s0z6m: 'black_masterchief.png',
  cid_028_athena_commando_f: 'og_rene.png',
  cid_017_athena_commando_m: 'og_aat.png',
};

const RIFT_PRIORITY_INDEX = new Map<string, number>();

function buildLockerExclusiveIds(): Set<string> {
  const ids = new Set<string>();

  // RiftCheckerBot ordered exclusive.txt (414 IDs, preserves exact priority order).
  // Note: our legacy map/exclusives.json is kept intact in the repo as fallback/archive.
  if (existsSync(RIFT_EXCLUSIVES_PATH)) {
    const lines = readFileSync(RIFT_EXCLUSIVES_PATH, 'utf-8').split(/\r?\n/);
    let rank = 0;
    for (const raw of lines) {
      const id = raw.trim().toLowerCase();
      if (!id) continue;
      ids.add(id);
      if (!RIFT_PRIORITY_INDEX.has(id)) {
        RIFT_PRIORITY_INDEX.set(id, rank++);
      }
    }
    return ids;
  }

  // Fallback to local exclusives.json only if rift_exclusives.txt is missing
  const data = exclusivesMap as LockerExclusivesFile;
  for (const id of data.exclusivos ?? []) {
    if (id) ids.add(id.toLowerCase());
  }
  for (const entry of data.cosmetics ?? []) {
    const templateId = entry?.templateId;
    if (templateId) ids.add(templateId.toLowerCase());
  }

  return ids;
}

export const LOCKER_EXCLUSIVE_IDS = buildLockerExclusiveIds();

/** Basic ID check (legacy callers without variant data). */
export function isLockerExclusiveCosmeticId(id: string): boolean {
  return LOCKER_EXCLUSIVE_IDS.has(id.toLowerCase());
}

/**
 * Full RiftCheckerBot-grade exclusive detection:
 * checks both the exclusive catalog and the 14 OG/Golden variant rules.
 */
export function isLockerExclusiveCosmetic(id: string, unlockedVariants?: string[]): boolean {
  const lower = id.toLowerCase();
  if (!LOCKER_EXCLUSIVE_IDS.has(lower)) return false;

  const requiredVariant = OG_VARIANT_REQUIREMENTS[lower];
  if (requiredVariant) {
    if (!unlockedVariants || unlockedVariants.length === 0) return false;
    return unlockedVariants.some((tag) => tag.toLowerCase() === requiredVariant);
  }

  return true;
}

/** Lower number = higher priority (matches RiftCheckerBot exclusive.txt order). */
export function getLockerExclusivePriority(id: string): number {
  return RIFT_PRIORITY_INDEX.get(id.toLowerCase()) ?? Number.POSITIVE_INFINITY;
}

/** Returns local special OG/Golden portrait path when available for an exclusive cosmetic. */
export function getExclusiveSpecialIconPath(id: string): string | null {
  const file = SPECIAL_OG_ICON_FILES[id.toLowerCase()];
  if (!file) return null;
  const full = path.join(STORM_SPECIAL_ICONS_DIR, file);
  return existsSync(full) ? full : null;
}
