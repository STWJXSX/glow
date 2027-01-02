import { getEmojiByShortName } from '#helpers/core/emojis.ts';

/**
 * Cosmetic type icons (the slurpdb/web `icons/cosmetic-types` set), uploaded as core app emojis
 * from `assets/emojis/core/ct_*.webp`.
 */
const TYPE_ICON: Record<string, string> = {
  outfit: 'ct_outfits',
  character: 'ct_outfits',
  backbling: 'ct_back_blings',
  backpack: 'ct_back_blings',
  pickaxe: 'ct_pickaxes',
  glider: 'ct_gliders',
  contrail: 'ct_contrails',
  skydivecontrail: 'ct_contrails',
  wrap: 'ct_wraps',
  itemwrap: 'ct_wraps',
  emote: 'ct_emotes',
  dance: 'ct_emotes',
  emoticon: 'ct_emoticons',
  spray: 'ct_sprays',
  toy: 'ct_toys',
  banner: 'ct_banners',
  loadingscreen: 'ct_loading_screens',
  music: 'ct_music',
  musicpack: 'ct_music',
  jamtrack: 'ct_jam_tracks',
  sparkssong: 'ct_jam_tracks',
  sidekick: 'ct_sidekicks',
  companion: 'ct_sidekicks',
  shoes: 'ct_kicks',
  kicks: 'ct_kicks',
  aura: 'ct_auras',
  car: 'ct_cars',
  wheel: 'ct_wheels',
  guitar: 'ct_guitars',
  bass: 'ct_basses',
  drum: 'ct_drums',
  keytar: 'ct_keytars',
  mic: 'ct_mics',
};

/** Emoji for a cosmetic type (`outfit`, `backBling`, `AthenaPickaxe`...); the "other" icon when unknown. */
export function cosmeticTypeEmoji(type: string): string {
  const key = type.toLowerCase().replace(/^athena/, '').replace(/[^a-z]/g, '');
  return getEmojiByShortName(TYPE_ICON[key] ?? 'ct_other');
}

/** The same icon as a component emoji (select options, buttons); undefined until the emoji is synced. */
export function cosmeticTypeEmojiComponent(type: string): { id: string; name: string; animated?: boolean } | undefined {
  return emojiComponent(cosmeticTypeEmoji(type));
}

/** "<:name:id>" / "<a:name:id>" → select menu / button emoji, or undefined for anything else. */
export function emojiComponent(emoji: string): { id: string; name: string; animated?: boolean } | undefined {
  const match = /^<(a?):(\w+):(\d+)>$/.exec(emoji);
  if (!match) return undefined;
  return { id: match[3]!, name: match[2]!, ...(match[1] ? { animated: true } : {}) };
}
