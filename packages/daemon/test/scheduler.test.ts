import { expect, it, vi } from 'vitest';
import { PollScheduler } from '../src/scheduler.js';
import { registerShutdown } from '../src/shutdown.js';

function fakeTimers() {
  let next: { fn: () => void; ms: number } | undefined;
  return {
    setTimer: (fn: () => void, ms: number) => {
      next = { fn, ms };
      return next;
    },
    clearTimer: () => {
      next = undefined;
    },
    pending: () => next,
    fire: async () => {
      const t = next;
      next = undefined;
      t?.fn();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

function build(open: { value: boolean }, poll = vi.fn(async () => undefined)) {
  const timers = fakeTimers();
  const onError = vi.fn();
  const scheduler = new PollScheduler({
    pollIntervalSec: 10,
    idleIntervalSec: 60,
    calendar: { isMarketOpen: async () => open.value },
    poll,
    clock: { now: () => new Date('2026-10-07T02:00:00Z') },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    onError,
  });
  return { scheduler, timers, poll, onError };
}

it('polls on the configured interval while the market is open', async () => {
  const { scheduler, timers, poll } = build({ value: true });
  scheduler.start();
  await timers.fire();
  expect(poll).toHaveBeenCalledTimes(1);
  expect(timers.pending()?.ms).toBe(10_000);
});

it('does not fetch or evaluate outside market hours and idles at 60s', async () => {
  const { scheduler, timers, poll } = build({ value: false });
  scheduler.start();
  await timers.fire();
  expect(poll).not.toHaveBeenCalled();
  expect(timers.pending()?.ms).toBe(60_000);
});

it('keeps running after a poll error and reports it', async () => {
  const boom = new Error('boom');
  const { scheduler, timers, onError } = build(
    { value: true },
    vi.fn(async () => {
      throw boom;
    }),
  );
  scheduler.start();
  await timers.fire();
  expect(onError).toHaveBeenCalledWith(boom);
  expect(timers.pending()?.ms).toBe(10_000);
});

it('start schedules an immediate tick and stop cancels and waits for in-flight work', async () => {
  let release!: () => void;
  const poll = vi.fn(
    () =>
      new Promise<undefined>((resolve) => {
        release = () => resolve(undefined);
      }),
  );
  const { scheduler, timers } = build({ value: true }, poll);
  scheduler.start();
  expect(timers.pending()?.ms).toBe(0);
  await timers.fire();
  expect(poll).toHaveBeenCalledTimes(1);
  let stopped = false;
  const stopping = scheduler.stop().then(() => {
    stopped = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  expect(stopped).toBe(false);
  release();
  await stopping;
  expect(timers.pending()).toBeUndefined();
});

it('runs shutdown steps once, in order, surviving failures', async () => {
  const handlers = new Map<string, () => void>();
  const proc = { once: (sig: string, fn: () => void) => void handlers.set(sig, fn) };
  const order: string[] = [];
  const done = vi.fn();
  registerShutdown(
    proc,
    [
      async () => void order.push('timer'),
      () => {
        order.push('db');
        throw new Error('db close failed');
      },
      () => void order.push('pidfile'),
    ],
    { onDone: done, onError: () => undefined },
  );
  expect([...handlers.keys()].sort()).toEqual(['SIGINT', 'SIGTERM']);
  handlers.get('SIGTERM')?.();
  handlers.get('SIGINT')?.();
  await new Promise((resolve) => setImmediate(resolve));
  expect(order).toEqual(['timer', 'db', 'pidfile']);
  expect(done).toHaveBeenCalledTimes(1);
});

it('uses the delay returned by onError and stops when asked', async () => {
  const timers = fakeTimers();
  const onError = vi
    .fn()
    .mockReturnValueOnce({ delayMs: 40_000 })
    .mockReturnValueOnce({ stop: true });
  const onSuccess = vi.fn();
  let fail = true;
  const scheduler = new PollScheduler({
    pollIntervalSec: 10,
    calendar: { isMarketOpen: async () => true },
    poll: async () => {
      if (fail) throw new Error('down');
    },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    onError,
    onSuccess,
  });
  scheduler.start();
  await timers.fire();
  expect(timers.pending()?.ms).toBe(40_000);
  await timers.fire();
  expect(timers.pending()).toBeUndefined();
  expect(onSuccess).not.toHaveBeenCalled();
  fail = false;
  scheduler.start();
  await timers.fire();
  expect(onSuccess).toHaveBeenCalledTimes(1);
});

it('applies a new poll interval immediately while the market is open, but never shortens the idle check', async () => {
  const open = { value: true };
  const { scheduler, timers } = build(open);
  scheduler.start();
  await timers.fire();
  expect(timers.pending()?.ms).toBe(10_000);
  scheduler.setPollInterval(20);
  expect(timers.pending()?.ms).toBe(20_000);

  open.value = false;
  await timers.fire();
  expect(timers.pending()?.ms).toBe(60_000);
  scheduler.setPollInterval(30);
  expect(timers.pending()?.ms).toBe(60_000);

  open.value = true;
  await timers.fire();
  expect(timers.pending()?.ms).toBe(30_000);
});
