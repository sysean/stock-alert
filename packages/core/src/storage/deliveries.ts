import type Database from 'better-sqlite3';
import { getDatabase, type StorageInput } from './index.js';

export type DeliveryStatus = 'pending' | 'sent' | 'failed';

export interface Delivery {
  eventId: string;
  channel: string;
  status: DeliveryStatus;
  attempts: number;
  error?: string;
  sentAt?: string;
}

interface DeliveryRow {
  event_id: string;
  channel: string;
  status: DeliveryStatus;
  attempts: number;
  error: string | null;
  sent_at: string | null;
}

function toDelivery(row: DeliveryRow): Delivery {
  return {
    eventId: row.event_id,
    channel: row.channel,
    status: row.status,
    attempts: row.attempts,
    ...(row.error === null ? {} : { error: row.error }),
    ...(row.sent_at === null ? {} : { sentAt: row.sent_at }),
  };
}

export class DeliveriesRepository {
  private readonly db: Database.Database;

  public constructor(storage: StorageInput) {
    this.db = getDatabase(storage);
  }

  public upsert(delivery: Delivery): void {
    this.db
      .prepare(
        `INSERT INTO deliveries
           (event_id, channel, status, attempts, error, sent_at)
         VALUES (@event_id, @channel, @status, @attempts, @error, @sent_at)
         ON CONFLICT(event_id, channel) DO UPDATE SET
           status = excluded.status,
           attempts = excluded.attempts,
           error = excluded.error,
           sent_at = excluded.sent_at`,
      )
      .run({
        event_id: delivery.eventId,
        channel: delivery.channel,
        status: delivery.status,
        attempts: delivery.attempts,
        error: delivery.error ?? null,
        sent_at: delivery.sentAt ?? null,
      });
  }

  public listByEvent(eventId: string): Delivery[] {
    const rows = this.db
      .prepare(
        `SELECT event_id, channel, status, attempts, error, sent_at
         FROM deliveries WHERE event_id = ? ORDER BY channel`,
      )
      .all(eventId) as DeliveryRow[];
    return rows.map(toDelivery);
  }

  public getByEvent(eventId: string): Delivery[] {
    return this.listByEvent(eventId);
  }
}
