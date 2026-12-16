import { createHmac } from 'node:crypto';
import type { AlertNotification, Notifier } from '@stock-alert/core';
import { defaultHttpClient, type HttpClient } from './http.js';

export interface FeishuClock {
  now(): Date;
}

export interface FeishuNotifierOptions {
  /** Custom bot webhook, `https://open.feishu.cn/open-apis/bot/v2/hook/...` (or open.larksuite.com). */
  webhookUrl?: string;
  /** Signing secret, when the bot has "signature verification" turned on. */
  secret?: string;
  env?: Record<string, string | undefined>;
  http?: HttpClient;
  clock?: FeishuClock;
}

type SendResult = { ok: true } | { ok: false; error: string; retryable: boolean };

const FEISHU_HOSTS = ['open.feishu.cn', 'open.larksuite.com'];
const HOOK_PATH = '/open-apis/bot/v2/hook/';
// Feishu answers "too many requests" with HTTP 200 and this code.
const RATE_LIMITED = 9499;

const defaultClock: FeishuClock = { now: () => new Date() };

function validateWebhookUrl(url: string | undefined): string | undefined {
  if (url === undefined || url.trim() === '') {
    return 'missing webhook url';
  }
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol !== 'https:' ||
      !FEISHU_HOSTS.includes(parsed.hostname.toLowerCase()) ||
      !parsed.pathname.startsWith(HOOK_PATH)
    ) {
      return 'invalid webhook url';
    }
  } catch {
    return 'invalid webhook url';
  }
  return undefined;
}

/** A-share convention: red for up, green for down. */
function templateFor(message: AlertNotification): 'red' | 'green' | 'blue' {
  if (message.severity !== 'alert') {
    return 'blue';
  }
  return message.direction === 'up' ? 'red' : 'green';
}

function sign(timestamp: string, secret: string): string {
  return createHmac('sha256', `${timestamp}\n${secret}`).update('').digest('base64');
}

function businessCode(body: unknown): { code: number; msg: string } | undefined {
  if (typeof body !== 'object' || body === null) {
    return undefined;
  }
  const record = body as Record<string, unknown>;
  const code = typeof record.code === 'number' ? record.code : record.StatusCode;
  if (typeof code !== 'number') {
    return undefined;
  }
  const msg = typeof record.msg === 'string' ? record.msg : typeof record.StatusMessage === 'string' ? record.StatusMessage : '';
  return { code, msg };
}

/** Feishu (Lark) custom bot, posted as an interactive card. */
export class FeishuNotifier implements Notifier {
  public readonly id = 'feishu';

  public readonly kind = 'push';

  private readonly webhookUrl: string | undefined;

  private readonly secret: string | undefined;

  private readonly http: HttpClient;

  private readonly clock: FeishuClock;

  public constructor(options: FeishuNotifierOptions = {}) {
    const environment = options.env ?? process.env;
    this.webhookUrl = options.webhookUrl ?? environment.FEISHU_WEBHOOK_URL;
    const secret = options.secret ?? environment.FEISHU_SECRET;
    this.secret = secret === undefined || secret.trim() === '' ? undefined : secret;
    this.http = options.http ?? defaultHttpClient;
    this.clock = options.clock ?? defaultClock;
  }

  private payload(message: AlertNotification): Record<string, unknown> {
    const card = {
      config: { wide_screen_mode: true },
      header: {
        template: templateFor(message),
        title: { tag: 'plain_text', content: message.title },
      },
      elements: [{ tag: 'div', text: { tag: 'plain_text', content: message.body } }],
    };
    if (this.secret === undefined) {
      return { msg_type: 'interactive', card };
    }
    const timestamp = String(Math.floor(this.clock.now().getTime() / 1000));
    return { timestamp, sign: sign(timestamp, this.secret), msg_type: 'interactive', card };
  }

  public async send(message: AlertNotification): Promise<SendResult> {
    const validationError = validateWebhookUrl(this.webhookUrl);
    if (validationError !== undefined) {
      return { ok: false, error: validationError, retryable: false };
    }

    let response;
    try {
      response = await this.http.post(this.webhookUrl as string, this.payload(message));
    } catch {
      return { ok: false, error: 'Feishu webhook request failed', retryable: true };
    }

    if (response.status < 200 || response.status >= 300) {
      return {
        ok: false,
        error: `Feishu webhook returned HTTP ${response.status}`,
        retryable: response.status >= 500 || response.status === 429,
      };
    }
    const result = businessCode(response.body);
    if (result !== undefined && result.code !== 0) {
      return {
        ok: false,
        error: `Feishu webhook returned code ${result.code}${result.msg === '' ? '' : `: ${result.msg}`}`,
        retryable: result.code === RATE_LIMITED,
      };
    }
    return { ok: true };
  }

  public async healthcheck(): Promise<void> {
    const validationError = validateWebhookUrl(this.webhookUrl);
    if (validationError !== undefined) {
      throw new Error(validationError);
    }
  }
}
