import { expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openStorage, WatchlistRepository } from '../src/storage/index.js';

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

it('opens an in-memory database and applies every migration', () => {
  const storage = openStorage(':memory:');

  expect(storage.db.pragma('user_version', { simple: true })).toBe(2);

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
  expect(storage.db.pragma('user_version', { simple: true })).toBe(2);
  storage.close();
});

it('upgrades an existing version-1 database without losing the watchlist', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stock-alert-migrate-'));
  const path = join(dir, 'old.db');
  try {
    const old = new Database(path);
    old.exec(readFileSync(new URL('../src/storage/migrations/001_init.sql', import.meta.url), 'utf8'));
    old.pragma('user_version = 1');
    old.prepare("INSERT INTO watchlist (code, added_at, note) VALUES ('600519.SH', '2026-10-07T00:00:00.000Z', NULL)").run();
    old.close();

    const storage = openStorage(path);
    expect(storage.db.pragma('user_version', { simple: true })).toBe(2);
    expect(new WatchlistRepository(storage).list()).toEqual([
      { code: '600519.SH', addedAt: '2026-10-07T00:00:00.000Z', pinned: false },
    ]);
    storage.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
