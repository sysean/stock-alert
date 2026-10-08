import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

const migrationFiles = ['001_init.sql', '002_watchlist_pinned.sql'] as const;

export interface Storage {
  readonly db: Database.Database;
  migrate(): void;
  close(): void;
}

export type StorageDatabase = Database.Database;
export type StorageInput = Storage | StorageDatabase;

export function getDatabase(storage: StorageInput): StorageDatabase {
  if ('db' in storage) {
    return storage.db;
  }

  return storage;
}

function ensureParentDirectory(path: string): void {
  if (path === ':memory:' || path.startsWith('file:')) {
    return;
  }

  mkdirSync(dirname(path), { recursive: true });
}

function readMigration(name: string): string {
  return readFileSync(new URL(`./migrations/${name}`, import.meta.url), 'utf8');
}

export function openStorage(path: string): Storage {
  ensureParentDirectory(path);
  const db = new Database(path);
  db.pragma('foreign_keys = ON');
  if (path !== ':memory:' && !path.startsWith('file::memory:')) {
    db.pragma('journal_mode = WAL');
  }

  const migrate = (): void => {
    const currentVersion = db.pragma('user_version', { simple: true }) as number;
    if (currentVersion > migrationFiles.length) {
      throw new Error(
        `Database version ${currentVersion} is newer than supported version ${migrationFiles.length}`,
      );
    }

    for (let index = currentVersion; index < migrationFiles.length; index += 1) {
      const sql = readMigration(migrationFiles[index]);
      const version = index + 1;
      db.transaction(() => {
        db.exec(sql);
        db.pragma(`user_version = ${version}`);
      })();
    }
  };

  migrate();

  return {
    db,
    migrate,
    close: () => db.close(),
  };
}

export const newStorage = openStorage;

export { AlertRepository } from './alerts.js';
export type { StoredAlertState } from './alerts.js';
export { DeliveriesRepository } from './deliveries.js';
export type { Delivery, DeliveryStatus } from './deliveries.js';
export { EventRepository } from './events.js';
export type { AlertEvent, AlertEventInput, AlertEventKind } from './events.js';
export { QuoteCacheRepository } from './quotes.js';
export type { QuoteSnapshot } from './quotes.js';
export { KvRepository } from './kv.js';
export { WatchlistRepository } from './watchlist.js';
export type { WatchlistEntry, WatchlistInput } from './watchlist.js';
