export interface Quote {
  code: string;
  name?: string;
  price: number;
  prevClose?: number;
  ts: string;
  source: string;
}

/** One intraday sample: the close of a minute (or 5-minute) bar, `time` as "YYYY-MM-DD HH:mm". */
export interface IntradayPoint {
  time: string;
  price: number;
}

export interface SymbolInfo {
  code: string;
  name: string;
  exchange: string;
}

export interface MarketDataSource {
  readonly id: string;
  getQuote(code: string): Promise<Quote>;
  getQuotes(codes: string[]): Promise<Quote[]>;
  search?(q: string): Promise<SymbolInfo[]>;
}

export type AlertDirection = 'up' | 'down';
export type AlertRepeat = 'once' | 'rearm' | 'every';

export interface Alert {
  id: string;
  code: string;
  level: number;
  direction: AlertDirection;
  repeat: AlertRepeat;
  rearmPct: number;
  cooldownSec: number;
  notifiers: string[];
  note?: string;
  enabled: boolean;
  createdAt: string;
}

export interface AlertNotification {
  title: string;
  body: string;
  severity: 'info' | 'alert';
  alertId: string;
  eventId: string;
  code: string;
  price: number;
  level: number;
  direction: AlertDirection;
  firedAt: string;
}

export interface Notifier {
  readonly id: string;
  readonly kind: 'push' | 'sms' | 'voice';
  send(msg: AlertNotification): Promise<
    { ok: true } | { ok: false; error: string; retryable: boolean }
  >;
  healthcheck(): Promise<void>;
}
