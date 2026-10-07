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
