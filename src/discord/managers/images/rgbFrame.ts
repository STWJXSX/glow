import sharp from 'sharp';

/** One packed RGB surface. Only the band being painted goes through the compositor. */
export class RgbFrame {
  private readonly pixels: Buffer;
  private readonly width: number;
  private readonly height: number;

  constructor(width: number, height: number, background: [number, number, number]) {
    this.width = width;
    this.height = height;
    this.pixels = Buffer.alloc(width * height * 3, Buffer.from(background));
  }

  async paint(top: number, height: number, layers: sharp.OverlayOptions[]): Promise<void> {
    if (top < 0 || top + height > this.height) throw new RangeError('Outside image bounds');
    const stride = this.width * 3;
    const band = this.pixels.subarray(top * stride, (top + height) * stride);
    const painted = await sharp(band, { raw: { width: this.width, height, channels: 3 } })
      .composite(layers)
      .removeAlpha()
      .raw()
      .toBuffer();
    painted.copy(band);
  }

  async overlay(input: Buffer, left: number, top: number): Promise<void> {
    const { height } = await sharp(input).metadata();
    if (!height) throw new Error('Missing layer height');
    await this.paint(top, height, [{ input, left, top: 0 }]);
  }

  encode(): sharp.Sharp {
    return sharp(this.pixels, {
      raw: { width: this.width, height: this.height, channels: 3 },
      limitInputPixels: false,
    });
  }
}
