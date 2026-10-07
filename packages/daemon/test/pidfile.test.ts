import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { acquirePidfile, readPidfile, removePidfile } from '../src/pidfile.js';

let dir: string;
let path: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'stock-alert-pid-'));
  path = join(dir, 'daemon.pid');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it('writes the pid and reads it back', async () => {
  acquirePidfile(path, 4321, { isAlive: () => false });
  expect((await readFile(path, 'utf8')).trim()).toBe('4321');
  expect(readPidfile(path)).toBe(4321);
});

it('refuses to start when the recorded pid is alive', async () => {
  await writeFile(path, '999\n');
  expect(() => acquirePidfile(path, 4321, { isAlive: (pid) => pid === 999 })).toThrow(
    /already running.*999/,
  );
});

it('overwrites a stale pidfile', async () => {
  await writeFile(path, '999\n');
  acquirePidfile(path, 4321, { isAlive: () => false });
  expect(readPidfile(path)).toBe(4321);
});

it('treats garbage content as stale and a missing file as undefined', async () => {
  expect(readPidfile(path)).toBeUndefined();
  await writeFile(path, 'not-a-pid');
  expect(readPidfile(path)).toBeUndefined();
  acquirePidfile(path, 7, { isAlive: () => true });
  expect(readPidfile(path)).toBe(7);
});

it('removes only its own pidfile and tolerates a missing one', async () => {
  acquirePidfile(path, 4321, { isAlive: () => false });
  removePidfile(path, 1);
  expect(readPidfile(path)).toBe(4321);
  removePidfile(path, 4321);
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(() => removePidfile(path, 4321)).not.toThrow();
});
