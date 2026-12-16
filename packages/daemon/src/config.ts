import { z } from 'zod';

export interface ConfigFileReader {
  (path: string): Promise<string>;
}

export interface LoadConfigOptions {
  cliFlags?: Record<string, unknown>;
  env?: Record<string, string | undefined>;
  cwd?: string;
  home?: string;
  readFile?: ConfigFileReader;
}

const notifierSchema = z.object({
  id: z.string().min(1),
}).passthrough();

const secretsSchema = z.object({
  tushareToken: z.string().optional(),
  discordWebhookUrl: z.string().optional(),
  discordBotToken: z.string().optional(),
  discordChannelId: z.string().optional(),
  feishuWebhookUrl: z.string().optional(),
  feishuSecret: z.string().optional(),
  apiToken: z.string().optional(),
});

export const configSchema = z.object({
  pollIntervalSec: z.number().int().positive().default(30),
  host: z.string().min(1).default('127.0.0.1'),
  port: z.number().int().positive().default(8787),
  notifiers: z.array(notifierSchema).default([{ id: 'console' }]),
  secrets: secretsSchema.default({}),
}).passthrough();

export type DaemonConfig = z.infer<typeof configSchema>;

const secretKeys = new Set([
  'tushareToken',
  'discordWebhookUrl',
  'discordBotToken',
  'discordChannelId',
  'feishuWebhookUrl',
  'feishuSecret',
  'apiToken',
  'TUSHARE_TOKEN',
  'DISCORD_WEBHOOK_URL',
  'DISCORD_BOT_TOKEN',
  'DISCORD_CHANNEL_ID',
  'FEISHU_WEBHOOK_URL',
  'FEISHU_SECRET',
  'STOCKALERT_API_TOKEN',
]);

function removeSecrets(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(removeSecrets);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !secretKeys.has(key))
      .map(([key, entry]) => [key, removeSecrets(entry)]),
  );
}

function parseJson(content: string, path: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(content);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('configuration must be a JSON object');
    }
    return removeSecrets(value) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`Invalid JSON in ${path}`);
    }
    throw new Error(`Invalid configuration in ${path}: ${String(error)}`);
  }
}

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

async function readOptional(
  readFile: ConfigFileReader,
  path: string,
): Promise<Record<string, unknown>> {
  try {
    return parseJson(await readFile(path), path);
  } catch (error) {
    if (isMissingFile(error)) {
      return {};
    }
    throw error;
  }
}

function parseEnvNumber(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isNaN(parsed) ? Number.NaN : parsed;
}

function envConfig(env: Record<string, string | undefined>): Record<string, unknown> {
  return {
    ...(parseEnvNumber(env.STOCKALERT_POLL_INTERVAL_SEC) === undefined
      ? {}
      : { pollIntervalSec: parseEnvNumber(env.STOCKALERT_POLL_INTERVAL_SEC) }),
    ...(env.STOCKALERT_HOST === undefined ? {} : { host: env.STOCKALERT_HOST }),
    ...(parseEnvNumber(env.STOCKALERT_PORT) === undefined
      ? {}
      : { port: parseEnvNumber(env.STOCKALERT_PORT) }),
    secrets: {
      ...(env.TUSHARE_TOKEN === undefined ? {} : { tushareToken: env.TUSHARE_TOKEN }),
      ...(env.DISCORD_WEBHOOK_URL === undefined
        ? {}
        : { discordWebhookUrl: env.DISCORD_WEBHOOK_URL }),
      ...(env.DISCORD_BOT_TOKEN === undefined
        ? {}
        : { discordBotToken: env.DISCORD_BOT_TOKEN }),
      ...(env.DISCORD_CHANNEL_ID === undefined
        ? {}
        : { discordChannelId: env.DISCORD_CHANNEL_ID }),
      ...(env.FEISHU_WEBHOOK_URL === undefined
        ? {}
        : { feishuWebhookUrl: env.FEISHU_WEBHOOK_URL }),
      ...(env.FEISHU_SECRET === undefined ? {} : { feishuSecret: env.FEISHU_SECRET }),
      ...(env.STOCKALERT_API_TOKEN === undefined
        ? {}
        : { apiToken: env.STOCKALERT_API_TOKEN }),
    },
  };
}

function merge(
  ...values: Array<Record<string, unknown>>
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const value of values) {
    for (const [key, entry] of Object.entries(value)) {
      if (
        key === 'secrets' &&
        typeof entry === 'object' &&
        entry !== null &&
        !Array.isArray(entry)
      ) {
        result.secrets = {
          ...((result.secrets as Record<string, unknown> | undefined) ?? {}),
          ...(entry as Record<string, unknown>),
        };
      } else if (entry !== undefined) {
        result[key] = entry;
      }
    }
  }
  return result;
}

function validationError(error: z.ZodError): Error {
  const paths = error.issues.map((issue) => {
    const path = issue.path.map(String).join('.');
    return path === '' ? issue.message : `${path}: ${issue.message}`;
  });
  return new Error(paths.join('; '));
}

export async function loadConfig(options: LoadConfigOptions = {}): Promise<DaemonConfig> {
  const cwd = options.cwd ?? process.cwd();
  const home = options.home ?? process.env.HOME ?? '';
  const env = options.env ?? process.env;
  const readFile = options.readFile ?? (async (path: string) => {
    const { readFile: read } = await import('node:fs/promises');
    return read(path, 'utf8');
  });
  const user = await readOptional(readFile, `${home}/.stock-alert/config.json`);
  const project = await readOptional(readFile, `${cwd}/stock-alert.config.json`);
  const merged = merge(user, project, envConfig(env), options.cliFlags ?? {});
  const result = configSchema.safeParse(merged);
  if (!result.success) {
    throw validationError(result.error);
  }
  return result.data;
}
