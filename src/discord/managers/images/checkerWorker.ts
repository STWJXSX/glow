import { readFileSync } from 'node:fs';
import type { RenderJob, RenderReply } from './checkerProcess.ts';

async function render(job: RenderJob): Promise<Buffer> {
  switch (job.kind) {
    case 'locker': {
      const { createLockerPageScratch } = await import('./br/locker/types.ts');
      const { renderLockerPageToBuffer } = await import('./br/locker/lockerSharpGrid.ts');
      return renderLockerPageToBuffer({ ...job.options, scratch: createLockerPageScratch() });
    }
    case 'cards': {
      const { renderStwCardsGridToBuffer } = await import('./stw/campaign/stwSharpGrid.ts');
      return renderStwCardsGridToBuffer(job.options, job.footer);
    }
    case 'inventory': {
      const { renderInventoryPageToBuffer } = await import('./stw/theater/inventorySharpGrid.ts');
      return renderInventoryPageToBuffer(job.options, job.footer);
    }
    case 'resources': {
      const { renderStwResourcesImage } = await import('./stw/resources/resourcesRenderer.ts');
      return renderStwResourcesImage(...job.args);
    }
  }
}

// Linux getrusage can include the parent's high-water mark before exec.
function peakKb(): number {
  if (process.platform === 'linux') {
    try {
      const match = /^VmHWM:\s+(\d+)/m.exec(readFileSync('/proc/self/status', 'utf8'));
      if (match) return Number(match[1]);
    } catch { /* procfs is optional */ }
  }
  return process.resourceUsage().maxRSS;
}

if (process.send) {
  process.once('disconnect', () => process.exit(1));
  process.once('message', async (job: RenderJob) => {
    try {
      const buffer = await render(job);
      const reply: RenderReply = { buffer, peakKb: peakKb() };
      process.send!(reply, (error: Error | null) => process.exit(error ? 1 : 0));
    } catch {
      process.exit(1);
    }
  });
}
