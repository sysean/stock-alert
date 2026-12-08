import { describe, expect, it } from 'vitest';
import type { Quote } from '@stock-alert/core';
import {
  SinaSource,
  fromSinaCode,
  isStaleQuote,
  toSinaCode,
  type HttpClient,
  type HttpResponse,
} from '../src/sina.js';

const textEncoder = new TextEncoder();

const gbkGuizhouMoutai = new Uint8Array([
  0xb9, 0xf3, 0xd6, 0xdd, 0xc3, 0xa9, 0xcc, 0xa8,
]);

function ascii(value: string): Uint8Array {
  return textEncoder.encode(value);
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function quoteFields(
  price = '1640.500',
  date = '2026-10-07',
  time = '15:00:03',
): string[] {
  const fields = new Array<string>(32).fill('0');
  fields[1] = '1640.000';
  fields[2] = '1637.000';
  fields[3] = price;
  fields[4] = '1650.000';
  fields[5] = '1630.000';
  fields[30] = date;
  fields[31] = time;
  return fields;
}

function responseFor(
  entries: Array<{
    sinaCode: string;
    name: string | Uint8Array;
    fields?: string[];
  }>,
): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const entry of entries) {
    const name = typeof entry.name === 'string' ? ascii(entry.name) : entry.name;
    const fields = entry.fields ?? quoteFields();
    const fieldBytes = fields.map((field, index) =>
      index === 0 ? name : ascii(field),
    );
    chunks.push(
      ascii(`var hq_str_${entry.sinaCode}="`),
      concatBytes(
        ...fieldBytes.flatMap((field, index) =>
          index === fieldBytes.length - 1 ? [field] : [field, ascii(',')],
        ),
      ),
      ascii('";\n'),
    );
  }
  return concatBytes(...chunks);
}

class StubHttp implements HttpClient {
  public readonly requests: Array<{
    url: string;
    headers?: Record<string, string>;
  }> = [];

  public constructor(
    private readonly handler: (url: string) => Uint8Array,
  ) {}

  public async get(
    url: string,
    headers?: Record<string, string>,
  ): Promise<HttpResponse> {
    this.requests.push({ url, headers });
    const body = this.handler(url);
    return {
      status: 200,
      arrayBuffer: async () => body,
    };
  }
}

describe('SinaSource code conversion', () => {
  it.each([
    ['600519.SH', 'sh600519'],
    ['000001.SZ', 'sz000001'],
    ['430047.BJ', 'bj430047'],
  ])('converts %s to %s', (code, expected) => {
    expect(toSinaCode(code)).toBe(expected);
  });

  it.each([
    ['sh600519', '600519.SH'],
    ['SZ000001', '000001.SZ'],
    ['Bj430047', '430047.BJ'],
  ])('converts %s back to %s', (sinaCode, expected) => {
    expect(fromSinaCode(sinaCode)).toBe(expected);
  });
});

describe('SinaSource', () => {
  it('decodes GBK names, parses prices and sends the Sina referer', async () => {
    const http = new StubHttp(() =>
      responseFor([
        {
          sinaCode: 'sh600519',
          name: gbkGuizhouMoutai,
        },
      ]),
    );
    const source = new SinaSource({ http });

    await expect(source.getQuote('600519.SH')).resolves.toEqual({
      code: '600519.SH',
      name: '贵州茅台',
      price: 1640.5,
      prevClose: 1637,
      ts: '2026-10-07T15:00:03+08:00',
      source: 'sina',
    });
    expect(http.requests).toEqual([
      {
        url: 'https://hq.sinajs.cn/list=sh600519',
        headers: { Referer: 'https://finance.sina.com.cn' },
      },
    ]);
  });

  it('returns a suspended quote when the current price is zero', async () => {
    const http = new StubHttp(() =>
      responseFor([
        {
          sinaCode: 'sz000001',
          name: 'Ping An Bank',
          fields: quoteFields('0.000'),
        },
      ]),
    );
    const quote = await new SinaSource({ http }).getQuote('000001.SZ');

    expect(quote.price).toBe(0);
    expect(quote.prevClose).toBe(1637);
  });

  it('returns no quotes for an overall empty response', async () => {
    const http = new StubHttp(() => ascii(''));

    await expect(new SinaSource({ http }).getQuotes(['600519.SH'])).resolves.toEqual([]);
  });

  it('skips an empty quote in a batch and rejects it for getQuote', async () => {
    const http = new StubHttp(() =>
      responseFor([
        {
          sinaCode: 'sz000001',
          name: '',
          fields: [''],
        },
        {
          sinaCode: 'sh600519',
          name: 'Moutai',
        },
      ]),
    );
    const source = new SinaSource({ http });

    await expect(source.getQuotes(['000001.SZ', '600519.SH'])).resolves.toHaveLength(1);
    await expect(source.getQuote('000001.SZ')).rejects.toThrow(
      'No Sina quote returned for 000001.SZ',
    );
    await expect(source.getQuote('000001.SZ')).rejects.toMatchObject({
      reason: 'not-found',
      retryable: false,
    });
  });

  it('honours a larger batch size for whole-market sweeps', async () => {
    const codes = Array.from({ length: 120 }, (_, index) => `${String(600000 + index)}.SH`);
    const http = new StubHttp((url) => {
      const requested = url.split('list=')[1].split(',');
      return responseFor(requested.map((sinaCode) => ({ sinaCode, name: 'Stock' })));
    });

    const quotes = await new SinaSource({ http, batchSize: 100 }).getQuotes(codes);

    expect(quotes).toHaveLength(120);
    expect(http.requests).toHaveLength(2);
    expect(http.requests[0].url.split('list=')[1].split(',')).toHaveLength(100);
    expect(http.requests[1].url.split('list=')[1].split(',')).toHaveLength(20);
  });

  it('splits 51 codes into requests of 50 and 1', async () => {
    const codes = Array.from({ length: 51 }, (_, index) =>
      `${String(600000 + index)}.SH`,
    );
    const http = new StubHttp((url) => {
      const requested = url.split('list=')[1].split(',');
      return responseFor(
        requested.map((sinaCode) => ({ sinaCode, name: 'Stock' })),
      );
    });

    const quotes = await new SinaSource({ http }).getQuotes(codes);

    expect(quotes).toHaveLength(51);
    expect(http.requests).toHaveLength(2);
    expect(http.requests[0].url.split('list=')[1].split(',')).toHaveLength(50);
    expect(http.requests[1].url.split('list=')[1].split(',')).toHaveLength(1);
  });
});

describe('Sina quote staleness', () => {
  const quote: Quote = {
    code: '600519.SH',
    price: 1640.5,
    ts: '2026-10-07T15:00:03+08:00',
    source: 'sina',
  };

  it('compares the quote date in Shanghai time with the injected current date', () => {
    expect(isStaleQuote(quote, new Date('2026-10-07T01:00:00.000Z'))).toBe(false);
    expect(isStaleQuote(quote, new Date('2026-10-08T01:00:00.000Z'))).toBe(true);
  });
});
