import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { INDEX_SYMBOLS, MarketDataError } from '@stock-alert/core';
import { openStorage } from '@stock-alert/core/storage';
import { FakeSource } from '@stock-alert/sources';
import { configSchema } from '../src/config.js';
import { createDaemon, type Daemon, type DaemonOptions } from '../src/app.js';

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
    platform: 'linux',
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
  source.setQuote({ ...quote(1490, '2026-10-06T07:00:00Z'), name: '贵州茅台', prevClose: 1480 });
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
  source.setQuote(quote(1490, '2026-10-06T07:00:00Z'));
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
    platform: 'linux',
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

it('refreshes a watchlist quote on a tick when the stock has no alert', async () => {
  source.setQuotes([]);
  const { call } = await boot();
  expect((await call('POST', '/watchlist', { code: '000001.SZ' })).status).toBe(200);

  source.setQuote({ code: '000001.SZ', price: 12, ts: '2026-10-07T01:00:00Z', source: 'fake' });
  await daemon!.tick();

  expect((await call('GET', '/quotes')).body).toEqual(
    expect.arrayContaining([expect.objectContaining({ code: '000001.SZ', price: 12 })]),
  );
  expect((await call('GET', '/events')).body).toEqual([]);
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
  source.setQuote(quote(1490, '2026-10-06T07:00:00Z'));
  await call('POST', '/alerts', { code: '600519', level: 1500, direction: 'up' });
  source.setQuotes([]);
  await daemon!.tick();
  const events = await call('GET', '/events');
  expect(events.body[0]).toMatchObject({ kind: 'error' });
});


it('verifies the stock exists and caches its name and last close when adding', async () => {
  const { call } = await boot();
  source.setQuotes([]);
  const unknown = await call('POST', '/alerts', { code: '600999', level: 10, direction: 'up' });
  expect(unknown.status).toBe(400);
  expect(unknown.body.error).toContain('600999.SH');
  expect((await call('GET', '/alerts')).body).toEqual([]);
  expect((await call('GET', '/watchlist')).body).toEqual([]);

  source.setQuote({ ...quote(1490, '2026-10-06T07:00:00Z'), name: '贵州茅台', prevClose: 1480 });
  expect((await call('POST', '/alerts', { code: '600519', level: 1500, direction: 'up' })).status).toBe(200);
  expect((await call('GET', '/quotes')).body[0]).toMatchObject({
    code: '600519.SH',
    name: '贵州茅台',
    price: 1490,
    prevClose: 1480,
  });
});

it('answers 502 when the stock cannot be verified because the source is failing', async () => {
  daemon = createDaemon({
    platform: 'linux',
    config: configSchema.parse({}),
    dataDir: dir,
    marketData: {
      getQuotes: async () => {
        throw new MarketDataError('timeout', { retryable: true, reason: 'network' });
      },
    },
    calendar: { isMarketOpen: async () => true },
    autoSchedule: false,
    pid: 3,
    isAlive: () => false,
  });
  await daemon.start({ port: 0 });
  const token = (await readFile(join(dir, 'daemon.token'), 'utf8')).trim();
  const res = await fetch(`http://127.0.0.1:${daemon.port}/alerts`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ code: '600519', level: 1, direction: 'up' }),
  });
  expect(res.status).toBe(502);
  expect(((await res.json()) as { error: string }).error).toContain('timeout');
});

it('backfills names for watched stocks that have no cached quote on start', async () => {
  const seed = createDaemon({
    platform: 'linux',
    config: configSchema.parse({}),
    dataDir: dir,
    marketData: { getQuotes: async () => [{ ...quote(1490, '2026-10-06T07:00:00Z'), name: 'Seed' }] },
    calendar: { isMarketOpen: async () => true },
    autoSchedule: false,
    pid: 5,
    isAlive: () => false,
  });
  await seed.start({ port: 0 });
  const token = (await readFile(join(dir, 'daemon.token'), 'utf8')).trim();
  await fetch(`http://127.0.0.1:${seed.port}/alerts`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ code: '600519', level: 1500, direction: 'up' }),
  });
  await seed.stop();
  // Simulate an older database: alert exists but the quote cache is empty.
  const storage = openStorage(join(dir, 'stock-alert.db'));
  storage.db.prepare('DELETE FROM quotes').run();
  storage.close();

  source.setQuote({ ...quote(1490, '2026-10-06T07:00:00Z'), name: '贵州茅台' });
  daemon = createDaemon({
    platform: 'linux',
    config: configSchema.parse({}),
    dataDir: dir,
    marketData: source,
    calendar: { isMarketOpen: async () => true },
    autoSchedule: false,
    pid: 6,
    isAlive: () => false,
  });
  await daemon.start({ port: 0 });
  await daemon.backfillDone;
  const res = await fetch(`http://127.0.0.1:${daemon.port}/quotes`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(((await res.json()) as Array<{ name: string }>)[0]?.name).toBe('贵州茅台');
});

function withSymbols(symbols: DaemonOptions['symbols'], marketData: DaemonOptions['marketData'] = source) {
  daemon = createDaemon({
    platform: 'linux',
    config: configSchema.parse({}),
    dataDir: dir,
    marketData,
    symbols,
    calendar: { isMarketOpen: async () => true },
    autoSchedule: false,
    pid: 9,
    isAlive: () => false,
  });
  return daemon.start({ port: 0 }).then(async () => {
    const token = (await readFile(join(dir, 'daemon.token'), 'utf8')).trim();
    return (path: string, init?: RequestInit) =>
      fetch(`http://127.0.0.1:${daemon!.port}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      });
  });
}

const list = [
  { code: '600519.SH', name: '贵州茅台', exchange: 'SSE' },
  { code: '000001.SZ', name: '平安银行', exchange: 'SZSE' },
];
const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body) });

it('tushare stock list is authoritative: unknown codes are rejected even if the quote source would answer', async () => {
  source.setQuote(quote(10, '2026-10-06T07:00:00Z'));
  const call = await withSymbols({ search: async () => list });
  const res = await call('/alerts', post({ code: '600519', level: 1500, direction: 'up' }));
  expect(res.status).toBe(200);
  source.setQuote({ code: '688999.SH', price: 5, ts: '2026-10-06T07:00:00Z', source: 'fake' });
  const unknown = await call('/alerts', post({ code: '688999', level: 6, direction: 'up' }));
  expect(unknown.status).toBe(400);
  expect(((await unknown.json()) as { error: string }).error).toContain('688999.SH');
});

it('takes the stock name from tushare, and still accepts when the quote source is down', async () => {
  const call = await withSymbols(
    { search: async () => list },
    {
      getQuotes: async () => {
        throw new MarketDataError('sina down', { retryable: true, reason: 'network' });
      },
    },
  );
  const res = await call('/alerts', post({ code: '000001', level: 12, direction: 'up' }));
  expect(res.status).toBe(200);
});

it('names come from tushare even when sina reports a different name', async () => {
  source.setQuote({ ...quote(1490, '2026-10-06T07:00:00Z'), name: 'SINA NAME' });
  const call = await withSymbols({ search: async () => list });
  await call('/alerts', post({ code: '600519', level: 1500, direction: 'up' }));
  const quotes = (await (await call('/quotes')).json()) as Array<{ name: string }>;
  expect(quotes[0]?.name).toBe('贵州茅台');
});

it('falls back to the quote source when tushare is unavailable or returns nothing', async () => {
  source.setQuote({ ...quote(1490, '2026-10-06T07:00:00Z'), name: 'SINA NAME' });
  for (const symbols of [
    { search: async () => { throw new Error('no permission'); } },
    { search: async () => [] },
  ]) {
    const call = await withSymbols(symbols);
    const ok = await call('/alerts', post({ code: '600519', level: 1500, direction: 'up' }));
    expect(ok.status).toBe(200);
    source.setQuotes([]);
    const unknown = await call('/alerts', post({ code: '600519', level: 1600, direction: 'up' }));
    expect(unknown.status).toBe(400);
    await daemon!.stop();
    await rm(dir, { recursive: true, force: true });
    dir = await mkdtemp(join(tmpdir(), 'stock-alert-app-'));
    source.setQuote({ ...quote(1490, '2026-10-06T07:00:00Z'), name: 'SINA NAME' });
  }
  daemon = undefined;
});


it('adds a macOS channel on darwin and puts the stock name in test notifications', async () => {
  const shown: string[][] = [];
  daemon = createDaemon({
    config: configSchema.parse({}),
    dataDir: dir,
    marketData: source,
    calendar: { isMarketOpen: async () => true },
    consoleSink: (line) => lines.push(line),
    platform: 'darwin',
    macExec: async (_file, args) => void shown.push(args),
    autoSchedule: false,
    pid: 11,
    isAlive: () => false,
  });
  await daemon.start({ port: 0 });
  const token = (await readFile(join(dir, 'daemon.token'), 'utf8')).trim();
  const call = (path: string, init?: RequestInit) =>
    fetch(`http://127.0.0.1:${daemon!.port}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    });
  expect(((await (await call('/channels')).json()) as Array<{ id: string }>).map((c) => c.id)).toEqual([
    'console',
    'mac',
  ]);
  source.setQuote({ ...quote(1490, '2026-10-06T07:00:00Z'), name: '贵州茅台', prevClose: 1480 });
  const created = (await (await call('/alerts', post({ code: '600519', level: 1500, direction: 'up' }))).json()) as { id: string };
  expect((await call(`/alerts/${created.id}/test`, { method: 'POST' })).status).toBe(200);
  expect(shown).toHaveLength(1);
  expect(shown[0]?.join(' ')).toContain('贵州茅台');
  expect(lines.join('\n')).toContain('贵州茅台');
});

it('adds a Windows channel on win32 and sends test notifications through it', async () => {
  const shown: Array<Record<string, string>> = [];
  daemon = createDaemon({
    config: configSchema.parse({}),
    dataDir: dir,
    marketData: source,
    calendar: { isMarketOpen: async () => true },
    consoleSink: (line) => lines.push(line),
    platform: 'win32',
    windowsExec: async (_file, _args, env) => void shown.push(env),
    autoSchedule: false,
    pid: 13,
    isAlive: () => false,
  });
  await daemon.start({ port: 0 });
  const token = (await readFile(join(dir, 'daemon.token'), 'utf8')).trim();
  const call = (path: string, init?: RequestInit) =>
    fetch(`http://127.0.0.1:${daemon!.port}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    });
  expect(((await (await call('/channels')).json()) as Array<{ id: string }>).map((c) => c.id)).toEqual([
    'console',
    'windows',
  ]);
  expect((await call('/channels/windows/test', { method: 'POST' })).status).toBe(200);
  expect(shown).toHaveLength(1);
  expect(shown[0]?.STOCKALERT_TOAST_TITLE).toBeDefined();
});

it('adds the Feishu channel when a Feishu webhook is configured', async () => {
  daemon = createDaemon({
    config: configSchema.parse({
      secrets: { feishuWebhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-hook' },
    }),
    dataDir: dir,
    marketData: source,
    calendar: { isMarketOpen: async () => true },
    platform: 'linux',
    autoSchedule: false,
    pid: 14,
    isAlive: () => false,
  });
  await daemon.start({ port: 0 });
  const token = (await readFile(join(dir, 'daemon.token'), 'utf8')).trim();
  const res = await fetch(`http://127.0.0.1:${daemon.port}/channels`, { headers: { authorization: `Bearer ${token}` } });
  expect(((await res.json()) as Array<{ id: string }>).map((c) => c.id)).toEqual(['console', 'feishu']);
});

it('does not add the macOS channel on other platforms', async () => {
  daemon = createDaemon({
    config: configSchema.parse({}),
    dataDir: dir,
    marketData: source,
    calendar: { isMarketOpen: async () => true },
    platform: 'linux',
    autoSchedule: false,
    pid: 12,
    isAlive: () => false,
  });
  await daemon.start({ port: 0 });
  const token = (await readFile(join(dir, 'daemon.token'), 'utf8')).trim();
  const res = await fetch(`http://127.0.0.1:${daemon.port}/channels`, { headers: { authorization: `Bearer ${token}` } });
  expect(((await res.json()) as Array<{ id: string }>).map((c) => c.id)).toEqual(['console']);
});

it('looks up a symbol name for the add dialog without creating anything', async () => {
  source.setQuote({ ...quote(1490, '2026-10-06T07:00:00Z'), name: 'SINA NAME', prevClose: 1480 });
  const call = await withSymbols({ search: async () => list });
  const found = await call('/symbols/600519');
  expect(found.status).toBe(200);
  expect(await found.json()).toMatchObject({
    code: '600519.SH',
    name: '贵州茅台',
    price: 1490,
    ts: '2026-10-06T07:00:00Z',
  });
  expect((await call('/symbols/688999')).status).toBe(404);
  expect((await call('/symbols/abc')).status).toBe(400);
  expect(await (await call('/alerts')).json()).toEqual([]);
  expect(await (await call('/watchlist')).json()).toEqual([]);
});

it('symbol lookup falls back to the quote source when tushare is unavailable', async () => {
  source.setQuote({ ...quote(1490, '2026-10-06T07:00:00Z'), name: 'SINA NAME' });
  const call = await withSymbols({ search: async () => { throw new Error('no permission'); } });
  expect(await (await call('/symbols/600519')).json()).toMatchObject({ name: 'SINA NAME' });
  source.setQuotes([]);
  expect((await call('/symbols/600519')).status).toBe(404);
});

it('accepts ETFs and indices from the quote source and serves the dashboard overview', async () => {
  source.setQuote({ code: '600519.SH', price: 1500, prevClose: 1480, ts: '2026-12-08T02:00:00Z', source: 'fake' });
  source.setQuote({ code: '000001.SZ', price: 12, prevClose: 12, ts: '2026-12-08T02:00:00Z', source: 'fake' });
  source.setQuote({ code: '512800.SH', price: 0.9, prevClose: 0.907, name: '银行ETF华宝', ts: '2026-12-08T02:00:00Z', source: 'fake' });
  for (const symbol of INDEX_SYMBOLS) {
    source.setQuote({
      code: symbol.code,
      name: symbol.name,
      price: symbol.code === '000001.SH' ? 3613.1 : 1000,
      prevClose: symbol.code === '000001.SH' ? 3600.6 : 999,
      ts: '2026-12-08T02:00:00Z',
      source: 'fake',
    });
  }
  const call = await withSymbols({ search: async () => list });

  const etf = await call('/alerts', post({ code: '512800', level: 0.91, direction: 'up' }));
  expect(etf.status).toBe(200);
  expect(((await etf.json()) as { code: string }).code).toBe('512800.SH');
  const index = await call('/alerts', post({ code: '000001.SH', level: 3600, direction: 'up' }));
  expect(index.status).toBe(200);

  const quotes = (await (await call('/quotes')).json()) as Array<{ code: string; kind: string; name?: string }>;
  expect(quotes.find((quote) => quote.code === '512800.SH')).toMatchObject({ kind: 'etf', name: '银行ETF华宝' });
  expect(quotes.find((quote) => quote.code === '000001.SH')).toMatchObject({ kind: 'index', name: '上证指数' });

  const found = (await (await call('/symbols/512800')).json()) as Record<string, unknown>;
  expect(found).toMatchObject({ code: '512800.SH', kind: 'etf', price: 0.9 });

  const overview = (await (await call('/overview')).json()) as {
    indices: Array<{ code: string; name: string; price: number | null; changePct: number | null }>;
    breadth: { up: number; down: number; flat: number; total: number; limitUp: number; limitDown: number } | null;
  };
  const shanghai = overview.indices.find((entry) => entry.code === '000001.SH');
  expect(shanghai).toMatchObject({ name: '上证指数', price: 3613.1 });
  expect(shanghai?.changePct).toBeCloseTo(0.347, 2);
  expect(overview.breadth).toMatchObject({ up: 1, down: 0, flat: 1, total: 2, limitUp: 0, limitDown: 0 });
});

it('serves concept boards from the board source and accepts BK codes as index alerts', async () => {
  source.setQuote({ code: 'BK0877', name: 'PCB', price: 3066.04, prevClose: 2974.62, ts: '2026-12-08T05:00:00Z', source: 'fake' });
  daemon = createDaemon({
    platform: 'linux',
    config: configSchema.parse({}),
    dataDir: dir,
    marketData: source,
    calendar: { isMarketOpen: async () => true },
    autoSchedule: false,
    pid: 21,
    isAlive: () => false,
  });
  await daemon.start({ port: 0 });
  const token = (await readFile(join(dir, 'daemon.token'), 'utf8')).trim();
  const call = (path: string, init?: RequestInit) =>
    fetch(`http://127.0.0.1:${daemon!.port}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    });

  const created = await call('/alerts', post({ code: 'BK0877', level: 3100, direction: 'up' }));
  expect(created.status).toBe(200);
  expect(((await created.json()) as { code: string }).code).toBe('BK0877');

  const found = (await (await call('/symbols/BK0877')).json()) as Record<string, unknown>;
  expect(found).toMatchObject({ code: 'BK0877', kind: 'index', name: 'PCB', price: 3066.04 });

  const quotes = (await (await call('/quotes')).json()) as Array<{ code: string; kind: string }>;
  expect(quotes.find((quote) => quote.code === 'BK0877')).toMatchObject({ kind: 'index' });
});

it('rejects an ETF code the quote source does not know', async () => {
  source.setQuote({ ...quote(1490, '2026-10-06T07:00:00Z'), name: 'SINA NAME' });
  const call = await withSymbols({ search: async () => list });
  const res = await call('/alerts', post({ code: '512999', level: 1, direction: 'up' }));
  expect(res.status).toBe(400);
  expect(((await res.json()) as { error: string }).error).toContain('512999.SH');
});

it('changes the poll interval at runtime, validates it, and keeps it across restarts', async () => {
  const { call } = await boot();
  expect((await call('GET', '/status')).body.pollIntervalSec).toBe(30);
  expect((await call('PATCH', '/settings', { pollIntervalSec: 20 })).body).toEqual({ pollIntervalSec: 20 });
  expect((await call('GET', '/status')).body.pollIntervalSec).toBe(20);
  for (const bad of [3, 5000, 12.5, '20', null]) {
    expect((await call('PATCH', '/settings', { pollIntervalSec: bad })).status).toBe(400);
  }
  expect((await call('PATCH', '/settings', {})).status).toBe(400);
  expect((await call('GET', '/status')).body.pollIntervalSec).toBe(20);

  await daemon!.stop();
  const again = await boot();
  expect((await again.call('GET', '/status')).body.pollIntervalSec).toBe(20);
});

it('exposes the daemon log, including poll failures, over /logs', async () => {
  const { call } = await boot();
  source.setQuote(quote(1490, '2026-10-06T07:00:00Z'));
  await call('POST', '/alerts', { code: '600519', level: 1500, direction: 'up' });
  source.setQuotes([]);
  await daemon!.tick();
  const errors = await call('GET', '/logs?level=error');
  expect(errors.status).toBe(200);
  expect(errors.body[0]).toMatchObject({ level: 'error', msg: 'poll failed' });
  const all = await call('GET', '/logs?limit=50');
  expect(all.body.map((e: { msg: string }) => e.msg)).toContain('daemon started');
});

it('does not keep test notifications in the event history', async () => {
  const { call } = await boot();
  source.setQuote({ ...quote(1490, '2026-10-06T07:00:00Z'), name: '贵州茅台' });
  const created = await call('POST', '/alerts', { code: '600519', level: 1500, direction: 'up' });
  expect((await call('POST', `/alerts/${created.body.id}/test`)).status).toBe(200);
  expect((await call('POST', '/channels/console/test')).status).toBe(200);
  expect(lines).toHaveLength(2);
  expect((await call('GET', '/events')).body).toEqual([]);
});

it('edits and clears an alert note, and puts the note in the test notification', async () => {
  const shown: string[][] = [];
  daemon = createDaemon({
    config: configSchema.parse({}),
    dataDir: dir,
    marketData: source,
    calendar: { isMarketOpen: async () => true },
    platform: 'darwin',
    macExec: async (_file, args) => void shown.push(args),
    autoSchedule: false,
    pid: 21,
    isAlive: () => false,
  });
  await daemon.start({ port: 0 });
  const token = (await readFile(join(dir, 'daemon.token'), 'utf8')).trim();
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${daemon!.port}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: text === '' ? undefined : JSON.parse(text) };
  };
  source.setQuote({ ...quote(1490, '2026-10-06T07:00:00Z'), name: '贵州茅台' });
  const created = await call('POST', '/alerts', { code: '600519', level: 1500, direction: 'up', note: '旧备注' });
  const id = created.body.id as string;

  const edited = await call('PATCH', `/alerts/${id}`, { note: '  破前高  ' });
  expect(edited.body.note).toBe('破前高');
  expect((await call('GET', '/alerts')).body[0].note).toBe('破前高');

  expect((await call('POST', `/alerts/${id}/test`)).status).toBe(200);
  expect(shown[0]?.join(' ')).toContain('备注：破前高');

  const cleared = await call('PATCH', `/alerts/${id}`, { note: '' });
  expect(cleared.body.note).toBeUndefined();
  expect((await call('GET', '/alerts')).body[0].note).toBeUndefined();
  expect((await call('PATCH', `/alerts/${id}`, { note: 5 })).status).toBe(400);
  await call('POST', `/alerts/${id}/test`);
  expect(shown[1]?.join(' ')).not.toContain('备注');
});

it('keeps a pinned stock pinned across a restart', async () => {
  const { call } = await boot();
  source.setQuote({ ...quote(1490, '2026-10-06T07:00:00Z'), name: '贵州茅台' });
  await call('POST', '/alerts', { code: '600519', level: 1500, direction: 'up' });
  expect((await call('PATCH', '/watchlist/600519.SH', { pinned: true })).body).toEqual({ code: '600519.SH', pinned: true });
  await daemon!.stop();
  const again = await boot();
  expect((await again.call('GET', '/watchlist')).body[0]).toMatchObject({ code: '600519.SH', pinned: true });
});
