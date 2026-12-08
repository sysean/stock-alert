import {
  INDEX_SYMBOLS,
  classifySymbol,
  summarizeBreadth,
  type MarketBreadth,
  type Quote,
  type SymbolInfo,
} from '@stock-alert/core';

export interface OverviewIndex {
  code: string;
  name: string;
  /** Compact label for the header strip. */
  short: string;
  price: number | null;
  prevClose: number | null;
  changePct: number | null;
  ts: string | null;
}

export interface OverviewPayload {
  indices: OverviewIndex[];
  breadth: MarketBreadth | null;
  /** When this payload was assembled, so the dashboard can flag a stale picture. */
  ts: string;
}

export interface OverviewQuoteSource {
  getQuotes(codes: string[]): Promise<Quote[]>;
}

export interface OverviewSymbolList {
  search(query: string): Promise<SymbolInfo[]>;
}

export interface OverviewServiceOptions {
  marketData: OverviewQuoteSource;
  /** Authoritative stock list; without it there is no whole-market breadth. */
  symbols?: OverviewSymbolList | undefined;
  clock?: { now(): Date };
  /** The dashboard polls every 3 seconds, so indices are cached just as briefly. */
  indicesTtlMs?: number;
  /** A whole-market sweep is ~14 requests; once a minute is plenty for the header. */
  breadthTtlMs?: number;
  isMarketOpen?: () => Promise<boolean>;
  warn?: (message: string, fields?: Record<string, unknown>) => void;
}

interface Cache<T> {
  value: T;
  at: number;
}

const DEFAULT_INDICES_TTL_MS = 3000;
const DEFAULT_BREADTH_TTL_MS = 30_000;

function indexEntries(quotes: Quote[]): OverviewIndex[] {
  const byCode = new Map(quotes.map((quote) => [quote.code, quote]));
  return INDEX_SYMBOLS.map((symbol) => {
    const quote = byCode.get(symbol.code);
    if (quote === undefined) {
      return {
        code: symbol.code,
        name: symbol.name,
        short: symbol.short,
        price: null,
        prevClose: null,
        changePct: null,
        ts: null,
      };
    }
    const prevClose = quote.prevClose === undefined || quote.prevClose <= 0 ? null : quote.prevClose;
    return {
      code: symbol.code,
      name: symbol.name,
      short: symbol.short,
      price: quote.price,
      prevClose,
      changePct: prevClose === null ? null : ((quote.price - prevClose) / prevClose) * 100,
      ts: quote.ts,
    };
  });
}

/**
 * Supplies the dashboard header: index quotes plus whole-market up/down and limit counts.
 * Everything is cached and failure-tolerant — a broken source blanks the strip instead of
 * breaking the control plane.
 */
export class OverviewService {
  private readonly options: OverviewServiceOptions;

  private readonly clock: { now(): Date };

  private readonly indicesTtlMs: number;

  private readonly breadthTtlMs: number;

  private indicesCache?: Cache<OverviewIndex[]>;

  private breadthCache?: Cache<MarketBreadth | null>;

  private indicesInFlight?: Promise<OverviewIndex[]>;

  private breadthInFlight?: Promise<MarketBreadth | null>;

  public constructor(options: OverviewServiceOptions) {
    this.options = options;
    this.clock = options.clock ?? { now: () => new Date() };
    this.indicesTtlMs = options.indicesTtlMs ?? DEFAULT_INDICES_TTL_MS;
    this.breadthTtlMs = options.breadthTtlMs ?? DEFAULT_BREADTH_TTL_MS;
  }

  public async get(): Promise<OverviewPayload> {
    const [indices, breadth] = await Promise.all([this.indices(), this.breadth()]);
    return { indices, breadth, ts: this.clock.now().toISOString() };
  }

  public indices(): Promise<OverviewIndex[]> {
    const cached = this.indicesCache;
    const now = this.clock.now().getTime();
    if (cached !== undefined && now - cached.at < this.indicesTtlMs) {
      return Promise.resolve(cached.value);
    }
    this.indicesInFlight ??= this.fetchIndices().finally(() => {
      this.indicesInFlight = undefined;
    });
    return this.indicesInFlight;
  }

  private async fetchIndices(): Promise<OverviewIndex[]> {
    const now = this.clock.now().getTime();
    try {
      const quotes = await this.options.marketData.getQuotes(
        INDEX_SYMBOLS.map((symbol) => symbol.code),
      );
      const value = indexEntries(quotes);
      this.indicesCache = { value, at: now };
      return value;
    } catch (error) {
      this.options.warn?.('index quotes unavailable', {
        error: error instanceof Error ? error.message : String(error),
      });
      return this.indicesCache?.value ?? indexEntries([]);
    }
  }

  public breadth(): Promise<MarketBreadth | null> {
    const cached = this.breadthCache;
    const now = this.clock.now().getTime();
    if (cached !== undefined && now - cached.at < this.breadthTtlMs) {
      return Promise.resolve(cached.value);
    }
    this.breadthInFlight ??= this.fetchBreadth().finally(() => {
      this.breadthInFlight = undefined;
    });
    return this.breadthInFlight;
  }

  private async fetchBreadth(): Promise<MarketBreadth | null> {
    const { symbols } = this.options;
    if (symbols === undefined) {
      return this.breadthCache?.value ?? null;
    }
    const open = (await this.options.isMarketOpen?.()) ?? true;
    if (!open) {
      // Outside trading hours the counts would be yesterday's; keep the last sweep, don't re-sweep.
      this.breadthCache = { value: this.breadthCache?.value ?? null, at: this.clock.now().getTime() };
      return this.breadthCache.value;
    }

    const now = this.clock.now();
    try {
      const listed = await symbols.search('');
      const codes = listed
        .map((symbol) => symbol.code)
        .filter((code) => classifySymbol(code) === 'stock');
      if (codes.length === 0) {
        return this.breadthCache?.value ?? null;
      }
      const names = new Map(listed.map((symbol) => [symbol.code, symbol.name]));
      const quotes = await this.options.marketData.getQuotes(codes);
      const value = summarizeBreadth(quotes, {
        ts: now.toISOString(),
        nameOf: (code) => names.get(code),
      });
      this.breadthCache = { value, at: now.getTime() };
      return value;
    } catch (error) {
      this.options.warn?.('market breadth unavailable', {
        error: error instanceof Error ? error.message : String(error),
      });
      return this.breadthCache?.value ?? null;
    }
  }
}
