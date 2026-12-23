import { execFile, type ExecFileOptions } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface Semaphore {
  /** Runs `fn` when a slot is free; `acquireTimeoutMs` overrides the default wait cap. */
  run<T>(fn: () => Promise<T>, acquireTimeoutMs?: number): Promise<T>;
  readonly activeCount: number;
  readonly waitingCount: number;
}

/**
 * FIFO semaphore. At most `maxConcurrent` jobs run at once; the rest wait in
 * order and fail with a timeout error if they wait longer than
 * `acquireTimeoutMs`. Slots always release, even when a job throws.
 */
function createSemaphore(maxConcurrent: number, acquireTimeoutMs = 15_000): Semaphore {
  let active = 0;
  interface Waiter {
    resolve: () => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }
  const waiters: Waiter[] = [];

  const pump = (): void => {
    while (active < maxConcurrent && waiters.length > 0) {
      const waiter = waiters.shift()!;
      clearTimeout(waiter.timer);
      active++;
      waiter.resolve();
    }
  };

  return {
    get activeCount() {
      return active;
    },
    get waitingCount() {
      return waiters.length;
    },
    async run<T>(fn: () => Promise<T>, acquireTimeoutOverrideMs?: number): Promise<T> {
      const acquireTimeoutMsEffective = acquireTimeoutOverrideMs ?? acquireTimeoutMs;
      if (active < maxConcurrent) {
        active++;
      } else {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            const index = waiters.findIndex((w) => w.timer === timer);
            if (index >= 0) waiters.splice(index, 1);
            reject(new Error(`Heavy-job queue timeout after ${acquireTimeoutMsEffective}ms`));
          }, acquireTimeoutMsEffective);
          waiters.push({ resolve, reject, timer });
        });
      }
      try {
        return await fn();
      } finally {
        active--;
        pump();
      }
    },
  };
}

/** Slots for subprocess-heavy work, bounded by cores AND RAM (each ffmpeg
 * slot can hold ~200MB+; on small free-tier containers 4 slots OOM-kill). */
export function computeHeavyGateSlots(totalMemBytes: number, cpuCount: number): number {
  const gb = totalMemBytes / 1024 ** 3;
  const byMem = gb < 1 ? 1 : gb < 2 ? 2 : 4;
  const byCpu = Math.max(1, (cpuCount || 2) - 1);
  return Math.max(1, Math.min(4, byMem, byCpu));
}

const HEAVY_GATE_SLOTS = computeHeavyGateSlots(os.totalmem(), os.cpus().length);

/** Shared gate for render/ffmpeg subprocesses so many groups cannot pile onto the CPU at once. */
export const heavyGate = createSemaphore(HEAVY_GATE_SLOTS, 15_000);

/** promisified execFile, but only runs when a heavy-gate slot is free. */
export async function execFileHeavy(
  file: string,
  args: readonly string[] = [],
  options?: ExecFileOptions
): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await heavyGate.run(() => execFileAsync(file, [...args], options));
  return { stdout: String(stdout), stderr: String(stderr) };
}
