import { isBoardCode, type IntradayPoint, type Quote } from '@stock-alert/core';

export interface IntradaySeries {
  prevClose: number | null;
  points: IntradayPoint[];
  ts: string;
}

export interface IntradayServiceOptions {
  /** Stocks, ETFs and exchange indices: Sina 5-minute bars. */
  fetchSina: (code: string) => Promise<IntradayPoint[]>;
  /** Concept boards: Eastmoney one-minute trends. */
  fetchBoard: (code: string) => Promise<IntradayPoint[]>;
  /** Latest cached quote, used for the baseline and to extend the line to "now". */
  quoteOf: (code: string) => Quote | undefined;
  clock?: { now(): Date };
  /** The dashboard polls every 3 seconds; 60 seconds per code is plenty for a sparkline. */
  ttlMs?: number;
  isMarketOpen?: () => Promise<boolean>;
  warn?: (message: string, fields?: Record<string, unknown>) => void;
}

const DEFAULT_TTL_MS = 60_000;
const SESSION_START_MINUTES = 9 * 60 + 30;

interface CacheEntry {
  series: IntradaySeries;
  at: number;
}

function shanghai(now: Date): { date: string; minutes: number; hhmm: string } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '00';
  const hour = Number(value('hour'));
  const minute = Number(value('minute'));
  return {
    date: `${value('year')}-${value('month')}-${value('day')}`,
    minutes: hour * 60 + minute,
    hhmm: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

/**
 * Intraday sparkline series per code: the day's bars from the quote source, with the latest polled
 * price appended so the line reaches "now" instead of stopping at the last closed bar.
 */
export class IntradayService {
  private readonly options: IntradayServiceOptions;

  private readonly clock: { now(): Date };

  private readonly ttlMs: number;

  private readonly cache = new Map<string, CacheEntry>();

  private readonly inFlight = new Map<string, Promise<IntradaySeries>>();

  public constructor(options: IntradayServiceOptions) {
    this.options = options;
    this.clock = options.clock ?? { now: () => new Date() };
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  }

  public async get(codes: string[]): Promise<Record<string, IntradaySeries>> {
    const unique = [...new Set(codes.map((code) => code.trim()).filter((code) => code !== ''))];
    const entries = await Promise.all(
      unique.map(async (code) => [code, await this.seriesFor(code)] as const),
    );
    return Object.fromEntries(entries);
  }

  public async seriesFor(code: string): Promise<IntradaySeries> {
    const cached = this.cache.get(code);
    const now = this.clock.now();
    if (cached !== undefined && now.getTime() - cached.at < this.ttlMs) {
      return this.withLiveSample(code, cached.series);
    }
    let pending = this.inFlight.get(code);
    if (pending === undefined) {
      pending = this.load(code).finally(() => {
        this.inFlight.delete(code);
      });
      this.inFlight.set(code, pending);
    }
    return this.withLiveSample(code, await pending);
  }

  private async load(code: string): Promise<IntradaySeries> {
    const now = this.clock.now();
    const today = shanghai(now).date;
    try {
      const raw = isBoardCode(code)
        ? await this.options.fetchBoard(code)
        : await this.options.fetchSina(code);
      const points = raw.filter((point) => point.time.startsWith(today));
      const series: IntradaySeries = {
        prevClose: this.options.quoteOf(code)?.prevClose ?? null,
        points,
        ts: now.toISOString(),
      };
      this.cache.set(code, { series, at: now.getTime() });
      return series;
    } catch (error) {
      this.options.warn?.('intraday series unavailable', {
        code,
        error: error instanceof Error ? error.message : String(error),
      });
      const stale = this.cache.get(code);
      if (stale !== undefined) {
        return stale.series;
      }
      return {
        prevClose: this.options.quoteOf(code)?.prevClose ?? null,
        points: [],
        ts: now.toISOString(),
      };
    }
  }

  /**
   * Replaces the current minute's sample with the freshest quote, so a 5-minute bar chart still
   * ends at the price you are looking at. Outside trading hours the stored series is returned as is.
   */
  private async withLiveSample(code: string, series: IntradaySeries): Promise<IntradaySeries> {
    const open = (await this.options.isMarketOpen?.()) ?? true;
    const quote = this.options.quoteOf(code);
    if (!open || quote === undefined || !(quote.price > 0)) {
      return series;
    }
    const now = shanghai(this.clock.now());
    if (now.minutes < SESSION_START_MINUTES) {
      return series;
    }
    const live = `${now.date} ${now.hhmm}`;
    const points = series.points.filter((point) => point.time !== live);
    points.push({ time: live, price: quote.price });
    points.sort((a, b) => a.time.localeCompare(b.time));
    return { ...series, prevClose: series.prevClose ?? quote.prevClose ?? null, points };
  }
}
