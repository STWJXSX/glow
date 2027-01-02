/**
 * GLOW Launcher download stats from GitHub releases + chart rendering (transparent PNGs).
 * https://github.com/STWJXSX/Glow-Launcher/releases
 */

import { createCanvas, type CanvasRenderingContext2D } from 'canvas';

const RELEASES_API = 'https://api.github.com/repos/STWJXSX/Glow-Launcher/releases';
export const RELEASES_PAGE = 'https://github.com/STWJXSX/Glow-Launcher/releases';

export type Platform = 'windows' | 'android' | 'linux';
export const PLATFORMS: Platform[] = ['windows', 'android', 'linux'];
export const PLATFORM_LABEL: Record<Platform, string> = { windows: 'Windows', android: 'Android', linux: 'Linux' };

// Categorical slots 1–3 (dark steps), validated all-pairs against Discord's dark surface.
const SERIES_COLOR: Record<Platform, string> = { windows: '#338ced', android: '#00a888', linux: '#e76624' };
const TOTAL_COLOR = '#d28e05';
// Mid-grey inks: readable on both Discord dark and light themes (image background is transparent).
const INK = '#8a8f99';
const INK_STRONG = '#9ca1aa';
const GRID = 'rgba(148,155,164,0.22)';
const FONT = '"Noto Sans", "DejaVu Sans", sans-serif';

export interface ReleaseStats {
  tag: string;
  version: string;
  publishedAt: string;
  url: string;
  downloads: Record<Platform, number | null>; // null = this release has no asset for the platform
}

export interface PlatformLatest {
  version: string;
  url: string;
  fileName: string;
}

export interface LauncherDownloadStats {
  releases: ReleaseStats[]; // oldest → newest
  totals: Record<Platform, number>;
  total: number;
  latest: Partial<Record<Platform, PlatformLatest>>;
}

type GhAsset = { name: string; browser_download_url: string; download_count?: number };
type GhRelease = { tag_name: string; published_at: string; html_url: string; draft?: boolean; prerelease?: boolean; body?: string | null; assets?: GhAsset[] };

function assetPlatform(name: string): Platform | null {
  const n = name.toLowerCase();
  if (n.endsWith('.exe') && !n.endsWith('.blockmap')) return 'windows';
  if (n.endsWith('.apk')) return 'android';
  if (n.endsWith('.appimage') || n.endsWith('.deb') || n.endsWith('.rpm')) return 'linux';
  return null;
}

/** Preferred direct-download asset per platform (AppImage over .deb on Linux). */
function preferredAsset(assets: GhAsset[], platform: Platform): GhAsset | null {
  const own = assets.filter(a => assetPlatform(a.name) === platform);
  if (platform === 'windows') return own.find(a => /setup.*\.exe$/i.test(a.name)) ?? own[0] ?? null;
  if (platform === 'linux') return own.find(a => /\.appimage$/i.test(a.name)) ?? own[0] ?? null;
  return own[0] ?? null;
}

async function fetchReleasePage(perPage: number, page: number): Promise<GhRelease[]> {
  const res = await fetch(`${RELEASES_API}?per_page=${perPage}&page=${page}`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'GLOW-Bot-LauncherStats' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`GitHub releases ${res.status}`);
  return (await res.json()) as GhRelease[];
}

const releaseVersion = (tag: string) => tag.replace(/^v/i, '').replace(/-stable$/i, '');

export interface LauncherRelease {
  version: string;
  url: string;
  body: string;
  publishedAt: Date;
  downloads: Partial<Record<Platform, string>>;
}

/** Newest stable release, or null. `downloads` is empty while its files are still uploading. */
export async function fetchLatestLauncherRelease(): Promise<LauncherRelease | null> {
  const [release] = (await fetchReleasePage(10, 1))
    .filter(r => !r.draft && !r.prerelease)
    .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at));
  if (!release) return null;
  const downloads: Partial<Record<Platform, string>> = {};
  for (const p of PLATFORMS) {
    const asset = preferredAsset(release.assets ?? [], p);
    if (asset) downloads[p] = asset.browser_download_url;
  }
  return {
    version: releaseVersion(release.tag_name), url: release.html_url, body: release.body ?? '',
    publishedAt: new Date(release.published_at), downloads,
  };
}

export async function fetchLauncherDownloadStats(): Promise<LauncherDownloadStats> {
  const all: GhRelease[] = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await fetchReleasePage(100, page);
    all.push(...batch.filter(r => !r.draft));
    if (batch.length < 100) break;
  }
  all.sort((a, b) => Date.parse(a.published_at) - Date.parse(b.published_at));

  const totals: Record<Platform, number> = { windows: 0, android: 0, linux: 0 };
  const latest: Partial<Record<Platform, PlatformLatest>> = {};
  const releases: ReleaseStats[] = all.map(r => {
    const downloads: Record<Platform, number | null> = { windows: null, android: null, linux: null };
    for (const a of r.assets ?? []) {
      const p = assetPlatform(a.name);
      if (!p) continue;
      downloads[p] = (downloads[p] ?? 0) + (a.download_count ?? 0);
      totals[p] += a.download_count ?? 0;
    }
    const version = releaseVersion(r.tag_name);
    for (const p of PLATFORMS) {
      const asset = preferredAsset(r.assets ?? [], p);
      if (asset) latest[p] = { version, url: asset.browser_download_url, fileName: asset.name };
    }
    return { tag: r.tag_name, version, publishedAt: r.published_at, url: r.html_url, downloads };
  });

  return { releases, totals, total: totals.windows + totals.android + totals.linux, latest };
}

// ─── Chart rendering ──────────────────────────────────────────────────────────

const CW = 1600, CH = 720;
const PAD = { left: 96, right: 150, top: 92, bottom: 118 };
const fmt = (n: number) => n.toLocaleString('en-US');

function niceMax(v: number): number {
  if (v <= 0) return 10;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * exp >= v * 1.08) return m * exp;
  return 10 * exp;
}

interface Frame { ctx: CanvasRenderingContext2D; x: (i: number) => number; y: (v: number) => number; }

function drawFrame(ctx: CanvasRenderingContext2D, labels: string[], max: number): Frame {
  const pw = CW - PAD.left - PAD.right, ph = CH - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (labels.length <= 1 ? pw / 2 : (i / (labels.length - 1)) * pw);
  const y = (v: number) => PAD.top + ph - (v / max) * ph;

  // Recessive grid + Y labels
  ctx.font = `22px ${FONT}`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let k = 0; k <= 5; k++) {
    const v = (max / 5) * k, yy = Math.round(y(v)) + 0.5;
    ctx.strokeStyle = k === 0 ? 'rgba(148,155,164,0.45)' : GRID;
    ctx.lineWidth = k === 0 ? 2 : 1.5;
    ctx.beginPath(); ctx.moveTo(PAD.left, yy); ctx.lineTo(CW - PAD.right + 20, yy); ctx.stroke();
    ctx.fillStyle = INK;
    ctx.fillText(fmt(Math.round(v)), PAD.left - 14, yy);
  }

  // X labels (versions), rotated; thin them out if they would overlap
  ctx.font = `19px ${FONT}`;
  const step = Math.max(1, Math.ceil(labels.length / Math.floor(pw / 30)));
  ctx.fillStyle = INK;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  labels.forEach((label, i) => {
    if (i % step !== 0 && i !== labels.length - 1) return;
    ctx.save();
    ctx.translate(x(i), CH - PAD.bottom + 16);
    ctx.rotate(-Math.PI / 4);
    ctx.fillText(label, 0, 0);
    ctx.restore();
  });
  return { ctx, x, y };
}

function drawLine(f: Frame, points: [number, number][], color: string) {
  const { ctx } = f;
  ctx.strokeStyle = color;
  ctx.lineWidth = 4;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  points.forEach(([i, v], k) => (k === 0 ? ctx.moveTo(f.x(i), f.y(v)) : ctx.lineTo(f.x(i), f.y(v))));
  ctx.stroke();
  for (const [i, v] of points) {
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(f.x(i), f.y(v), 6, 0, Math.PI * 2); ctx.fill();
  }
}

type Rect = { x: number; y: number; w: number; h: number };
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Value label next to a point; nudged upward until it clears the labels already placed. */
function directLabel(f: Frame, placed: Rect[], i: number, v: number, text: string, side: 'right' | 'above' = 'right') {
  const { ctx } = f;
  ctx.font = `bold 22px ${FONT}`;
  const w = ctx.measureText(text).width, h = 26;
  const r: Rect = side === 'right'
    ? { x: f.x(i) + 14, y: f.y(v) - h / 2, w, h }
    : { x: f.x(i) - w / 2, y: f.y(v) - h - 12, w, h };
  for (let guard = 0; guard < 12 && placed.some(p => overlaps(p, r)); guard++) r.y -= h + 2;
  placed.push(r);
  ctx.fillStyle = INK_STRONG;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, r.x, r.y + h / 2);
}

function drawLegend(ctx: CanvasRenderingContext2D, items: { label: string; color: string }[]) {
  ctx.font = `22px ${FONT}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  let x = PAD.left;
  const y = 36;
  for (const it of items) {
    ctx.strokeStyle = it.color; ctx.lineWidth = 4; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 30, y); ctx.stroke();
    ctx.fillStyle = it.color;
    ctx.beginPath(); ctx.arc(x + 15, y, 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = INK_STRONG;
    ctx.fillText(it.label, x + 42, y);
    x += 42 + ctx.measureText(it.label).width + 36;
  }
}

/** Line per platform: downloads of each release. */
export function renderPerVersionChart(stats: LauncherDownloadStats): Buffer {
  const canvas = createCanvas(CW, CH);
  const ctx = canvas.getContext('2d');
  const labels = stats.releases.map(r => r.version);
  const max = niceMax(Math.max(1, ...stats.releases.flatMap(r => PLATFORMS.map(p => r.downloads[p] ?? 0))));
  const f = drawFrame(ctx, labels, max);

  const series = PLATFORMS
    .map(p => ({ p, points: stats.releases.flatMap((r, i) => (r.downloads[p] === null ? [] : [[i, r.downloads[p]!] as [number, number]])) }))
    .filter(s => s.points.length > 0);

  for (const s of series) drawLine(f, s.points, SERIES_COLOR[s.p]);

  // Selective labels: Windows peak, then the latest value of every series.
  const placed: Rect[] = [];
  const win = series.find(s => s.p === 'windows');
  if (win) {
    const peak = win.points.reduce((a, b) => (b[1] > a[1] ? b : a));
    if (peak !== win.points[win.points.length - 1]) directLabel(f, placed, peak[0], peak[1], fmt(peak[1]), 'above');
  }
  for (const s of [...series].sort((a, b) => b.points[b.points.length - 1][1] - a.points[a.points.length - 1][1])) {
    const [i, v] = s.points[s.points.length - 1];
    directLabel(f, placed, i, v, fmt(v));
  }

  drawLegend(ctx, series.map(s => ({ label: `${PLATFORM_LABEL[s.p]} · ${fmt(stats.totals[s.p])}`, color: SERIES_COLOR[s.p] })));
  return canvas.toBuffer('image/png');
}

/** Single line: running total of downloads across all platforms, release by release. */
export function renderTotalsChart(stats: LauncherDownloadStats): Buffer {
  const canvas = createCanvas(CW, CH);
  const ctx = canvas.getContext('2d');
  const labels = stats.releases.map(r => r.version);
  let run = 0;
  const points: [number, number][] = stats.releases.map((r, i) => {
    run += PLATFORMS.reduce((s, p) => s + (r.downloads[p] ?? 0), 0);
    return [i, run];
  });
  const max = niceMax(Math.max(1, run));
  const f = drawFrame(ctx, labels, max);

  // Soft area under the line
  const grad = ctx.createLinearGradient(0, PAD.top, 0, CH - PAD.bottom);
  grad.addColorStop(0, 'rgba(210,142,5,0.30)');
  grad.addColorStop(1, 'rgba(210,142,5,0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(f.x(points[0][0]), f.y(0));
  for (const [i, v] of points) ctx.lineTo(f.x(i), f.y(v));
  ctx.lineTo(f.x(points[points.length - 1][0]), f.y(0));
  ctx.closePath();
  ctx.fill();

  drawLine(f, points, TOTAL_COLOR);
  const [li, lv] = points[points.length - 1];
  directLabel(f, [], li, lv, fmt(lv));

  ctx.font = `22px ${FONT}`;
  ctx.fillStyle = INK_STRONG;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('Cumulative downloads · all platforms', PAD.left, 36);
  return canvas.toBuffer('image/png');
}
