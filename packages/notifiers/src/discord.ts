import type { AlertNotification, Notifier } from '@stock-alert/core';
import {
  defaultHttpClient,
  type HttpClient,
} from './http.js';

export interface DiscordClock {
  now(): Date;
}

export interface DiscordNotifierOptions {
  transport?: 'webhook' | string;
  webhookUrl?: string;
  token?: string;
  channelId?: string;
  env?: Record<string, string | undefined>;
  http?: HttpClient;
  clock?: DiscordClock;
}

interface DiscordEmbed {
  title: string;
  description: string;
  timestamp: string;
  color: number;
  fields: Array<{ name: string; value: string }>;
}

const defaultEnvironment = (): Record<string, string | undefined> => process.env;

const DISCORD_HOSTS = ['discord.com', 'discordapp.com'];

function validateWebhookUrl(url: string | undefined): string | undefined {
  if (url === undefined || url.trim() === '') {
    return 'missing webhook url';
  }
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const knownHost = DISCORD_HOSTS.some(
      (candidate) => host === candidate || host.endsWith(`.${candidate}`),
    );
    if (parsed.protocol !== 'https:' || !knownHost || !parsed.pathname.includes('/api/webhooks/')) {
      return 'invalid webhook url';
    }
  } catch {
    return 'invalid webhook url';
  }
  return undefined;
}

function colorFor(message: AlertNotification): number {
  if (message.severity === 'alert') {
    return message.direction === 'up' ? 0x2ecc71 : 0xe74c3c;
  }
  return 0x3498db;
}

function toEmbed(message: AlertNotification): DiscordEmbed {
  return {
    title: message.title,
    description: message.body,
    timestamp: message.firedAt,
    color: colorFor(message),
    fields: [
      ...(message.name === undefined ? [] : [{ name: 'Name', value: message.name }]),
      { name: 'Code', value: message.code },
      { name: 'Price', value: String(message.price) },
      { name: 'Level', value: String(message.level) },
      { name: 'Direction', value: message.direction },
      { name: 'Time', value: message.firedAt },
    ],
  };
}

export class DiscordNotifier implements Notifier {
  public readonly id = 'discord';

  public readonly kind = 'push';

  private readonly webhookUrl: string | undefined;

  private readonly botToken: string | undefined;

  private readonly channelId: string | undefined;

  private readonly transport: 'webhook' | 'bot';

  private readonly http: HttpClient;

  public constructor(options: DiscordNotifierOptions = {}) {
    const transport = options.transport ?? 'webhook';
    if (transport !== 'webhook' && transport !== 'bot') {
      throw new Error(`Unsupported Discord transport: ${transport}`);
    }
    const environment = options.env ?? defaultEnvironment();
    this.transport = transport;
    this.webhookUrl = options.webhookUrl ?? environment.DISCORD_WEBHOOK_URL;
    this.botToken = options.token ?? environment.DISCORD_BOT_TOKEN;
    this.channelId = options.channelId ?? environment.DISCORD_CHANNEL_ID;
    this.http = options.http ?? defaultHttpClient;
  }

  private configurationError(): string | undefined {
    if (this.transport === 'webhook') {
      return validateWebhookUrl(this.webhookUrl);
    }

    if (this.botToken === undefined || this.botToken.trim() === '') {
      return 'missing bot token';
    }
    if (this.channelId === undefined || this.channelId.trim() === '') {
      return 'missing channel id';
    }
    if (!/^\d+$/.test(this.channelId)) {
      return 'invalid channel id';
    }
    return undefined;
  }

  private requestTarget(): {
    url: string;
    headers: Record<string, string>;
    errorPrefix: 'webhook' | 'bot';
  } {
    if (this.transport === 'webhook') {
      return {
        url: this.webhookUrl as string,
        headers: { 'content-type': 'application/json' },
        errorPrefix: 'webhook',
      };
    }

    return {
      url: `https://discord.com/api/v10/channels/${this.channelId as string}/messages`,
      headers: {
        Authorization: `Bot ${this.botToken as string}`,
        'content-type': 'application/json',
      },
      errorPrefix: 'bot',
    };
  }

  public async send(
    message: AlertNotification,
  ): Promise<{ ok: true } | { ok: false; error: string; retryable: boolean }> {
    const validationError = this.configurationError();
    if (validationError !== undefined) {
      return { ok: false, error: validationError, retryable: false };
    }

    const target = this.requestTarget();
    try {
      const response = await this.http.post(
        target.url,
        { embeds: [toEmbed(message)] },
        target.headers,
      );
      if (response.status >= 200 && response.status < 300) {
        return { ok: true };
      }
      return {
        ok: false,
        error: `Discord ${target.errorPrefix} returned HTTP ${response.status}`,
        retryable: response.status >= 500 || response.status === 429,
      };
    } catch {
      return {
        ok: false,
        error: `Discord ${target.errorPrefix} request failed`,
        retryable: true,
      };
    }
  }

  public async healthcheck(): Promise<void> {
    const validationError = this.configurationError();
    if (validationError !== undefined) {
      throw new Error(validationError);
    }
  }
}
