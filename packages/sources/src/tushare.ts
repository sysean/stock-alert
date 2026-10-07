import {
  MarketDataError,
  normalizeCode,
  type MarketDataSource,
  type Quote,
  type SymbolInfo,
} from '@stock-alert/core';
import {
  defaultHttpClient,
  type HttpClient,
  type HttpResponse,
} from './http.js';

export interface TushareResponse {
  code: number;
  msg?: string | null;
  data?: {
    fields: string[];
    items: unknown[][];
  } | null;
}

export interface Clock {
  now(): Date;
}

export interface TradeCalendarEntry {
  exchange: string;
  calDate: string;
  isOpen: boolean;
  pretradeDate?: string;
}

export interface TushareSourceOptions {
  http?: HttpClient;
  token?: string;
  baseUrl?: string;
  clock?: Clock;
}

interface StockBasicRecord {
  ts_code: string;
  name: string;
  industry?: string | null;
}

const DEFAULT_BASE_URL = 'https://api.tushare.pro';
const STOCK_BASIC_TTL_MS = 24 * 60 * 60 * 1000;

const systemClock: Clock = {
  now: () => new Date(),
};

function rowToRecord<T extends object>(fields: string[], row: unknown[]): T {
  return Object.fromEntries(fields.map((field, index) => [field, row[index]])) as T;
}

function dateInShanghai(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = new Map(
    parts
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  );
  return `${values.get('year')}-${values.get('month')}-${values.get('day')}`;
}

function compactDate(date: string): string {
  return date.replaceAll('-', '');
}

function formatTradeDate(value: unknown, code: string): string {
  const date = String(value ?? '');
  if (!/^\d{8}$/.test(date)) {
    throw new Error(`Invalid Tushare trade date for ${code}`);
  }
  return `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T15:00:00+08:00`;
}

async function readJson(response: HttpResponse): Promise<TushareResponse> {
  const body = response.json
    ? await response.json()
    : JSON.parse(new TextDecoder().decode(await response.arrayBuffer()));
  return body as TushareResponse;
}

function apiError(response: TushareResponse): MarketDataError {
  const message = response.msg ?? `Tushare request failed with code ${response.code}`;
  if (response.code === 40203 && message.includes('没有') && message.includes('权限')) {
    return new MarketDataError(message, {
      retryable: false,
      reason: 'permission',
      code: response.code,
    });
  }
  if (response.code === 40203 && message.includes('频率超限')) {
    return new MarketDataError(message, {
      retryable: true,
      reason: 'rate-limit',
      code: response.code,
    });
  }
  return new MarketDataError(message, {
    retryable: false,
    reason: 'api',
    code: response.code,
  });
}

function parseSymbolInfo(record: StockBasicRecord): SymbolInfo {
  const code = normalizeCode(record.ts_code);
  return {
    code,
    name: record.name,
    exchange: code.split('.')[1],
  };
}

function normalizeQuery(value: string): string {
  return value.trim().toLocaleLowerCase();
}

export class TushareSource implements MarketDataSource {
  public readonly id = 'tushare';

  private readonly http: HttpClient;

  private readonly token: string;

  private readonly baseUrl: string;

  private readonly clock: Clock;

  private stockBasicCache:
    | { loadedAt: number; records: StockBasicRecord[] }
    | undefined;

  private readonly tradeCalendarCache = new Map<string, TradeCalendarEntry[]>();

  public constructor(options: TushareSourceOptions = {}) {
    const token = options.token ?? process.env.TUSHARE_TOKEN;
    if (!token) {
      throw new Error('TUSHARE_TOKEN is required');
    }
    this.http = options.http ?? defaultHttpClient;
    this.token = token;
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.clock = options.clock ?? systemClock;
  }

  public async getQuote(code: string): Promise<Quote> {
    const normalizedCode = normalizeCode(code);
    const quotes = await this.getQuotes([normalizedCode]);
    const quote = quotes[0];
    if (quote === undefined) {
      throw new Error(`No Tushare quote returned for ${normalizedCode}`);
    }
    return quote;
  }

  public async getQuotes(codes: string[]): Promise<Quote[]> {
    if (codes.length === 0) {
      return [];
    }

    const normalizedCodes = codes.map(normalizeCode);
    const startDate = compactDate(
      dateInShanghai(new Date(this.clock.now().getTime() - 14 * 24 * 60 * 60 * 1000)),
    );
    const data = await this.request('daily', {
      ts_code: normalizedCodes.join(','),
      start_date: startDate,
    }, 'ts_code,trade_date,close,pre_close');
    const rows = data.data === null || data.data === undefined
      ? []
      : data.data.items.map((item) =>
          rowToRecord<{
            ts_code: string;
            trade_date: string;
            close: number;
            pre_close: number;
          }>(data.data?.fields ?? [], item),
        );
    /* Tushare returns daily rows oldest-first and un-ordered per code across a
     * date range, so keep the newest trade_date per code instead of letting the
     * last row overwrite the map (that bug surfaced as a 2001 quote). */
    const latestByCode = new Map<string, {
      ts_code: string;
      trade_date: string;
      close: number;
      pre_close: number;
    }>();
    for (const row of rows) {
      const key = normalizeCode(row.ts_code);
      const current = latestByCode.get(key);
      if (current === undefined || row.trade_date > current.trade_date) {
        latestByCode.set(key, row);
      }
    }
    const quotes = new Map<string, Quote>();
    for (const [normalizedCode, row] of latestByCode) {
      quotes.set(normalizedCode, {
        code: normalizedCode,
        price: Number(row.close),
        prevClose: Number(row.pre_close),
        ts: formatTradeDate(row.trade_date, normalizedCode),
        source: this.id,
      });
    }
    return normalizedCodes.flatMap((code) => {
      const quote = quotes.get(code);
      return quote === undefined ? [] : [{ ...quote }];
    });
  }

  public async search(query: string): Promise<SymbolInfo[]> {
    const records = await this.loadStockBasic();
    const normalizedQuery = normalizeQuery(query);
    return records
      .map(parseSymbolInfo)
      .filter((symbol) => {
        if (normalizedQuery === '') {
          return true;
        }
        return [symbol.code, symbol.name, symbol.exchange]
          .some((value) => value.toLocaleLowerCase().includes(normalizedQuery));
      });
  }

  public async getTradeCalendar(date?: string): Promise<TradeCalendarEntry[]> {
    const requestedDate = date ?? dateInShanghai(this.clock.now());
    const compact = compactDate(requestedDate);
    const cached = this.tradeCalendarCache.get(compact);
    if (cached !== undefined) {
      return cached.map((entry) => ({ ...entry }));
    }

    const data = await this.request('trade_cal', {
      start_date: compact,
      end_date: compact,
    }, 'exchange,cal_date,is_open,pretrade_date');
    const entries = data.data === null || data.data === undefined
      ? []
      : data.data.items.map((item) => {
          const row = rowToRecord<{
            exchange: string;
            cal_date: string;
            is_open: number;
            pretrade_date?: string | null;
          }>(data.data?.fields ?? [], item);
          return {
            exchange: row.exchange,
            calDate: String(row.cal_date).replace(
              /^(\d{4})(\d{2})(\d{2})$/,
              '$1-$2-$3',
            ),
            isOpen: Number(row.is_open) === 1,
            ...(row.pretrade_date
              ? { pretradeDate: String(row.pretrade_date).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') }
              : {}),
          };
        });
    this.tradeCalendarCache.set(compact, entries);
    return entries.map((entry) => ({ ...entry }));
  }

  public async getTradeCal(date?: string): Promise<TradeCalendarEntry[]> {
    return this.getTradeCalendar(date);
  }

  private async loadStockBasic(): Promise<StockBasicRecord[]> {
    const now = this.clock.now().getTime();
    if (
      this.stockBasicCache !== undefined &&
      now - this.stockBasicCache.loadedAt < STOCK_BASIC_TTL_MS
    ) {
      return this.stockBasicCache.records.map((record) => ({ ...record }));
    }

    const data = await this.request('stock_basic', {
      list_status: 'L',
    }, 'ts_code,name,industry');
    const records = data.data === null || data.data === undefined
      ? []
      : data.data.items.map((item) =>
          rowToRecord<StockBasicRecord>(data.data?.fields ?? [], item),
        );
    this.stockBasicCache = {
      loadedAt: now,
      records,
    };
    return records.map((record) => ({ ...record }));
  }

  private async request(
    apiName: string,
    params: Record<string, string>,
    fields: string,
  ): Promise<TushareResponse> {
    if (this.http.post === undefined) {
      throw new Error('HTTP client does not support POST');
    }
    const response = await this.http.post(
      this.baseUrl,
      {
        api_name: apiName,
        token: this.token,
        params,
        fields,
      },
      { 'content-type': 'application/json' },
    );
    const payload = await readJson(response);
    if (response.status < 200 || response.status >= 300) {
      throw new MarketDataError(
        `Tushare request failed with status ${response.status}`,
        {
          retryable: response.status >= 500 || response.status === 429,
          reason: 'http',
          code: response.status,
        },
      );
    }
    if (payload.code !== 0) {
      throw apiError(payload);
    }
    return payload;
  }
}
