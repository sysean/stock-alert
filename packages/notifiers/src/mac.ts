import { execFile } from 'node:child_process';
import type { AlertNotification, Notifier } from '@stock-alert/core';

export type MacExec = (file: string, args: string[]) => Promise<unknown>;

export interface MacNotifierOptions {
  exec?: MacExec;
  platform?: NodeJS.Platform;
}

const defaultExec: MacExec = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 10_000 }, (error) => (error ? reject(error) : resolve(undefined)));
  });

/** Native macOS notification via osascript; text goes in as argv so it can never be parsed as AppleScript. */
export class MacNotifier implements Notifier {
  public readonly id = 'mac';

  public readonly kind = 'push';

  private readonly exec: MacExec;

  private readonly platform: NodeJS.Platform;

  public constructor(options: MacNotifierOptions = {}) {
    this.exec = options.exec ?? defaultExec;
    this.platform = options.platform ?? process.platform;
  }

  public async send(message: AlertNotification): Promise<
    { ok: true } | { ok: false; error: string; retryable: boolean }
  > {
    const sound = message.severity === 'alert' ? ' sound name "Glass"' : '';
    try {
      await this.exec('osascript', [
        '-e',
        'on run argv',
        '-e',
        `display notification (item 2 of argv) with title (item 1 of argv) subtitle (item 3 of argv)${sound}`,
        '-e',
        'end run',
        message.title,
        message.body,
        message.code,
      ]);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: `macOS notification failed: ${error instanceof Error ? error.message : String(error)}`,
        retryable: false,
      };
    }
  }

  public async healthcheck(): Promise<void> {
    if (this.platform !== 'darwin') {
      throw new Error('macOS notifications are only available on macOS');
    }
  }
}
