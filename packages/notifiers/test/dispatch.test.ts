import { expect, it } from 'vitest';
import type { AlertNotification, Notifier } from '@stock-alert/core';
import { DeliveriesRepository, openStorage } from '@stock-alert/core/storage';
import type { Delivery } from '@stock-alert/core/storage';
import { dispatchNotification, type DeliveryLedger } from '../src/dispatch.js';

const notification: AlertNotification = {
  title: 'Price crossed',
  body: 'Moutai crossed the configured level',
  severity: 'alert',
  alertId: 'alert-1',
  eventId: 'event-1',
  code: '600519.SH',
  price: 1501.2,
  level: 1500,
  direction: 'up',
  firedAt: '2026-10-07T15:00:03+08:00',
};

const sentAt = new Date('2026-10-07T07:00:00.000Z');

class FakeLedger implements DeliveryLedger {
  public readonly writes: Delivery[] = [];

  public upsert(delivery: Delivery): void {
    this.writes.push({ ...delivery });
  }
}

function notifier(
  id: string,
  send: Notifier['send'],
): Notifier {
  return {
    id,
    kind: 'push',
    send,
    healthcheck: async () => undefined,
  };
}

function options(ledger: DeliveryLedger, sleeps: number[] = []) {
  return {
    repository: ledger,
    sleep: async (milliseconds: number) => {
      sleeps.push(milliseconds);
    },
    clock: { now: () => sentAt },
  };
}

it('records and returns a first-attempt success', async () => {
  const ledger = new FakeLedger();
  const result = await dispatchNotification(
    notification,
    [notifier('console', async () => ({ ok: true }))],
    options(ledger),
  );

  expect(result).toEqual([{ channel: 'console', status: 'sent', attempts: 1 }]);
  expect(ledger.writes).toEqual([
    {
      eventId: 'event-1',
      channel: 'console',
      status: 'sent',
      attempts: 1,
      sentAt: sentAt.toISOString(),
    },
  ]);
});

it('retries a retryable failure with the exact backoff schedule before success', async () => {
  const ledger = new FakeLedger();
  const sleeps: number[] = [];
  let attempts = 0;
  const result = await dispatchNotification(
    notification,
    [
      notifier('discord', async () => {
        attempts += 1;
        return attempts === 1
          ? { ok: false, error: 'temporary', retryable: true }
          : { ok: true };
      }),
    ],
    options(ledger, sleeps),
  );

  expect(result).toEqual([{ channel: 'discord', status: 'sent', attempts: 2 }]);
  expect(sleeps).toEqual([1000]);
  expect(ledger.writes).toEqual([
    {
      eventId: 'event-1',
      channel: 'discord',
      status: 'pending',
      attempts: 1,
      error: 'temporary',
    },
    {
      eventId: 'event-1',
      channel: 'discord',
      status: 'sent',
      attempts: 2,
      sentAt: sentAt.toISOString(),
    },
  ]);
});

it('records every retry and fails after three retryable backoffs', async () => {
  const ledger = new FakeLedger();
  const sleeps: number[] = [];
  const result = await dispatchNotification(
    notification,
    [
      notifier('discord', async () => ({
        ok: false,
        error: 'still unavailable',
        retryable: true,
      })),
    ],
    options(ledger, sleeps),
  );

  expect(result).toEqual([
    {
      channel: 'discord',
      status: 'failed',
      attempts: 4,
      error: 'still unavailable',
    },
  ]);
  expect(sleeps).toEqual([1000, 5000, 30000]);
  expect(ledger.writes).toEqual([
    {
      eventId: 'event-1',
      channel: 'discord',
      status: 'pending',
      attempts: 1,
      error: 'still unavailable',
    },
    {
      eventId: 'event-1',
      channel: 'discord',
      status: 'pending',
      attempts: 2,
      error: 'still unavailable',
    },
    {
      eventId: 'event-1',
      channel: 'discord',
      status: 'pending',
      attempts: 3,
      error: 'still unavailable',
    },
    {
      eventId: 'event-1',
      channel: 'discord',
      status: 'failed',
      attempts: 4,
      error: 'still unavailable',
    },
  ]);
});

it('does not retry non-retryable failures', async () => {
  const ledger = new FakeLedger();
  const sleeps: number[] = [];
  let attempts = 0;
  const result = await dispatchNotification(
    notification,
    [
      notifier('discord', async () => {
        attempts += 1;
        return { ok: false, error: 'bad request', retryable: false };
      }),
    ],
    options(ledger, sleeps),
  );

  expect(attempts).toBe(1);
  expect(sleeps).toEqual([]);
  expect(result).toEqual([
    {
      channel: 'discord',
      status: 'failed',
      attempts: 1,
      error: 'bad request',
    },
  ]);
  expect(ledger.writes).toEqual([
    {
      eventId: 'event-1',
      channel: 'discord',
      status: 'failed',
      attempts: 1,
      error: 'bad request',
    },
  ]);
});

it('treats thrown notifier errors as retryable and writes to the real deliveries ledger', async () => {
  const storage = openStorage(':memory:');
  const repository = new DeliveriesRepository(storage);
  storage.db
    .prepare(
      `INSERT INTO events (id, code, kind, ts) VALUES (?, ?, ?, ?)`,
    )
    .run(notification.eventId, notification.code, 'test', notification.firedAt);

  const sleeps: number[] = [];
  const result = await dispatchNotification(
    notification,
    [
      notifier('console', async () => {
        throw new Error('network down');
      }),
    ],
    options(repository, sleeps),
  );

  expect(result).toEqual([
    {
      channel: 'console',
      status: 'failed',
      attempts: 4,
      error: 'network down',
    },
  ]);
  expect(sleeps).toEqual([1000, 5000, 30000]);
  expect(repository.listByEvent(notification.eventId)).toEqual([
    {
      eventId: notification.eventId,
      channel: 'console',
      status: 'failed',
      attempts: 4,
      error: 'network down',
    },
  ]);
  storage.close();
});
