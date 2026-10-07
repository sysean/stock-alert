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
    quote(99),
    quote(100),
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
    quote(101),
    quote(100),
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
    quote(99),
    quote(100),
    now,
  );

  expect(first.fire).toBe(true);
  expect(first.next.name).toBe('expired');

  const second = evaluateAlert(
    onceAlert,
    first.next,
    quote(99),
    quote(100),
    new Date(now.getTime() + 30_000),
  );

  expect(second.fire).toBe(false);
  expect(second.next.name).toBe('expired');
});

it('repeats an every alert only after its cooldown while price stays on the crossing side', () => {
  const first = evaluateAlert(
    alert,
    { name: 'armed', lastPrice: 99 },
    quote(99),
    quote(100),
    now,
  );

  const beforeCooldown = evaluateAlert(
    alert,
    first.next,
    quote(100),
    quote(101),
    new Date(now.getTime() + 899_000),
  );
  expect(beforeCooldown.fire).toBe(false);
  expect(beforeCooldown.next.name).toBe('fired');

  const atCooldown = evaluateAlert(
    alert,
    beforeCooldown.next,
    quote(101),
    quote(102),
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
    quote(99),
    quote(100),
    now,
  );

  expect(first.fire).toBe(true);
  expect(first.next.name).toBe('disarmed');

  const atBoundary = evaluateAlert(
    rearmAlert,
    first.next,
    quote(100),
    quote(99.7),
    new Date(now.getTime() + 1_000),
  );
  expect(atBoundary.fire).toBe(false);
  expect(atBoundary.next.name).toBe('disarmed');

  const rearmed = evaluateAlert(
    rearmAlert,
    atBoundary.next,
    quote(99.7),
    quote(99.69),
    new Date(now.getTime() + 2_000),
  );
  expect(rearmed.fire).toBe(false);
  expect(rearmed.next.name).toBe('armed');

  const second = evaluateAlert(
    rearmAlert,
    rearmed.next,
    quote(99.69),
    quote(100),
    new Date(now.getTime() + 3_000),
  );
  expect(second.fire).toBe(true);
  expect(second.next.name).toBe('disarmed');
});
