/**
 * Dynamic Fortnite / EOS / Launcher User-Agent resolver + automatic axios & fetch interceptors.
 *
 * Auto-discovers the live Fortnite `branch` + `cln` from Epic's public `/fortnite/api/version`
 * endpoint (cached 30 min, non-blocking refresh) so every Epic/EOS HTTP call and STOMP WebSocket
 * handshake automatically uses the current game version without manual edits on each patch.
 */

import axios, { AxiosHeaders } from 'axios';

const FORTNITE_VERSION_URL =
  'https://fortnite-public-service-prod11.ol.epicgames.com/fortnite/api/version';
const VERSION_TTL_MS = 30 * 60_000;
const REFRESH_RETRY_MS = 5 * 60_000;

const DEFAULT_BRANCH = 'Release-44.00';
const DEFAULT_CLN = '61350492';
const DEFAULT_EOS_SDK_VERSION = '1.19.4210-33300249';
const OS_TOKEN = 'Windows/10.0.19041.4165.64bit';

export const EPIC_LAUNCHER_USER_AGENT =
  'EpicGamesLauncher/18.7.0-45243569+++Portal+Release-Live UnrealEngine/4.26.0-45243569+++Portal+Release-Live Windows/10.0.19041.1';

let cachedBranch = DEFAULT_BRANCH;
let cachedCln = DEFAULT_CLN;
let lastSuccessAt = 0;
let lastAttemptAt = 0;
let inflightRefresh: Promise<void> | null = null;

const originalFetch: typeof globalThis.fetch = globalThis.fetch.bind(globalThis);
let interceptorsInstalled = false;

function formatProductVersion(branch: string, cln: string): string {
  return `++Fortnite+${branch}-CL-${cln}`;
}

function formatFortniteUserAgent(branch: string, cln: string): string {
  return `Fortnite/${formatProductVersion(branch, cln)} ${OS_TOKEN}`;
}

export function getEosSdkVersion(): string {
  return process.env.FN_EOS_SDK_VERSION?.trim() || DEFAULT_EOS_SDK_VERSION;
}

export function getFortniteProductVersion(): string {
  const override = process.env.FN_EOS_PRODUCT_VERSION?.trim();
  if (override) return override;
  scheduleVersionRefreshIfStale();
  return formatProductVersion(cachedBranch, cachedCln);
}

export function getFortniteUserAgent(): string {
  const override = process.env.FN_USER_AGENT?.trim();
  if (override) return override;
  scheduleVersionRefreshIfStale();
  return formatFortniteUserAgent(cachedBranch, cachedCln);
}

export function getEosUserAgent(): string {
  const override = process.env.FN_EOS_USER_AGENT?.trim();
  if (override) return override;
  return `EOS-SDK/${getEosSdkVersion()} (${OS_TOKEN}) Fortnite/${getFortniteProductVersion()}`;
}

export function getLauncherUserAgent(): string {
  return process.env.EPIC_LAUNCHER_USER_AGENT?.trim() || EPIC_LAUNCHER_USER_AGENT;
}

function shouldRefresh(): boolean {
  const now = Date.now();
  if (lastSuccessAt > 0 && now - lastSuccessAt < VERSION_TTL_MS) return false;
  if (lastAttemptAt > 0 && now - lastAttemptAt < REFRESH_RETRY_MS) return false;
  return true;
}

export function refreshFortniteVersionCache(): Promise<void> {
  if (inflightRefresh) return inflightRefresh;
  lastAttemptAt = Date.now();
  inflightRefresh = (async () => {
    try {
      const res = await originalFetch(FORTNITE_VERSION_URL, {
        headers: {
          'User-Agent': formatFortniteUserAgent(cachedBranch, cachedCln),
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) return;
      const data = (await res.json()) as { branch?: unknown; cln?: unknown; version?: unknown };
      const branch =
        typeof data.branch === 'string' && /^Release-\d+\.\d+/.test(data.branch.trim())
          ? data.branch.trim()
          : typeof data.version === 'string' && /^\d+\.\d+/.test(data.version.trim())
            ? `Release-${data.version.trim()}`
            : null;
      const cln =
        typeof data.cln === 'string' && /^\d+$/.test(data.cln.trim())
          ? data.cln.trim()
          : typeof data.cln === 'number' && Number.isFinite(data.cln)
            ? String(data.cln)
            : null;
      if (branch) cachedBranch = branch;
      if (cln) cachedCln = cln;
      lastSuccessAt = Date.now();
    } catch {
      // Keep last known good version (or fallback).
    } finally {
      inflightRefresh = null;
    }
  })();
  return inflightRefresh;
}

function scheduleVersionRefreshIfStale(): void {
  if (!shouldRefresh()) return;
  void refreshFortniteVersionCache();
}

function resolveEpicUserAgentForUrl(rawUrl: string | undefined | null): string | null {
  if (!rawUrl) return null;
  let hostname: string;
  try {
    hostname = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (hostname.endsWith('.epicgames.dev')) {
    return getEosUserAgent();
  }
  if (!hostname.endsWith('.epicgames.com')) {
    return null;
  }
  if (
    hostname.startsWith('launcher-')
    || hostname.startsWith('orderprocessor-')
    || hostname.startsWith('payment-website-pci')
  ) {
    return getLauncherUserAgent();
  }
  return getFortniteUserAgent();
}

function extractFetchUrl(input: string | URL | Request): string | null {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input && typeof input === 'object' && 'url' in input && typeof input.url === 'string') {
    return input.url;
  }
  return null;
}

/**
 * Installs idempotent global interceptors on both `axios` and `globalThis.fetch`
 * so any `*.epicgames.com` / `*.epicgames.dev` request lacking a `User-Agent`
 * automatically receives the live Fortnite / EOS / Launcher User-Agent.
 */
export function installEpicUserAgentInterceptors(): void {
  if (interceptorsInstalled) return;
  interceptorsInstalled = true;

  void refreshFortniteVersionCache();

  axios.interceptors.request.use((config) => {
    const fullUrl = config.baseURL && config.url
      ? new URL(config.url, config.baseURL).href
      : (config.url ?? config.baseURL);
    const ua = resolveEpicUserAgentForUrl(fullUrl);
    if (!ua) return config;

    const headers = AxiosHeaders.from(config.headers);
    if (!headers.has('User-Agent')) {
      headers.set('User-Agent', ua);
      config.headers = headers;
    }
    return config;
  });

  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const ua = resolveEpicUserAgentForUrl(extractFetchUrl(input));
    if (!ua) return originalFetch(input, init);

    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    if (!headers.has('user-agent')) {
      headers.set('User-Agent', ua);
      return originalFetch(input, { ...init, headers });
    }
    return originalFetch(input, init);
  }) as typeof globalThis.fetch;
}
