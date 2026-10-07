import { expect, it } from 'vitest';
import { run } from '../src/program.js';
import { harness } from './helpers.js';

const alertRow = (over: Record<string, unknown> = {}) => ({
  id: 'abcdef12-0000-0000-0000-000000000000',
  code: '600519.SH',
  level: 1500,
  direction: 'up',
  repeat: 'once',
  rearmPct: 0.3,
  cooldownSec: 900,
  notifiers: [],
  enabled: true,
  state: 'armed',
  createdAt: '2026-10-07T00:00:00.000Z',
  ...over,
});

it('add posts a normalized alert and prints a summary', async () => {
  const h = await harness();
  h.routes.set('POST /alerts', { body: alertRow() });
  const code = await run(
    ['add', '600519', '--at', '1500', '--direction', 'up', '--repeat', 'rearm', '--rearm', '0.5',
      '--channel', 'discord', '--note', 'breakout'],
    h.ctx,
  );
  expect(code).toBe(0);
  expect(h.requests.find((r) => r.path === '/alerts')).toMatchObject({
    method: 'POST',
    path: '/alerts',
    body: {
      code: '600519',
      level: 1500,
      direction: 'up',
      repeat: 'rearm',
      rearmPct: 0.5,
      notifiers: ['discord'],
      note: 'breakout',
    },
  });
  expect(h.out.join('')).toContain('600519.SH');
});

it.each([
  [['add', '600519', '--at', '0', '--direction', 'up']],
  [['add', '600519', '--at', 'abc', '--direction', 'up']],
  [['add', '600519', '--at', '1500']],
  [['add', '600519', '--at', '1500', '--direction', 'sideways']],
  [['add', '600519', '--at', '1500', '--direction', 'up', '--repeat', 'always']],
])('add rejects bad usage with exit 2: %j', async (argv) => {
  const h = await harness();
  expect(await run(argv, h.ctx)).toBe(2);
  expect(h.requests.filter((r) => r.path !== '/health')).toHaveLength(0);
});

it('alerts lists rules, optionally filtered by code, and supports --json', async () => {
  const h = await harness();
  h.routes.set('GET /alerts', {
    body: [alertRow(), alertRow({ id: 'zzzzzzzz-1', code: '000001.SZ', level: 10, direction: 'down' })],
  });
  expect(await run(['alerts', '--code', '600519'], h.ctx)).toBe(0);
  const text = h.out.join('');
  expect(text).toContain('600519.SH');
  expect(text).not.toContain('000001.SZ');
  expect(text).toContain('armed');
  h.out.length = 0;
  expect(await run(['alerts', '--json'], h.ctx)).toBe(0);
  expect(JSON.parse(h.out.join(''))).toHaveLength(2);
});

it('rm --at deletes only the matching rule', async () => {
  const h = await harness();
  h.routes.set('GET /alerts', {
    body: [alertRow(), alertRow({ id: 'other-id', level: 1600 })],
  });
  h.routes.set('DELETE /alerts/other-id', { body: { id: 'other-id', deleted: true } });
  expect(await run(['rm', '600519', '--at', '1600'], h.ctx)).toBe(0);
  expect(h.requests.filter((r) => r.method === 'DELETE').map((r) => r.path)).toEqual([
    '/alerts/other-id',
  ]);
});

it('rm without --at deletes every rule and the watchlist entry', async () => {
  const h = await harness();
  h.routes.set('GET /alerts', { body: [alertRow({ id: 'a1' }), alertRow({ id: 'a2' })] });
  h.routes.set('DELETE /alerts/a1', { body: {} });
  h.routes.set('DELETE /alerts/a2', { body: {} });
  h.routes.set('DELETE /watchlist/600519.SH', { body: { ok: true } });
  expect(await run(['rm', '600519'], h.ctx)).toBe(0);
  expect(h.requests.filter((r) => r.method === 'DELETE')).toHaveLength(3);
});

it('rm exits 1 when nothing matches', async () => {
  const h = await harness();
  h.routes.set('GET /alerts', { body: [] });
  h.routes.set('DELETE /watchlist/600519.SH', { body: { ok: false } });
  expect(await run(['rm', '600519'], h.ctx)).toBe(1);
});
