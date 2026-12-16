import { expect, it } from 'vitest';
import {
  configSchema,
  loadConfig,
  type ConfigFileReader,
} from '../src/config.js';

function reader(files: Record<string, string>): ConfigFileReader {
  return async (path) => {
    const content = files[path];
    if (content === undefined) {
      throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    }
    return content;
  };
}

it('merges user, project, environment, and CLI fields from lowest to highest priority', async () => {
  const config = await loadConfig({
    cwd: '/project',
    home: '/home/tester',
    env: {
      STOCKALERT_POLL_INTERVAL_SEC: '20',
      STOCKALERT_HOST: '127.0.0.2',
      TUSHARE_TOKEN: 'env-tushare-token',
    },
    cliFlags: {
      pollIntervalSec: 5,
      port: 9000,
    },
    readFile: reader({
      '/home/tester/.stock-alert/config.json': JSON.stringify({
        pollIntervalSec: 60,
        host: 'user-host',
        port: 7000,
      }),
      '/project/stock-alert.config.json': JSON.stringify({
        pollIntervalSec: 30,
        port: 8000,
        notifiers: [{ id: 'console' }],
      }),
    }),
  });

  expect(config.pollIntervalSec).toBe(5);
  expect(config.host).toBe('127.0.0.2');
  expect(config.port).toBe(9000);
  expect(config.notifiers).toEqual([{ id: 'console' }]);
  expect(config.secrets.tushareToken).toBe('env-tushare-token');
});

it('reads secrets from environment only and ignores secrets in JSON files', async () => {
  const config = await loadConfig({
    cwd: '/project',
    home: '/home/tester',
    env: {
      DISCORD_WEBHOOK_URL: 'https://discord.example/webhook',
      DISCORD_BOT_TOKEN: 'env-bot-token',
      DISCORD_CHANNEL_ID: 'channel-1',
      FEISHU_WEBHOOK_URL: 'https://open.feishu.cn/open-apis/bot/v2/hook/env-hook',
      FEISHU_SECRET: 'env-feishu-secret',
      STOCKALERT_API_TOKEN: 'api-token',
    },
    readFile: reader({
      '/home/tester/.stock-alert/config.json': JSON.stringify({
        tushareToken: 'file-token',
        discordWebhookUrl: 'file-webhook',
        discordBotToken: 'file-bot',
        discordChannelId: 'file-channel',
        feishuWebhookUrl: 'file-feishu-hook',
        feishuSecret: 'file-feishu-secret',
        apiToken: 'file-api-token',
      }),
      '/project/stock-alert.config.json': JSON.stringify({
        tushareToken: 'project-token',
        discordWebhookUrl: 'project-webhook',
      }),
    }),
  });

  expect(config.secrets).toEqual({
    discordWebhookUrl: 'https://discord.example/webhook',
    discordBotToken: 'env-bot-token',
    discordChannelId: 'channel-1',
    feishuWebhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/env-hook',
    feishuSecret: 'env-feishu-secret',
    apiToken: 'api-token',
  });
});

it('accepts valid direct schema values', () => {
  expect(
    configSchema.parse({
      pollIntervalSec: 10,
      host: '127.0.0.1',
      port: 8787,
      notifiers: [{ id: 'console' }],
      secrets: {},
    }),
  ).toMatchObject({ pollIntervalSec: 10, port: 8787 });
});

it('reports the exact invalid field path', async () => {
  await expect(
    loadConfig({
      cwd: '/project',
      home: '/home/tester',
      cliFlags: {
        pollIntervalSec: 0,
        notifiers: [{ id: '' }],
      },
      env: {},
      readFile: reader({}),
    }),
  ).rejects.toThrow(/pollIntervalSec|notifiers\.0\.id/);
});

it('defaults pollIntervalSec to 30', () => {
  expect(configSchema.parse({}).pollIntervalSec).toBe(30);
});
