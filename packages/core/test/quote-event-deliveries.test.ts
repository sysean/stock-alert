import { expect, it } from 'vitest';
import { AlertRepository } from '../src/storage/alerts.js';
import type { Quote } from '../src/ports.js';
import { DeliveriesRepository } from '../src/storage/deliveries.js';
import { EventRepository, type AlertEvent } from '../src/storage/events.js';
import { openStorage } from '../src/storage/index.js';
import { QuoteCacheRepository } from '../src/storage/quotes.js';

const firstQuote: Quote = {
  code: '600519.SH',
  name: 'Kweichow Moutai',
  price: 1500,
  prevClose: 1490,
  ts: '2026-10-07T01:00:00.000Z',
  source: 'fake',
};

it('upserts and reads quote snapshots by code', () => {
  const storage = openStorage(':memory:');
  const repository = new QuoteCacheRepository(storage);

  repository.upsert(firstQuote, '2026-10-07T01:00:01.000Z');
  repository.upsert(
    { ...firstQuote, price: 1501, ts: '2026-10-07T01:00:02.000Z' },
    '2026-10-07T01:00:03.000Z',
  );
  repository.upsert(
    { ...firstQuote, code: '000001.SZ', name: 'Ping An Bank', price: 12 },
    '2026-10-07T01:00:04.000Z',
  );

  expect(repository.get('600519.SH')).toEqual({
    ...firstQuote,
    price: 1501,
    ts: '2026-10-07T01:00:02.000Z',
    fetchedAt: '2026-10-07T01:00:03.000Z',
  });
  expect(repository.list()).toEqual([
    {
      ...firstQuote,
      price: 1501,
      ts: '2026-10-07T01:00:02.000Z',
      fetchedAt: '2026-10-07T01:00:03.000Z',
    },
    {
      ...firstQuote,
      code: '000001.SZ',
      name: 'Ping An Bank',
      price: 12,
      fetchedAt: '2026-10-07T01:00:04.000Z',
    },
  ]);
  expect(repository.get('missing.SH')).toBeUndefined();
  storage.close();
});

it('writes events and reads the newest limited set first', () => {
  const storage = openStorage(':memory:');
  new AlertRepository(storage).create({
    id: 'alert-1',
    code: '600519.SH',
    level: 1500,
    direction: 'up',
    repeat: 'once',
    rearmPct: 0.3,
    cooldownSec: 900,
    notifiers: [],
    enabled: true,
    createdAt: '2026-10-07T00:00:00.000Z',
  });
  const repository = new EventRepository(storage);
  const events: AlertEvent[] = [
    {
      id: 'event-1',
      alertId: 'alert-1',
      code: '600519.SH',
      kind: 'fired',
      price: 1500,
      level: 1500,
      direction: 'up',
      ts: '2026-10-07T01:00:00.000Z',
      message: 'crossed up',
    },
    {
      id: 'event-2',
      alertId: 'alert-1',
      code: '600519.SH',
      kind: 'skipped',
      price: 0,
      level: 1500,
      direction: 'up',
      ts: '2026-10-07T01:00:02.000Z',
      message: 'invalid price',
    },
    {
      id: 'event-3',
      code: '000001.SZ',
      kind: 'error',
      ts: '2026-10-07T01:00:01.000Z',
      message: 'source unavailable',
    },
  ];

  for (const event of events) {
    repository.create(event);
  }

  expect(repository.listRecent(2)).toEqual([events[1], events[2]]);
  expect(repository.recent(10)).toEqual([events[1], events[2], events[0]]);
  storage.close();
});

it('upserts delivery attempts and lists all channels for an event', () => {
  const storage = openStorage(':memory:');
  const events = new EventRepository(storage);
  const repository = new DeliveriesRepository(storage);
  events.create({
    id: 'event-1',
    code: '600519.SH',
    kind: 'test',
    ts: '2026-10-07T01:00:00.000Z',
  });

  repository.upsert({
    eventId: 'event-1',
    channel: 'discord',
    status: 'pending',
    attempts: 1,
  });
  repository.upsert({
    eventId: 'event-1',
    channel: 'discord',
    status: 'sent',
    attempts: 2,
    sentAt: '2026-10-07T01:00:03.000Z',
  });
  repository.upsert({
    eventId: 'event-1',
    channel: 'console',
    status: 'failed',
    attempts: 3,
    error: 'write failed',
  });

  expect(repository.listByEvent('event-1')).toEqual([
    {
      eventId: 'event-1',
      channel: 'console',
      status: 'failed',
      attempts: 3,
      error: 'write failed',
    },
    {
      eventId: 'event-1',
      channel: 'discord',
      status: 'sent',
      attempts: 2,
      sentAt: '2026-10-07T01:00:03.000Z',
    },
  ]);
  expect(repository.listByEvent('missing-event')).toEqual([]);
  storage.close();
});

it('deletes events by id or kind, cascading to their deliveries', () => {
  const storage = openStorage(':memory:');
  try {
    const events = new EventRepository(storage);
    const deliveries = new DeliveriesRepository(storage);
    const test = events.create({ code: 'test', kind: 'test', ts: '2026-10-07T00:00:00.000Z' });
    const other = events.create({ code: 'test', kind: 'test', ts: '2026-10-07T00:00:01.000Z' });
    const fired = events.create({ code: '600519.SH', kind: 'fired', ts: '2026-10-07T00:00:02.000Z' });
    deliveries.upsert({ eventId: test.id, channel: 'console', status: 'sent', attempts: 1 });

    expect(events.delete(test.id)).toBe(true);
    expect(events.delete(test.id)).toBe(false);
    expect(deliveries.listByEvent(test.id)).toEqual([]);
    expect(events.deleteByKind('test')).toBe(1);
    expect(events.listRecent(10).map((e) => e.id)).toEqual([fired.id]);
    expect(other.id).not.toBe(fired.id);
  } finally {
    storage.close();
  }
});
