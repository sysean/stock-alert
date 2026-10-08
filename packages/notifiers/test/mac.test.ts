import { expect, it, vi } from 'vitest';
import type { AlertNotification } from '@stock-alert/core';
import { MacNotifier } from '../src/mac.js';

const notification: AlertNotification = {
  title: '贵州茅台',
  body: '上涨到 1500 价位，请注意',
  severity: 'alert',
  alertId: 'a',
  eventId: 'e',
  code: '600519.SH',
  price: 1501.2,
  level: 1500,
  direction: 'up',
  firedAt: '2026-10-07T15:00:03+08:00',
};

it('shows a macOS notification through osascript, passing text as arguments (no script injection)', async () => {
  const exec = vi.fn(async (_file: string, _args: string[]) => undefined);
  const notifier = new MacNotifier({ exec, platform: 'darwin' });
  await expect(notifier.send(notification)).resolves.toEqual({ ok: true });
  expect(exec).toHaveBeenCalledTimes(1);
  const [file, args] = exec.mock.calls[0] as [string, string[]];
  expect(file).toBe('osascript');
  const script = args.filter((_, i) => args[i - 1] === '-e').join('\n');
  expect(script).toContain('display notification');
  expect(script).not.toContain('贵州茅台');
  expect(args.slice(-2)).toEqual([notification.title, notification.body]);
  expect(script).not.toContain('subtitle');
});

it('plays a sound for alerts but not for info messages', async () => {
  const exec = vi.fn(async (_file: string, _args: string[]) => undefined);
  const notifier = new MacNotifier({ exec, platform: 'darwin' });
  await notifier.send(notification);
  await notifier.send({ ...notification, severity: 'info' });
  const scripts = exec.mock.calls.map((call) => call[1].join(' '));
  expect(scripts[0]).toContain('sound name');
  expect(scripts[1]).not.toContain('sound name');
});

it('reports a non-retryable failure when osascript fails', async () => {
  const notifier = new MacNotifier({
    exec: async () => {
      throw new Error('not allowed');
    },
    platform: 'darwin',
  });
  await expect(notifier.send(notification)).resolves.toEqual({
    ok: false,
    error: 'macOS notification failed: not allowed',
    retryable: false,
  });
});

it('fails the healthcheck off macOS', async () => {
  await expect(new MacNotifier({ platform: 'linux' }).healthcheck()).rejects.toThrow(/macOS/);
  await expect(new MacNotifier({ platform: 'darwin', exec: async () => undefined }).healthcheck()).resolves.toBeUndefined();
});
