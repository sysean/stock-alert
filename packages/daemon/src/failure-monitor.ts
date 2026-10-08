import { MarketDataError, type AlertNotification } from '@stock-alert/core';
import type { AlertEvent } from '@stock-alert/core/storage';

export interface FailureMonitorOptions {
  pollIntervalSec: number;
  maxDelayMs?: number;
  threshold?: number;
  events: { create(input: Omit<AlertEvent, 'id'>): AlertEvent };
  notify: (notification: AlertNotification) => Promise<unknown>;
}

export interface FailureOutcome {
  delayMs: number;
  stop?: boolean;
}

const SYSTEM_CODE = 'system';

export class FailureMonitor {
  private readonly options: FailureMonitorOptions;

  private pollIntervalSec: number;

  private consecutive = 0;

  private streak = 0;

  public constructor(options: FailureMonitorOptions) {
    this.options = options;
    this.pollIntervalSec = options.pollIntervalSec;
  }

  public setPollInterval(seconds: number): void {
    this.pollIntervalSec = seconds;
  }

  public recordSuccess(): void {
    this.consecutive = 0;
    this.streak = 0;
  }

  public async recordFailure(error: unknown, now: Date): Promise<FailureOutcome> {
    const message = error instanceof Error ? error.message : String(error);
    const fatal = error instanceof MarketDataError && error.reason === 'permission';
    this.consecutive += 1;
    this.streak += 1;

    const event = this.options.events.create({
      code: SYSTEM_CODE,
      kind: 'error',
      ts: now.toISOString(),
      message,
    });

    const delayMs = Math.min(
      this.pollIntervalSec * 1000 * 2 ** (this.consecutive - 1),
      this.options.maxDelayMs ?? 300_000,
    );

    if (fatal || this.streak >= (this.options.threshold ?? 3)) {
      this.streak = 0;
      await this.alert(event, now, fatal ? `Polling stopped: ${message}` : message);
    }

    return fatal ? { delayMs, stop: true } : { delayMs };
  }

  private async alert(event: AlertEvent, now: Date, body: string): Promise<void> {
    try {
      // The notification port is alert-shaped; system fields are placeholders.
      await this.options.notify({
        title: 'Market data source failing',
        body,
        severity: 'alert',
        alertId: SYSTEM_CODE,
        eventId: event.id,
        code: SYSTEM_CODE,
        price: 0,
        level: 0,
        direction: 'up',
        firedAt: now.toISOString(),
      });
    } catch {
      // The failure is already recorded as an event; never let alerting break the loop.
    }
  }
}
