import { appendFileSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const REDACTED = '[REDACTED]';
const BEARER = /(Bearer\s+)[^\s"']+/gi;
const DISCORD_WEBHOOK = /https?:\/\/[^\s"']*\/api\/webhooks\/[^\s"']+/gi;
const ROTATED = /^daemon\.log\.(\d{4}-\d{2}-\d{2})$/;

export function redact(text: string, secrets: readonly string[] = []): string {
  let out = text.replace(DISCORD_WEBHOOK, REDACTED).replace(BEARER, `$1${REDACTED}`);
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

type Level = 'info' | 'warn' | 'error';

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
