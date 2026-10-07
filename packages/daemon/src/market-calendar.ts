import type { KvRepository } from '@stock-alert/core/storage';
import type { TradeCalendarEntry } from '@stock-alert/sources';

export interface MarketCalendarClock {
  now(): Date;
}

export type TradeCalendarProvider = (
  date: string,
) => Promise<TradeCalendarEntry[]>;

export interface MarketCalendarOptions {
  repository: Pick<KvRepository, 'get' | 'set'>;
  provider: TradeCalendarProvider;
  clock?: MarketCalendarClock;
  warn?: (message: string) => void;
}

interface CachedCalendar {
  fallback?: boolean;
  isOpen: boolean;
}

const defaultClock: MarketCalendarClock = {
  now: () => new Date(),
};

function shanghaiParts(date: Date): { date: string; weekday: number; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const values = new Map(
    parts
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  );
  const weekdays: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  return {
    date: `${values.get('year')}-${values.get('month')}-${values.get('day')}`,
    weekday: weekdays[values.get('weekday') ?? 'Sun'],
    minutes:
      Number(values.get('hour') ?? 0) * 60 + Number(values.get('minute') ?? 0),
  };
}

function isWeekday(weekday: number): boolean {
  return weekday >= 1 && weekday <= 5;
}

export class MarketCalendar {
  private readonly repository: Pick<KvRepository, 'get' | 'set'>;

  private readonly provider: TradeCalendarProvider;

  private readonly clock: MarketCalendarClock;

  private readonly warn: (message: string) => void;

  public constructor(options: MarketCalendarOptions) {
    this.repository = options.repository;
    this.provider = options.provider;
    this.clock = options.clock ?? defaultClock;
    this.warn = options.warn ?? (() => undefined);
  }

  public async isTradingDay(date: Date = this.clock.now()): Promise<boolean> {
    const parts = shanghaiParts(date);
    if (!isWeekday(parts.weekday)) {
      return false;
    }

    const key = `trade_cal:${parts.date}`;
    const cached = this.repository.get(key);
    if (cached !== undefined) {
      const parsed = JSON.parse(cached) as CachedCalendar;
      return parsed.isOpen;
    }

    let result: CachedCalendar;
    try {
      const entries = await this.provider(parts.date);
      const usable = entries.find(
        (entry) => entry.calDate === parts.date && typeof entry.isOpen === 'boolean',
      );
      if (usable === undefined) {
        throw new Error('no usable entry');
      }
      result = { isOpen: usable.isOpen };
    } catch {
      result = { fallback: true, isOpen: true };
      this.warn(`trade calendar unavailable for ${parts.date}; using weekday fallback`);
    }

    this.repository.set(key, JSON.stringify(result));
    return result.isOpen;
  }

  public async isMarketOpen(date: Date = this.clock.now()): Promise<boolean> {
    if (!(await this.isTradingDay(date))) {
      return false;
    }

    const { minutes } = shanghaiParts(date);
    const morning = minutes >= 9 * 60 + 15 && minutes <= 11 * 60 + 30;
    const afternoon = minutes >= 13 * 60 && minutes <= 15 * 60;
    return morning || afternoon;
  }
}
