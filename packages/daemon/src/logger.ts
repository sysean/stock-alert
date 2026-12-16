import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';

const REDACTED = '[REDACTED]';
const BEARER = /(Bearer\s+)[^\s"']+/gi;
const DISCORD_WEBHOOK = /https?:\/\/[^\s"']*\/api\/webhooks\/[^\s"']+/gi;
const FEISHU_WEBHOOK = /https?:\/\/[^\s"']*\/open-apis\/bot\/v2\/hook\/[^\s"']+/gi;
const ROTATED = /^daemon\.log\.(\d{4}-\d{2}-\d{2})$/;

export function redact(text: string, secrets: readonly string[] = []): string {
  let out = text
    .replace(DISCORD_WEBHOOK, REDACTED)
    .replace(FEISHU_WEBHOOK, REDACTED).replace(BEARER, `$1${REDACTED}`);
  for (const secret of secrets) {
    if (secret !== '') {
      out = out.split(secret).join(REDACTED);
    }
  }
  return out;
}

export interface LoggerOptions {
  dir: string;
  clock?: { now(): Date };
  retentionDays?: number;
  secrets?: string[];
}

export type LogLevel = 'info' | 'warn' | 'error';
type Level = LogLevel;

export interface LogEntry {
  ts: string;
  level: LogLevel;
  msg: string;
  [field: string]: unknown;
}

const TAIL_BYTES = 1024 * 1024;

function readTail(path: string): string {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return '';
  }
  try {
    const size = statSync(path).size;
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    return buffer.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function dayKey(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export class Logger {
  private readonly dir: string;

  private readonly clock: { now(): Date };

  private readonly retentionDays: number;

  private readonly secrets: string[];

  private readonly file: string;

  private currentDay: string;

  public constructor(options: LoggerOptions) {
    this.dir = options.dir;
    this.clock = options.clock ?? { now: () => new Date() };
    this.retentionDays = options.retentionDays ?? 7;
    this.secrets = [...(options.secrets ?? [])];
    this.file = join(this.dir, 'daemon.log');
    mkdirSync(this.dir, { recursive: true });
    this.currentDay = dayKey(this.clock.now());
    try {
      const existingDay = dayKey(statSync(this.file).mtime);
      if (existingDay !== this.currentDay) {
        this.currentDay = existingDay;
      }
    } catch {
      // no existing log file
    }
  }

  /** Most recent entries, newest first; falls back to the latest rotated file when today's log is short. */
  public tail(limit: number, level?: LogLevel): LogEntry[] {
    const collect = (path: string): LogEntry[] =>
      readTail(path)
        .split('\n')
        .flatMap((line) => {
          if (line.trim() === '') {
            return [];
          }
          try {
            const entry = JSON.parse(redact(line, this.secrets)) as LogEntry;
            return typeof entry.msg === 'string' && (level === undefined || entry.level === level) ? [entry] : [];
          } catch {
            return [];
          }
        })
        .reverse();
    let entries = collect(this.file);
    if (entries.length < limit) {
      const rotated = readdirSync(this.dir)
        .filter((name) => ROTATED.test(name))
        .sort()
        .pop();
      if (rotated !== undefined) {
        entries = [...entries, ...collect(join(this.dir, rotated))];
      }
    }
    return entries.slice(0, limit);
  }

  public addSecret(secret: string): void {
    this.secrets.push(secret);
  }

  public info(msg: string, fields?: Record<string, unknown>): void {
    this.write('info', msg, fields);
  }

  public warn(msg: string, fields?: Record<string, unknown>): void {
    this.write('warn', msg, fields);
  }

  public error(msg: string, fields?: Record<string, unknown>): void {
    this.write('error', msg, fields);
  }

  private write(level: Level, msg: string, fields: Record<string, unknown> = {}): void {
    const now = this.clock.now();
    this.rotateIfNeeded(now);
    const line = JSON.stringify({ ts: now.toISOString(), level, msg, ...fields });
    appendFileSync(this.file, `${redact(line, this.secrets)}\n`, { mode: 0o600 });
  }

  private rotateIfNeeded(now: Date): void {
    const today = dayKey(now);
    if (today === this.currentDay) {
      return;
    }
    try {
      renameSync(this.file, join(this.dir, `daemon.log.${this.currentDay}`));
    } catch {
      // nothing to rotate
    }
    this.currentDay = today;
    this.prune(now);
  }

  private prune(now: Date): void {
    const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate() - this.retentionDays);
    const cutoffKey = dayKey(cutoff);
    for (const name of readdirSync(this.dir)) {
      const match = ROTATED.exec(name);
      if (match !== null && (match[1] as string) < cutoffKey) {
        unlinkSync(join(this.dir, name));
      }
    }
  }
}
