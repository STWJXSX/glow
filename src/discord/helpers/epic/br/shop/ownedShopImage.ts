/**
 * Shop-style image with only some offers (the items a friend owns, for /shop friends).
 * Rendered by the exporter (`POST /shop/owned-canvas`), which caches it per shop build;
 * the bot only downloads it. Null whenever the exporter is unreachable or not configured,
 * so callers just show the embed without an image.
 */

import axios from 'axios';
import { log } from '#helpers/core/logger.ts';

const DEFAULT_EXPORTER_URL = 'http://exporter:3860';
const REQUEST_TIMEOUT_MS = 60_000;

export async function fetchOwnedShopImage(language: string, offerIds: string[]): Promise<Buffer | null> {
  const token = process.env.SHOP_RENDER_TOKEN?.trim();
  if (!token || offerIds.length === 0) return null;
  const base = (process.env.EXPORTER_URL?.trim() || DEFAULT_EXPORTER_URL).replace(/\/+$/, '');

  const started = Date.now();
  try {
    const res = await axios.post<ArrayBuffer>(
      `${base}/shop/owned-canvas`,
      { language, offerIds },
      {
        headers: { Authorization: `Bearer ${token}` },
        responseType: 'arraybuffer',
        timeout: REQUEST_TIMEOUT_MS,
        validateStatus: (status) => status === 200 || status === 204,
      },
    );
    if (res.status === 204) return null;
    const buffer = Buffer.from(res.data);
    log.epic.info(
      { offers: offerIds.length, bytes: buffer.length, cache: res.headers['x-cache'], ms: Date.now() - started },
      '[OwnedShopImage] Rendered',
    );
    return buffer.length ? buffer : null;
  } catch (error: any) {
    log.epic.warn(
      { status: error?.response?.status, code: error?.code, ms: Date.now() - started },
      '[OwnedShopImage] Exporter render failed',
    );
    return null;
  }
}
