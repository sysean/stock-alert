import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CliError, EXIT_UNREACHABLE, type CliContext } from './context.js';

export function dataDir(ctx: CliContext): string {
  return join(ctx.home, '.stock-alert');
}

function configuredPort(ctx: CliContext): number {
  const fromEnv = Number(ctx.env.STOCKALERT_PORT);
  if (Number.isInteger(fromEnv) && fromEnv > 0) {
    return fromEnv;
  }
  try {
    const config = JSON.parse(readFileSync(join(dataDir(ctx), 'config.json'), 'utf8')) as {
      port?: unknown;
    };
    if (typeof config.port === 'number') {
      return config.port;
    }
  } catch {
    // no user config
  }
  return 8787;
}

function readToken(ctx: CliContext): string | undefined {
  if (ctx.env.STOCKALERT_API_TOKEN !== undefined) {
    return ctx.env.STOCKALERT_API_TOKEN;
  }
  try {
    return readFileSync(join(dataDir(ctx), 'daemon.token'), 'utf8').trim();
  } catch {
    return undefined;
  }
}

export function daemonTarget(ctx: CliContext): { base: string; token: string } | undefined {
  const token = readToken(ctx);
  return token === undefined
    ? undefined
    : { base: `http://127.0.0.1:${configuredPort(ctx)}`, token };
}

export const UNREACHABLE_HINT = 'daemon is not running. Start it with: stockalert daemon start';

export class ApiClient {
  private readonly ctx: CliContext;

  public constructor(ctx: CliContext) {
    this.ctx = ctx;
  }

  public async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const token = readToken(this.ctx);
    if (token === undefined) {
      throw new CliError(UNREACHABLE_HINT, EXIT_UNREACHABLE);
    }
    let response: Response;
    try {
      response = await this.ctx.fetch(`http://127.0.0.1:${configuredPort(this.ctx)}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new CliError(UNREACHABLE_HINT, EXIT_UNREACHABLE);
    }
    const text = await response.text();
    const parsed: unknown = text === '' ? undefined : JSON.parse(text);
    if (!response.ok) {
      const message =
        typeof parsed === 'object' && parsed !== null && 'error' in parsed
          ? String((parsed as { error: unknown }).error)
          : `request failed (${response.status})`;
      throw new CliError(response.status === 401 ? `unauthorized: ${message}` : message);
    }
    return parsed as T;
  }
}
