import type Database from 'better-sqlite3';
import type { Quote } from '../ports.js';
import { getDatabase, type StorageInput } from './index.js';

function hasNameColumn(db: Database.Database): boolean {
  return (db.prepare('PRAGMA table_info(quotes)').all() as Array<{ name: string }>).some(
    (column) => column.name === 'name',
  );
}

export interface QuoteSnapshot extends Quote {
  fetchedAt: string;
}

interface QuoteRow {
  code: string;
  name: string | null;
  price: number;
  prev_close: number | null;
  ts: string;
  source: string;
  fetched_at: string;
}

function toSnapshot(row: QuoteRow): QuoteSnapshot {
  return {
    code: row.code,
    ...(row.name === null ? {} : { name: row.name }),
    price: row.price,
    ...(row.prev_close === null ? {} : { prevClose: row.prev_close }),
    ts: row.ts,
    source: row.source,
    fetchedAt: row.fetched_at,
  };
}

export class QuoteCacheRepository {
  private readonly db: Database.Database;

  public constructor(storage: StorageInput) {
    this.db = getDatabase(storage);
    if (!hasNameColumn(this.db)) {
      this.db.exec('ALTER TABLE quotes ADD COLUMN name TEXT');
    }
  }

  public upsert(quote: Quote, fetchedAt: string): void;
  public upsert(snapshot: QuoteSnapshot): void;
  public upsert(quoteOrSnapshot: Quote | QuoteSnapshot, fetchedAt?: string): void {
    const snapshot: QuoteSnapshot = {
      ...quoteOrSnapshot,
      fetchedAt:
        fetchedAt ??
        ('fetchedAt' in quoteOrSnapshot ? quoteOrSnapshot.fetchedAt : undefined),
    } as QuoteSnapshot;

    if (!snapshot.fetchedAt) {
      throw new Error('fetchedAt is required when caching a quote');
    }

    this.db
      .prepare(
        `INSERT INTO quotes (code, name, price, prev_close, ts, source, fetched_at)
         VALUES (@code, @name, @price, @prev_close, @ts, @source, @fetched_at)
         ON CONFLICT(code) DO UPDATE SET
           name = excluded.name,
           price = excluded.price,
           prev_close = excluded.prev_close,
           ts = excluded.ts,
           source = excluded.source,
           fetched_at = excluded.fetched_at`,
      )
      .run({
        code: snapshot.code,
        name: snapshot.name ?? null,
        price: snapshot.price,
        prev_close: snapshot.prevClose ?? null,
        ts: snapshot.ts,
        source: snapshot.source,
        fetched_at: snapshot.fetchedAt,
      });
  }

  public get(code: string): QuoteSnapshot | undefined {
    const row = this.db
      .prepare(
        'SELECT code, name, price, prev_close, ts, source, fetched_at FROM quotes WHERE code = ?',
      )
      .get(code) as QuoteRow | undefined;
    return row === undefined ? undefined : toSnapshot(row);
  }

  public list(): QuoteSnapshot[] {
    const rows = this.db
      .prepare(
        'SELECT code, name, price, prev_close, ts, source, fetched_at FROM quotes ORDER BY rowid',
      )
      .all() as QuoteRow[];
    return rows.map(toSnapshot);
  }

  public getAll(): QuoteSnapshot[] {
    return this.list();
  }
}
