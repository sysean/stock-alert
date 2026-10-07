import { describe, expect, it } from 'vitest';
import type { HttpClient, HttpResponse } from '../src/http.js';
import { TushareSource, type TushareResponse } from '../src/tushare.js';
import { MarketDataError, type SymbolInfo } from '@stock-alert/core';

interface RequestRecord {
  url: string;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

class StubHttp implements HttpClient {
  public readonly requests: RequestRecord[] = [];

  public constructor(
    private readonly responses: Record<string, TushareResponse>,
  ) {}

  public async get(): Promise<HttpResponse> {
    throw new Error('GET is not used by TushareSource');
  }

  public async post(
    url: string,
    body: unknown,
    headers?: Record<string, string>,
  ): Promise<HttpResponse> {
    const requestBody = body as Record<string, unknown>;
    this.requests.push({ url, body: requestBody, headers });
    const response = this.responses[requestBody.api_name as string];
    if (response === undefined) {
      throw new Error(`No stub response for ${String(requestBody.api_name)}`);
    }
    return {
      status: 200,
      json: async () => response,
      arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(response)),
    };
  }
}

const stockBasicResponse: TushareResponse = {
  code: 0,
  msg: '成功',
  data: {
    fields: ['ts_code', 'name', 'industry'],
    items: [
      ['600519.SH', '贵州茅台', '白酒'],
      ['000001.SZ', '平安银行', '银行'],
    ],
  },
};

const dailyResponse: TushareResponse = {
  code: 0,
  msg: '成功',
  data: {
    fields: ['ts_code', 'trade_date', 'close', 'pre_close'],
    items: [
      ['600519.SH', '20261007', 1640.5, 1637],
      ['000001.SZ', '20261007', 12.5, 12.25],
    ],
  },
};

const calendarResponse: TushareResponse = {
  code: 0,
  msg: '成功',
  data: {
    fields: ['exchange', 'cal_date', 'is_open', 'pretrade_date'],
    items: [['SSE', '20261007', 1, '20261006']],
  },
};

function createSource(
  http: StubHttp,
  now: { value: Date } = { value: new Date('2026-10-07T01:00:00.000Z') },
): TushareSource {
  return new TushareSource({
    http,
    token: 'fake-token',
    clock: { now: () => now.value },
  });
}

describe('TushareSource', () => {
  it('requires a token when no token is injected or configured', () => {
    const previous = process.env.TUSHARE_TOKEN;
    delete process.env.TUSHARE_TOKEN;

    expect(() => new TushareSource({ http: new StubHttp({}) })).toThrow(
      'TUSHARE_TOKEN is required',
    );

    if (previous === undefined) {
      delete process.env.TUSHARE_TOKEN;
    } else {
      process.env.TUSHARE_TOKEN = previous;
    }
  });

  it('loads daily quotes through the Tushare POST contract', async () => {
    const http = new StubHttp({ daily: dailyResponse });
    const source = createSource(http);

    await expect(source.getQuote('600519')).resolves.toEqual({
      code: '600519.SH',
      price: 1640.5,
      prevClose: 1637,
      ts: '2026-10-07T15:00:00+08:00',
      source: 'tushare',
    });

    expect(http.requests).toEqual([
      {
        url: 'https://api.tushare.pro',
        body: {
          api_name: 'daily',
          token: 'fake-token',
          params: { ts_code: '600519.SH', start_date: '20260923' },
          fields: 'ts_code,trade_date,close,pre_close',
        },
        headers: { 'content-type': 'application/json' },
      },
    ]);
  });

  it('returns requested daily quotes in request order', async () => {
    const http = new StubHttp({ daily: dailyResponse });
    const source = createSource(http);

    await expect(source.getQuotes(['000001.SZ', '600519.SH'])).resolves.toEqual([
      {
        code: '000001.SZ',
        price: 12.5,
        prevClose: 12.25,
        ts: '2026-10-07T15:00:00+08:00',
        source: 'tushare',
      },
      {
        code: '600519.SH',
        price: 1640.5,
        prevClose: 1637,
        ts: '2026-10-07T15:00:00+08:00',
        source: 'tushare',
      },
    ]);
  });

  it('picks the newest trade date when tushare returns rows oldest-first', async () => {
    const http = new StubHttp({
      daily: {
        code: 0,
        msg: '成功',
        data: {
          fields: ['ts_code', 'trade_date', 'close', 'pre_close'],
          items: [
            ['600519.SH', '20010917', 35.84, 36.3],
            ['600519.SH', '20260929', 1630, 1625],
            ['600519.SH', '20260930', 1640.5, 1637],
          ],
        },
      },
    });
    const source = createSource(http);

    await expect(source.getQuote('600519.SH')).resolves.toMatchObject({
      code: '600519.SH',
      price: 1640.5,
      prevClose: 1637,
    });
  });

  it('caches stock_basic for 24 hours and searches symbol fields', async () => {
    const http = new StubHttp({ stock_basic: stockBasicResponse });
    const now = { value: new Date('2026-10-07T01:00:00.000Z') };
    const source = createSource(http, now);
    const expected: SymbolInfo[] = [
      { code: '600519.SH', name: '贵州茅台', exchange: 'SH' },
    ];

    await expect(source.search?.('贵州')).resolves.toEqual(expected);
    now.value = new Date('2026-10-08T00:59:59.999Z');
    await expect(source.search?.('贵州')).resolves.toEqual(expected);
    expect(http.requests.filter(({ body }) => body.api_name === 'stock_basic')).toHaveLength(1);

    now.value = new Date('2026-10-08T01:00:00.000Z');
    await expect(source.search?.('贵州')).resolves.toEqual(expected);
    expect(http.requests.filter(({ body }) => body.api_name === 'stock_basic')).toHaveLength(2);
  });

  it('caches trade_cal for the current day and refreshes on the next day', async () => {
    const http = new StubHttp({ trade_cal: calendarResponse });
    const now = { value: new Date('2026-10-07T01:00:00.000Z') };
    const source = createSource(http, now);

    await expect(source.getTradeCalendar()).resolves.toEqual([
      {
        exchange: 'SSE',
        calDate: '2026-10-07',
        isOpen: true,
        pretradeDate: '2026-10-06',
      },
    ]);
    await source.getTradeCalendar();
    expect(http.requests.filter(({ body }) => body.api_name === 'trade_cal')).toHaveLength(1);

    now.value = new Date('2026-10-08T01:00:00.000Z');
    await source.getTradeCalendar();
    expect(http.requests.filter(({ body }) => body.api_name === 'trade_cal')).toHaveLength(2);
  });

  it('maps permission and rate-limit API errors to MarketDataError', async () => {
    const permissionHttp = new StubHttp({
      daily: { code: 40203, msg: '没有接口访问权限', data: null },
    });
    const permissionSource = createSource(permissionHttp);
    await expect(permissionSource.getQuote('600519.SH')).rejects.toMatchObject({
      name: 'MarketDataError',
      code: 40203,
      reason: 'permission',
      retryable: false,
    });
    await expect(permissionSource.getQuote('600519.SH')).rejects.toBeInstanceOf(
      MarketDataError,
    );

    const rateHttp = new StubHttp({
      daily: { code: 40203, msg: '频率超限', data: null },
    });
    await expect(createSource(rateHttp).getQuote('600519.SH')).rejects.toMatchObject({
      code: 40203,
      retryable: true,
    });
  });
});
