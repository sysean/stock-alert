import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';

export interface PidfileOptions {
  isAlive?: (pid: number) => boolean;
}

function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function readPidfile(path: string): number | undefined {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8').trim();
  } catch {
    return undefined;
  }
  return /^\d+$/.test(raw) ? Number(raw) : undefined;
}

export function acquirePidfile(path: string, pid: number, options: PidfileOptions = {}): void {
  const isAlive = options.isAlive ?? defaultIsAlive;
  const existing = readPidfile(path);
  if (existing !== undefined && existing !== pid && isAlive(existing)) {
    throw new Error(`daemon already running (pid ${existing})`);
  }
  writeFileSync(path, `${pid}\n`, { mode: 0o600 });
}

export function removePidfile(path: string, ownPid: number): void {
  if (readPidfile(path) !== ownPid) {
    return;
  }
  try {
    unlinkSync(path);
  } catch {
    // already gone
  }
}
