import { expect, it } from 'vitest';
import { AlertRepository, DeliveriesRepository, EventRepository, openStorage, QuoteCacheRepository } from '@stock-alert/core/storage';
import type { Alert, AlertNotification, Notifier } from '@stock-alert/core';
import { FakeSource } from '@stock-alert/sources';
import { runOnce } from '../src/run-once.js';

const alert: Alert = {
  id: 'alert-1',
  code: '600519.SH',
  level: 100,
  direction: 'up',
  repeat: 'rearm',
  rearmPct: 0.3,
  cooldownSec: 900,
  notifiers: [],
  enabled: true,
  createdAt: '2026-10-07T00:00:00.000Z',
};

const disabledAlert: Alert = {
  ...alert,
  id: 'alert-disabled',
  enabled: false,
};

const notifier: Notifier = {
  id: 'console',
  kind: 'push',
  send: async () => ({ ok: true }),
  healthcheck: async () => undefined,
};

function quote(price: number, ts: string) {
  return {
    code: '600519.SH',
    price,
    ts,
    source: 'fake',
  };
}

function createDeps() {
  const storage = openStorage(':memory:');
  const alerts = new AlertRepository(storage);
  alerts.create(alert);
  alerts.create(disabledAlert);
  const source = new FakeSource();
  return {
    deps: {
      marketData: source,
      alerts,
      quotes: new QuoteCacheRepository(storage),
      events: new EventRepository(storage),
      deliveries: new DeliveriesRepository(storage),
      notifiers: [notifier],
      sleep: async () => undefined,
    },
    source,
    storage,
    alerts,
    events: new EventRepository(storage),
    deliveries: new DeliveriesRepository(storage),
    quotes: new QuoteCacheRepository(storage),
  };
}

it('runs polling rounds, persists quote/state, dispatches crossings, rearms, and skips disabled alerts', async () => {
  const { deps, source, storage, alerts, events, deliveries, quotes } = createDeps();
  try {
    const times = [
      '2026-10-07T01:00:00.000Z',
      '2026-10-07T01:00:01.000Z',
      '2026-10-07T01:00:02.000Z',
      '2026-10-07T01:00:03.000Z',
      '2026-10-07T01:00:04.000Z',
    ];
    const prices = [99, 101, 101.5, 98, 101];
    const summaries = [];

    for (let index = 0; index < prices.length; index += 1) {
      source.setQuote(quote(prices[index], times[index]));
      summaries.push(await runOnce(deps, new Date(times[index])));
    }

    expect(quotes.get('600519.SH')).toMatchObject({ price: 101, ts: times[4] });
    expect(summaries[0].firedEventIds).toEqual([]);
    expect(summaries[1].firedEventIds).toHaveLength(1);
    expect(summaries[2].firedEventIds).toEqual([]);
    expect(summaries[3].firedEventIds).toEqual([]);
    expect(summaries[4].firedEventIds).toHaveLength(1);

    expect(alerts.getState(alert.id)).toMatchObject({
      name: 'disarmed',
      lastPrice: 101,
    });
    expect(events.listRecent(10)).toHaveLength(2);
    expect(deliveries.listByEvent(summaries[1].firedEventIds[0])).toEqual([
      {
        eventId: summaries[1].firedEventIds[0],
        channel: 'console',
        status: 'sent',
        attempts: 1,
        sentAt: times[1],
      },
    ]);
    expect(events.listRecent(10).every((event) => event.kind === 'fired')).toBe(true);
    expect(alerts.getState(disabledAlert.id)).toBeUndefined();
  } finally {
    storage.close();
  }
});

it('batches distinct enabled alert codes in one market data request', async () => {
  const { deps, source, storage, alerts } = createDeps();
  try {
    const secondAlert: Alert = {
      ...alert,
      id: 'alert-2',
      code: '000001.SZ',
    };
    alerts.create(secondAlert);
    const requested: string[][] = [];
    const marketData = {
      getQuotes: async (codes: string[]) => {
        requested.push(codes);
        return [
          quote(99, '2026-10-07T01:00:00.000Z'),
          { code: '000001.SZ', price: 12, ts: '2026-10-07T01:00:00.000Z', source: 'fake' },
        ];
      },
    };
    await runOnce({ ...deps, marketData }, new Date('2026-10-07T01:00:00.000Z'));
    expect(requested).toEqual([['600519.SH', '000001.SZ']]);
    void source;
  } finally {
    storage.close();
  }
});

it('names the stock and the crossing in the fired notification', async () => {
  const { deps, source, storage } = createDeps();
  try {
    const sent: AlertNotification[] = [];
    deps.notifiers = [{ ...notifier, send: async (message) => (sent.push(message), { ok: true as const }) }];
    source.setQuote({ ...quote(99, '2026-10-07T01:00:00.000Z'), name: '贵州茅台' });
    await runOnce(deps, new Date('2026-10-07T01:00:00.000Z'));
    source.setQuote({ ...quote(101, '2026-10-07T01:00:01.000Z'), name: '贵州茅台' });
    await runOnce(deps, new Date('2026-10-07T01:00:01.000Z'));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ name: '贵州茅台', code: '600519.SH', price: 101, level: 100 });
    expect(sent[0]?.title).toBe('贵州茅台（600519.SH）向上穿越 100');
    expect(sent[0]?.body).toBe('现价 101');
  } finally {
    storage.close();
  }
});
