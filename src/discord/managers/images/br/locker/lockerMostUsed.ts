/**
 * "Most used" card of /locker: favourite outfit in large, then the top of each category and how many
 * outfits have not been worn. The counters come from Epic's locker service, which only counts since
 * October 2026 and counts equipped cosmetics, not emotes performed.
 */

import { createCanvas, loadImage, type CanvasRenderingContext2D as Ctx } from 'canvas';
import sharp from 'sharp';
import type { SupportedLanguage } from '#helpers/locales/languages.ts';
import { resolveGlowBrandIconPath } from '#helpers/core/glowAssetPaths.ts';
import { enqueueImageRender } from '../../checkerProcess.ts';
import { mapConcurrent } from './lockerConcurrency.ts';
import { loadFortniteCosmeticCatalog, mapRawToDisplay } from './lockerCosmeticApi.ts';
import { enrichRawLockerCosmetics } from './lockerCosmeticResolve.ts';
import { getCategoryLabel } from './lockerLabels.ts';
import {
  getExclusiveSpecialIconPath, isDefaultLockerCosmetic, isLockerExclusiveCosmetic, parseLockerCosmeticsFromProfile,
} from './lockerProfileParser.ts';
import { ensureLockerLabelFont } from './lockerText.ts';
import { fetchPortrait, renderRarityBackground } from './lockerTile.ts';
import type { LockerCosmeticType, LockerDisplayCosmetic } from './types.ts';

export const MOST_USED_FILE_NAME = 'most-used.webp';

export type CosmeticUsage = Record<string, { count: number; lastUsed: string }>;

export interface MostUsedItem extends LockerDisplayCosmetic {
  count: number;
  lastUsed: string;
}

export interface MostUsedSummary {
  top: Partial<Record<LockerCosmeticType, MostUsedItem[]>>;
  wornOutfits: number;
  unwornOutfits: number;
}

export interface MostUsedTexts {
  title: string;
  /** Text next to the number of uses of the favourite. */
  uses: string;
  lastUsed: string;
  worn: string;
  unworn: string;
  since: string;
}

const ROWS: LockerCosmeticType[] = ['outfit', 'pickaxe', 'emote', 'glider'];
const COLS = 7;
const TILE = 168;
const GAP = 8;
const PAD = 32;
const HERO = 440;
const ROW_LABEL = 54;
const FOOTER = 92;
const WIDTH = PAD * 2 + COLS * TILE + (COLS - 1) * GAP;
const FONT = 'LockerAnton, "DejaVu Sans", "Noto Sans CJK JP", Arial, sans-serif';

/** Ranks the used cosmetics by category and compares the outfits with the owned ones. */
export async function summarizeMostUsed(
  profileBody: unknown, usage: CosmeticUsage, lang: SupportedLanguage,
): Promise<MostUsedSummary> {
  const catalog = await loadFortniteCosmeticCatalog(lang);
  // Same parser as the locker, fed with the used templates; owned variants decide the exclusive look.
  const owned = parseLockerCosmeticsFromProfile(profileBody, ['all']);
  const variants = new Map(owned.map((item) => [item.id.toLowerCase(), item.unlockedVariants]));
  const usedBody = { profileChanges: [{ profile: {
    items: Object.fromEntries(Object.keys(usage).map((templateId) => [templateId, { templateId }])),
  } }] };

  const top: MostUsedSummary['top'] = {};
  for (const raw of enrichRawLockerCosmetics(parseLockerCosmeticsFromProfile(usedBody, ['all']), catalog)) {
    if (isDefaultLockerCosmetic(raw.id) || /^default/i.test(raw.id)) continue;
    const entry = usage[raw.templateId];
    const isExclusive = isLockerExclusiveCosmetic(raw.id, variants.get(raw.id.toLowerCase()));
    const mapped = mapRawToDisplay(raw, catalog, isExclusive);
    if (!entry || !mapped) continue;
    (top[raw.type] ??= []).push({
      id: raw.id, type: raw.type, isExclusive, ...mapped, ...entry,
      specialIconPath: isExclusive ? getExclusiveSpecialIconPath(raw.id) : null,
    });
  }
  for (const items of Object.values(top)) {
    items.sort((a, b) => b.count - a.count || b.lastUsed.localeCompare(a.lastUsed) || a.id.localeCompare(b.id));
  }

  const ownedOutfits = new Set(owned
    .filter((item) => item.type === 'outfit' && catalog.has(item.id.toLowerCase()))
    .map((item) => item.id.toLowerCase()));
  const worn = (top.outfit ?? []).filter((item) => ownedOutfits.has(item.id.toLowerCase())).length;
  return { top, wornOutfits: worn, unwornOutfits: ownedOutfits.size - worn };
}

/** Largest size, down to `min`, at which the text fits; cut with an ellipsis when not even that is enough. */
function fitText(ctx: Ctx, text: string, maxWidth: number, size: number, min: number): string {
  let px = size;
  ctx.font = `${px}px ${FONT}`;
  while (px > min && ctx.measureText(text).width > maxWidth) ctx.font = `${--px}px ${FONT}`;
  let out = text;
  while (out.length > 1 && ctx.measureText(out).width > maxWidth) out = out.replace(/.…?$/u, '…');
  return out;
}

async function drawCosmetic(ctx: Ctx, item: MostUsedItem, x: number, y: number, size: number): Promise<void> {
  const [background, portrait] = await Promise.all([
    renderRarityBackground(item.themeKey, size),
    item.specialIconPath
      ? sharp(item.specialIconPath).resize(size, size, { fit: 'contain', background: '#0000' }).png().toBuffer().catch(() => null)
      : item.iconUrl ? fetchPortrait(item.iconUrl, size).then((entry) => entry?.buf ?? null) : null,
  ]);
  ctx.drawImage(await loadImage(background), x, y, size, size);
  if (portrait) ctx.drawImage(await loadImage(portrait), x, y, size, size);
}

async function drawTile(ctx: Ctx, item: MostUsedItem, x: number, y: number): Promise<void> {
  await drawCosmetic(ctx, item, x, y, TILE);
  const bar = 34;
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(x, y + TILE - bar, TILE, bar);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.fillText(fitText(ctx, item.name.toUpperCase(), TILE - 12, 19, 14), x + TILE / 2, y + TILE - bar / 2);

  ctx.font = `22px ${FONT}`;
  const badge = `x${item.count}`;
  const width = Math.ceil(ctx.measureText(badge).width) + 16;
  ctx.fillStyle = 'rgba(0,0,0,0.72)';
  ctx.fillRect(x, y, width, 34);
  ctx.fillStyle = '#ffe53b';
  ctx.fillText(badge, x + width / 2, y + 17);
  ctx.textAlign = 'left';
}

/** Null when nothing used can be shown. */
export async function renderMostUsedImage(
  summary: MostUsedSummary, texts: (favourite: MostUsedItem) => MostUsedTexts, displayName: string, lang: SupportedLanguage,
): Promise<Buffer | null> {
  const hero = ROWS.map((type) => summary.top[type]?.[0]).find((item) => !!item);
  if (!hero) return null;
  const rows = ROWS
    .map((type) => ({ type, items: (summary.top[type] ?? []).filter((item) => item !== hero).slice(0, COLS) }))
    .filter((row) => row.items.length > 0);
  return enqueueImageRender(() => draw(hero, rows, summary, texts(hero), displayName, lang));
}

async function draw(
  hero: MostUsedItem, rows: { type: LockerCosmeticType; items: MostUsedItem[] }[],
  summary: MostUsedSummary, texts: MostUsedTexts, displayName: string, lang: SupportedLanguage,
): Promise<Buffer> {
  ensureLockerLabelFont();
  const height = PAD + HERO + rows.length * (ROW_LABEL + TILE) + PAD + FOOTER;
  const canvas = createCanvas(WIDTH, height);
  const ctx = canvas.getContext('2d');
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#0c0d12';
  ctx.fillRect(0, 0, WIDTH, height);

  // Favourite
  await drawCosmetic(ctx, hero, PAD, PAD, HERO);
  const left = PAD + HERO + 40;
  const right = WIDTH - PAD - left;
  ctx.fillStyle = '#9aa0ad';
  ctx.fillText(fitText(ctx, texts.title.toUpperCase(), right, 30, 16), left, PAD + 26);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(fitText(ctx, hero.name.toUpperCase(), right, 76, 34), left, PAD + 92);

  ctx.font = `96px ${FONT}`;
  ctx.fillStyle = '#ffe53b';
  const count = hero.count.toLocaleString(lang);
  ctx.fillText(count, left, PAD + 204);
  const countWidth = ctx.measureText(count).width + 20;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(fitText(ctx, texts.uses.toUpperCase(), right - countWidth, 38, 16), left + countWidth, PAD + 190);
  ctx.fillStyle = '#9aa0ad';
  ctx.fillText(fitText(ctx, texts.lastUsed, right - countWidth, 24, 14), left + countWidth, PAD + 230);

  const box = (right - GAP) / 2;
  const stats: [number, string][] = [[summary.wornOutfits, texts.worn], [summary.unwornOutfits, texts.unworn]];
  for (const [index, [value, label]] of stats.entries()) {
    const x = left + index * (box + GAP);
    const y = PAD + HERO - 136;
    ctx.fillStyle = '#191b23';
    ctx.fillRect(x, y, box, 136);
    ctx.fillStyle = '#ffffff';
    ctx.font = `54px ${FONT}`;
    ctx.fillText(value.toLocaleString(lang), x + 22, y + 50);
    ctx.fillStyle = '#9aa0ad';
    ctx.fillText(fitText(ctx, label, box - 44, 24, 13), x + 22, y + 104);
  }

  // Categories
  let y = PAD + HERO;
  for (const row of rows) {
    ctx.fillStyle = '#ffffff';
    ctx.font = `28px ${FONT}`;
    ctx.fillText(getCategoryLabel(row.type, lang).toUpperCase(), PAD, y + ROW_LABEL / 2 + 4);
    y += ROW_LABEL;
    const top = y;
    await mapConcurrent(row.items.map((item, i) => ({ item, x: PAD + i * (TILE + GAP) })), 1,
      ({ item, x }) => drawTile(ctx, item, x, top));
    y += TILE;
  }

  // Footer
  const footer = height - FOOTER;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, footer, WIDTH, FOOTER);
  const logoPath = resolveGlowBrandIconPath();
  let textX = PAD;
  if (logoPath) {
    ctx.drawImage(await loadImage(await sharp(logoPath).resize(64, 64, { fit: 'contain', background: '#0000' }).png().toBuffer()), PAD, footer + 14);
    textX += 82;
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillText(fitText(ctx, displayName, WIDTH / 2 - textX, 28, 16), textX, footer + 32);
  ctx.fillStyle = '#9aa0ad';
  ctx.font = `20px ${FONT}`;
  ctx.fillText('glowhaven.site', textX, footer + 64);
  ctx.textAlign = 'right';
  ctx.fillText(fitText(ctx, texts.since, WIDTH / 2 - PAD, 20, 12), WIDTH - PAD, footer + FOOTER / 2);

  return sharp(canvas.toBuffer('raw'), { raw: { width: WIDTH, height, channels: 4 } })
    .recomb([[0, 0, 1], [0, 1, 0], [1, 0, 0]]).removeAlpha()
    .webp({ quality: 92, effort: 3 }).toBuffer();
}
