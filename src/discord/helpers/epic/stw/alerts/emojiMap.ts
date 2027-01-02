import {
  getEmojiByShortName,
  getEmojiByDiscordId,
  getEmojiBySuffix,
  getGadgetEmoji,
  getEmojiByAssetPath,
  ensureDynamicEmojis,
} from '#helpers/core/emojiService.ts';

/**
 * Compatibility adapter over the unified Application Emoji service (`emojiService.ts`).
 * All emojis are managed via Discord Application Emojis (core + fixed + dynamic LRU pools)
 * rather than static `emojis-export.json` or `gadget-emoji-map.json` files.
 */

export function e(name: string, fallback = ''): string {
  const direct = getEmojiByShortName(name, '');
  if (direct) return direct;
  // Support legacy truncated export names (e.g. `esources_voucher_generic_hero_sr`)
  if (/^(?:e?sources|ources|rces|ces)_/i.test(name)) {
    const cleaned = name.replace(/^(?:e?sources|ources|rces|ces)_/i, 'resources_');
    const fixed = getEmojiByShortName(cleaned, '');
    if (fixed) return fixed;
  }
  return fallback;
}

export function eByDiscordId(id: string, fallback = ''): string {
  return getEmojiByDiscordId(id, fallback);
}

export function eSuffix(suffix: string, fallback = ''): string {
  return getEmojiBySuffix(suffix, fallback);
}

export function eGadget(templateId: string, fallback = ''): string {
  return getGadgetEmoji(templateId, fallback);
}

export function eAsset(filePath: string | null | undefined, fallback = ''): string {
  if (!filePath) return fallback;
  return getEmojiByAssetPath(filePath, fallback);
}

export { ensureDynamicEmojis };
