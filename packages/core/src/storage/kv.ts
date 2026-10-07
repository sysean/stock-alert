import type Database from 'better-sqlite3';
import { getDatabase, type StorageInput } from './index.js';

export class KvRepository {
  private readonly db: Database.Database;

  public constructor(storage: StorageInput) {
    this.db = getDatabase(storage);
  }

  public get(key: string): string | undefined {
    const row = this.db
      .prepare('SELECT value FROM kv WHERE key = ?')
      .get(key) as { value: string } | undefined;
    return row?.value;
  }

  public set(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO kv (key, value) VALUES (@key, @value)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run({ key, value });
  }

  public delete(key: string): boolean {
    return this.db.prepare('DELETE FROM kv WHERE key = ?').run(key).changes > 0;
  }

  public list(): Array<{ key: string; value: string }> {
    return this.db
      .prepare('SELECT key, value FROM kv ORDER BY key')
      .all() as Array<{ key: string; value: string }>;
  }
}
