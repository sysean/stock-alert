import {
  MarketDataError,
  normalizeCode,
  type MarketDataSource,
  type Quote,
} from '@stock-alert/core';
import {
  defaultHttpClient,
  type HttpClient,
  type HttpResponse,
} from './http.js';
import type { Clock, TushareResponse } from './tushare.js';

export interface RtMinSourceOptions {
  http?: HttpClient;
  token?: string;
  baseUrl?: string;
  clock?: Clock;
}

const DEFAULT_BASE_URL = 'https://api.tushare.pro';

/* rt_min is a secondary opt-in adapter. Field names match the live API response
 * (verified against api.tushare.pro on 2026-10-07): ts_code, freq, time, open,
 * close, high, low, vol, amount — there is no `price` or `pre_close` column,
 * and `time` comes back as `YYYY-MM-DD HH:MM:SS`. */
function rowToRecord(fields: string[], row: unknown[]): Record<string, unknown> {
  return Object.fromEntries(fields.map((field, index) => [field, row[index]]));
}

function formatTradeTime(value: unknown, code: string): string {
  const time = String(value ?? '');
  const match = /^(\d{4})-?(\d{2})-?(\d{2})[ T](\d{2}:\d{2}:\d{2})$/.exec(time);
  if (match === null) {
    throw new Error(`Invalid rt_min trade time for ${code}`);
  }
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}+08:00`;
}

async function readJson(response: HttpResponse): Promise<TushareResponse> {
  const body = response.json
    ? await response.json()
    : JSON.parse(new TextDecoder().decode(await response.arrayBuffer()));
  return body as TushareResponse;
}

function mapApiError(response: TushareResponse): MarketDataError {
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

export class RtMinSource implements MarketDataSource {
  public readonly id = 'rt_min';

  private readonly http: HttpClient;

  private readonly token: string;

  private readonly baseUrl: string;

  public constructor(options: RtMinSourceOptions = {}) {
    const token = options.token ?? process.env.TUSHARE_TOKEN;
    if (!token) {
      throw new Error('TUSHARE_TOKEN is required');
    }
    this.http = options.http ?? defaultHttpClient;
    this.token = token;
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  }

  public async getQuote(code: string): Promise<Quote> {
    const normalizedCode = normalizeCode(code);
    const quotes = await this.getQuotes([normalizedCode]);
    const quote = quotes[0];
    if (quote === undefined) {
      throw new Error(`No rt_min quote returned for ${normalizedCode}`);
    }
    return quote;
  }

  public async getQuotes(codes: string[]): Promise<Quote[]> {
    if (codes.length === 0) {
      return [];
    }
    const normalizedCodes = codes.map(normalizeCode);
    if (this.http.post === undefined) {
      throw new Error('HTTP client does not support POST');
    }
    const response = await this.http.post(
      this.baseUrl,
      {
        api_name: 'rt_min',
        token: this.token,
        params: { ts_code: normalizedCodes.join(',') },
        fields: 'ts_code,time,close',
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
      throw mapApiError(payload);
    }

    const quotes = new Map<string, Quote>();
    for (const item of payload.data?.items ?? []) {
      const row = rowToRecord(payload.data?.fields ?? [], item);
      const normalizedCode = normalizeCode(String(row.ts_code));
      quotes.set(normalizedCode, {
        code: normalizedCode,
        price: Number(row.close),
        ts: formatTradeTime(row.time, normalizedCode),
        source: this.id,
      });
    }
    return normalizedCodes.flatMap((code) => {
      const quote = quotes.get(code);
      return quote === undefined ? [] : [{ ...quote }];
    });
  }
}
