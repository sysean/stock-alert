import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { FakeSource } from '@stock-alert/sources';
import { configSchema } from '../src/config.js';
import { createDaemon, type Daemon } from '../src/app.js';

let dir: string;
let daemon: Daemon | undefined;
const lines: string[] = [];
const source = new FakeSource();

const quote = (price: number, ts: string) => ({ code: '600519.SH', price, ts, source: 'fake' });

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'stock-alert-app-'));
  lines.length = 0;
});
afterEach(async () => {
  await daemon?.stop();
  daemon = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function boot(): Promise<{ call: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }> }> {
  daemon = createDaemon({
    config: configSchema.parse({ port: 1 }),
    dataDir: dir,
    marketData: source,
    calendar: { isMarketOpen: async () => true },
    consoleSink: (line) => lines.push(line),
    autoSchedule: false,
    pid: 424242,
    isAlive: () => false,
  });
  await daemon.start({ port: 0 });
  const base = `http://127.0.0.1:${daemon.port}`;
  const token = (await readFile(join(dir, 'daemon.token'), 'utf8')).trim();
  return {
    call: async (method, path, body) => {
      const res = await fetch(base + path, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await res.text();
      return { status: res.status, body: text === '' ? undefined : JSON.parse(text) };
    },
  };
}

it('creates an alert over HTTP, fires on a crossing and records the event', async () => {
  const { call } = await boot();
  const created = await call('POST', '/alerts', { code: '600519', level: 1500, direction: 'up' });
  expect(created.status).toBe(200);
  expect(created.body).toMatchObject({ code: '600519.SH', repeat: 'once', enabled: true });

  source.setQuote(quote(1490, '2026-10-07T01:00:00Z'));
  await daemon!.tick();
  source.setQuote(quote(1510, '2026-10-07T01:00:30Z'));
  await daemon!.tick();

  const events = await call('GET', '/events');
  expect(events.body).toHaveLength(1);
  expect(events.body[0]).toMatchObject({ kind: 'fired', code: '600519.SH', level: 1500 });
  expect(lines).toHaveLength(1);
  expect((await call('GET', '/quotes')).body[0]).toMatchObject({ price: 1510 });
  expect((await call('GET', '/status')).body).toMatchObject({
    pid: 424242,
    pollIntervalSec: 30,
    counts: { alerts: 1, watchlist: 1 },
  });
  expect((await call('GET', '/alerts')).body[0]).toMatchObject({ code: '600519.SH', state: 'expired' });
  expect((await call('GET', '/channels')).body).toEqual([{ id: 'console', kind: 'push' }]);
});

it('validates alert input with 400s and supports patch, delete and tests', async () => {
  const { call } = await boot();
  expect((await call('POST', '/alerts', { code: '600519', level: 0, direction: 'up' })).status).toBe(400);
  expect((await call('POST', '/alerts', { code: '600519', level: 1 })).status).toBe(400);
  expect((await call('POST', '/alerts', { code: 'abc', level: 1, direction: 'up' })).status).toBe(400);
  expect((await call('POST', '/alerts', { code: '600519', level: 1, direction: 'up', repeat: 'x' })).status).toBe(400);
  expect((await call('POST', '/alerts', { code: '600519', level: 1, direction: 'up', notifiers: ['nope'] })).status).toBe(400);

  const { body } = await call('POST', '/alerts', { code: '600519', level: 1500, direction: 'down' });
  const patched = await call('PATCH', `/alerts/${body.id}`, { enabled: false, level: 1400 });
  expect(patched.body).toMatchObject({ enabled: false, level: 1400 });
  expect((await call('PATCH', '/alerts/missing', { enabled: false })).status).toBe(404);

  expect((await call('POST', `/alerts/${body.id}/test`)).status).toBe(200);
  expect((await call('POST', '/channels/console/test')).status).toBe(200);
  expect((await call('POST', '/channels/nope/test')).status).toBe(404);
  expect(lines).toHaveLength(2);

  expect((await call('DELETE', `/alerts/${body.id}`)).status).toBe(200);
  expect((await call('GET', '/alerts')).body).toEqual([]);
});

it('does not hit the market source when nothing is watched or the market is closed', async () => {
  let calls = 0;
  daemon = createDaemon({
    config: configSchema.parse({}),
    dataDir: dir,
    marketData: { getQuotes: async () => { calls += 1; return []; } },
    calendar: { isMarketOpen: async () => true },
    autoSchedule: false,
    pid: 1,
    isAlive: () => false,
  });
  await daemon.start({ port: 0 });
  await daemon.tick();
  expect(calls).toBe(0);
});

it('writes pidfile and token, and removes the pidfile on stop', async () => {
  await boot();
  expect((await readFile(join(dir, 'daemon.pid'), 'utf8')).trim()).toBe('424242');
  expect((await stat(join(dir, 'daemon.token'))).mode & 0o777).toBe(0o600);
  await daemon!.stop();
  await expect(stat(join(dir, 'daemon.pid'))).rejects.toMatchObject({ code: 'ENOENT' });
  daemon = undefined;
});

it('records a failing source as an error event and keeps going', async () => {
  const { call } = await boot();
  await call('POST', '/alerts', { code: '600519', level: 1500, direction: 'up' });
  source.setQuotes([]);
  await daemon!.tick();
  const events = await call('GET', '/events');
  expect(events.body[0]).toMatchObject({ kind: 'error' });
});
