import type Database from 'better-sqlite3';
import { getDatabase, type StorageInput } from './index.js';

export interface WatchlistEntry {
  code: string;
  addedAt: string;
  note?: string;
  pinned: boolean;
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
  pinned: number;
}

function toEntry(row: WatchlistRow): WatchlistEntry {
  return {
    code: row.code,
    addedAt: row.added_at,
    ...(row.note === null ? {} : { note: row.note }),
    pinned: row.pinned === 1,
  };
}

export class WatchlistRepository {
  private readonly db: Database.Database;

  public constructor(storage: StorageInput) {
    this.db = getDatabase(storage);
  }

  public add(input: WatchlistInput): WatchlistEntry {
    const entry: Omit<WatchlistEntry, 'pinned'> = {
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
    return { ...entry, pinned: this.isPinned(entry.code) };
  }

  private isPinned(code: string): boolean {
    const row = this.db.prepare('SELECT pinned FROM watchlist WHERE code = ?').get(code) as
      | { pinned: number }
      | undefined;
    return row?.pinned === 1;
  }

  /** Pinned stocks are listed first in the dashboard. Returns false for a code that is not in the watchlist. */
  public setPinned(code: string, pinned: boolean): boolean {
    return (
      this.db.prepare('UPDATE watchlist SET pinned = ? WHERE code = ?').run(pinned ? 1 : 0, code).changes > 0
    );
  }

  public remove(code: string): boolean {
    return this.db.prepare('DELETE FROM watchlist WHERE code = ?').run(code).changes > 0;
  }

  public list(): WatchlistEntry[] {
    const rows = this.db
      .prepare('SELECT code, added_at, note, pinned FROM watchlist ORDER BY added_at, code')
      .all() as WatchlistRow[];
    return rows.map(toEntry);
  }
}
