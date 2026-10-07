import { expect, it } from 'vitest';
import type { AlertNotification } from '@stock-alert/core';
import { ConsoleNotifier } from '../src/console.js';

const notification: AlertNotification = {
  title: 'Price crossed',
  body: 'Moutai crossed the configured level',
  severity: 'alert',
  alertId: 'alert-1',
  eventId: 'event-1',
  code: '600519.SH',
  price: 1501.2,
  level: 1500,
  direction: 'up',
  firedAt: '2026-10-07T15:00:03+08:00',
};

it('sends a readable notification through the injected sink', async () => {
  const output: string[] = [];
  const notifier = new ConsoleNotifier((line) => output.push(line));

  await expect(notifier.send(notification)).resolves.toEqual({ ok: true });
  expect(output).toHaveLength(1);
  expect(output[0]).toContain('Price crossed');
  expect(output[0]).toContain('600519.SH');
  expect(output[0]).toContain('1501.2');
  expect(output[0]).toContain('1500');
  expect(output[0]).toContain('up');
  expect(output[0]).toContain('2026-10-07T15:00:03+08:00');
  expect(output[0]).toContain('alert');
});

it('healthcheck always resolves', async () => {
  await expect(new ConsoleNotifier(() => {}).healthcheck()).resolves.toBeUndefined();
});

it('includes the stock name when present', async () => {
  const output: string[] = [];
  await new ConsoleNotifier((line) => output.push(line)).send({ ...notification, name: '贵州茅台' });
  expect(output[0]).toContain('贵州茅台');
});
