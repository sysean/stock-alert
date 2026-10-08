import { readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { ApiClient, dataDir } from './client.js';
import { CliError, type CliContext } from './context.js';

const POLL_MS = 200;
const WAIT_ATTEMPTS = 25;

export function pidfilePath(ctx: CliContext): string {
  return join(dataDir(ctx), 'daemon.pid');
}

export function logPath(ctx: CliContext): string {
  return join(dataDir(ctx), 'logs', 'daemon.log');
}

function readPid(ctx: CliContext): number | undefined {
  try {
    const raw = readFileSync(pidfilePath(ctx), 'utf8').trim();
    return /^\d+$/.test(raw) ? Number(raw) : undefined;
  } catch {
    return undefined;
  }
}

function removePidfile(ctx: CliContext): void {
  try {
    unlinkSync(pidfilePath(ctx));
  } catch {
    // already gone
  }
}

/** Returns the live daemon pid, cleaning up a stale pidfile as a side effect. */
export function livePid(ctx: CliContext): number | undefined {
  const pid = readPid(ctx);
  if (pid === undefined) {
    return undefined;
  }
  if (ctx.isAlive(pid)) {
    return pid;
  }
  removePidfile(ctx);
  return undefined;
}

async function healthy(client: ApiClient): Promise<boolean> {
  try {
    await client.request('GET', '/health');
    return true;
  } catch {
    return false;
  }
}

export async function startDaemon(
  ctx: CliContext,
): Promise<{ pid: number; alreadyRunning: boolean }> {
  const client = new ApiClient(ctx);
  const existing = livePid(ctx);
  if (existing !== undefined && (await healthy(client))) {
    return { pid: existing, alreadyRunning: true };
  }
  const pid = ctx.spawnDaemon();
  for (let attempt = 0; attempt < WAIT_ATTEMPTS; attempt += 1) {
    if (await healthy(client)) {
      return { pid, alreadyRunning: false };
    }
    await ctx.sleep(POLL_MS);
  }
  throw new CliError('daemon did not become healthy in time; check: stockalert daemon logs');
}

export async function stopDaemon(ctx: CliContext): Promise<'stopped' | 'not-running'> {
  const pid = livePid(ctx);
  if (pid === undefined) {
    return 'not-running';
  }
  ctx.kill(pid, 'SIGTERM');
  for (let attempt = 0; attempt < WAIT_ATTEMPTS; attempt += 1) {
    if (!ctx.isAlive(pid)) {
      return 'stopped';
    }
    await ctx.sleep(POLL_MS);
  }
  throw new CliError(`daemon (pid ${pid}) did not exit after SIGTERM`);
}
