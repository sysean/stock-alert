import { expect, it } from 'vitest';
import { run } from '../src/program.js';
import { harness } from './helpers.js';

it('source test prints the verified name, price and change for a code', async () => {
  const h = await harness();
  h.routes.set('GET /symbols/600519', {
    body: { code: '600519.SH', name: '贵州茅台', price: 1500, prevClose: 1450 },
  });
  expect(await run(['source', 'test', '600519'], h.ctx)).toBe(0);
  const text = h.out.join('');
  expect(text).toContain('贵州茅台');
  expect(text).toContain('600519.SH');
  expect(text).toContain('1500');
  expect(text).toContain('+3.45%');
});

it('source test supports --json and reports unknown stocks with exit 1', async () => {
  const h = await harness();
  h.routes.set('GET /symbols/600519', { body: { code: '600519.SH', name: 'x', price: 1 } });
  expect(await run(['source', 'test', '600519', '--json'], h.ctx)).toBe(0);
  expect(JSON.parse(h.out.join(''))).toMatchObject({ code: '600519.SH' });
  h.routes.set('GET /symbols/688999', { status: 404, body: { error: 'stock not found: 688999.SH' } });
  expect(await run(['source', 'test', '688999'], h.ctx)).toBe(1);
  expect(h.err.join('')).toContain('stock not found');
});

it('config get shows the live settings, one key or all', async () => {
  const h = await harness();
  h.routes.set('GET /status', { body: { pollIntervalSec: 20, pid: 1 } });
  expect(await run(['config', 'get'], h.ctx)).toBe(0);
  expect(h.out.join('')).toContain('pollIntervalSec=20');
  h.out.length = 0;
  expect(await run(['config', 'get', 'pollIntervalSec'], h.ctx)).toBe(0);
  expect(h.out.join('')).toBe('20\n');
  expect(await run(['config', 'get', 'nope'], h.ctx)).toBe(2);
});

it('config set changes the poll interval through the daemon and validates input', async () => {
  const h = await harness();
  h.routes.set('PATCH /settings', { body: { pollIntervalSec: 20 } });
  expect(await run(['config', 'set', 'pollIntervalSec', '20'], h.ctx)).toBe(0);
  expect(h.requests.find((r) => r.method === 'PATCH')?.body).toEqual({ pollIntervalSec: 20 });
  expect(h.out.join('')).toContain('20');
  expect(await run(['config', 'set', 'pollIntervalSec', 'abc'], h.ctx)).toBe(2);
  expect(await run(['config', 'set', 'pollIntervalSec', '12.5'], h.ctx)).toBe(2);
  expect(await run(['config', 'set', 'port', '1'], h.ctx)).toBe(2);
  h.routes.set('PATCH /settings', { status: 400, body: { error: 'pollIntervalSec must be an integer between 5 and 3600' } });
  expect(await run(['config', 'set', 'pollIntervalSec', '2'], h.ctx)).toBe(1);
  expect(h.err.join('')).toContain('between 5 and 3600');
});
