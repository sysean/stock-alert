import { expect, it } from 'vitest';
import { AlertRepository } from '../src/storage/alerts.js';
import { openStorage } from '../src/storage/index.js';
import type { Alert } from '../src/ports.js';

const alert: Alert = {
  id: 'alert-1',
  code: '600519.SH',
  level: 1500,
  direction: 'up',
  repeat: 'rearm',
  rearmPct: 0.3,
  cooldownSec: 900,
  notifiers: [],
  note: 'breakout',
  enabled: true,
  createdAt: '2026-10-07T01:00:00.000Z',
};

it('creates, reads, lists, updates, and deletes alerts', () => {
  const storage = openStorage(':memory:');
  const repository = new AlertRepository(storage);

  repository.create(alert);
  expect(repository.get(alert.id)).toEqual(alert);
  expect(repository.list()).toEqual([alert]);

  repository.update({ ...alert, enabled: false, note: 'updated' });
  expect(repository.get(alert.id)).toEqual({
    ...alert,
    enabled: false,
    note: 'updated',
  });

  repository.delete(alert.id);
  expect(repository.get(alert.id)).toBeUndefined();
  expect(repository.list()).toEqual([]);
  storage.close();
});

it('reads and upserts alert state', () => {
  const storage = openStorage(':memory:');
  const repository = new AlertRepository(storage);
  repository.create(alert);

  expect(repository.getState(alert.id)).toBeUndefined();

  repository.saveState(alert.id, {
    name: 'fired',
    lastPrice: 1501.2,
    lastFiredAt: '2026-10-07T01:01:00.000Z',
  });
  expect(repository.getState(alert.id)).toEqual({
    name: 'fired',
    lastPrice: 1501.2,
    lastFiredAt: '2026-10-07T01:01:00.000Z',
  });

  repository.saveState(alert.id, { name: 'armed', lastPrice: 1499 });
  expect(repository.getState(alert.id)).toEqual({
    name: 'armed',
    lastPrice: 1499,
  });
  storage.close();
});

it('preserves notifier channel ids in an alert', () => {
  const storage = openStorage(':memory:');
  const repository = new AlertRepository(storage);
  const channelAlert = { ...alert, id: 'alert-2', notifiers: ['console', 'discord'] };

  repository.create(channelAlert);

  expect(repository.get(channelAlert.id)).toEqual(channelAlert);
  storage.close();
});
