import { createHmac } from 'node:crypto';
import { expect, it } from 'vitest';
import type { AlertNotification } from '@stock-alert/core';
import { FeishuNotifier } from '../src/feishu.js';
import type { HttpClient, HttpResponse } from '../src/http.js';

const WEBHOOK = 'https://open.feishu.cn/open-apis/bot/v2/hook/0000-test-hook';

const notification: AlertNotification = {
  title: '贵州茅台',
  body: '上涨到 1500 价位，请注意',
  severity: 'alert',
  alertId: 'a',
  eventId: 'e',
  code: '600519.SH',
  price: 1501.2,
  level: 1500,
  direction: 'up',
  firedAt: '2026-10-07T15:00:03+08:00',
};

const clock = { now: () => new Date('2026-10-07T07:00:03.900Z') };

function recordingHttp(response: HttpResponse | (() => Promise<HttpResponse>)) {
  const calls: Array<{ url: string; body: any }> = [];
  const http: HttpClient = {
    post: async (url, body) => {
      calls.push({ url, body });
      return typeof response === 'function' ? response() : response;
    },
  };
  return { http, calls };
}

it('posts an interactive card to the Feishu webhook', async () => {
  const { http, calls } = recordingHttp({ status: 200, body: { code: 0, msg: 'success' } });
  const notifier = new FeishuNotifier({ webhookUrl: WEBHOOK, http, clock, env: {} });
  await expect(notifier.send(notification)).resolves.toEqual({ ok: true });
  expect(calls).toHaveLength(1);
  expect(calls[0]?.url).toBe(WEBHOOK);
  const body = calls[0]?.body;
  expect(body.msg_type).toBe('interactive');
  expect(body.card.header.title).toEqual({ tag: 'plain_text', content: '贵州茅台' });
  expect(body.card.header.template).toBe('red');
  expect(JSON.stringify(body.card.elements)).toContain('上涨到 1500 价位，请注意');
  expect(body).not.toHaveProperty('sign');
});

it('colors down moves green and info messages blue', async () => {
  const { http, calls } = recordingHttp({ status: 200, body: { code: 0 } });
  const notifier = new FeishuNotifier({ webhookUrl: WEBHOOK, http, clock, env: {} });
  await notifier.send({ ...notification, direction: 'down' });
  await notifier.send({ ...notification, severity: 'info' });
  expect(calls.map((call) => call.body.card.header.template)).toEqual(['green', 'blue']);
});

it('signs the request with the configured secret', async () => {
  const { http, calls } = recordingHttp({ status: 200, body: { code: 0 } });
  const notifier = new FeishuNotifier({ webhookUrl: WEBHOOK, secret: 'sign-secret', http, clock, env: {} });
  await notifier.send(notification);
  const timestamp = '1791356403';
  const expected = createHmac('sha256', `${timestamp}\nsign-secret`).update('').digest('base64');
  expect(calls[0]?.body.timestamp).toBe(timestamp);
  expect(calls[0]?.body.sign).toBe(expected);
});

it('reads the webhook and secret from the environment', async () => {
  const { http, calls } = recordingHttp({ status: 200, body: { code: 0 } });
  const notifier = new FeishuNotifier({
    http,
    clock,
    env: { FEISHU_WEBHOOK_URL: WEBHOOK, FEISHU_SECRET: 's' },
  });
  await expect(notifier.send(notification)).resolves.toEqual({ ok: true });
  expect(calls[0]?.url).toBe(WEBHOOK);
  expect(calls[0]?.body.sign).toBeDefined();
});

it('treats a business error code in a 200 response as a failure', async () => {
  const { http } = recordingHttp({ status: 200, body: { code: 19021, msg: 'sign match fail or timestamp is not within one hour from current time' } });
  const notifier = new FeishuNotifier({ webhookUrl: WEBHOOK, http, clock, env: {} });
  await expect(notifier.send(notification)).resolves.toEqual({
    ok: false,
    error: 'Feishu webhook returned code 19021: sign match fail or timestamp is not within one hour from current time',
    retryable: false,
  });
});

it('retries on rate limiting and server errors, not on client errors', async () => {
  const limited = new FeishuNotifier({
    webhookUrl: WEBHOOK,
    http: recordingHttp({ status: 200, body: { code: 9499, msg: 'too many request' } }).http,
    clock,
    env: {},
  });
  await expect(limited.send(notification)).resolves.toMatchObject({ ok: false, retryable: true });
  const server = new FeishuNotifier({ webhookUrl: WEBHOOK, http: recordingHttp({ status: 502 }).http, clock, env: {} });
  await expect(server.send(notification)).resolves.toEqual({
    ok: false,
    error: 'Feishu webhook returned HTTP 502',
    retryable: true,
  });
  const client = new FeishuNotifier({ webhookUrl: WEBHOOK, http: recordingHttp({ status: 400 }).http, clock, env: {} });
  await expect(client.send(notification)).resolves.toMatchObject({ ok: false, retryable: false });
});

it('reports network failures as retryable without leaking the webhook url', async () => {
  const notifier = new FeishuNotifier({
    webhookUrl: WEBHOOK,
    http: recordingHttp(async () => {
      throw new Error(`connect ECONNREFUSED ${WEBHOOK}`);
    }).http,
    clock,
    env: {},
  });
  await expect(notifier.send(notification)).resolves.toEqual({
    ok: false,
    error: 'Feishu webhook request failed',
    retryable: true,
  });
});

it('rejects missing or foreign webhook urls without sending', async () => {
  const { http, calls } = recordingHttp({ status: 200, body: { code: 0 } });
  for (const webhookUrl of [undefined, 'http://open.feishu.cn/open-apis/bot/v2/hook/x', 'https://evil.example/open-apis/bot/v2/hook/x']) {
    const notifier = new FeishuNotifier({ webhookUrl, http, clock, env: {} });
    await expect(notifier.send(notification)).resolves.toMatchObject({ ok: false, retryable: false });
    await expect(notifier.healthcheck()).rejects.toThrow(/webhook url/);
  }
  expect(calls).toHaveLength(0);
  await expect(
    new FeishuNotifier({ webhookUrl: 'https://open.larksuite.com/open-apis/bot/v2/hook/x', http, clock, env: {} }).healthcheck(),
  ).resolves.toBeUndefined();
});
