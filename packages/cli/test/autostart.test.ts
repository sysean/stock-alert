import { expect, it, vi } from 'vitest';
import { run } from '../src/program.js';
import { harness } from './helpers.js';

function downDaemon(h: Awaited<ReturnType<typeof harness>>) {
  h.ctx.spawnDaemon = vi.fn(() => {
    h.routes.set('GET /health', { body: { ok: true } });
    h.routes.set('GET /watchlist', { body: [] });
    h.routes.set('GET /quotes', { body: [] });
    h.routes.set('GET /alerts', { body: [] });
    return 31337;
  });
}

it('ls starts the daemon when it is down and says so on stderr', async () => {
  const h = await harness({ healthy: false });
  downDaemon(h);
  expect(await run(['ls', '--json'], h.ctx)).toBe(0);
  expect(h.ctx.spawnDaemon).toHaveBeenCalledTimes(1);
  expect(h.err.join('')).toContain('31337');
  expect(JSON.parse(h.out.join(''))).toEqual([]);
});

it('does not spawn when the daemon is already up', async () => {
  const h = await harness({ healthy: false });
  downDaemon(h);
  h.routes.set('GET /health', { body: { ok: true } });
  h.routes.set('GET /watchlist', { body: [] });
  h.routes.set('GET /quotes', { body: [] });
  h.routes.set('GET /alerts', { body: [] });
  await run(['ls'], h.ctx);
  expect(h.ctx.spawnDaemon).not.toHaveBeenCalled();
});

it('--no-autostart leaves the daemon down and exits 3', async () => {
  const h = await harness({ healthy: false });
  downDaemon(h);
  expect(await run(['--no-autostart', 'ls'], h.ctx)).toBe(3);
  expect(h.ctx.spawnDaemon).not.toHaveBeenCalled();
});

it('add autostarts, daemon status never does', async () => {
  const h = await harness({ healthy: false });
  downDaemon(h);
  h.routes.set('POST /alerts', {
    body: { id: 'abcdefgh', code: '600519.SH', level: 1, direction: 'up', repeat: 'once' },
  });
  expect(await run(['add', '600519', '--at', '1', '--direction', 'up'], h.ctx)).toBe(0);
  expect(h.ctx.spawnDaemon).toHaveBeenCalledTimes(1);

  const h2 = await harness({ healthy: false });
  downDaemon(h2);
  expect(await run(['daemon', 'status'], h2.ctx)).toBe(3);
  expect(h2.ctx.spawnDaemon).not.toHaveBeenCalled();
});
