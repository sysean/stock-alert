import {
  evaluateAlert,
  type Alert,
  type AlertState,
  type AlertNotification,
  type Notifier,
  type Quote,
} from '@stock-alert/core';
import type { AlertEvent, Delivery, StoredAlertState } from '@stock-alert/core/storage';
import {
  dispatchNotification,
  type DispatchResult,
  type SleepFn,
} from '@stock-alert/notifiers';

export interface MarketDataBatch {
  getQuotes(codes: string[]): Promise<Quote[]>;
}

export interface RunOnceDependencies {
  marketData: MarketDataBatch;
  watchlist?: { list(): { code: string }[] };
  alerts: {
    list(): Alert[];
    get(alertId: string): Alert | undefined;
    getState(alertId: string): StoredAlertState | undefined;
    saveState(alertId: string, state: AlertState): void;
  };
  quotes: {
    get(code: string): Quote | undefined;
    upsert(quote: Quote, fetchedAt: string): void;
  };
  events: {
    create(input: Omit<AlertEvent, 'id'>): AlertEvent;
  };
  deliveries: {
    upsert(delivery: Delivery): void;
  };
  notifiers: Notifier[];
  sleep?: SleepFn;
  clock?: { now(): Date };
}

export interface RunOnceResult {
  quotes: Quote[];
  firedEventIds: string[];
  dispatchResults: DispatchResult[];
  /** Alert codes the sources returned no quote for; those alerts were not evaluated this round. */
  unquotedCodes: string[];
}

/** The stock's name (falling back to its code) is the headline of every alert message. */
export function alertTitle(code: string, name: string | undefined): string {
  return name ?? code;
}

/** One plain sentence: which way the price went, to which level, and a nudge. */
export function alertBody(direction: 'up' | 'down', level: number, note?: string): string {
  const base = `${direction === 'up' ? '上涨' : '下跌'}到 ${level} 价位，请注意`;
  const trimmed = note?.trim();
  return trimmed === undefined || trimmed === '' ? base : `${base}。备注：${trimmed}`;
}

function notificationFor(
  alert: Alert,
  event: AlertEvent,
  quote: Quote,
  now: Date,
): AlertNotification {
  return {
    title: alertTitle(alert.code, quote.name),
    body: alertBody(alert.direction, alert.level, alert.note),
    severity: 'alert',
    alertId: alert.id,
    eventId: event.id,
    code: alert.code,
    price: quote.price,
    level: alert.level,
    direction: alert.direction,
    firedAt: now.toISOString(),
  };
}

function selectNotifiers(alert: Alert, available: Notifier[]): Notifier[] {
  if (alert.notifiers.length === 0) {
    return available;
  }

  return alert.notifiers.map((id) => {
    const notifier = available.find((candidate) => candidate.id === id);
    if (notifier === undefined) {
      throw new Error(`Notifier ${id} is not available`);
    }
    return notifier;
  });
}

export async function runOnce(
  deps: RunOnceDependencies,
  now: Date,
): Promise<RunOnceResult> {
  const enabledAlerts = deps.alerts.list().filter((alert) => alert.enabled);
  const alertCodes = [...new Set(enabledAlerts.map((alert) => alert.code))];
  const codes = [
    ...new Set([
      ...alertCodes,
      ...(deps.watchlist?.list() ?? []).map((entry) => entry.code),
    ]),
  ];
  const fetchedQuotes = await deps.marketData.getQuotes(codes);
  const previousQuotes = new Map<string, Quote | undefined>();

  for (const code of alertCodes) {
    previousQuotes.set(code, deps.quotes.get(code));
  }
  const fetchedAt = now.toISOString();
  for (const quote of fetchedQuotes) {
    deps.quotes.upsert(quote, fetchedAt);
  }

  const currentQuotes = new Map(fetchedQuotes.map((quote) => [quote.code, quote]));
  const firedEventIds: string[] = [];
  const unquoted = new Set<string>();
  const dispatchResults: DispatchResult[] = [];

  for (const snapshot of enabledAlerts) {
    // Alerts can be edited or deleted while quotes are in flight or earlier alerts are being notified.
    // This check and the writes below are synchronous, so nothing can slip in between them.
    const alert = deps.alerts.get(snapshot.id);
    if (alert === undefined || !alert.enabled) {
      continue;
    }
    const current = currentQuotes.get(alert.code);
    if (current === undefined) {
      // One source being down must not stop alerts on the others.
      unquoted.add(alert.code);
      continue;
    }
    const state = deps.alerts.getState(alert.id) ?? { name: 'armed' };
    const evaluation = evaluateAlert(
      alert,
      state,
      previousQuotes.get(alert.code),
      current,
      now,
    );
    deps.alerts.saveState(alert.id, evaluation.next);

    if (!evaluation.fire) {
      continue;
    }

    const event = deps.events.create({
      alertId: alert.id,
      code: alert.code,
      kind: 'fired',
      price: current.price,
      level: alert.level,
      direction: alert.direction,
      ts: now.toISOString(),
    });
    firedEventIds.push(event.id);
    const results = await dispatchNotification(
      notificationFor(alert, event, current, now),
      selectNotifiers(alert, deps.notifiers),
      {
        repository: deps.deliveries,
        sleep: deps.sleep,
        clock: deps.clock ?? { now: () => now },
      },
    );
    dispatchResults.push(...results);
  }

  return {
    quotes: fetchedQuotes,
    firedEventIds,
    dispatchResults,
    unquotedCodes: [...unquoted],
  };
}
