import { expect, it } from 'vitest';
import { run } from '../src/program.js';
import { harness } from './helpers.js';

function data(h: Awaited<ReturnType<typeof harness>>) {
  h.routes.set('GET /watchlist', { body: [{ code: '600519.SH', addedAt: 'x' }] });
  h.routes.set('GET /quotes', { body: [{ code: '600519.SH', name: 'Moutai', price: 1500, prevClose: 1500 }] });
  h.routes.set('GET /alerts', { body: [] });
}

it('watch refreshes until stopped, sleeping the given interval', async () => {
  const h = await harness();
  data(h);
  let frames = 0;
  const sleeps: number[] = [];
  h.ctx.isTTY = true;
  h.ctx.sleep = async (ms) => {
    sleeps.push(ms);
    frames += 1;
  };
  h.ctx.stopped = () => frames >= 2;
  expect(await run(['watch', '--interval', '5'], h.ctx)).toBe(0);
  expect(sleeps).toEqual([5000, 5000]);
  expect(h.out.join('').match(/Moutai/g)).toHaveLength(2);
  expect(h.out.join('')).toContain('\u001b[2J');
});

it('watch rejects a non-positive interval with exit 2', async () => {
  const h = await harness();
  expect(await run(['watch', '--interval', '0'], h.ctx)).toBe(2);
});

it('events prints the recent history and honours --limit and --json', async () => {
  const h = await harness();
  h.routes.set('GET /events?limit=5', {
    body: [
      { id: 'e1', code: '600519.SH', kind: 'fired', price: 1510, level: 1500, direction: 'up', ts: '2026-10-07T01:00:00.000Z' },
      { id: 'e2', code: 'system', kind: 'error', ts: '2026-10-07T01:01:00.000Z', message: 'source down' },
    ],
  });
  expect(await run(['events', '--limit', '5'], h.ctx)).toBe(0);
  const text = h.out.join('');
  expect(text).toContain('fired');
  expect(text).toContain('1510');
  expect(text).toContain('source down');
  h.out.length = 0;
  expect(await run(['events', '--limit', '5', '--json'], h.ctx)).toBe(0);
  expect(JSON.parse(h.out.join(''))).toHaveLength(2);
});

it('channels lists and tests a channel', async () => {
  const h = await harness();
  h.routes.set('GET /channels', { body: [{ id: 'console', kind: 'push' }] });
  h.routes.set('POST /channels/discord/test', {
    body: { results: [{ channel: 'discord', status: 'failed', attempts: 3, error: 'missing webhook url' }] },
  });
  expect(await run(['channels'], h.ctx)).toBe(0);
  expect(h.out.join('')).toContain('console');
  h.out.length = 0;
  expect(await run(['channels', 'test', 'discord'], h.ctx)).toBe(1);
  expect(h.err.join('')).toContain('missing webhook url');
  h.routes.set('POST /channels/console/test', {
    body: { results: [{ channel: 'console', status: 'sent', attempts: 1 }] },
  });
  expect(await run(['channels', 'test', 'console'], h.ctx)).toBe(0);
});
