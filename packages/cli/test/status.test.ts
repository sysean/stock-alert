import { expect, it } from 'vitest';
import { run } from '../src/program.js';
import { harness } from './helpers.js';

it('prints daemon status and exits 0', async () => {
  const h = await harness({ healthy: false });
  h.routes.set('GET /status', {
    body: { uptime: 65, pid: 99, pollIntervalSec: 30, marketOpen: true, counts: { watchlist: 2, alerts: 3 } },
  });
  expect(await run(['daemon', 'status'], h.ctx)).toBe(0);
  const text = h.out.join('');
  expect(text).toContain('pid');
  expect(text).toContain('99');
  expect(text).toContain('30s');
  expect(h.requests[0]?.path).toBe('/status');
});

it('prints raw JSON with --json', async () => {
  const h = await harness({ healthy: false });
  h.routes.set('GET /status', { body: { pid: 1 } });
  expect(await run(['daemon', 'status', '--json'], h.ctx)).toBe(0);
  expect(JSON.parse(h.out.join(''))).toEqual({ pid: 1 });
});

it('exits 3 when the daemon is unreachable', async () => {
  const h = await harness({ healthy: false });
  expect(await run(['daemon', 'status'], h.ctx)).toBe(3);
  expect(h.err.join('')).toContain('daemon');
});

it('exits 3 when there is no token file (daemon never started)', async () => {
  const h = await harness({ token: null });
  expect(await run(['daemon', 'status'], h.ctx)).toBe(3);
});

it('sends the bearer token and honours STOCKALERT_PORT', async () => {
  const h = await harness({ env: { STOCKALERT_PORT: '9999' } });
  let seen = '';
  const original = h.ctx.fetch;
  h.ctx.fetch = (async (input: string | URL, init?: RequestInit) => {
    seen = `${String(input)} ${(init?.headers as Record<string, string>).authorization}`;
    return original(input, init);
  }) as typeof fetch;
  h.routes.set('GET /status', { body: { pid: 1 } });
  await run(['daemon', 'status'], h.ctx);
  expect(seen).toBe('http://127.0.0.1:9999/status Bearer tok');
});

it('exits 1 on an API error and 2 on bad usage', async () => {
  const h = await harness({ healthy: false });
  h.routes.set('GET /status', { status: 500, body: { error: 'boom' } });
  expect(await run(['daemon', 'status'], h.ctx)).toBe(1);
  expect(h.err.join('')).toContain('boom');
  const h2 = await harness({ healthy: false });
  expect(await run(['nope'], h2.ctx)).toBe(2);
});
