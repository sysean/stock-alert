import { expect, it, vi } from 'vitest';
import type { AlertNotification } from '@stock-alert/core';
import { WindowsNotifier } from '../src/windows.js';

const notification: AlertNotification = {
  title: '贵州茅台',
  body: '上涨到 1500 价位，请注意 "quote" $(whoami) <xml/>',
  severity: 'alert',
  alertId: 'a',
  eventId: 'e',
  code: '600519.SH',
  price: 1501.2,
  level: 1500,
  direction: 'up',
  firedAt: '2026-10-07T15:00:03+08:00',
};

type Call = [string, string[], Record<string, string>];

function decodeScript(args: string[]): string {
  const index = args.indexOf('-EncodedCommand');
  expect(index).toBeGreaterThanOrEqual(0);
  return Buffer.from(args[index + 1] as string, 'base64').toString('utf16le');
}

it('shows a toast through powershell, passing text only through environment variables', async () => {
  const exec = vi.fn(async (..._call: Call) => undefined);
  const notifier = new WindowsNotifier({ exec, platform: 'win32' });
  await expect(notifier.send(notification)).resolves.toEqual({ ok: true });
  expect(exec).toHaveBeenCalledTimes(1);
  const [file, args, env] = exec.mock.calls[0] as Call;
  expect(file).toBe('powershell.exe');
  expect(args).toContain('-NoProfile');
  const script = decodeScript(args);
  expect(script).toContain('ToastNotificationManager');
  expect(script).toContain('CreateTextNode');
  expect(script).not.toContain('贵州茅台');
  expect(script).not.toContain('whoami');
  expect(args.join(' ')).not.toContain('贵州茅台');
  expect(env).toEqual({
    STOCKALERT_TOAST_TITLE: notification.title,
    STOCKALERT_TOAST_BODY: notification.body,
  });
});

it('plays the default sound for alerts and stays silent for info messages', async () => {
  const exec = vi.fn(async (..._call: Call) => undefined);
  const notifier = new WindowsNotifier({ exec, platform: 'win32' });
  await notifier.send(notification);
  await notifier.send({ ...notification, severity: 'info' });
  const scripts = exec.mock.calls.map((call) => decodeScript(call[1]));
  expect(scripts[0]).not.toContain("'silent'");
  expect(scripts[1]).toContain("'silent'");
});

it('reports a non-retryable failure when powershell fails', async () => {
  const notifier = new WindowsNotifier({
    exec: async () => {
      throw new Error('blocked by policy');
    },
    platform: 'win32',
  });
  await expect(notifier.send(notification)).resolves.toEqual({
    ok: false,
    error: 'Windows notification failed: blocked by policy',
    retryable: false,
  });
});

it('fails the healthcheck off Windows', async () => {
  await expect(new WindowsNotifier({ platform: 'darwin' }).healthcheck()).rejects.toThrow(/Windows/);
  await expect(
    new WindowsNotifier({ platform: 'win32', exec: async () => undefined }).healthcheck(),
  ).resolves.toBeUndefined();
});
