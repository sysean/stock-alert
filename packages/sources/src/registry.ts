import type {
  MarketDataSource,
  Quote,
  SymbolInfo,
} from '@stock-alert/core';
import {
  SinaSource,
  type SinaSourceOptions,
} from './sina.js';
import {
  TushareSource,
  type Clock,
  type TradeCalendarEntry,
} from './tushare.js';
import {
  RtMinSource,
  type RtMinSourceOptions,
} from './rt-min.js';
import type { HttpClient } from './http.js';

export interface SourceRegistryOptions {
  http?: HttpClient;
  clock?: Clock;
  token?: string;
  baseUrl?: string;
  realtimeBaseUrl?: string;
  sinaBaseUrl?: string;
  /** Codes per Sina request; the whole-market breadth sweep needs a much larger batch than a poll. */
  sinaBatchSize?: number;
  secondaryRealtime?: string;
}

export interface SourceRegistry {
  realtime: MarketDataSource;
  reference: TushareSource;
  secondaryRealtime?: MarketDataSource;
}

export interface MarketDataRouter extends MarketDataSource {
  search(query: string): Promise<SymbolInfo[]>;
  getTradeCalendar(date?: string): Promise<TradeCalendarEntry[]>;
}

function createSinaOptions(options: SourceRegistryOptions): SinaSourceOptions {
  return {
    http: options.http,
    baseUrl: options.sinaBaseUrl ?? options.realtimeBaseUrl,
    ...(options.sinaBatchSize === undefined ? {} : { batchSize: options.sinaBatchSize }),
  };
}

function createRtMinOptions(options: SourceRegistryOptions): RtMinSourceOptions {
  return {
    http: options.http,
    token: options.token,
    baseUrl: options.baseUrl,
    clock: options.clock,
  };
}

export function createSourceRegistry(
  options: SourceRegistryOptions = {},
): SourceRegistry {
  if (options.secondaryRealtime !== undefined && options.secondaryRealtime !== 'rt_min') {
    if (options.secondaryRealtime === 'rt_k') {
      throw new Error('rt_k is not supported');
    }
    throw new Error(
      `Unsupported secondary realtime source: ${options.secondaryRealtime}`,
    );
  }

  const reference = new TushareSource({
    http: options.http,
    token: options.token,
    baseUrl: options.baseUrl,
    clock: options.clock,
  });
  const secondaryRealtime = options.secondaryRealtime === 'rt_min'
    ? new RtMinSource(createRtMinOptions(options))
    : undefined;

  return {
    realtime: new SinaSource(createSinaOptions(options)),
    reference,
    ...(secondaryRealtime === undefined ? {} : { secondaryRealtime }),
  };
}

export function createMarketDataRouter(
  registry: SourceRegistry,
): MarketDataRouter {
  const secondary = registry.secondaryRealtime;

  async function withRealtimeFallback<T>(
    operation: (source: MarketDataSource) => Promise<T>,
  ): Promise<T> {
    try {
      return await operation(registry.realtime);
    } catch (error) {
      if (secondary === undefined) {
        throw error;
      }
      return operation(secondary);
    }
  }

  return {
    id: 'router',
    getQuote: (code: string): Promise<Quote> =>
      withRealtimeFallback((source) => source.getQuote(code)),
    getQuotes: (codes: string[]): Promise<Quote[]> =>
      withRealtimeFallback((source) => source.getQuotes(codes)),
    search: (query: string): Promise<SymbolInfo[]> => registry.reference.search(query),
    getTradeCalendar: (date?: string): Promise<TradeCalendarEntry[]> =>
      registry.reference.getTradeCalendar(date),
  };
}
