import { execFile } from 'node:child_process';
import type { AlertNotification, Notifier } from '@stock-alert/core';

/** Runs `file args` with `env` added to the inherited environment. */
export type WindowsExec = (
  file: string,
  args: string[],
  env: Record<string, string>,
) => Promise<unknown>;

export interface WindowsNotifierOptions {
  exec?: WindowsExec;
  platform?: NodeJS.Platform;
}

const defaultExec: WindowsExec = (file, args, env) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: 15_000, windowsHide: true, env: { ...process.env, ...env } },
      (error, _stdout, stderr) => {
        if (error === null) {
          resolve(undefined);
          return;
        }
        // error.message would repeat the whole encoded command; stderr says what went wrong.
        const reason = String(stderr).trim().split(/\r?\n/)[0];
        reject(new Error(reason || (error.killed ? 'powershell timed out' : `powershell exited with ${String(error.code)}`)));
      },
    );
  });

// PowerShell's registered AppUserModelID, so the toast shows without installing a shortcut.
const APP_ID = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';

/**
 * The text is read from environment variables and inserted with CreateTextNode,
 * so it is never parsed as PowerShell or as toast XML.
 */
function toastScript(silent: boolean): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
    '$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)',
    "$texts = $xml.GetElementsByTagName('text')",
    '$texts.Item(0).AppendChild($xml.CreateTextNode($env:STOCKALERT_TOAST_TITLE)) | Out-Null',
    '$texts.Item(1).AppendChild($xml.CreateTextNode($env:STOCKALERT_TOAST_BODY)) | Out-Null',
    ...(silent
      ? [
          "$audio = $xml.CreateElement('audio')",
          "$audio.SetAttribute('silent', 'true')",
          "$xml.SelectSingleNode('/toast').AppendChild($audio) | Out-Null",
        ]
      : []),
    '$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)',
    `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${APP_ID}').Show($toast)`,
  ].join('\n');
}

/** Native Windows toast notification via Windows PowerShell and the WinRT toast API. */
export class WindowsNotifier implements Notifier {
  public readonly id = 'windows';

  public readonly kind = 'push';

  private readonly exec: WindowsExec;

  private readonly platform: NodeJS.Platform;

  public constructor(options: WindowsNotifierOptions = {}) {
    this.exec = options.exec ?? defaultExec;
    this.platform = options.platform ?? process.platform;
  }

  public async send(message: AlertNotification): Promise<
    { ok: true } | { ok: false; error: string; retryable: boolean }
  > {
    const encoded = Buffer.from(toastScript(message.severity !== 'alert'), 'utf16le').toString('base64');
    try {
      await this.exec(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { STOCKALERT_TOAST_TITLE: message.title, STOCKALERT_TOAST_BODY: message.body },
      );
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: `Windows notification failed: ${error instanceof Error ? error.message : String(error)}`,
        retryable: false,
      };
    }
  }

  public async healthcheck(): Promise<void> {
    if (this.platform !== 'win32') {
      throw new Error('Windows notifications are only available on Windows');
    }
  }
}
