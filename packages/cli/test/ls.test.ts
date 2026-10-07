import { expect, it } from 'vitest';
import { run } from '../src/program.js';
import { harness } from './helpers.js';

async function setup(env: Record<string, string> = {}, isTTY = false) {
  const h = await harness({ env });
  h.ctx.isTTY = isTTY;
  h.routes.set('GET /watchlist', {
    body: [{ code: '600519.SH', addedAt: 'x' }, { code: '000001.SZ', addedAt: 'x' }],
  });
  h.routes.set('GET /quotes', {
    body: [
      { code: '600519.SH', name: '贵州茅台', price: 1500, prevClose: 1450, ts: 't', source: 'sina' },
    ],
  });
  h.routes.set('GET /alerts', {
    body: [
      { id: 'a', code: '600519.SH', level: 1550, direction: 'up', state: 'armed', enabled: true },
      { id: 'b', code: '600519.SH', level: 1400, direction: 'down', state: 'armed', enabled: true },
      { id: 'c', code: '600519.SH', level: 1300, direction: 'down', state: 'expired', enabled: true },
    ],
  });
  return h;
}

it('renders a table with name, price, change and live levels', async () => {
  const h = await setup();
  expect(await run(['ls'], h.ctx)).toBe(0);
  const text = h.out.join('');
  expect(text).toContain('贵州茅台');
  expect(text).toContain('1500');
  expect(text).toContain('+3.45%');
  expect(text).toContain('↑1550');
  expect(text).toContain('↓1400');
  expect(text).not.toContain('1300');
  expect(text).toContain('000001.SZ');
  expect(text).not.toContain('\u001b[');
});

it('colours only on a tty and never when NO_COLOR is set', async () => {
  const tty = await setup({}, true);
  await run(['ls'], tty.ctx);
  expect(tty.out.join('')).toContain('\u001b[31m+3.45%');
  const noColor = await setup({ NO_COLOR: '1' }, true);
  await run(['ls'], noColor.ctx);
  expect(noColor.out.join('')).not.toContain('\u001b[');
});

it('emits a stable json schema with --json', async () => {
  const h = await setup();
  expect(await run(['ls', '--json'], h.ctx)).toBe(0);
  const rows = JSON.parse(h.out.join(''));
  expect(rows.find((r: { code: string }) => r.code === '600519.SH')).toMatchObject({
    code: '600519.SH',
    name: '贵州茅台',
    price: 1500,
    changePct: expect.closeTo(3.448, 2),
    alerts: [
      { level: 1550, direction: 'up' },
      { level: 1400, direction: 'down' },
    ],
  });
  expect(rows.find((r: { code: string }) => r.code === '000001.SZ')).toMatchObject({ code: '000001.SZ', price: null, changePct: null });
});
