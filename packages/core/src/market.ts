import type { Quote } from './ports.js';

/** What a monitored code is: a listed stock, an exchange-traded fund, or an index. */
export type SymbolKind = 'stock' | 'etf' | 'index';

export interface IndexSymbol {
  code: string;
  name: string;
  /** Compact label for the one-line header strip. */
  short: string;
}

/**
 * Indices that the header always shows and that index alerts may target.
 * The codes are the exchange-qualified forms, because 000001 alone would be 平安银行.
 */
export const INDEX_SYMBOLS: readonly IndexSymbol[] = [
  { code: '000001.SH', name: '上证指数', short: '上证' },
  { code: '399001.SZ', name: '深证成指', short: '深证' },
  { code: '399006.SZ', name: '创业板指', short: '创业板' },
  { code: '000300.SH', name: '沪深300', short: '沪深300' },
  { code: '000688.SH', name: '科创50', short: '科创50' },
  { code: '000016.SH', name: '上证50', short: '上证50' },
  { code: '000905.SH', name: '中证500', short: '中证500' },
];

/** Concept/industry boards (东方财富板块) use BK + four digits, and are quotable like an index. */
export const BOARD_CODE_PATTERN = /^BK\d{4}$/i;

export function isBoardCode(code: string): boolean {
  return BOARD_CODE_PATTERN.test(code.trim());
}

export function indexSymbol(code: string): IndexSymbol | undefined {
  return INDEX_SYMBOLS.find((entry) => entry.code === code);
}

export function isIndexCode(code: string): boolean {
  return indexSymbol(code) !== undefined;
}

/**
 * ETFs trade on both exchanges with different prefixes: 5xxxxx on SSE, and the
 * 15xxxx / 16xxxx / 18xxxx fund ranges on SZSE. Everything else is treated as a stock.
 */
export function classifySymbol(code: string): SymbolKind {
  if (isIndexCode(code) || isBoardCode(code)) {
    return 'index';
  }
  const digits = code.slice(0, 6);
  if (/^5\d{5}$/.test(digits) || /^(15|16|18)\d{4}$/.test(digits)) {
    return 'etf';
  }
  return 'stock';
}

/**
 * Daily price-limit percentage: 创业板 / 科创板 20%, 北交所 30%, 主板 ST 5%, everything else 10%.
 * 创业板 and 科创板 ST stocks keep 20%, so the board is checked before the ST rule.
 */
export function limitPctOf(code: string, name?: string): number {
  const digits = code.slice(0, 6);
  if (/^(300|301|302)/.test(digits)) {
    return 20;
  }
  if (/^(688|689)/.test(digits)) {
    return 20;
  }
  if (/^(43|83|87|88|920)/.test(digits)) {
    return 30;
  }
  if (typeof name === 'string' && /ST/i.test(name)) {
    return 5;
  }
  return 10;
}

const round2 = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

/** Limit-up or limit-down price for a reference close, rounded to the 0.01 tick. */
export function limitPrice(
  prevClose: number,
  direction: 'up' | 'down',
  code: string,
  name?: string,
): number {
  const pct = limitPctOf(code, name);
  return round2(
    direction === 'up' ? prevClose * (1 + pct / 100) : prevClose * (1 - pct / 100),
  );
}

export interface MarketBreadth {
  /** Stocks trading above their previous close. */
  up: number;
  down: number;
  flat: number;
  limitUp: number;
  limitDown: number;
  /** Stocks that returned a usable quote (suspended stocks are skipped). */
  total: number;
  /** When the sweep that produced these counts ran. */
  ts: string;
}

export interface BreadthOptions {
  ts: string;
  /** Names are needed for the 主板 ST 5% limit; missing names fall back to the 10% board rule. */
  nameOf?: (code: string) => string | undefined;
}

const EPSILON = 0.000001;

/**
 * Counts up / down / flat and limit-up / limit-down stocks from a whole-market quote sweep.
 * Quotes without a usable previous close (suspended, newly listed) are left out of the total.
 */
export function summarizeBreadth(quotes: Quote[], options: BreadthOptions): MarketBreadth {
  let up = 0;
  let down = 0;
  let flat = 0;
  let limitUp = 0;
  let limitDown = 0;
  let total = 0;

  for (const quote of quotes) {
    const prevClose = quote.prevClose;
    if (quote.price <= 0 || prevClose === undefined || prevClose <= 0) {
      continue;
    }
    total += 1;
    if (quote.price > prevClose) {
      up += 1;
    } else if (quote.price < prevClose) {
      down += 1;
    } else {
      flat += 1;
    }

    const name = options.nameOf?.(quote.code);
    const upLimit = limitPrice(prevClose, 'up', quote.code, name);
    const downLimit = limitPrice(prevClose, 'down', quote.code, name);
    if (quote.price >= upLimit - EPSILON) {
      limitUp += 1;
    } else if (quote.price <= downLimit + EPSILON) {
      limitDown += 1;
    }
  }

  return { up, down, flat, limitUp, limitDown, total, ts: options.ts };
}
