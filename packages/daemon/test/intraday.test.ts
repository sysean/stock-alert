import { expect, it, vi } from 'vitest';
import { IntradayService } from '../src/intraday.js';

const clock = { now: () => new Date('2026-12-08T02:31:00Z') }; // 10:31 Shanghai

const quote = (over: Record<string, unknown> = {}) => ({
  code: '600519.SH',
  price: 1510,
  prevClose: 1500,
  ts: '2026-12-08T02:31:00Z',
  source: 'sina',
  ...over,
});

it('returns the day bars and appends the live quote as the last sample', async () => {
  const service = new IntradayService({
    fetchSina: async () => [
      { time: '2026-12-08 09:30', price: 1500 },
      { time: '2026-12-08 09:35', price: 1505 },
    ],
    fetchBoard: async () => [],
    quoteOf: () => quote(),
    clock,
    isMarketOpen: async () => true,
  });

  const series = await service.get(['600519.SH']);

  expect(series['600519.SH']?.prevClose).toBe(1500);
  expect(series['600519.SH']?.points).toEqual([
    { time: '2026-12-08 09:30', price: 1500 },
    { time: '2026-12-08 09:35', price: 1505 },
    { time: '2026-12-08 10:31', price: 1510 },
  ]);
});

it('drops bars from earlier days and replaces the current minute with the newest price', async () => {
  const service = new IntradayService({
    fetchSina: async () => [
      { time: '2026-12-05 14:55', price: 1400 },
      { time: '2026-12-08 10:30', price: 1502 },
    ],
    fetchBoard: async () => [],
    quoteOf: () => quote(),
    clock,
    isMarketOpen: async () => true,
  });

  const series = await service.seriesFor('600519.SH');

  expect(series.points).toEqual([
    { time: '2026-12-08 10:30', price: 1502 },
    { time: '2026-12-08 10:31', price: 1510 },
  ]);
});

it('fetches once per TTL and falls back to the cached series when the source fails', async () => {
  let calls = 0;
  const fail = vi.fn();
  const service = new IntradayService({
    fetchSina: async () => {
      calls += 1;
      if (calls > 1) {
        throw new Error('sina down');
      }
      return [{ time: '2026-12-08 09:30', price: 1500 }];
    },
    fetchBoard: async () => [],
    quoteOf: () => quote(),
    clock,
    isMarketOpen: async () => true,
    ttlMs: 0,
    warn: fail,
  });

  await service.seriesFor('600519.SH');
  const series = await service.seriesFor('600519.SH');

  expect(calls).toBe(2);
  // The stale series is kept, and the live sample still extends it to the current minute.
  expect(series.points).toEqual([
    { time: '2026-12-08 09:30', price: 1500 },
    { time: '2026-12-08 10:31', price: 1510 },
  ]);
  expect(fail).toHaveBeenCalled();
});

it('leaves the series alone when the market is closed', async () => {
  const service = new IntradayService({
    fetchSina: async () => [{ time: '2026-12-08 14:55', price: 1520 }],
    fetchBoard: async () => [],
    quoteOf: () => quote(),
    clock,
    isMarketOpen: async () => false,
  });

  const series = await service.seriesFor('600519.SH');

  expect(series.points).toEqual([{ time: '2026-12-08 14:55', price: 1520 }]);
});

it('routes board codes to the board source', async () => {
  const board = vi.fn(async () => [{ time: '2026-12-08 10:30', price: 3000 }]);
  const sina = vi.fn(async () => []);
  const service = new IntradayService({
    fetchSina: sina,
    fetchBoard: board,
    quoteOf: () => quote({ code: 'BK0877', price: 3010, prevClose: 2974.62 }),
    clock,
    isMarketOpen: async () => true,
  });

  const series = await service.seriesFor('BK0877');

  expect(board).toHaveBeenCalledWith('BK0877');
  expect(sina).not.toHaveBeenCalled();
  expect(series.points.at(-1)).toEqual({ time: '2026-12-08 10:31', price: 3010 });
});
