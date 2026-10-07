import { describe, expect, it } from 'vitest';
import type { AlertNotification } from '@stock-alert/core';
import type { HttpClient, HttpResponse } from '../src/http.js';
import { DiscordNotifier } from '../src/discord.js';

const webhookUrl = 'https://discord.com/api/webhooks/0/fake-token';
const botToken = 'fake-bot-token';
const channelId = '1234567890';

const notification: AlertNotification = {
  title: 'Price crossed',
  body: 'Moutai crossed the configured level',
  severity: 'alert',
  alertId: 'alert-1',
  eventId: 'event-1',
  code: '600519.SH',
  price: 1501.2,
  level: 1500,
  direction: 'up',
  firedAt: '2026-10-07T15:00:03+08:00',
};

class StubHttp implements HttpClient {
  public readonly requests: Array<{
    url: string;
    body: unknown;
    headers?: Record<string, string>;
  }> = [];

  public constructor(
    private readonly response: HttpResponse | Error = { status: 204 },
  ) {}

  public async post(
    url: string,
    body: unknown,
    headers?: Record<string, string>,
  ): Promise<HttpResponse> {
    this.requests.push({ url, body, headers });
    if (this.response instanceof Error) {
      throw this.response;
    }
    return this.response;
  }
}

describe('DiscordNotifier stock name', () => {
  it('adds the stock name as the first field when present', async () => {
    const http = new StubHttp({ status: 204 });
    const notifier = new DiscordNotifier({ webhookUrl, http });
    await notifier.send({ ...notification, name: '贵州茅台' });
    const embed = (http.requests[0]?.body as { embeds: Array<{ fields: unknown[] }> }).embeds[0];
    expect(embed?.fields[0]).toEqual({ name: 'Name', value: '贵州茅台' });
    expect(embed?.fields[1]).toEqual({ name: 'Code', value: '600519.SH' });
  });
});

describe('DiscordNotifier webhook transport', () => {
  it('posts an embed with notification fields', async () => {
    const http = new StubHttp({ status: 204 });
    const notifier = new DiscordNotifier({ webhookUrl, http });

    await expect(notifier.send(notification)).resolves.toEqual({ ok: true });
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]).toEqual({
      url: webhookUrl,
      body: {
        embeds: [
          expect.objectContaining({
            title: notification.title,
            description: notification.body,
            timestamp: notification.firedAt,
            color: expect.any(Number),
            fields: [
              { name: 'Code', value: '600519.SH' },
              { name: 'Price', value: '1501.2' },
              { name: 'Level', value: '1500' },
              { name: 'Direction', value: 'up' },
              { name: 'Time', value: notification.firedAt },
            ],
          }),
        ],
      },
      headers: { 'content-type': 'application/json' },
    });
  });

  it('falls back to DISCORD_WEBHOOK_URL from the injected environment', async () => {
    const http = new StubHttp({ status: 204 });
    const notifier = new DiscordNotifier({
      env: { DISCORD_WEBHOOK_URL: webhookUrl },
      http,
    });

    await notifier.healthcheck();
    await notifier.send(notification);

    expect(http.requests[0].url).toBe(webhookUrl);
  });

  it('validates the webhook offline and reports missing configuration from send', async () => {
    const http = new StubHttp({ status: 204 });
    const notifier = new DiscordNotifier({ env: {}, http });

    await expect(notifier.healthcheck()).rejects.toThrow('missing webhook url');
    await expect(notifier.send(notification)).resolves.toEqual({
      ok: false,
      error: 'missing webhook url',
      retryable: false,
    });
    expect(http.requests).toHaveLength(0);
  });

  it('reports invalid webhook URLs without exposing the URL', async () => {
    const invalidUrl = 'not-a-url';
    const notifier = new DiscordNotifier({ webhookUrl: invalidUrl });

    await expect(notifier.healthcheck()).rejects.toThrow('invalid webhook url');
    const result = await notifier.send(notification);
    expect(result).toEqual({
      ok: false,
      error: 'invalid webhook url',
      retryable: false,
    });
    expect(JSON.stringify(result)).not.toContain(invalidUrl);
  });

  it.each([
    [400, false],
    [429, true],
    [500, true],
  ])('maps HTTP %s to retryable=%s', async (status, retryable) => {
    const notifier = new DiscordNotifier({
      webhookUrl,
      http: new StubHttp({ status }),
    });

    await expect(notifier.send(notification)).resolves.toEqual({
      ok: false,
      error: `Discord webhook returned HTTP ${status}`,
      retryable,
    });
  });

  it('maps network failures to retryable errors without exposing the URL', async () => {
    const result = await new DiscordNotifier({
      webhookUrl,
      http: new StubHttp(new Error('network timeout')),
    }).send(notification);

    expect(result).toEqual({
      ok: false,
      error: 'Discord webhook request failed',
      retryable: true,
    });
    expect(JSON.stringify(result)).not.toContain(webhookUrl);
  });

  it('rejects unsupported transports instead of falling back', () => {
    expect(() => new DiscordNotifier({ transport: 'carrier-pigeon', webhookUrl })).toThrow(
      'Unsupported Discord transport: carrier-pigeon',
    );
  });

  it('posts the same embed through the bot transport', async () => {
    const http = new StubHttp({ status: 204 });
    const notifier = new DiscordNotifier({
      transport: 'bot',
      token: botToken,
      channelId,
      http,
    });

    await expect(notifier.send(notification)).resolves.toEqual({ ok: true });
    expect(http.requests).toEqual([
      {
        url: `https://discord.com/api/v10/channels/${channelId}/messages`,
        body: {
          embeds: [
            expect.objectContaining({
              title: notification.title,
              description: notification.body,
              timestamp: notification.firedAt,
              fields: expect.arrayContaining([
                { name: 'Code', value: '600519.SH' },
                { name: 'Price', value: '1501.2' },
                { name: 'Level', value: '1500' },
                { name: 'Direction', value: 'up' },
              ]),
            }),
          ],
        },
        headers: {
          Authorization: `Bot ${botToken}`,
          'content-type': 'application/json',
        },
      },
    ]);
  });

  it('falls back to bot credentials from the injected environment', async () => {
    const http = new StubHttp({ status: 204 });
    const notifier = new DiscordNotifier({
      transport: 'bot',
      env: {
        DISCORD_BOT_TOKEN: botToken,
        DISCORD_CHANNEL_ID: channelId,
      },
      http,
    });

    await expect(notifier.healthcheck()).resolves.toBeUndefined();
    await expect(notifier.send(notification)).resolves.toEqual({ ok: true });
    expect(http.requests[0].headers?.Authorization).toBe(`Bot ${botToken}`);
  });

  it('rejects missing bot configuration without sending or leaking the token', async () => {
    const http = new StubHttp({ status: 204 });
    const notifier = new DiscordNotifier({
      transport: 'bot',
      token: botToken,
      env: {},
      http,
    });

    await expect(notifier.healthcheck()).rejects.toThrow('missing channel id');
    const result = await notifier.send(notification);
    expect(result).toEqual({
      ok: false,
      error: 'missing channel id',
      retryable: false,
    });
    expect(JSON.stringify(result)).not.toContain(botToken);
    expect(http.requests).toHaveLength(0);
  });

  it.each([
    [400, false],
    [429, true],
    [500, true],
  ])('maps bot HTTP %s to retryable=%s', async (status, retryable) => {
    const notifier = new DiscordNotifier({
      transport: 'bot',
      token: botToken,
      channelId,
      http: new StubHttp({ status }),
    });

    await expect(notifier.send(notification)).resolves.toEqual({
      ok: false,
      error: `Discord bot returned HTTP ${status}`,
      retryable,
    });
  });

  it('maps bot network failures to retryable errors without leaking the token', async () => {
    const result = await new DiscordNotifier({
      transport: 'bot',
      token: botToken,
      channelId,
      http: new StubHttp(new Error('network timeout')),
    }).send(notification);

    expect(result).toEqual({
      ok: false,
      error: 'Discord bot request failed',
      retryable: true,
    });
    expect(JSON.stringify(result)).not.toContain(botToken);
  });
});
