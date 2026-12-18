import { describe, expect, it } from 'vitest';
import type { HttpClient, HttpResponse } from '../src/http.js';
import { EastmoneyBoardSource } from '../src/eastmoney.js';

const encoder = new TextEncoder();

function jsonResponse(body: unknown, status = 200): HttpResponse {
  const bytes = encoder.encode(JSON.stringify(body));
  return { status, arrayBuffer: async () => bytes };
}

class StubHttp implements HttpClient {
  public readonly requests: string[] = [];

  public constructor(private readonly handler: (url: string) => HttpResponse | Error) {}

  public async get(url: string): Promise<HttpResponse> {
    this.requests.push(url);
    const result = this.handler(url);
    if (result instanceof Error) {
      throw result;
    }
    return result;
  }
}

const catalogPage = (rows: Array<{ code: string; name: string }>, total = rows.length) => ({
  rc: 0,
  data: { total, diff: rows.map((row) => ({ f12: row.code, f14: row.name })) },
});

const quotePage = (rows: Array<{ code: string; name: string; price: number; prevClose: number }>) => ({
  rc: 0,
  data: {
    total: rows.length,
    diff: rows.map((row) => ({
      f12: row.code,
      f14: row.name,
      f2: row.price,
      f18: row.prevClose,
    })),
  },
});

it('lists concept boards and searches them by name or code', async () => {
  const http = new StubHttp(() =>
    jsonResponse(
      catalogPage([
        { code: 'BK0877', name: 'PCB' },
        { code: 'BK1128', name: 'CPO概念' },
        { code: 'BK0477', name: '酿酒概念' },
      ]),
    ),
  );
  const source = new EastmoneyBoardSource({ http });

  await expect(source.search('pcb')).resolves.toEqual([
    { code: 'BK0877', name: 'PCB', exchange: 'EM' },
  ]);
  await expect(source.search('BK1128')).resolves.toHaveLength(1);
  await expect(source.search('')).resolves.toHaveLength(3);
  expect(http.requests[0]).toContain('clist/get');
  expect(http.requests[0]).toContain('t%3A3');
});

it('pages through the whole catalog instead of stopping at the first 100', async () => {
  const http = new StubHttp((url) => {
    const page = Number(new URL(url).searchParams.get('pn'));
    const rows = page === 1
      ? Array.from({ length: 100 }, (_, index) => ({ code: `BK${1000 + index}`, name: `板块${index}` }))
      : [{ code: 'BK9999', name: '末页板块' }];
    return jsonResponse(catalogPage(rows, 101));
  });

  const boards = await new EastmoneyBoardSource({ http }).listBoards();

  expect(boards).toHaveLength(101);
  expect(boards.at(-1)).toEqual({ code: 'BK9999', name: '末页板块' });
  expect(http.requests).toHaveLength(2);
});

it('quotes boards with price and previous close', async () => {
  const clock = { now: () => new Date('2026-12-08T05:00:00Z') };
  const http = new StubHttp(() =>
    jsonResponse(
      quotePage([
        { code: 'BK0877', name: 'PCB', price: 3066.04, prevClose: 2974.62 },
        { code: 'BK1128', name: 'CPO概念', price: 6141.14, prevClose: 5976.74 },
      ]),
    ),
  );

  const quotes = await new EastmoneyBoardSource({ http, clock }).getQuotes(['bk0877', 'BK1128']);

  expect(quotes).toEqual([
    {
      code: 'BK0877',
      name: 'PCB',
      price: 3066.04,
      prevClose: 2974.62,
      ts: '2026-12-08T05:00:00.000Z',
      source: 'eastmoney',
    },
    {
      code: 'BK1128',
      name: 'CPO概念',
      price: 6141.14,
      prevClose: 5976.74,
      ts: '2026-12-08T05:00:00.000Z',
      source: 'eastmoney',
    },
  ]);
  expect(http.requests[0]).toContain('90.BK0877');
});

it('rotates hosts when one returns a connection error', async () => {
  let attempts = 0;
  const http = new StubHttp((url) => {
    attempts += 1;
    if (url.startsWith('https://first.example')) {
      throw new Error('connection refused');
    }
    return jsonResponse(
      quotePage([{ code: 'BK0877', name: 'PCB', price: 3000, prevClose: 2900 }]),
    );
  });

  const source = new EastmoneyBoardSource({
    http,
    hosts: ['https://first.example', 'https://second.example'],
  });
  const quotes = await source.getQuotes(['BK0877']);

  expect(quotes).toHaveLength(1);
  expect(attempts).toBe(2);
});

it('serves the last good quote when the API drops a board', async () => {
  let call = 0;
  const http = new StubHttp(() => {
    call += 1;
    return jsonResponse(
      call === 1
        ? quotePage([{ code: 'BK0877', name: 'PCB', price: 3000, prevClose: 2900 }])
        : quotePage([]),
    );
  });

  const source = new EastmoneyBoardSource({ http });
  const first = await source.getQuotes(['BK0877']);
  const second = await source.getQuotes(['BK0877']);

  expect(first[0]?.price).toBe(3000);
  expect(second[0]?.price).toBe(3000);
});

function mutableClock(start: string) {
  let now = new Date(start).getTime();
  return {
    now: () => new Date(now),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const oneBoard = () => jsonResponse(quotePage([{ code: 'BK0877', name: 'PCB', price: 3000, prevClose: 2900 }]));

it('does not ask again for boards it quoted within the refresh interval', async () => {
  const clock = mutableClock('2026-12-18T02:00:00Z');
  const http = new StubHttp(oneBoard);
  const source = new EastmoneyBoardSource({ http, clock, quoteRefreshMs: 15_000 });

  await source.getQuotes(['BK0877']);
  clock.advance(5_000);
  await expect(source.getQuotes(['BK0877'])).resolves.toHaveLength(1);
  expect(http.requests).toHaveLength(1);

  clock.advance(15_000);
  await source.getQuotes(['BK0877']);
  expect(http.requests).toHaveLength(2);
});

it('serves recent cached quotes when the API refuses the connection', async () => {
  const clock = mutableClock('2026-12-18T02:00:00Z');
  let down = false;
  const http = new StubHttp(() => (down ? new Error('fetch failed') : oneBoard()));
  const source = new EastmoneyBoardSource({ http, clock, quoteRefreshMs: 0, hosts: ['https://only.example'] });

  await source.getQuotes(['BK0877']);
  down = true;
  clock.advance(60_000);
  const quotes = await source.getQuotes(['BK0877']);
  expect(quotes).toHaveLength(1);
  expect(quotes[0]?.ts).toBe('2026-12-18T02:00:00.000Z');
});

it('backs off after a failure instead of hitting a refusing API on every poll', async () => {
  const clock = mutableClock('2026-12-18T02:00:00Z');
  let down = true;
  const http = new StubHttp(() => (down ? new Error('fetch failed') : oneBoard()));
  const source = new EastmoneyBoardSource({
    http,
    clock,
    quoteRefreshMs: 0,
    failureCooldownMs: 30_000,
    hosts: ['https://only.example'],
  });

  await expect(source.getQuotes(['BK0877'])).rejects.toThrow(/Eastmoney/);
  expect(http.requests).toHaveLength(1);

  clock.advance(10_000);
  await expect(source.getQuotes(['BK0877'])).rejects.toThrow(/cooling down/);
  expect(http.requests).toHaveLength(1);

  // The second failure doubles the wait.
  clock.advance(20_000);
  await expect(source.getQuotes(['BK0877'])).rejects.toThrow(/Eastmoney/);
  expect(http.requests).toHaveLength(2);
  clock.advance(30_000);
  await expect(source.getQuotes(['BK0877'])).rejects.toThrow(/cooling down/);
  expect(http.requests).toHaveLength(2);

  down = false;
  clock.advance(30_000);
  await expect(source.getQuotes(['BK0877'])).resolves.toHaveLength(1);
  expect(http.requests).toHaveLength(3);

  // A success resets the backoff.
  down = true;
  await expect(source.getQuotes(['BK0877'])).resolves.toHaveLength(1);
  clock.advance(30_000);
  await source.getQuotes(['BK0877']);
  expect(http.requests).toHaveLength(5);
});
