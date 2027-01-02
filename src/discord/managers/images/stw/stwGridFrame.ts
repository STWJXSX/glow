import { existsSync } from 'node:fs';
import sharp from 'sharp';
import { RgbFrame } from '../rgbFrame.ts';

const OUTPUT_WEBP = { quality: 92, effort: 1, smartSubsample: true };

/** Checker grids consume each raw row immediately. Parallel panel renders keep PNG layers. */
export function createStwGridFrame(width: number, height: number, bgFile: string, sequential: boolean) {
  // The original overlay used alpha 191, clamped to fully opaque by Sharp.
  // The blurred shop image underneath therefore contributes no visible pixels.
  const background = existsSync(bgFile) ? { r: 10, g: 14, b: 22 } : { r: 13, g: 17, b: 24 };
  const frame = sequential ? new RgbFrame(width, height, [background.r, background.g, background.b]) : null;
  const layers: sharp.OverlayOptions[] = [];

  return {
    async overlay(input: Buffer, left: number, top: number) {
      if (frame) await frame.overlay(input, left, top);
      else layers.push({ input, left, top });
    },
    async row(input: Buffer, left: number, top: number, rowWidth: number, rowHeight: number) {
      if (frame) {
        await frame.paint(top, rowHeight, [{
          input, left, top: 0, raw: { width: rowWidth, height: rowHeight, channels: 4 },
        }]);
      } else {
        layers.push({ input, left, top });
      }
    },
    encode() {
      const image = frame
        ? frame.encode()
        : sharp({ create: { width, height, channels: 4, background } }).composite(layers);
      return image.webp(OUTPUT_WEBP).toBuffer();
    },
  };
}
