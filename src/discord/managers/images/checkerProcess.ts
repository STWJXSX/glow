import { AsyncLocalStorage } from 'node:async_hooks';
import { fork } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import type { RenderLockerPageOptions } from './br/locker/types.ts';
import type { RenderStwCardsGridOptions } from './stw/campaign/stwSharpGrid.ts';
import type { RenderInventoryPageOptions } from './stw/theater/types.ts';
import type { renderStwResourcesImage } from './stw/resources/resourcesRenderer.ts';

// Only prepared display data crosses IPC. Auth, profile queries and temp directories
// remain in the parent. Never pass the checker context or inherit bot credentials.
export type RenderJob =
  | { kind: 'locker'; options: Omit<RenderLockerPageOptions, 'perf' | 'scratch'> }
  | { kind: 'cards'; options: RenderStwCardsGridOptions; footer?: Buffer }
  | { kind: 'inventory'; options: RenderInventoryPageOptions; footer?: Buffer }
  | { kind: 'resources'; args: Parameters<typeof renderStwResourcesImage> };

export interface RenderReply {
  buffer: Buffer;
  peakKb: number;
}

export interface RenderStats {
  peakKb: number;
  processes: number;
  failure?: string;
}

// Scoped to the checker's existing serial queue. Concurrent non-checker commands
// and the worker itself render normally, without spawning another child.
export const checkerRenderScope = new AsyncLocalStorage<RenderStats>();

const worker = new URL('./checkerWorker.ts', import.meta.url);
const memoryReserve = 64 * 1024 * 1024;

function renderEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { MALLOC_ARENA_MAX: '2' };
  for (const key of [
    'PATH', 'SystemRoot', 'HOME', 'TEMP', 'TMP', 'TMPDIR', 'NODE_ENV', 'LANG', 'TZ',
    'GLOW_LOCKER_PACKS', 'GLOW_LOCKER_BINARY', 'GLOW_CACHE_DIR', 'GLOW_ARTIFACTS_ROOT', 'GLOW_COSMETICS_CACHE_DIR', 'FONTCONFIG_PATH', 'FONTCONFIG_FILE',
  ]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

// Docker accounts for both processes. Discount reclaimable file cache, as docker stats does.
async function memoryLimit(): Promise<number> {
  if (process.platform !== 'linux') return Infinity;
  const value = Number(await readFile('/sys/fs/cgroup/memory.max', 'utf8').catch(() => 'max'));
  return value > 0 ? value : Infinity;
}

async function remainingMemory(limit: number): Promise<number> {
  const [usage, stat] = await Promise.all([
    readFile('/sys/fs/cgroup/memory.current', 'utf8'),
    readFile('/sys/fs/cgroup/memory.stat', 'utf8'),
  ]);
  return limit - Number(usage) + Number(/^inactive_file (\d+)/m.exec(stat)?.[1] ?? 0);
}

export async function renderInChild(job: RenderJob, timeoutMs = 180_000): Promise<Buffer> {
  const stats = checkerRenderScope.getStore();
  const limit = await memoryLimit();
  const guarded = Number.isFinite(limit);
  if (guarded && await remainingMemory(limit).catch(() => Infinity) < memoryReserve) {
    if (stats) stats.failure = 'container memory pressure';
    throw new Error('Insufficient memory for checker image');
  }
  const child = fork(worker, [], {
    serialization: 'advanced',
    execArgv: [],
    env: renderEnvironment(),
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  if (stats) stats.processes++;

  return new Promise<Buffer>((resolve, reject) => {
    let reply: RenderReply | undefined;
    let failure: string | undefined;
    let closed = false;
    function stop(reason: string) {
      if (closed || failure) return;
      failure = reason;
      child.kill('SIGKILL');
    }

    const deadline = setTimeout(() => stop('timeout'), timeoutMs);
    let checking = false;
    const monitor = guarded ? setInterval(async () => {
      if (checking || closed || failure) return;
      checking = true;
      try {
        if (await remainingMemory(limit) < memoryReserve) stop('container memory pressure');
      } catch {
        // Hosts without readable cgroup counters still have the render deadline.
      } finally {
        checking = false;
      }
    }, 100) : undefined;

    child.on('error', () => stop('process error'));
    child.once('message', (message: RenderReply) => { reply = message; });
    // Wait for close, including after SIGKILL, before the queue can start the next page.
    child.once('close', (code, signal) => {
      closed = true;
      clearTimeout(deadline);
      clearInterval(monitor);
      if (!failure && code === 0 && reply && Buffer.isBuffer(reply.buffer) && reply.buffer.length) {
        if (stats) stats.peakKb = Math.max(stats.peakKb, reply.peakKb);
        resolve(reply.buffer);
      } else {
        const reason = failure ?? signal ?? `exit ${code}`;
        if (stats) stats.failure = reason;
        reject(new Error(`Checker ${job.kind} render failed (${reason})`));
      }
    });
    try {
      child.send(job, error => { if (error) stop('IPC error'); });
    } catch {
      stop('serialization error');
    }
  });
}

// /locker and checker jobs share one container and one CPU. Release the queue
// between checker categories, even when a render failed.
let renderQueue = Promise.resolve();
export function enqueueImageRender<T>(run: () => Promise<T>): Promise<T> {
  const result = renderQueue.then(run);
  renderQueue = result.then(() => {}, () => {});
  return result;
}
