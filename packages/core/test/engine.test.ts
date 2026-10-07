import { expect, it } from 'vitest';
import type { Alert, Quote } from '../src/ports.js';
import { evaluateAlert, type AlertState } from '../src/engine.js';

const now = new Date('2026-10-07T01:00:00.000Z');

const alert: Alert = {
  id: 'alert-1',
  code: '600519.SH',
  level: 100,
  direction: 'up',
  repeat: 'every',
  rearmPct: 0.3,
  cooldownSec: 900,
  notifiers: [],
  enabled: true,
  createdAt: '2026-10-07T00:00:00.000Z',
};

function quote(price: number, ts = '2026-10-07T00:59:00.000Z'): Quote {
  return { code: alert.code, price, ts, source: 'fake' };
}

it('fires when an armed alert crosses up to its level', () => {
  const result = evaluateAlert(
    alert,
    { name: 'armed', lastPrice: 99 },
    quote(99, '2026-10-07T00:59:00.000Z'),
    quote(100, '2026-10-07T00:59:01.000Z'),
    now,
  );

  expect(result).toEqual({
    fire: true,
    next: {
      name: 'fired',
      lastPrice: 100,
      lastFiredAt: now.toISOString(),
    },
  });
});

it('fires when an armed alert crosses down to its level', () => {
  const result = evaluateAlert(
    { ...alert, direction: 'down' },
    { name: 'armed', lastPrice: 101 },
    quote(101, '2026-10-07T00:59:00.000Z'),
    quote(100, '2026-10-07T00:59:01.000Z'),
    now,
  );

  expect(result).toEqual({
    fire: true,
    next: {
      name: 'fired',
      lastPrice: 100,
      lastFiredAt: now.toISOString(),
    },
  });
});

it('expires a once alert after its first crossing', () => {
  const onceAlert = { ...alert, repeat: 'once' as const };
  const first = evaluateAlert(
    onceAlert,
    { name: 'armed', lastPrice: 99 },
    quote(99, '2026-10-07T00:59:00.000Z'),
    quote(100, '2026-10-07T00:59:01.000Z'),
    now,
  );

  expect(first.fire).toBe(true);
  expect(first.next.name).toBe('expired');

  const second = evaluateAlert(
    onceAlert,
    first.next,
    quote(99, '2026-10-07T00:59:00.000Z'),
    quote(100, '2026-10-07T00:59:01.000Z'),
    new Date(now.getTime() + 30_000),
  );

  expect(second.fire).toBe(false);
  expect(second.next.name).toBe('expired');
});

it('repeats an every alert only after its cooldown while price stays on the crossing side', () => {
  const first = evaluateAlert(
    alert,
    { name: 'armed', lastPrice: 99 },
    quote(99, '2026-10-07T00:59:00.000Z'),
    quote(100, '2026-10-07T00:59:01.000Z'),
    now,
  );

  const beforeCooldown = evaluateAlert(
    alert,
    first.next,
    quote(100, '2026-10-07T00:59:02.000Z'),
    quote(101, '2026-10-07T00:59:03.000Z'),
    new Date(now.getTime() + 899_000),
  );
  expect(beforeCooldown.fire).toBe(false);
  expect(beforeCooldown.next.name).toBe('fired');

  const atCooldown = evaluateAlert(
    alert,
    beforeCooldown.next,
    quote(101, '2026-10-07T00:59:04.000Z'),
    quote(102, '2026-10-07T00:59:05.000Z'),
    new Date(now.getTime() + 900_000),
  );
  expect(atCooldown.fire).toBe(true);
  expect(atCooldown.next.lastFiredAt).toBe(
    new Date(now.getTime() + 900_000).toISOString(),
  );
});

it('rearms after an up alert moves beyond the configured reverse percentage', () => {
  const rearmAlert = { ...alert, repeat: 'rearm' as const, rearmPct: 0.3 };
  const first = evaluateAlert(
    rearmAlert,
    { name: 'armed', lastPrice: 99 },
    quote(99, '2026-10-07T00:59:00.000Z'),
    quote(100, '2026-10-07T00:59:01.000Z'),
    now,
  );

  expect(first.fire).toBe(true);
  expect(first.next.name).toBe('disarmed');

  const atBoundary = evaluateAlert(
    rearmAlert,
    first.next,
    quote(100, '2026-10-07T00:59:02.000Z'),
    quote(99.7, '2026-10-07T00:59:03.000Z'),
    new Date(now.getTime() + 1_000),
  );
  expect(atBoundary.fire).toBe(false);
  expect(atBoundary.next.name).toBe('disarmed');

  const rearmed = evaluateAlert(
    rearmAlert,
    atBoundary.next,
    quote(99.7, '2026-10-07T00:59:04.000Z'),
    quote(99.69, '2026-10-07T00:59:05.000Z'),
    new Date(now.getTime() + 2_000),
  );
  expect(rearmed.fire).toBe(false);
  expect(rearmed.next.name).toBe('armed');

  const second = evaluateAlert(
    rearmAlert,
    rearmed.next,
    quote(99.69, '2026-10-07T00:59:06.000Z'),
    quote(100, '2026-10-07T00:59:07.000Z'),
    new Date(now.getTime() + 3_000),
  );
  expect(second.fire).toBe(true);
  expect(second.next.name).toBe('disarmed');
});

it.each([
  ['current price is unavailable', quote(99), quote(0)],
  ['previous price is unavailable', quote(0), quote(100)],
])('skips when the %s without changing alert state', (_case, previous, current) => {
  const state: AlertState = { name: 'armed', lastPrice: 99 };
  const result = evaluateAlert(alert, state, previous, current, now);

  expect(result).toEqual({
    fire: false,
    reason: 'invalid-price',
    next: state,
  });
});

it('skips a quote whose market timestamp has not changed', () => {
  const state: AlertState = { name: 'armed', lastPrice: 99 };
  const timestamp = '2026-10-07T00:59:00.000Z';
  const result = evaluateAlert(
    alert,
    state,
    quote(99, timestamp),
    quote(100, timestamp),
    now,
  );

  expect(result).toEqual({
    fire: false,
    reason: 'stale-quote',
    next: state,
  });
});
