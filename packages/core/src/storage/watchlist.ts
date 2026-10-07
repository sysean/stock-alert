import type Database from 'better-sqlite3';
import { getDatabase, type StorageInput } from './index.js';

export interface WatchlistEntry {
  code: string;
  addedAt: string;
  note?: string;
}

export interface WatchlistInput {
  code: string;
  addedAt?: string;
  note?: string;
}

interface WatchlistRow {
  code: string;
  added_at: string;
  note: string | null;
}

function toEntry(row: WatchlistRow): WatchlistEntry {
  return {
    code: row.code,
    addedAt: row.added_at,
    ...(row.note === null ? {} : { note: row.note }),
  };
}

export class WatchlistRepository {
  private readonly db: Database.Database;

  public constructor(storage: StorageInput) {
    this.db = getDatabase(storage);
  }

  public add(input: WatchlistInput): WatchlistEntry {
    const entry: WatchlistEntry = {
      code: input.code,
      addedAt: input.addedAt ?? new Date().toISOString(),
      ...(input.note === undefined ? {} : { note: input.note }),
    };
    this.db
      .prepare(
        `INSERT INTO watchlist (code, added_at, note)
         VALUES (@code, @added_at, @note)
         ON CONFLICT(code) DO UPDATE SET
           added_at = excluded.added_at,
           note = excluded.note`,
      )
      .run({
        code: entry.code,
        added_at: entry.addedAt,
        note: entry.note ?? null,
      });
    return entry;
  }

  public remove(code: string): boolean {
    return this.db.prepare('DELETE FROM watchlist WHERE code = ?').run(code).changes > 0;
  }

  public list(): WatchlistEntry[] {
    const rows = this.db
      .prepare('SELECT code, added_at, note FROM watchlist ORDER BY added_at, code')
      .all() as WatchlistRow[];
    return rows.map(toEntry);
  }
}
