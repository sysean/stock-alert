import { expect, it } from 'vitest';
import { openStorage } from '../src/storage/index.js';

const tableNames = [
  'symbols',
  'watchlist',
  'alerts',
  'alert_state',
  'quotes',
  'events',
  'deliveries',
  'kv',
];

it('opens an in-memory database and applies the initial migration', () => {
  const storage = openStorage(':memory:');

  expect(storage.db.pragma('user_version', { simple: true })).toBe(1);

  const tables = storage.db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    )
    .all()
    .map((row) => (row as { name: string }).name);

  expect(tables).toEqual([...tableNames].sort());
  storage.close();
});

it('does not recreate or fail the migration when opened again', () => {
  const storage = openStorage(':memory:');
  const insert = storage.db.prepare(
    'INSERT INTO kv (key, value) VALUES (?, ?)',
  );
  insert.run('trade_cal:20261007', 'open');

  storage.migrate();

  expect(
    storage.db
      .prepare('SELECT value FROM kv WHERE key = ?')
      .get('trade_cal:20261007'),
  ).toEqual({ value: 'open' });
  expect(storage.db.pragma('user_version', { simple: true })).toBe(1);
  storage.close();
});
