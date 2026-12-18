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

it('refreshes quotes for watchlist stocks without evaluating alerts for them', async () => {
  const { deps, source, storage, events, quotes } = createDeps();
  try {
    const sent: AlertNotification[] = [];
    source.setQuotes([
      quote(99, '2026-10-07T01:00:00.000Z'),
      { code: '000001.SZ', price: 12, ts: '2026-10-07T01:00:00.000Z', source: 'fake' },
    ]);
    const result = await runOnce(
      {
        ...deps,
        notifiers: [{ ...notifier, send: async (message) => (sent.push(message), { ok: true as const }) }],
        watchlist: { list: () => [{ code: '000001.SZ' }] },
      },
      new Date('2026-10-07T01:00:00.000Z'),
    );

    expect(quotes.get('000001.SZ')).toMatchObject({ price: 12 });
    expect(result.firedEventIds).toEqual([]);
    expect(events.listRecent(10)).toEqual([]);
    expect(sent).toEqual([]);
  } finally {
    storage.close();
  }
});

it('batches distinct enabled alert and watchlist codes in one market data request', async () => {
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
          { code: '300001.SZ', price: 8, ts: '2026-10-07T01:00:00.000Z', source: 'fake' },
        ];
      },
    };
    await runOnce(
      {
        ...deps,
        marketData,
        watchlist: { list: () => [{ code: '600519.SH' }, { code: '000001.SZ' }, { code: '300001.SZ' }] },
      },
      new Date('2026-10-07T01:00:00.000Z'),
    );
    expect(requested).toEqual([['600519.SH', '000001.SZ', '300001.SZ']]);
    void source;
  } finally {
    storage.close();
  }
});

it('does not fail when the source omits a watchlist-only quote', async () => {
  const { deps, storage } = createDeps();
  try {
    const requested: string[][] = [];
    const marketData = {
      getQuotes: async (codes: string[]) => {
        requested.push(codes);
        return [quote(99, '2026-10-07T01:00:00.000Z')];
      },
    };
    await expect(
      runOnce(
        { ...deps, marketData, watchlist: { list: () => [{ code: '000001.SZ' }] } },
        new Date('2026-10-07T01:00:00.000Z'),
      ),
    ).resolves.toMatchObject({ firedEventIds: [] });
    expect(requested).toEqual([['600519.SH', '000001.SZ']]);
  } finally {
    storage.close();
  }
});

it('skips an alert whose quote is missing and still evaluates the others', async () => {
  const { deps, storage, alerts } = createDeps();
  try {
    alerts.create({ ...alert, id: 'alert-board', code: 'BK0877', level: 3000 });
    const marketData = {
      getQuotes: async () => [quote(101, '2026-10-07T01:00:01.000Z')],
    };
    deps.quotes.upsert(quote(99, '2026-10-07T01:00:00.000Z'), '2026-10-07T01:00:00.000Z');
    const result = await runOnce({ ...deps, marketData }, new Date('2026-10-07T01:00:01.000Z'));
    expect(result.firedEventIds).toHaveLength(1);
    expect(result.unquotedCodes).toEqual(['BK0877']);
    expect(alerts.getState('alert-board')).toBeUndefined();
  } finally {
    storage.close();
  }
});

it('uses the stock name as the title and a one-line message as the body', async () => {
  const { deps, source, storage } = createDeps();
  try {
    const sent: AlertNotification[] = [];
    deps.notifiers = [{ ...notifier, send: async (message) => (sent.push(message), { ok: true as const }) }];
    source.setQuote({ ...quote(99, '2026-10-07T01:00:00.000Z'), name: '贵州茅台' });
    await runOnce(deps, new Date('2026-10-07T01:00:00.000Z'));
    source.setQuote({ ...quote(101, '2026-10-07T01:00:01.000Z'), name: '贵州茅台' });
    await runOnce(deps, new Date('2026-10-07T01:00:01.000Z'));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ code: '600519.SH', price: 101, level: 100 });
    expect(sent[0]?.title).toBe('贵州茅台');
    expect(sent[0]?.body).toBe('上涨到 100 价位，请注意');
  } finally {
    storage.close();
  }
});

it('survives an alert being deleted while quotes are being fetched', async () => {
  const { deps, source, storage, alerts, events } = createDeps();
  try {
    source.setQuote(quote(99, '2026-10-07T01:00:00.000Z'));
    await runOnce(deps, new Date('2026-10-07T01:00:00.000Z'));
    source.setQuote(quote(101, '2026-10-07T01:00:01.000Z'));
    const slowSource = {
      getQuotes: async (codes: string[]) => {
        const result = await source.getQuotes(codes);
        alerts.delete(alert.id);
        return result;
      },
    };
    await expect(
      runOnce({ ...deps, marketData: slowSource }, new Date('2026-10-07T01:00:01.000Z')),
    ).resolves.toMatchObject({ firedEventIds: [] });
    expect(events.listRecent(10)).toEqual([]);
  } finally {
    storage.close();
  }
});

it('skips an alert deleted while an earlier alert was being notified, and still handles the rest', async () => {
  const { deps, source, storage, alerts, events } = createDeps();
  try {
    const second: Alert = { ...alert, id: 'alert-2', level: 100.5 };
    const third: Alert = { ...alert, id: 'alert-3', code: '000001.SZ', level: 10 };
    alerts.create(second);
    alerts.create(third);
    source.setQuotes([quote(99, 't0'), { ...quote(9, 't0'), code: '000001.SZ' }]);
    await runOnce(deps, new Date('2026-10-07T01:00:00.000Z'));
    source.setQuotes([quote(101, 't1'), { ...quote(11, 't1'), code: '000001.SZ' }]);
    deps.notifiers = [
      {
        ...notifier,
        send: async () => {
          alerts.delete('alert-2');
          return { ok: true as const };
        },
      },
    ];
    const result = await runOnce(deps, new Date('2026-10-07T01:00:01.000Z'));
    const fired = events.listRecent(10).map((event) => event.alertId);
    expect(fired).toContain(alert.id);
    expect(fired).toContain('alert-3');
    expect(fired).not.toContain('alert-2');
    expect(result.firedEventIds.length).toBe(fired.length);
  } finally {
    storage.close();
  }
});

it('says it fell for a downward crossing and falls back to the code without a name', async () => {
  const { deps, source, storage, alerts } = createDeps();
  try {
    alerts.update('alert-1', { direction: 'down', level: 100 });
    const sent: AlertNotification[] = [];
    deps.notifiers = [{ ...notifier, send: async (message) => (sent.push(message), { ok: true as const }) }];
    source.setQuote(quote(101, '2026-10-07T01:00:00.000Z'));
    await runOnce(deps, new Date('2026-10-07T01:00:00.000Z'));
    source.setQuote(quote(99, '2026-10-07T01:00:01.000Z'));
    await runOnce(deps, new Date('2026-10-07T01:00:01.000Z'));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.title).toBe('600519.SH');
    expect(sent[0]?.body).toBe('下跌到 100 价位，请注意');
  } finally {
    storage.close();
  }
});

it('appends the alert note to the message, ignoring an empty one', async () => {
  const { deps, source, storage, alerts } = createDeps();
  try {
    const sent: AlertNotification[] = [];
    deps.notifiers = [{ ...notifier, send: async (message) => (sent.push(message), { ok: true as const }) }];
    alerts.update('alert-1', { note: '  破前高  ' });
    source.setQuote(quote(99, '2026-10-07T01:00:00.000Z'));
    await runOnce(deps, new Date('2026-10-07T01:00:00.000Z'));
    source.setQuote(quote(101, '2026-10-07T01:00:01.000Z'));
    await runOnce(deps, new Date('2026-10-07T01:00:01.000Z'));
    expect(sent[0]?.body).toBe('上涨到 100 价位，请注意。备注：破前高');

    alerts.update('alert-1', { note: '   ' });
    source.setQuote(quote(98, '2026-10-07T01:00:02.000Z'));
    await runOnce(deps, new Date('2026-10-07T01:00:02.000Z'));
    source.setQuote(quote(101, '2026-10-07T01:00:03.000Z'));
    await runOnce(deps, new Date('2026-10-07T01:00:03.000Z'));
    expect(sent[1]?.body).toBe('上涨到 100 价位，请注意');
  } finally {
    storage.close();
  }
});
