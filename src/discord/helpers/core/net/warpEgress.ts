/**
 * Cloudflare WARP egress (stack `warp` sidecar): a SOCKS5 proxy plus a control API that reconnects
 * WARP to change the public IPv4. Used where Epic throttles per source IP (gift eligibility checks).
 *
 *   WARP_PROXY_URL      socks5h://warp:1080
 *   WARP_CONTROL_URL    http://warp:1081
 *   WARP_CONTROL_TOKEN  same value as the sidecar's
 *
 * Unset → `warpAgent()` returns null and callers skip the route.
 */

import axios from 'axios';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { log } from '#helpers/core/logger.ts';

const CONTROL_TIMEOUT_MS = 5_000;
/** A rotation reconnects up to 12 times (~0.5 s each). */
const ROTATE_TIMEOUT_MS = 20_000;

interface WarpConfig {
  proxyUrl: string;
  controlUrl: string;
  token: string;
}

let agent: SocksProxyAgent | null = null;
let agentFor = '';

function warpConfig(): WarpConfig | null {
  const proxyUrl = process.env.WARP_PROXY_URL?.trim();
  const controlUrl = process.env.WARP_CONTROL_URL?.trim().replace(/\/+$/, '');
  const token = process.env.WARP_CONTROL_TOKEN?.trim();
  return proxyUrl && controlUrl && token ? { proxyUrl, controlUrl, token } : null;
}

/** HTTPS agent that egresses through WARP (shared, keep-alive), or null when not configured. */
export function warpAgent(): SocksProxyAgent | null {
  const cfg = warpConfig();
  if (!cfg) return null;
  if (!agent || agentFor !== cfg.proxyUrl) {
    agent = new SocksProxyAgent(cfg.proxyUrl, { keepAlive: true });
    agentFor = cfg.proxyUrl;
  }
  return agent;
}

async function control<T>(method: 'GET' | 'POST', path: string, timeout: number): Promise<T | null> {
  const cfg = warpConfig();
  if (!cfg) return null;
  try {
    const res = await axios.request<T>({
      method,
      url: `${cfg.controlUrl}${path}`,
      headers: { Authorization: `Bearer ${cfg.token}` },
      timeout,
      validateStatus: (status) => status === 200,
    });
    return res.data;
  } catch (error: any) {
    log.epic.warn({ path, status: error?.response?.status, code: error?.code }, '[WARP] Control request failed');
    return null;
  }
}

/** Current public IPv4 of the WARP egress, or null when WARP is down / not configured. */
export async function warpCurrentIp(): Promise<string | null> {
  return (await control<{ ip: string | null }>('GET', '/ip', CONTROL_TIMEOUT_MS))?.ip ?? null;
}

/** Reconnects WARP until its IPv4 changes. Returns the new IP (null on failure or no change). */
export async function warpRotate(): Promise<string | null> {
  const res = await control<{ ip: string | null; rotated: boolean; ms: number }>('POST', '/rotate', ROTATE_TIMEOUT_MS);
  if (!res?.rotated) return null;
  log.epic.info({ ip: res.ip, ms: res.ms }, '[WARP] Egress rotated');
  return res.ip;
}
