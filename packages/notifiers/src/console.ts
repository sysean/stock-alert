import type { AlertNotification, Notifier } from '@stock-alert/core';

export type ConsoleSink = (line: string) => void;

export class ConsoleNotifier implements Notifier {
  public readonly id = 'console';

  public readonly kind = 'push';

  private readonly sink: ConsoleSink;

  public constructor(sink: ConsoleSink = console.log) {
    this.sink = sink;
  }

  public async send(message: AlertNotification): Promise<{ ok: true }> {
    const direction = message.direction === 'up' ? 'up' : 'down';
    this.sink(
      `[${message.severity}] ${message.title} ${message.name === undefined ? '' : `${message.name} `}${message.code} price=${message.price} level=${message.level} direction=${direction} firedAt=${message.firedAt}`,
    );
    return { ok: true };
  }

  public async healthcheck(): Promise<void> {
    return undefined;
  }
}
