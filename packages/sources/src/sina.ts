import { MarketDataError, normalizeCode } from '@stock-alert/core';
import type { IntradayPoint, MarketDataSource, Quote } from '@stock-alert/core';
import {
  defaultHttpClient,
  type HttpClient,
  type HttpResponse,
} from './http.js';

export type { HttpClient, HttpResponse } from './http.js';

export interface SinaSourceOptions {
  http?: HttpClient;
  baseUrl?: string;
  /** Codes per HTTP request. Sina answers ~800 in one call; 50 keeps individual polls small. */
  batchSize?: number;
}

const DEFAULT_BASE_URL = 'https://hq.sinajs.cn';
const INTRADAY_BASE = 'https://quotes.sina.cn/cn/api/openapi.php';
const REFERER = 'https://finance.sina.com.cn';
const MAX_CODES_PER_REQUEST = 50;
const MAX_BATCH_SIZE = 800;

export function toSinaCode(code: string): string {
  const normalized = normalizeCode(code);
  const [number, exchange] = normalized.split('.');
  return `${exchange.toLowerCase()}${number}`;
}

export function fromSinaCode(sinaCode: string): string {
  const match = /^(sh|sz|bj)(\d{6})$/i.exec(sinaCode);
  if (match === null) {
    throw new Error(`Invalid Sina stock code: ${sinaCode}`);
  }

  return `${match[2]}.${match[1].toUpperCase()}`;
}

function shanghaiDate(date: Date): string {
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

export function isStaleQuote(quote: Quote, now: Date): boolean {
  return quote.ts.slice(0, 10) !== shanghaiDate(now);
}

function decodeBody(body: ArrayBuffer | Uint8Array): string {
  const bytes = body instanceof Uint8Array ? body : new Uint8Array(body);
  return new TextDecoder('gbk').decode(bytes);
}

function parseNumber(value: string, field: string, code: string): number {
  const number = Number.parseFloat(value);
  if (Number.isNaN(number)) {
    throw new Error(`Invalid Sina ${field} for ${code}`);
  }
  return number;
}

function parseTimestamp(date: string, time: string, code: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}:\d{2}$/.test(time)) {
    throw new Error(`Invalid Sina timestamp for ${code}`);
  }
  return `${date}T${time}+08:00`;
}

function parseQuotes(body: string): Map<string, Quote> {
  const quotes = new Map<string, Quote>();
  const expression = /var\s+hq_str_([a-z]{2}\d{6})\s*=\s*"([^"]*)"\s*;?/g;
  let match: RegExpExecArray | null;

  while ((match = expression.exec(body)) !== null) {
    const [, sinaCode, value] = match;
    if (value === '') {
      continue;
    }

    const fields = value.split(',');
    const code = fromSinaCode(sinaCode);
    if (fields.length <= 31) {
      continue;
    }

    const name = fields[0];
    const quote: Quote = {
      code,
      ...(name === '' ? {} : { name }),
      price: parseNumber(fields[3], 'price', code),
      prevClose: parseNumber(fields[2], 'previous close', code),
      ts: parseTimestamp(fields[30], fields[31], code),
      source: 'sina',
    };
    quotes.set(code, quote);
  }

  return quotes;
}

function chunks<T>(values: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

interface MinlinePayload {
  result?: {
    status?: { code?: number };
    data?: Array<{ day?: string; close?: string }>;
  };
}

export class SinaSource implements MarketDataSource {
  public readonly id = 'sina';

  private readonly http: HttpClient;

  private readonly baseUrl: string;

  private readonly batchSize: number;

  public constructor(options: SinaSourceOptions = {}) {
    this.http = options.http ?? defaultHttpClient;
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    const batchSize = options.batchSize ?? MAX_CODES_PER_REQUEST;
    this.batchSize = Math.min(MAX_BATCH_SIZE, Math.max(1, Math.trunc(batchSize)));
  }

  /**
   * Intraday bars for one code, from Sina's 5-minute K line. The whole day is ~48 bars, so one
   * request per code per day is enough; the dashboard fills the last stretch from the live quote.
   */
  public async getIntraday(code: string, scale = 5, datalen = 48): Promise<IntradayPoint[]> {
    const normalizedCode = normalizeCode(code);
    const response = await this.http.get(
      `${INTRADAY_BASE}/CN_MarketData.getKLineData?symbol=${toSinaCode(normalizedCode)}&scale=${scale}&datalen=${datalen}`,
      { Referer: REFERER },
    );
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Sina intraday request failed with status ${response.status}`);
    }
    const text = new TextDecoder('utf-8').decode(await response.arrayBuffer());
    let payload: MinlinePayload;
    try {
      payload = JSON.parse(text) as MinlinePayload;
    } catch {
      throw new Error(`Sina intraday payload was not JSON for ${normalizedCode}`);
    }
    const rows = payload.result?.data ?? [];
    return rows.flatMap((row) => {
      const time = String(row.day ?? '').replace(' ', 'T').slice(0, 16).replace('T', ' ');
      const price = Number.parseFloat(String(row.close ?? ''));
      if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(time) || !Number.isFinite(price) || price <= 0) {
        return [];
      }
      return [{ time, price }];
    });
  }

  public async getQuote(code: string): Promise<Quote> {
    const normalizedCode = normalizeCode(code);
    const quotes = await this.getQuotes([normalizedCode]);
    const quote = quotes[0];
    if (quote === undefined) {
      throw new MarketDataError(`No Sina quote returned for ${normalizedCode}`, {
        retryable: false,
        reason: 'not-found',
      });
    }
    return quote;
  }

  public async getQuotes(codes: string[]): Promise<Quote[]> {
    if (codes.length === 0) {
      return [];
    }

    const normalizedCodes = codes.map((code) => normalizeCode(code));
    const quotesByCode = new Map<string, Quote>();

    // Chunks run concurrently: a whole-market sweep is a handful of large requests and would
    // otherwise take seconds when each round trip is sequential.
    const responses = await Promise.all(
      chunks(normalizedCodes, this.batchSize).map((codeChunk) =>
        this.http.get(`${this.baseUrl}/list=${codeChunk.map(toSinaCode).join(',')}`, {
          Referer: REFERER,
        }),
      ),
    );
    for (const response of responses) {
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`Sina request failed with status ${response.status}`);
      }
      const parsed = parseQuotes(decodeBody(await response.arrayBuffer()));
      for (const [code, quote] of parsed) {
        quotesByCode.set(code, quote);
      }
    }

    return normalizedCodes.flatMap((code) => {
      const quote = quotesByCode.get(code);
      return quote === undefined ? [] : [{ ...quote }];
    });
  }
}
