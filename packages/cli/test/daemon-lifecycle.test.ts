import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { run } from '../src/program.js';
import { harness } from './helpers.js';

const pidPath = (home: string) => join(home, '.stock-alert', 'daemon.pid');

it('start spawns the daemon, waits for health and reports the pid', async () => {
  const h = await harness({ healthy: false });
  h.ctx.spawnDaemon = vi.fn(() => {
    h.routes.set('GET /health', { body: { ok: true } });
    return 4242;
  });
  expect(await run(['daemon', 'start'], h.ctx)).toBe(0);
  expect(h.ctx.spawnDaemon).toHaveBeenCalledTimes(1);
  expect(h.out.join('')).toContain('4242');
});

it('start is a no-op when the daemon is already healthy', async () => {
  const h = await harness({ healthy: false });
  h.routes.set('GET /health', { body: { ok: true } });
  await writeFile(pidPath(h.home), '77\n');
  h.ctx.isAlive = (pid) => pid === 77;
  h.ctx.spawnDaemon = vi.fn(() => 1);
  expect(await run(['daemon', 'start'], h.ctx)).toBe(0);
  expect(h.ctx.spawnDaemon).not.toHaveBeenCalled();
  expect(h.out.join('')).toContain('already running');
});

it('start removes a stale pidfile before spawning', async () => {
  const h = await harness({ healthy: false });
  await writeFile(pidPath(h.home), '999\n');
  h.ctx.spawnDaemon = () => {
    h.routes.set('GET /health', { body: { ok: true } });
    return 5;
  };
  expect(await run(['daemon', 'start'], h.ctx)).toBe(0);
  await expect(stat(pidPath(h.home))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('start fails with exit 1 when the daemon never becomes healthy', async () => {
  const h = await harness({ healthy: false });
  h.ctx.spawnDaemon = () => 5;
  expect(await run(['daemon', 'start'], h.ctx)).toBe(1);
  expect(h.err.join('')).toContain('logs');
});

it('stop sends SIGTERM and waits for the process to exit', async () => {
  const h = await harness({ healthy: false });
  await writeFile(pidPath(h.home), '77\n');
  let alive = true;
  h.ctx.isAlive = () => alive;
  h.ctx.kill = vi.fn(() => {
    alive = false;
  });
  expect(await run(['daemon', 'stop'], h.ctx)).toBe(0);
  expect(h.ctx.kill).toHaveBeenCalledWith(77, 'SIGTERM');
});

it('stop on a stale pidfile cleans it up and succeeds', async () => {
  const h = await harness({ healthy: false });
  await writeFile(pidPath(h.home), '77\n');
  expect(await run(['daemon', 'stop'], h.ctx)).toBe(0);
  expect(h.out.join('')).toContain('not running');
  await expect(stat(pidPath(h.home))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('stop fails when the process refuses to exit', async () => {
  const h = await harness({ healthy: false });
  await writeFile(pidPath(h.home), '77\n');
  h.ctx.isAlive = () => true;
  expect(await run(['daemon', 'stop'], h.ctx)).toBe(1);
});

it('restart stops then starts', async () => {
  const h = await harness({ healthy: false });
  await writeFile(pidPath(h.home), '77\n');
  let alive = true;
  h.ctx.isAlive = () => alive;
  h.ctx.kill = () => {
    alive = false;
  };
  h.ctx.spawnDaemon = () => {
    h.routes.set('GET /health', { body: { ok: true } });
    return 78;
  };
  expect(await run(['daemon', 'restart'], h.ctx)).toBe(0);
  expect(h.out.join('')).toContain('78');
});

it('logs prints the tail of the daemon log', async () => {
  const h = await harness({ healthy: false });
  const logs = join(h.home, '.stock-alert', 'logs');
  await mkdir(logs, { recursive: true });
  const lines = Array.from({ length: 80 }, (_, i) => `line ${i + 1}`);
  await writeFile(join(logs, 'daemon.log'), `${lines.join('\n')}\n`);
  expect(await run(['daemon', 'logs', '-n', '3'], h.ctx)).toBe(0);
  expect(h.out.join('')).toBe('line 78\nline 79\nline 80\n');
  expect((await readFile(join(logs, 'daemon.log'), 'utf8')).length).toBeGreaterThan(0);
});

it('logs reports a missing log file', async () => {
  const h = await harness({ healthy: false });
  expect(await run(['daemon', 'logs'], h.ctx)).toBe(1);
});
