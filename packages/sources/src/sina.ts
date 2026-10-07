import type { MarketDataSource, Quote } from '@stock-alert/core';

export interface HttpResponse {
  status: number;
  arrayBuffer(): Promise<ArrayBuffer | Uint8Array>;
}

export interface HttpClient {
  get(url: string, headers?: Record<string, string>): Promise<HttpResponse>;
}

export interface SinaSourceOptions {
  http?: HttpClient;
  baseUrl?: string;
}

const DEFAULT_BASE_URL = 'https://hq.sinajs.cn';
const REFERER = 'https://finance.sina.com.cn';
const MAX_CODES_PER_REQUEST = 50;

const exchangeByPrefix: Record<string, string> = {
  '0': 'SZ',
  '3': 'SZ',
  '4': 'BJ',
  '6': 'SH',
  '8': 'BJ',
  '9': 'SH',
};

const defaultHttpClient: HttpClient = {
  async get(url, headers): Promise<HttpResponse> {
    const response = await fetch(url, { headers });
    return {
      status: response.status,
      arrayBuffer: () => response.arrayBuffer(),
    };
  },
};

function normalizeInternalCode(code: string): string {
  const qualified = /^(\d{6})\.(SH|SZ|BJ)$/i.exec(code);
  if (qualified !== null) {
    return `${qualified[1]}.${qualified[2].toUpperCase()}`;
  }

  if (/^\d{6}$/.test(code)) {
    const exchange = exchangeByPrefix[code[0]];
    if (exchange !== undefined) {
      return `${code}.${exchange}`;
    }
  }

  throw new Error(`Invalid stock code: ${code}`);
}

export function toSinaCode(code: string): string {
  const normalized = normalizeInternalCode(code);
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

export class SinaSource implements MarketDataSource {
  public readonly id = 'sina';

  private readonly http: HttpClient;

  private readonly baseUrl: string;

  public constructor(options: SinaSourceOptions = {}) {
    this.http = options.http ?? defaultHttpClient;
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  }

  public async getQuote(code: string): Promise<Quote> {
    const normalizedCode = normalizeInternalCode(code);
    const quotes = await this.getQuotes([normalizedCode]);
    const quote = quotes[0];
    if (quote === undefined) {
      throw new Error(`No Sina quote returned for ${normalizedCode}`);
    }
    return quote;
  }

  public async getQuotes(codes: string[]): Promise<Quote[]> {
    if (codes.length === 0) {
      return [];
    }

    const normalizedCodes = codes.map(normalizeInternalCode);
    const quotesByCode = new Map<string, Quote>();

    for (const codeChunk of chunks(normalizedCodes, MAX_CODES_PER_REQUEST)) {
      const sinaCodes = codeChunk.map(toSinaCode);
      const response = await this.http.get(
        `${this.baseUrl}/list=${sinaCodes.join(',')}`,
        { Referer: REFERER },
      );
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
