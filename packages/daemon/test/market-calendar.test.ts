import { expect, it } from 'vitest';
import { KvRepository, openStorage } from '@stock-alert/core/storage';
import type { TradeCalendarEntry } from '@stock-alert/sources';
import { MarketCalendar } from '../src/market-calendar.js';

const openEntry = (date: string): TradeCalendarEntry => ({
  exchange: 'SSE',
  calDate: date,
  isOpen: true,
  pretradeDate: '2026-10-06',
});

function instant(time: string): Date {
  return new Date(`2026-10-07T${time}+08:00`);
}

function calendar(
  provider: (date: string) => Promise<TradeCalendarEntry[]>,
  warnings: string[] = [],
): { calendar: MarketCalendar; close: () => void } {
  const storage = openStorage(':memory:');
  const instance = new MarketCalendar({
    repository: new KvRepository(storage),
    provider,
    clock: { now: () => instant('10:00:00') },
    warn: (message) => warnings.push(message),
  });
  return { calendar: instance, close: () => storage.close() };
}

it('detects both Shanghai market sessions and their exact inclusive boundaries', async () => {
  const { calendar: market, close } = calendar(async (date) => [openEntry(date)]);
  try {
    for (const time of ['09:15:00', '10:30:00', '11:30:00', '13:00:00', '14:00:00', '15:00:00']) {
      await expect(market.isMarketOpen(instant(time))).resolves.toBe(true);
    }
    for (const time of ['09:14:00', '11:31:00', '12:00:00', '15:01:00']) {
      await expect(market.isMarketOpen(instant(time))).resolves.toBe(false);
    }
  } finally {
    close();
  }
});

it('excludes weekends and respects a closed weekday from the calendar', async () => {
  const warnings: string[] = [];
  const { calendar: market, close } = calendar(
    async (date) => [{ ...openEntry(date), isOpen: false }],
    warnings,
  );
  try {
    await expect(market.isTradingDay(new Date('2026-10-10T02:00:00.000Z'))).resolves.toBe(false);
    await expect(market.isTradingDay(new Date('2026-10-07T02:00:00.000Z'))).resolves.toBe(false);
    expect(warnings).toEqual([]);
  } finally {
    close();
  }
});

it('falls back to weekdays and warns when the calendar provider fails', async () => {
  const warnings: string[] = [];
  const { calendar: market, close } = calendar(
    async () => {
      throw new Error('calendar unavailable');
    },
    warnings,
  );
  try {
    await expect(market.isTradingDay(new Date('2026-10-07T02:00:00.000Z'))).resolves.toBe(true);
    await expect(market.isTradingDay(new Date('2026-10-10T02:00:00.000Z'))).resolves.toBe(false);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('trade calendar');
  } finally {
    close();
  }
});

it('falls back to weekdays and warns when no usable calendar entry is returned', async () => {
  const warnings: string[] = [];
  const { calendar: market, close } = calendar(async () => [], warnings);
  try {
    await expect(market.isTradingDay(new Date('2026-10-07T02:00:00.000Z'))).resolves.toBe(true);
    expect(warnings).toHaveLength(1);
  } finally {
    close();
  }
});

it('caches a calendar result for one Shanghai day and refreshes on another', async () => {
  const calls: string[] = [];
  const { calendar: market, close } = calendar(async (date) => {
    calls.push(date);
    return [openEntry(date)];
  });
  try {
    const first = new Date('2026-10-07T01:00:00.000Z');
    const sameDay = new Date('2026-10-07T08:00:00.000Z');
    const nextDay = new Date('2026-10-08T01:00:00.000Z');
    await expect(market.isTradingDay(first)).resolves.toBe(true);
    await expect(market.isTradingDay(sameDay)).resolves.toBe(true);
    await expect(market.isTradingDay(nextDay)).resolves.toBe(true);
    expect(calls).toEqual(['2026-10-07', '2026-10-08']);
  } finally {
    close();
  }
});
