import { MarketDataError } from '@stock-alert/core';
import { expect, it, vi } from 'vitest';
import { FailureMonitor } from '../src/failure-monitor.js';

const now = new Date('2026-10-07T02:00:00Z');

function build(threshold = 3) {
  const events: Array<Record<string, unknown>> = [];
  const notify = vi.fn(async () => undefined);
  const monitor = new FailureMonitor({
    pollIntervalSec: 10,
    maxDelayMs: 300_000,
    threshold,
    events: {
      create: (input) => {
        events.push(input);
        return { id: `e${events.length}`, ...input };
      },
    },
    notify,
  });
  return { monitor, events, notify };
}

it('backs off exponentially from the poll interval and caps at 5 minutes', async () => {
  const { monitor } = build(1000);
  const delays: number[] = [];
  for (let i = 0; i < 8; i += 1) {
    delays.push((await monitor.recordFailure(new Error('down'), now)).delayMs);
  }
  expect(delays).toEqual([10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000, 300_000]);
});

it('records an error event for every failure but notifies once at the threshold', async () => {
  const { monitor, events, notify } = build();
  await monitor.recordFailure(new Error('down'), now);
  await monitor.recordFailure(new Error('down'), now);
  expect(notify).not.toHaveBeenCalled();
  await monitor.recordFailure(new Error('down'), now);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(events).toHaveLength(3);
  expect(events.every((e) => e.kind === 'error')).toBe(true);
});

it('resets the counter after notifying so the next alert needs another full streak', async () => {
  const { monitor, notify } = build();
  for (let i = 0; i < 4; i += 1) {
    await monitor.recordFailure(new Error('down'), now);
  }
  expect(notify).toHaveBeenCalledTimes(1);
  await monitor.recordFailure(new Error('down'), now);
  await monitor.recordFailure(new Error('down'), now);
  expect(notify).toHaveBeenCalledTimes(2);
});

it('a success clears the failure streak', async () => {
  const { monitor, notify } = build();
  await monitor.recordFailure(new Error('down'), now);
  await monitor.recordFailure(new Error('down'), now);
  monitor.recordSuccess();
  await monitor.recordFailure(new Error('down'), now);
  expect(notify).not.toHaveBeenCalled();
  expect((await monitor.recordFailure(new Error('down'), now)).delayMs).toBe(20_000);
});

it('alerts immediately and stops polling on a permission error', async () => {
  const { monitor, notify, events } = build();
  const result = await monitor.recordFailure(
    new MarketDataError('no access', { retryable: false, reason: 'permission' }),
    now,
  );
  expect(result.stop).toBe(true);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(events).toHaveLength(1);
});

it('keeps recording the failure when the notification itself fails', async () => {
  const { monitor, notify } = build(1);
  notify.mockRejectedValueOnce(new Error('discord down'));
  await expect(monitor.recordFailure(new Error('down'), now)).resolves.toMatchObject({
    delayMs: 10_000,
  });
});

it('uses the updated poll interval as the backoff base', async () => {
  const { monitor } = build(1000);
  monitor.setPollInterval(30);
  expect((await monitor.recordFailure(new Error('down'), now)).delayMs).toBe(30_000);
});
