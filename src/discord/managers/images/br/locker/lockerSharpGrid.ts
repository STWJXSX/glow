import sharp from 'sharp';
import { checkerRenderScope, enqueueImageRender, renderInChild } from '../../checkerProcess.ts';
import { RgbFrame } from '../../rgbFrame.ts';
import { resolveGlowBrandIconPath } from '#helpers/core/glowAssetPaths.ts';
import { LOCKER_FOOTER_H, LOCKER_OUTPUT_WEBP, LOCKER_TILE_SIZE } from './lockerConstants.ts';
import { mapConcurrent } from './lockerConcurrency.ts';
import { resolveLockerGridPixelSize, resolveLockerGridRows } from './lockerGridLayout.ts';
import { selectLockerFormat } from './lockerFormat.ts';
import { hasNativeLocker, renderNativeLocker } from './lockerNative.ts';
import { lookupLockerPack } from './lockerPacks.ts';
import { clearLockerTileInflight, renderLockerTile } from './lockerTile.ts';
import type { RenderLockerPageOptions } from './types.ts';

const maxOutputBytes = 9_500_000;
const logos = new Map<number, Promise<Buffer>>();

function logo(size: number): Promise<Buffer> | null {
  const logoPath = resolveGlowBrandIconPath();
  if (!logoPath) return null;
  if (!logos.has(size)) {
    logos.set(size, sharp(logoPath)
      .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png({ compressionLevel: 0 }).toBuffer());
  }
  return logos.get(size)!;
}

function esc(str: string): string {
  return str.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]!));
}

export function resolveLockerOutputFileName(buffer: Buffer): string {
  return buffer[0] === 0xff && buffer[1] === 0xd8 ? 'locker.jpg' : 'locker.webp';
}

async function makeFooter(frameW: number, { items, branding, categoryType }: RenderLockerPageOptions) {
  const footerH = LOCKER_FOOTER_H;
  const displayName = branding?.displayName || 'GLOW';
  const dateLabel = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  }).format(new Date());

  const narrow = frameW < 384;
  const logoSize = narrow ? 54 : Math.min(144, footerH - 30);
  const logoBuf = await logo(logoSize);
  const textLeft = narrow ? 6 : logoBuf ? logoSize + 34 : 24;
  const availW = Math.max(100, frameW - textLeft - (narrow ? 6 : 24));
  const scale = Math.min(1, availW / 540);
  const fSize = Math.max(narrow ? 9 : 15, Math.round(36 * scale));
  const lineGap = Math.round(fSize * 1.24);
  const startY = narrow ? 97 : Math.round((footerH - lineGap * 2) / 2 + fSize * 0.28);
  const catLabel = categoryType ? categoryType.toUpperCase() : 'LOCKER';
  const suffix = ` · ${items.length} ${catLabel}`;
  const maxName = Math.max(2, Math.floor(availW / (0.65 * fSize)) - suffix.length);
  const name = frameW < 512 && displayName.length > maxName
    ? displayName.slice(0, maxName - 1) + '…' : displayName;

  const footerSvg = Buffer.from(`<svg width="${frameW}" height="${footerH}" xmlns="http://www.w3.org/2000/svg">
    <rect width="${frameW}" height="${footerH}" fill="#000000"/>
    <text x="${textLeft}" y="${startY}" font-family="'Segoe UI', 'DejaVu Sans', Arial, sans-serif" font-size="${fSize}" font-weight="800" fill="#ffffff">${esc(dateLabel)}</text>
    <text x="${textLeft}" y="${startY + lineGap}" font-family="'Segoe UI', 'DejaVu Sans', Arial, sans-serif" font-size="${fSize}" font-weight="800" fill="#e5e7eb">${esc(name + suffix)}</text>
    <text x="${textLeft}" y="${startY + lineGap * 2}" font-family="'Segoe UI', 'DejaVu Sans', Arial, sans-serif" font-size="${fSize}" font-weight="800" fill="#ffffff">glowhaven.site</text>
  </svg>`);

  const layers: sharp.OverlayOptions[] = [{ input: footerSvg, left: 0, top: 0 }];
  if (logoBuf) layers.push({
    input: logoBuf, left: narrow ? Math.round((frameW - logoSize) / 2) : 16,
    top: narrow ? 12 : Math.round((footerH - logoSize) / 2),
  });
  const footer = new RgbFrame(frameW, footerH, [0, 0, 0]);
  await footer.paint(0, footerH, layers);
  return footer.encode().raw().toBuffer();
}

export async function renderLockerPageToBuffer(options: RenderLockerPageOptions): Promise<Buffer> {
  if (checkerRenderScope.getStore()) {
    const { scratch, perf, ...display } = options;
    return renderInChild({ kind: 'locker', options: display });
  }
  return enqueueImageRender(() => draw(options));
}

async function draw(options: RenderLockerPageOptions): Promise<Buffer> {
  const { items, gridCols, tileSize, tileGap, lowMemory, perf } = options;
  const rows = resolveLockerGridRows(items.length, gridCols);
  const { width, height } = resolveLockerGridPixelSize(gridCols, rows, tileSize, tileGap);
  const pixels = width * (height + LOCKER_FOOTER_H);
  const mode = selectLockerFormat(options.format, !!lowMemory, pixels);
  perf?.lap('queue + layout');
  const native = tileSize === LOCKER_TILE_SIZE && !tileGap && hasNativeLocker();
  const pack = native ? await lookupLockerPack(options.lang, items, mode !== 'jpeg') : null;
  perf?.lap('pack index');

  // The missing right side is solid black. Keep full width for unbounded
  // scripts and rescaling so shaping and sample positions cannot change.
  const name = options.branding?.displayName || 'GLOW';
  const compact = pack && pixels <= 32_000_000 && /^[ -~]+$/.test(name);
  const textWidth = 224 + 44 * Math.max(20, name.length + String(items.length).length + options.categoryType.length + 4);
  const footerWidth = compact ? Math.min(width, Math.ceil(textWidth / 128) * 128) : width;
  let footer = await makeFooter(footerWidth, options);
  perf?.lap('footer');

  if (native) {
    for (const source of pack ? [pack, null] : [null]) {
      if (!source && footerWidth !== width) footer = await makeFooter(width, options);
      try {
        let quality = mode === 'jpeg' ? 85 : 90;
        let output = await renderNativeLocker(mode, items, gridCols, footer, quality, perf, source);
        while (lowMemory && output.length > maxOutputBytes && quality > 55) {
          quality = Math.max(55, quality - 10);
          output = await renderNativeLocker(mode, items, gridCols, footer, quality, perf, source);
        }
        return output;
      } catch {
        console.warn(source ? '[locker] Pack unavailable, retrying local tiles'
          : '[locker] Native render failed, using bounded Sharp renderer');
      }
    }
  }

  // Development hosts and read-only caches can still render the static formats.
  if (mode === 'animated-webp') throw new Error('Animated WebP renderer unavailable');
  if (pixels > 65_000_000) throw new Error('Locker too large for fallback renderer');
  const frame = new RgbFrame(width, height + LOCKER_FOOTER_H, [0, 0, 0]);
  const { scratch } = options;
  for (let row = 0; row < rows; ++row) {
    const group = items.slice(row * gridCols, (row + 1) * gridCols);
    const tiles = await mapConcurrent(group, 4, item => renderLockerTile(item, scratch, true));
    scratch.portraits.clear();
    await frame.paint(row * (tileSize + tileGap), tileSize, tiles.map((input, i) => ({
      input, raw: { width: tileSize, height: tileSize, channels: 4 },
      left: i * (tileSize + tileGap), top: 0,
    })));
  }
  await frame.paint(height, LOCKER_FOOTER_H, [{
    input: footer, raw: { width, height: LOCKER_FOOTER_H, channels: 3 }, left: 0, top: 0,
  }]);
  if (mode === 'webp') {
    const scale = Math.min(1, Math.sqrt(32_000_000 / pixels));
    const image = frame.encode();
    if (scale < 1) image.resize(Math.floor(width * scale));
    return image.webp(pixels > 25_000_000 ? { quality: 85, effort: 0, smartSubsample: true } : LOCKER_OUTPUT_WEBP).toBuffer();
  }
  let quality = 85;
  const encode = () => frame.encode().jpeg({ quality, optimiseCoding: false, progressive: false }).toBuffer();
  let jpeg = await encode();
  while (jpeg.length > maxOutputBytes && quality > 55) {
    quality -= 10;
    jpeg = await encode();
  }
  return jpeg;
}

export function clearLockerRenderCaches(): void {
  clearLockerTileInflight();
}
