import { describe, expect, it } from 'vitest';
import {
  INDEX_SYMBOLS,
  classifySymbol,
  isBoardCode,
  indexSymbol,
  limitPctOf,
  limitPrice,
  summarizeBreadth,
} from '../src/market.js';
import type { Quote } from '../src/ports.js';

const quote = (over: Partial<Quote> & { code: string }): Quote => ({
  price: 10,
  prevClose: 10,
  ts: '2026-12-08T10:00:00+08:00',
  source: 'fake',
  ...over,
});

describe('classifySymbol', () => {
  it('separates stocks, ETFs and indices', () => {
    expect(classifySymbol('600519.SH')).toBe('stock');
    expect(classifySymbol('000001.SZ')).toBe('stock');
    expect(classifySymbol('512800.SH')).toBe('etf');
    expect(classifySymbol('588000.SH')).toBe('etf');
    expect(classifySymbol('159915.SZ')).toBe('etf');
    expect(classifySymbol('161725.SZ')).toBe('etf');
    expect(classifySymbol('000001.SH')).toBe('index');
    expect(classifySymbol('399006.SZ')).toBe('index');
    expect(classifySymbol('BK0877')).toBe('index');
    expect(isBoardCode('BK1128')).toBe(true);
    expect(isBoardCode('bk1128')).toBe(true);
    expect(isBoardCode('600519.SH')).toBe(false);
  });

  it('exposes the index list with exchange-qualified codes', () => {
    expect(indexSymbol('000300.SH')).toEqual({ code: '000300.SH', name: '沪深300', short: '沪深300' });
    expect(indexSymbol('600519.SH')).toBeUndefined();
    expect(INDEX_SYMBOLS.length).toBeGreaterThanOrEqual(5);
    expect(new Set(INDEX_SYMBOLS.map((entry) => entry.code)).size).toBe(INDEX_SYMBOLS.length);
  });
});

describe('limit prices', () => {
  it('uses the board rules and the ST rule', () => {
    expect(limitPctOf('600519.SH')).toBe(10);
    expect(limitPctOf('300750.SZ')).toBe(20);
    expect(limitPctOf('688981.SH')).toBe(20);
    expect(limitPctOf('830047.BJ')).toBe(30);
    expect(limitPctOf('600519.SH', '*ST测试')).toBe(5);
    expect(limitPctOf('300750.SZ', 'ST创业')).toBe(20);
  });

  it('rounds to the tick', () => {
    expect(limitPrice(3.13, 'up', '600519.SH')).toBe(3.44);
    expect(limitPrice(3.13, 'down', '600519.SH')).toBe(2.82);
    expect(limitPrice(12.91, 'down', '000530.SZ')).toBe(11.62);
  });
});

describe('summarizeBreadth', () => {
  it('counts up, down, flat and limit moves', () => {
    const breadth = summarizeBreadth(
      [
        quote({ code: '600001.SH', price: 11, prevClose: 10 }),
        quote({ code: '600002.SH', price: 9, prevClose: 10 }),
        quote({ code: '600003.SH', price: 10, prevClose: 10 }),
        quote({ code: '600004.SH', price: 11, prevClose: 10 }),
        quote({ code: '600005.SH', price: 9, prevClose: 10 }),
      ],
      { ts: '2026-12-08T10:00:00+08:00' },
    );
    expect(breadth).toEqual({
      up: 2,
      down: 2,
      flat: 1,
      limitUp: 2,
      limitDown: 2,
      total: 5,
      ts: '2026-12-08T10:00:00+08:00',
    });
  });

  it('skips suspended quotes and applies the ST limit from names', () => {
    const breadth = summarizeBreadth(
      [
        quote({ code: '600001.SH', price: 0, prevClose: 10 }),
        quote({ code: '600002.SH', price: 5.5, prevClose: 10 }),
        quote({ code: '600003.SH', price: 9, prevClose: 10 }),
      ],
      {
        ts: '2026-12-08T10:00:00+08:00',
        nameOf: (code) => (code === '600002.SH' ? '*ST样本' : undefined),
      },
    );
    expect(breadth.total).toBe(2);
    expect(breadth.down).toBe(2);
    expect(breadth.limitDown).toBe(2);
  });

  it('ignores quotes without a previous close', () => {
    const breadth = summarizeBreadth([quote({ code: '600001.SH', price: 10, prevClose: undefined })], {
      ts: '2026-12-08T10:00:00+08:00',
    });
    expect(breadth).toMatchObject({ total: 0, up: 0, down: 0 });
  });
});
