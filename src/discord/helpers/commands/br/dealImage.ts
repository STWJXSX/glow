import axios from 'axios';
import { createCanvas, loadImage } from 'canvas';
import sharp from 'sharp';
import { resolveShopImagePath } from '#helpers/core/glowAssetPaths.ts';
import { SLURPDB_INTERNAL_BASE, SLURPDB_PUBLIC_BASE } from '#helpers/core/slurpdbApi.ts';
import type { DealShop } from '#helpers/epic/br/checkout/dealShop.ts';
import type { Deal } from '#helpers/epic/br/checkout/deals.ts';

const art: Record<string, string> = {
  legendary: 'legendaria', epic: 'epica', rare: 'rara', uncommon: 'poco-comun',
};

// Like /shop, use Glow's rarity backgrounds and paVos asset. Only draw *new* pieces.
async function loadIcon(url: string) {
  const src = new URL(url);
  if (src.origin !== new URL(SLURPDB_PUBLIC_BASE).origin || !src.pathname.startsWith('/br/')) return null;
  const { data } = await axios.get<ArrayBuffer>(SLURPDB_INTERNAL_BASE + src.pathname + src.search, {
    timeout: 3500, maxContentLength: 4_000_000, maxRedirects: 0, responseType: 'arraybuffer',
  });
  const png = await sharp(Buffer.from(data), { limitInputPixels: 16_777_216 })
    .resize(224, 224, { fit: 'contain', background: '#00000000' }).png().toBuffer();
  return loadImage(png);
}

// Only public asset URLs are shared. Never cache composed prices, cards or inventories.
const iconsByUrl = new Map<string, { until: number; image: ReturnType<typeof loadIcon> }>();
function icon(url: string) {
  const cached = iconsByUrl.get(url);
  if (cached && cached.until > Date.now()) return cached.image;
  if (iconsByUrl.size >= 96) iconsByUrl.delete(iconsByUrl.keys().next().value!);
  const image = loadIcon(url).catch(() => {
    iconsByUrl.delete(url);
    return null;
  });
  iconsByUrl.set(url, { until: Date.now() + 600_000, image });
  return image;
}

export async function dealImage(shop: DealShop, deals: Deal[]) {
  if (!deals.length) return null;
  const vb = resolveShopImagePath('pavos.png');
  if (!vb) return null;
  const coin = await loadImage(vb);
  const gap = 10;
  const width = deals.length === 1 ? 480 : 264;
  const height = deals.length === 1 ? 204 : 176;
  const canvas = createCanvas((width + gap) * deals.length - gap, height + 54);
  const ctx = canvas.getContext('2d');
  const cards = await Promise.all(deals.map(async deal => {
    const pieces = deal.missing.slice(0, 4).map(id => shop.pieces.get(id)!);
    const bg = resolveShopImagePath('targeta-' + (art[pieces[0]?.rarity ?? ''] ?? 'rara') + '.png');
    const icons = await Promise.all(pieces.map(async p => {
      const img = p.image && await icon(p.image);
      return img ? { img, type: p.type } : null;
    }));
    return { deal, icons: icons.filter(img => img !== null), background: bg && await loadImage(bg) };
  }));
  if (cards.some(card => !card.icons.length)) return null;

  for (const [index, { deal, icons, background }] of cards.entries()) {
    ctx.save();
    ctx.translate(index * (width + gap), 0);
    ctx.beginPath();
    ctx.roundRect(0, 0, width, canvas.height, 18);
    ctx.clip();
    ctx.fillStyle = '#141d36';
    ctx.fillRect(0, 0, width, canvas.height);
    if (background) ctx.drawImage(background, 0, 0, width, height);
    const cols = icons.length > 2 && deals.length > 1 ? 2 : icons.length;
    const rows = Math.ceil(icons.length / cols);
    const cell = width / cols;
    const size = Math.min(height / rows - 6, cell);
    ctx.shadowColor = '#09113970';
    ctx.shadowBlur = 7;
    ctx.shadowOffsetY = 4;
    for (const [i, { img, type }] of icons.entries()) {
      const row = Math.floor(i / cols);
      const n = Math.min(cols, icons.length - row * cols);
      const x = (width - cell * n) / 2 + cell * (i % cols + 0.5);
      const side = type === 'outfit' ? Math.min(height / rows, cell * 1.33) : size;
      const y = type === 'outfit' ? (row + 1) * height / rows - side / 2 : (row + 0.5) * height / rows;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x - cell / 2, row * height / rows, cell, height / rows);
      ctx.clip();
      ctx.drawImage(img, x - side / 2, y - side / 2, side, side);
      ctx.restore();
    }
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = '#101a32';
    ctx.fillRect(0, height, width, 54);
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#b7c8e3';
    ctx.font = 'bold 22px sans-serif';
    if (deal.offer.number) ctx.fillText('#' + deal.offer.number, 16, height + 28);
    ctx.font = 'bold 31px sans-serif';
    ctx.fillStyle = '#ffffff';
    const value = (deal.estimated ? '≈' : '') + deal.price.toLocaleString(shop.language, { useGrouping: true });
    const length = ctx.measureText(value).width;
    ctx.drawImage(coin, width - length - 56, height + 10, 34, 34);
    ctx.fillText(value, width - length - 16, height + 28);
    ctx.restore();
  }
  return canvas.toBuffer('image/png');
}
