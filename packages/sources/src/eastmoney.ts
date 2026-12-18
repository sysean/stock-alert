import type {
  IntradayPoint,
  MarketDataSource,
  Quote,
  SymbolInfo,
} from '@stock-alert/core';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  defaultHttpClient,
  REQUEST_TIMEOUT_MS,
  type HttpClient,
  type HttpResponse,
} from './http.js';
import type { Clock } from './tushare.js';

export interface EastmoneyBoardSourceOptions {
  http?: HttpClient;
  clock?: Clock;
  /** Hosts are tried in order: the push2 cluster answers on rotating numbered hosts. */
  hosts?: string[];
  catalogTtlMs?: number;
  /** Last good quotes keep polling alive while the board API hiccups. */
  quoteCacheTtlMs?: number;
  /** Boards quoted more recently than this are served from cache: polling them every few seconds gets the IP blocked. */
  quoteRefreshMs?: number;
  /** First wait after a failed quote request; it doubles on each further failure, up to 5 minutes. */
  failureCooldownMs?: number;
  /** The catalog is small and the API rate-limits hard, so it is persisted next to the database. */
  cachePath?: string;
}

interface BoardRow {
  code: string;
  name: string;
}

interface CatalogCache {
  boards: BoardRow[];
  at: number;
}

interface QuoteCacheEntry {
  quote: Quote;
  at: number;
}

const DEFAULT_HOSTS = [
  'https://push2.eastmoney.com',
  'https://7.push2.eastmoney.com',
  'https://12.push2.eastmoney.com',
];
const CONCEPT_BOARD_FILTER = 'm:90+t:3';
const BOARD_SECID_PREFIX = '90.';
const CATALOG_TTL_MS = 60 * 60 * 1000;
const QUOTE_CACHE_TTL_MS = 5 * 60 * 1000;
const QUOTE_REFRESH_MS = 15_000;
const FAILURE_COOLDOWN_MS = 30_000;
const MAX_FAILURE_COOLDOWN_MS = 5 * 60 * 1000;
const PAGE_SIZE = 100;
/** A cold catalog fetch must never stall a dashboard request: the API can be very slow. */
const CATALOG_DEADLINE_MS = 12_000;

interface ListPayload {
  data?: { total?: number; diff?: Array<Record<string, unknown>> } | null;
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '' && value !== '-') {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/**
 * Concept and industry boards (东方财富 BK codes) as quotable, alertable symbols.
 * They are not exchange indices, so they need their own source rather than the Sina path.
 */
export class EastmoneyBoardSource implements MarketDataSource {
  public readonly id = 'eastmoney';

  private readonly http: HttpClient;

  private readonly clock: Clock;

  private readonly hosts: string[];

  private readonly catalogTtlMs: number;

  private readonly quoteCacheTtlMs: number;

  private readonly quoteRefreshMs: number;

  private readonly failureCooldownMs: number;

  private quoteFailures = 0;

  private quoteRetryAt = 0;

  private readonly cachePath?: string;

  private catalog?: CatalogCache;

  private catalogInFlight?: Promise<BoardRow[]>;

  private readonly quoteCache = new Map<string, QuoteCacheEntry>();

  public constructor(options: EastmoneyBoardSourceOptions = {}) {
    this.http = options.http ?? defaultHttpClient;
    this.clock = options.clock ?? { now: () => new Date() };
    this.hosts = options.hosts ?? DEFAULT_HOSTS;
    this.catalogTtlMs = options.catalogTtlMs ?? CATALOG_TTL_MS;
    this.quoteCacheTtlMs = options.quoteCacheTtlMs ?? QUOTE_CACHE_TTL_MS;
    this.quoteRefreshMs = options.quoteRefreshMs ?? QUOTE_REFRESH_MS;
    this.failureCooldownMs = options.failureCooldownMs ?? FAILURE_COOLDOWN_MS;
    this.cachePath = options.cachePath;
    this.loadPersistedCatalog();
  }

  /**
   * Every concept board, cached for a day; the catalog changes rarely and the API rate-limits
   * aggressively, so a stale list beats an empty picker.
   */
  public async listBoards(): Promise<BoardRow[]> {
    const now = this.clock.now().getTime();
    if (this.catalog !== undefined && now - this.catalog.at < this.catalogTtlMs) {
      return this.catalog.boards.map((board) => ({ ...board }));
    }
    this.catalogInFlight ??= this.fetchCatalog().finally(() => {
      this.catalogInFlight = undefined;
    });
    return this.withDeadline(this.catalogInFlight);
  }

  /** Starts the catalog fetch without waiting, so the first dashboard call usually hits a warm cache. */
  public warm(): void {
    const now = this.clock.now().getTime();
    if (this.catalog !== undefined && now - this.catalog.at < this.catalogTtlMs) {
      return;
    }
    this.listBoards().catch(() => undefined);
  }

  private async withDeadline(pending: Promise<BoardRow[]>): Promise<BoardRow[]> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        pending,
        new Promise<BoardRow[]>((resolve) => {
          timer = setTimeout(
            () => resolve(this.catalog?.boards.map((board) => ({ ...board })) ?? []),
            CATALOG_DEADLINE_MS,
          );
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  private loadPersistedCatalog(): void {
    if (this.cachePath === undefined) {
      return;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.cachePath, 'utf8')) as {
        at?: number;
        boards?: BoardRow[];
      };
      if (Array.isArray(parsed.boards) && parsed.boards.length > 0) {
        this.catalog = { boards: parsed.boards, at: parsed.at ?? 0 };
      }
    } catch {
      // no usable cache yet
    }
  }

  private persistCatalog(boards: BoardRow[], at: number): void {
    if (this.cachePath === undefined) {
      return;
    }
    try {
      mkdirSync(dirname(this.cachePath), { recursive: true });
      writeFileSync(this.cachePath, JSON.stringify({ at, boards }), { mode: 0o600 });
    } catch {
      // a read-only data dir must not break serving
    }
  }

  public async search(query: string): Promise<SymbolInfo[]> {
    let boards: BoardRow[];
    try {
      boards = await this.listBoards();
    } catch {
      // The picker degrades to "no matches" instead of failing the whole dashboard request.
      return [];
    }
    const needle = query.trim().toLowerCase();
    const matched = needle === ''
      ? boards
      : boards.filter(
          (board) =>
            board.code.toLowerCase().includes(needle) || board.name.toLowerCase().includes(needle),
        );
    return matched.map((board) => ({ code: board.code, name: board.name, exchange: 'EM' }));
  }

  /** One-minute intraday series for a board (concept boards have no Sina feed of their own). */
  public async getIntraday(code: string): Promise<IntradayPoint[]> {
    const normalized = code.trim().toUpperCase();
    const body = (await this.getJson(
      `/api/qt/stock/trends2/get?secid=${BOARD_SECID_PREFIX}${normalized}` +
        '&fields1=f1,f2,f3,f4&fields2=f51,f53&iscr=0&ndays=1',
      'https://push2his.eastmoney.com',
    )) as { data?: { trends?: string[] } | null };
    const rows = body.data?.trends ?? [];
    return rows.flatMap((row) => {
      const [time, price] = row.split(',');
      const value = Number.parseFloat(String(price));
      if (typeof time !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(time)) {
        return [];
      }
      if (!Number.isFinite(value) || value <= 0) {
        return [];
      }
      return [{ time, price: value }];
    });
  }

  public async getQuote(code: string): Promise<Quote> {
    const quotes = await this.getQuotes([code]);
    const quote = quotes[0];
    if (quote === undefined) {
      throw new Error(`No Eastmoney quote returned for ${code}`);
    }
    return quote;
  }

  public async getQuotes(codes: string[]): Promise<Quote[]> {
    const wanted = codes.map((code) => code.trim().toUpperCase());
    if (wanted.length === 0) {
      return [];
    }
    const startedAt = this.clock.now().getTime();
    const recent = wanted.every((code) => {
      const cached = this.quoteCache.get(code);
      return cached !== undefined && startedAt - cached.at < this.quoteRefreshMs;
    });
    if (recent) {
      return this.cachedQuotes(wanted, startedAt);
    }
    if (startedAt < this.quoteRetryAt) {
      const waitSec = Math.ceil((this.quoteRetryAt - startedAt) / 1000);
      return this.cachedOrThrow(
        wanted,
        startedAt,
        new Error(`Eastmoney cooling down after failure, next try in ${waitSec}s`),
      );
    }

    const secids = wanted.map((code) => `${BOARD_SECID_PREFIX}${code}`).join(',');
    let body: unknown;
    try {
      body = await this.getJson(
        `/api/qt/ulist.np/get?fltt=2&secids=${encodeURIComponent(secids)}&fields=f2,f3,f12,f14,f18,f124`,
      );
    } catch (error) {
      // Back off so a refusing API is not hammered on every poll, which only prolongs a block.
      this.quoteFailures += 1;
      const cooldown = Math.min(
        this.failureCooldownMs * 2 ** (this.quoteFailures - 1),
        MAX_FAILURE_COOLDOWN_MS,
      );
      this.quoteRetryAt = this.clock.now().getTime() + cooldown;
      return this.cachedOrThrow(wanted, startedAt, error);
    }
    this.quoteFailures = 0;
    this.quoteRetryAt = 0;
    const rows = (body as ListPayload).data?.diff ?? [];
    const fetchedAt = this.clock.now().toISOString();
    const byCode = new Map<string, Quote>();
    for (const row of rows) {
      const code = String(row.f12 ?? '').toUpperCase();
      const price = toNumber(row.f2);
      const prevClose = toNumber(row.f18);
      if (code === '' || price === undefined || price <= 0) {
        continue;
      }
      const name = typeof row.f14 === 'string' ? row.f14 : undefined;
      byCode.set(code, {
        code,
        ...(name === undefined || name === '' ? {} : { name }),
        price,
        ...(prevClose === undefined || prevClose <= 0 ? {} : { prevClose }),
        ts: fetchedAt,
        source: this.id,
      });
    }

    const now = this.clock.now().getTime();
    return wanted.flatMap((code) => {
      const fresh = byCode.get(code);
      if (fresh !== undefined) {
        this.quoteCache.set(code, { quote: fresh, at: now });
        return [{ ...fresh }];
      }
      // The API answered but skipped this board: fall back to the last good quote, if any.
      const cached = this.quoteCache.get(code);
      if (cached !== undefined && now - cached.at < this.quoteCacheTtlMs) {
        return [{ ...cached.quote }];
      }
      return [];
    });
  }

  /** Last good quotes still within the cache TTL, keeping their original timestamps. */
  private cachedQuotes(wanted: string[], now: number): Quote[] {
    return wanted.flatMap((code) => {
      const cached = this.quoteCache.get(code);
      return cached !== undefined && now - cached.at < this.quoteCacheTtlMs ? [{ ...cached.quote }] : [];
    });
  }

  private cachedOrThrow(wanted: string[], now: number, error: unknown): Quote[] {
    const cached = this.cachedQuotes(wanted, now);
    if (cached.length > 0) {
      return cached;
    }
    throw error instanceof Error ? error : new Error(String(error));
  }

  private async fetchCatalog(): Promise<BoardRow[]> {
    try {
      return await this.fetchCatalogPages();
    } catch (error) {
      // Never throw at the picker: a stale catalog (days old) still lists every board.
      if (this.catalog !== undefined) {
        return this.catalog.boards.map((board) => ({ ...board }));
      }
      throw error;
    }
  }

  private async fetchCatalogPages(): Promise<BoardRow[]> {
    const boards: BoardRow[] = [];
    let total = Number.POSITIVE_INFINITY;
    for (let page = 1; boards.length < total; page += 1) {
      const query =
        `/api/qt/clist/get?pn=${page}&pz=${PAGE_SIZE}&po=1&np=1&fltt=2` +
        `&fs=${encodeURIComponent(CONCEPT_BOARD_FILTER)}&fields=f12,f14`;
      const body = (await this.getJson(query)) as ListPayload;
      const rows = body.data?.diff ?? [];
      if (rows.length === 0) {
        break;
      }
      total = typeof body.data?.total === 'number' ? body.data.total : rows.length;
      for (const row of rows) {
        const code = String(row.f12 ?? '').toUpperCase();
        const name = typeof row.f14 === 'string' ? row.f14 : '';
        if (code !== '' && name !== '') {
          boards.push({ code, name });
        }
      }
    }
    const at = this.clock.now().getTime();
    this.catalog = { boards, at };
    this.persistCatalog(boards, at);
    return boards.map((board) => ({ ...board }));
  }

  /** Rotates through the push2 hosts; the cluster answers on numbered hosts and 000s on others. */
  private async getJson(path: string, onlyHost?: string): Promise<unknown> {
    let lastError: unknown;
    for (const host of onlyHost === undefined ? this.hosts : [onlyHost]) {
      try {
        const response = await this.request(`${host}${path}`);
        const text = new TextDecoder().decode(await response.arrayBuffer());
        return JSON.parse(text) as unknown;
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error(
      `Eastmoney request failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    );
  }

  private async request(url: string): Promise<HttpResponse> {
    const response = await this.http.get(url, { Referer: 'https://quote.eastmoney.com/' });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`HTTP ${response.status}`);
    }
    return response;
  }
}

export const EASTMONEY_TIMEOUT_MS = REQUEST_TIMEOUT_MS;
