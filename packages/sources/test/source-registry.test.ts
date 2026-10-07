import { describe, expect, it } from 'vitest';
import type { HttpClient, HttpResponse } from '../src/http.js';
import type { TushareResponse } from '../src/tushare.js';
import {
  createMarketDataRouter,
  createSourceRegistry,
} from '../src/registry.js';

interface RequestRecord {
  method: 'GET' | 'POST';
  url: string;
  body?: Record<string, unknown>;
}

function sinaResponse(): Uint8Array {
  const fields = new Array<string>(32).fill('0');
  fields[0] = 'Moutai';
  fields[2] = '1490';
  fields[3] = '1500';
  fields[30] = '2026-10-07';
  fields[31] = '15:00:00';
  return new TextEncoder().encode(
    `var hq_str_sh600519="${fields.join(',')}";\n`,
  );
}

const stockBasicResponse: TushareResponse = {
  code: 0,
  msg: '成功',
  data: {
    fields: ['ts_code', 'name', 'industry'],
    items: [['600519.SH', 'Moutai', 'Baijiu']],
  },
};

const tradeCalendarResponse: TushareResponse = {
  code: 0,
  msg: '成功',
  data: {
    fields: ['exchange', 'cal_date', 'is_open', 'pretrade_date'],
    items: [['SSE', '20261007', 1, '20261006']],
  },
};

const rtMinResponse: TushareResponse = {
  code: 0,
  msg: '成功',
  data: {
    fields: ['ts_code', 'trade_time', 'price', 'pre_close'],
    items: [['600519.SH', '20261007 15:00:00', 1501, 1490]],
  },
};

class StubHttp implements HttpClient {
  public readonly requests: RequestRecord[] = [];

  public constructor(
    private readonly options: {
      failSina?: boolean;
      responses?: Record<string, TushareResponse>;
    } = {},
  ) {}

  public async get(url: string): Promise<HttpResponse> {
    this.requests.push({ method: 'GET', url });
    if (this.options.failSina) {
      throw new Error('Sina unavailable');
    }
    return {
      status: 200,
      arrayBuffer: async () => sinaResponse(),
    };
  }

  public async post(url: string, body: unknown): Promise<HttpResponse> {
    const requestBody = body as Record<string, unknown>;
    this.requests.push({ method: 'POST', url, body: requestBody });
    const response = this.options.responses?.[requestBody.api_name as string];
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

const registryOptions = {
  token: 'fake-token',
  clock: { now: () => new Date('2026-10-07T01:00:00.000Z') },
};

describe('source registry roles', () => {
  it('uses Sina for realtime and Tushare for reference by default', () => {
    const registry = createSourceRegistry(registryOptions);

    expect(registry.realtime.id).toBe('sina');
    expect(registry.reference.id).toBe('tushare');
    expect(registry.secondaryRealtime).toBeUndefined();
  });

  it('routes realtime quotes to Sina', async () => {
    const http = new StubHttp();
    const router = createMarketDataRouter(
      createSourceRegistry({ ...registryOptions, http }),
    );

    await router.getQuote('600519.SH');

    expect(http.requests).toContainEqual({
      method: 'GET',
      url: 'https://hq.sinajs.cn/list=sh600519',
    });
  });

  it('routes search and trade calendar to Tushare', async () => {
    const http = new StubHttp({
      responses: {
        stock_basic: stockBasicResponse,
        trade_cal: tradeCalendarResponse,
      },
    });
    const router = createMarketDataRouter(
      createSourceRegistry({ ...registryOptions, http }),
    );

    await router.search('Moutai');
    await router.getTradeCalendar();

    expect(http.requests).toContainEqual({
      method: 'POST',
      url: 'https://api.tushare.pro',
      body: expect.objectContaining({ api_name: 'stock_basic' }),
    });
    expect(http.requests).toContainEqual({
      method: 'POST',
      url: 'https://api.tushare.pro',
      body: expect.objectContaining({ api_name: 'trade_cal' }),
    });
  });

  it('creates rt_min only when explicitly enabled', () => {
    const defaultRegistry = createSourceRegistry(registryOptions);
    const secondaryRegistry = createSourceRegistry({
      ...registryOptions,
      secondaryRealtime: 'rt_min',
    });

    expect(defaultRegistry.secondaryRealtime).toBeUndefined();
    expect(secondaryRegistry.secondaryRealtime?.id).toBe('rt_min');
  });

  it('falls back to rt_min only after Sina fails', async () => {
    const http = new StubHttp({
      failSina: true,
      responses: { rt_min: rtMinResponse },
    });
    const router = createMarketDataRouter(
      createSourceRegistry({
        ...registryOptions,
        http,
        secondaryRealtime: 'rt_min',
      }),
    );

    await expect(router.getQuote('600519.SH')).resolves.toMatchObject({
      code: '600519.SH',
      price: 1501,
      source: 'rt_min',
    });
    expect(http.requests).toEqual([
      { method: 'GET', url: 'https://hq.sinajs.cn/list=sh600519' },
      {
        method: 'POST',
        url: 'https://api.tushare.pro',
        body: expect.objectContaining({ api_name: 'rt_min' }),
      },
    ]);
  });

  it('rejects rt_k instead of silently selecting it', () => {
    expect(() =>
      createSourceRegistry({ ...registryOptions, secondaryRealtime: 'rt_k' }),
    ).toThrow('rt_k is not supported');
  });
});
