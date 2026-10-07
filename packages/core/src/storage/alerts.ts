import type Database from 'better-sqlite3';
import type { Alert } from '../ports.js';
import type { AlertState, AlertStateName } from '../engine.js';
import {
  getDatabase,
  type StorageInput,
  type StorageDatabase,
} from './index.js';

export interface StoredAlertState extends AlertState {
  lastFiredPrice?: number;
}

interface AlertRow {
  id: string;
  code: string;
  level: number;
  direction: Alert['direction'];
  repeat: Alert['repeat'];
  rearm_pct: number;
  cooldown_sec: number;
  note: string | null;
  enabled: number;
  created_at: string;
  notifiers?: string | null;
}

interface AlertStateRow {
  state: AlertStateName;
  last_price: number | null;
  last_fired_at: string | null;
  last_fired_price: number | null;
}

const alertColumns = [
  'code',
  'level',
  'direction',
  'repeat',
  'rearm_pct',
  'cooldown_sec',
  'note',
  'enabled',
  'created_at',
] as const;

function hasColumn(db: StorageDatabase, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(
    (item) => item.name === column,
  );
}

function parseNotifiers(value: string | null | undefined): string[] {
  if (value === null || value === undefined) {
    return [];
  }

  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')) {
    throw new Error('Invalid alert notifiers JSON');
  }

  return parsed;
}

function toAlert(row: AlertRow): Alert {
  return {
    id: row.id,
    code: row.code,
    level: row.level,
    direction: row.direction,
    repeat: row.repeat,
    rearmPct: row.rearm_pct,
    cooldownSec: row.cooldown_sec,
    notifiers: parseNotifiers(row.notifiers),
    ...(row.note === null ? {} : { note: row.note }),
    enabled: row.enabled === 1,
    createdAt: row.created_at,
  };
}

function toState(row: AlertStateRow): StoredAlertState {
  const state: StoredAlertState = { name: row.state };
  if (row.last_price !== null) {
    state.lastPrice = row.last_price;
  }
  if (row.last_fired_at !== null) {
    state.lastFiredAt = row.last_fired_at;
  }
  if (row.last_fired_price !== null) {
    state.lastFiredPrice = row.last_fired_price;
  }
  return state;
}

export class AlertRepository {
  private readonly db: Database.Database;

  private readonly hasNotifiersColumn: boolean;

  public constructor(storage: StorageInput) {
    this.db = getDatabase(storage);
    if (!hasColumn(this.db, 'alerts', 'notifiers')) {
      this.db.exec(
        "ALTER TABLE alerts ADD COLUMN notifiers TEXT NOT NULL DEFAULT '[]'",
      );
    }
    this.hasNotifiersColumn = true;
  }

  public create(alert: Alert): void {
    if (this.hasNotifiersColumn) {
      this.db
        .prepare(
          `INSERT INTO alerts (id, ${alertColumns.join(', ')}, notifiers)
           VALUES (@id, @code, @level, @direction, @repeat, @rearm_pct, @cooldown_sec,
                   @note, @enabled, @created_at, @notifiers)`,
        )
        .run({
          id: alert.id,
          code: alert.code,
          level: alert.level,
          direction: alert.direction,
          repeat: alert.repeat,
          rearm_pct: alert.rearmPct,
          cooldown_sec: alert.cooldownSec,
          note: alert.note ?? null,
          enabled: alert.enabled ? 1 : 0,
          created_at: alert.createdAt,
          notifiers: JSON.stringify(alert.notifiers),
        });
      return;
    }

    this.db
      .prepare(
        `INSERT INTO alerts (id, ${alertColumns.join(', ')})
         VALUES (@id, @code, @level, @direction, @repeat, @rearm_pct, @cooldown_sec,
                 @note, @enabled, @created_at)`,
      )
      .run({
        id: alert.id,
        code: alert.code,
        level: alert.level,
        direction: alert.direction,
        repeat: alert.repeat,
        rearm_pct: alert.rearmPct,
        cooldown_sec: alert.cooldownSec,
        note: alert.note ?? null,
        enabled: alert.enabled ? 1 : 0,
        created_at: alert.createdAt,
      });
  }

  public get(id: string): Alert | undefined {
    const select = this.hasNotifiersColumn
      ? '*'
      : 'id, code, level, direction, repeat, rearm_pct, cooldown_sec, note, enabled, created_at';
    const row = this.db
      .prepare(`SELECT ${select} FROM alerts WHERE id = ?`)
      .get(id) as AlertRow | undefined;
    return row === undefined ? undefined : toAlert(row);
  }

  public list(code?: string): Alert[] {
    const select = this.hasNotifiersColumn
      ? '*'
      : 'id, code, level, direction, repeat, rearm_pct, cooldown_sec, note, enabled, created_at';
    const rows = (code === undefined
      ? this.db.prepare(`SELECT ${select} FROM alerts ORDER BY created_at, id`).all()
      : this.db
          .prepare(`SELECT ${select} FROM alerts WHERE code = ? ORDER BY created_at, id`)
          .all(code)) as AlertRow[];
    return rows.map(toAlert);
  }

  public update(alert: Alert): boolean;
  public update(id: string, patch: Partial<Omit<Alert, 'id'>>): boolean;
  public update(
    alertOrId: Alert | string,
    patch?: Partial<Omit<Alert, 'id'>>,
  ): boolean {
    const alert =
      typeof alertOrId === 'string'
        ? { ...this.get(alertOrId), ...patch, id: alertOrId }
        : alertOrId;
    if (!alert || !alert.id) {
      return false;
    }

    const values = {
      code: alert.code,
      level: alert.level,
      direction: alert.direction,
      repeat: alert.repeat,
      rearm_pct: alert.rearmPct,
      cooldown_sec: alert.cooldownSec,
      note: alert.note ?? null,
      enabled: alert.enabled ? 1 : 0,
      created_at: alert.createdAt,
      id: alert.id,
      ...(this.hasNotifiersColumn
        ? { notifiers: JSON.stringify(alert.notifiers) }
        : {}),
    };
    const columns = [
      ...alertColumns.map((column) => `${column} = @${column}`),
      ...(this.hasNotifiersColumn ? ['notifiers = @notifiers'] : []),
    ];
    const result = this.db
      .prepare(`UPDATE alerts SET ${columns.join(', ')} WHERE id = @id`)
      .run(values);
    return result.changes > 0;
  }

  public delete(id: string): boolean {
    return this.db.prepare('DELETE FROM alerts WHERE id = ?').run(id).changes > 0;
  }

  public getState(alertId: string): StoredAlertState | undefined {
    const row = this.db
      .prepare(
        'SELECT state, last_price, last_fired_at, last_fired_price FROM alert_state WHERE alert_id = ?',
      )
      .get(alertId) as AlertStateRow | undefined;
    return row === undefined ? undefined : toState(row);
  }

  public saveState(alertId: string, state: StoredAlertState): void {
    this.db
      .prepare(
        `INSERT INTO alert_state
           (alert_id, state, last_price, last_fired_at, last_fired_price)
         VALUES (@alert_id, @state, @last_price, @last_fired_at, @last_fired_price)
         ON CONFLICT(alert_id) DO UPDATE SET
           state = excluded.state,
           last_price = excluded.last_price,
           last_fired_at = excluded.last_fired_at,
           last_fired_price = excluded.last_fired_price`,
      )
      .run({
        alert_id: alertId,
        state: state.name,
        last_price: state.lastPrice ?? null,
        last_fired_at: state.lastFiredAt ?? null,
        last_fired_price: state.lastFiredPrice ?? null,
      });
  }
}
