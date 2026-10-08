import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { AlertDirection } from '../ports.js';
import { getDatabase, type StorageInput } from './index.js';

export type AlertEventKind = 'fired' | 'skipped' | 'error' | 'test';

export interface AlertEvent {
  id: string;
  alertId?: string;
  code: string;
  kind: AlertEventKind;
  price?: number;
  level?: number;
  direction?: AlertDirection;
  ts: string;
  message?: string;
}

export type AlertEventInput = Omit<AlertEvent, 'id'> & { id?: string };

interface EventRow {
  id: string;
  alert_id: string | null;
  code: string;
  kind: AlertEventKind;
  price: number | null;
  level: number | null;
  direction: AlertDirection | null;
  ts: string;
  message: string | null;
}

function toEvent(row: EventRow): AlertEvent {
  return {
    id: row.id,
    ...(row.alert_id === null ? {} : { alertId: row.alert_id }),
    code: row.code,
    kind: row.kind,
    ...(row.price === null ? {} : { price: row.price }),
    ...(row.level === null ? {} : { level: row.level }),
    ...(row.direction === null ? {} : { direction: row.direction }),
    ts: row.ts,
    ...(row.message === null ? {} : { message: row.message }),
  };
}

const eventSelect =
  'id, alert_id, code, kind, price, level, direction, ts, message';

export class EventRepository {
  private readonly db: Database.Database;

  public constructor(storage: StorageInput) {
    this.db = getDatabase(storage);
  }

  public create(input: AlertEventInput): AlertEvent {
    const event: AlertEvent = { ...input, id: input.id ?? randomUUID() };
    this.db
      .prepare(
        `INSERT INTO events
           (id, alert_id, code, kind, price, level, direction, ts, message)
         VALUES (@id, @alert_id, @code, @kind, @price, @level, @direction, @ts, @message)`,
      )
      .run({
        id: event.id,
        alert_id: event.alertId ?? null,
        code: event.code,
        kind: event.kind,
        price: event.price ?? null,
        level: event.level ?? null,
        direction: event.direction ?? null,
        ts: event.ts,
        message: event.message ?? null,
      });
    return event;
  }

  /** Deletes one event; its deliveries go with it (ON DELETE CASCADE). */
  public delete(id: string): boolean {
    return this.db.prepare('DELETE FROM events WHERE id = ?').run(id).changes > 0;
  }

  public deleteByKind(kind: AlertEventKind): number {
    return this.db.prepare('DELETE FROM events WHERE kind = ?').run(kind).changes;
  }

  public write(input: AlertEventInput): AlertEvent {
    return this.create(input);
  }

  public listRecent(limit: number): AlertEvent[] {
    if (!Number.isFinite(limit) || limit < 0) {
      throw new RangeError('Event limit must be a non-negative finite number');
    }

    const rows = this.db
      .prepare(
        `SELECT ${eventSelect} FROM events
         ORDER BY ts DESC, id DESC
         LIMIT ?`,
      )
      .all(Math.trunc(limit)) as EventRow[];
    return rows.map(toEvent);
  }

  public recent(limit: number): AlertEvent[] {
    return this.listRecent(limit);
  }
}
