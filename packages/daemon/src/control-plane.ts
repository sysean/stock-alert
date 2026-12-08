import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { dirname } from 'node:path';
import type {
  WatchlistEntry,
  WatchlistInput,
} from '@stock-alert/core/storage';

export interface ControlPlaneStatus {
  uptime: number;
  pid: number;
  pollIntervalSec: number;
  marketOpen: boolean;
  counts: {
    watchlist: number;
    alerts: number;
  };
}

export interface WatchlistStore {
  list(): WatchlistEntry[] | Promise<WatchlistEntry[]>;
  add(input: WatchlistInput): WatchlistEntry | Promise<WatchlistEntry>;
  remove(code: string): boolean | Promise<boolean>;
  setPinned(code: string, pinned: boolean): boolean | Promise<boolean>;
}

export interface ControlPlaneEvents {
  listRecent(limit: number): unknown[] | Promise<unknown[]>;
}

export type Provider<T> = T | (() => T | Promise<T>);

async function resolveProvider<T>(provider: Provider<T>): Promise<T> {
  return typeof provider === 'function' ? (provider as () => T | Promise<T>)() : provider;
}

export interface ControlPlaneDeps {
  status: Provider<ControlPlaneStatus>;
  quotes: Provider<unknown[]>;
  watchlist: WatchlistStore;
  alerts: Provider<unknown[]>;
  events: ControlPlaneEvents;
  channels: Provider<unknown[]>;
  onReload?: () => void | Promise<void>;
  onShutdown?: () => void | Promise<void>;
  onAlertTest?: (id: string, body?: unknown) => unknown | Promise<unknown>;
  onChannelTest?: (id: string, body?: unknown) => unknown | Promise<unknown>;
  onCreateAlert?: (input: unknown) => unknown | Promise<unknown>;
  onUpdateAlert?: (id: string, patch: unknown) => unknown | Promise<unknown>;
  onDeleteAlert?: (id: string) => unknown | Promise<unknown>;
  logs?: (limit: number, level?: 'info' | 'warn' | 'error') => unknown[] | Promise<unknown[]>;
  onUpdateSettings?: (body: unknown) => unknown | Promise<unknown>;
  onLookupSymbol?: (code: string) => unknown | Promise<unknown>;
  /** Dashboard header: index quotes plus whole-market up/down and limit counts. */
  overview?: Provider<unknown>;
  /** Concept boards (BK codes) matching a search term, for the add dialog. */
  onSearchBoards?: (query: string) => unknown | Promise<unknown>;
  /** Intraday sparkline series for the requested codes. */
  onIntraday?: (codes: string[]) => unknown | Promise<unknown>;
}

export interface EnsureApiTokenOptions {
  apiToken?: string;
}

export interface ControlPlaneOptions {
  tokenFile: string;
  host?: string;
  port?: number;
  apiToken?: string;
}

function isNodeError(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}

function readTokenFile(path: string): string | undefined {
  try {
    const token = readFileSync(path, 'utf8').trim();
    if (token.length === 0) {
      return undefined;
    }
    chmodSync(path, 0o600);
    return token;
  } catch (error) {
    if (isNodeError(error, 'ENOENT')) {
      return undefined;
    }
    throw error;
  }
}

export function ensureApiToken(
  path: string,
  options: EnsureApiTokenOptions = {},
): string {
  if (options.apiToken !== undefined) {
    return options.apiToken;
  }

  const existing = readTokenFile(path);
  if (existing !== undefined) {
    return existing;
  }

  mkdirSync(dirname(path), { recursive: true });
  const token = randomBytes(32).toString('hex');
  try {
    writeFileSync(path, `${token}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  } catch (error) {
    if (!isNodeError(error, 'EEXIST')) {
      throw error;
    }
    const raced = readTokenFile(path);
    if (raced !== undefined) {
      return raced;
    }
    writeFileSync(path, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  }
  chmodSync(path, 0o600);
  return token;
}

function constantTimeTokenMatch(actual: string, expected: string): boolean {
  const actualHash = createHash('sha256').update(actual).digest();
  const expectedHash = createHash('sha256').update(expected).digest();
  return timingSafeEqual(actualHash, expectedHash);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class ControlPlaneError extends Error {
  public readonly status: number;

  public constructor(status: number, message: string) {
    super(message);
    this.name = 'ControlPlaneError';
    this.status = status;
  }
}

class HttpError extends Error {
  public readonly status: number;

  public readonly body: Record<string, unknown>;

  public constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.body = { error: message };
  }
}

type Route =
  | { name: 'health'; methods: readonly ['GET'] }
  | { name: 'status'; methods: readonly ['GET'] }
  | { name: 'quotes'; methods: readonly ['GET'] }
  | { name: 'watchlist'; methods: readonly ['GET', 'POST'] }
  | { name: 'watchlist-item'; methods: readonly ['DELETE', 'PATCH']; value: string }
  | { name: 'alerts'; methods: readonly ['GET', 'POST'] }
  | {
      name: 'alert-item';
      methods: readonly ['PATCH', 'DELETE'];
      value: string;
    }
  | { name: 'alert-test'; methods: readonly ['POST']; value: string }
  | { name: 'symbol'; methods: readonly ['GET']; value: string }
  | { name: 'overview'; methods: readonly ['GET'] }
  | { name: 'boards'; methods: readonly ['GET'] }
  | { name: 'intraday'; methods: readonly ['GET'] }
  | { name: 'events'; methods: readonly ['GET'] }
  | { name: 'logs'; methods: readonly ['GET'] }
  | { name: 'channels'; methods: readonly ['GET'] }
  | { name: 'channel-test'; methods: readonly ['POST']; value: string }
  | { name: 'settings'; methods: readonly ['PATCH'] }
  | { name: 'reload'; methods: readonly ['POST'] }
  | { name: 'shutdown'; methods: readonly ['POST'] };

function singlePathValue(pathname: string, prefix: string): string | undefined {
  if (!pathname.startsWith(prefix)) {
    return undefined;
  }
  const value = pathname.slice(prefix.length);
  if (value.length === 0 || value.includes('/')) {
    return undefined;
  }
  return decodeURIComponent(value);
}

function routeFor(pathname: string): Route | undefined {
  if (pathname === '/health') {
    return { name: 'health', methods: ['GET'] };
  }
  if (pathname === '/status') {
    return { name: 'status', methods: ['GET'] };
  }
  if (pathname === '/quotes') {
    return { name: 'quotes', methods: ['GET'] };
  }
  if (pathname === '/watchlist') {
    return { name: 'watchlist', methods: ['GET', 'POST'] };
  }
  if (pathname === '/alerts') {
    return { name: 'alerts', methods: ['GET', 'POST'] };
  }
  if (pathname === '/events') {
    return { name: 'events', methods: ['GET'] };
  }
  if (pathname === '/logs') {
    return { name: 'logs', methods: ['GET'] };
  }
  if (pathname === '/channels') {
    return { name: 'channels', methods: ['GET'] };
  }
  if (pathname === '/overview') {
    return { name: 'overview', methods: ['GET'] };
  }
  if (pathname === '/boards') {
    return { name: 'boards', methods: ['GET'] };
  }
  if (pathname === '/intraday') {
    return { name: 'intraday', methods: ['GET'] };
  }
  if (pathname === '/settings') {
    return { name: 'settings', methods: ['PATCH'] };
  }
  if (pathname === '/daemon/reload') {
    return { name: 'reload', methods: ['POST'] };
  }
  if (pathname === '/daemon/shutdown') {
    return { name: 'shutdown', methods: ['POST'] };
  }

  const watchlistCode = singlePathValue(pathname, '/watchlist/');
  if (watchlistCode !== undefined) {
    return { name: 'watchlist-item', methods: ['DELETE', 'PATCH'], value: watchlistCode };
  }

  const symbolCode = singlePathValue(pathname, '/symbols/');
  if (symbolCode !== undefined) {
    return { name: 'symbol', methods: ['GET'], value: symbolCode };
  }

  const alertTestMatch = /^\/alerts\/([^/]+)\/test$/.exec(pathname);
  if (alertTestMatch !== null) {
    return {
      name: 'alert-test',
      methods: ['POST'],
      value: decodeURIComponent(alertTestMatch[1]),
    };
  }

  const alertId = singlePathValue(pathname, '/alerts/');
  if (alertId !== undefined) {
    return { name: 'alert-item', methods: ['PATCH', 'DELETE'], value: alertId };
  }

  const channelTestMatch = /^\/channels\/([^/]+)\/test$/.exec(pathname);
  if (channelTestMatch !== null) {
    return {
      name: 'channel-test',
      methods: ['POST'],
      value: decodeURIComponent(channelTestMatch[1]),
    };
  }

  return undefined;
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload).toString(),
    ...extraHeaders,
  });
  response.end(payload);
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (text.length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

function bodyOrOk(value: unknown): unknown {
  return value === undefined ? { ok: true } : value;
}

function decodeRoute(pathname: string): Route | undefined {
  try {
    return routeFor(pathname);
  } catch (error) {
    if (error instanceof URIError) {
      throw new HttpError(400, 'Invalid path');
    }
    throw error;
  }
}

export class ControlPlaneServer {
  public readonly token: string;

  public readonly server: Server;

  private readonly deps: ControlPlaneDeps;

  private readonly host: string;

  private readonly port: number;

  private listenPromise?: Promise<void>;

  private closePromise?: Promise<void>;

  public constructor(deps: ControlPlaneDeps, options: ControlPlaneOptions) {
    this.deps = deps;
    this.host = options.host ?? '127.0.0.1';
    if (this.host !== '127.0.0.1') {
      throw new Error('Control plane must bind to 127.0.0.1');
    }
    this.port = options.port ?? 8787;
    this.token = ensureApiToken(options.tokenFile, { apiToken: options.apiToken });
    this.server = createServer((request, response) => {
      void this.handle(request, response).catch((error: unknown) => {
        if (!response.headersSent) {
          sendJson(response, 500, { error: 'Internal Server Error' });
        } else {
          response.destroy(error instanceof Error ? error : undefined);
        }
      });
    });
  }

  public listen(port = this.port): Promise<void> {
    if (this.server.listening) {
      return Promise.resolve();
    }
    if (this.listenPromise !== undefined) {
      return this.listenPromise;
    }

    this.listenPromise = new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        this.server.off('listening', onListening);
        this.listenPromise = undefined;
        reject(error);
      };
      const onListening = (): void => {
        this.server.off('error', onError);
        resolve();
      };
      this.server.once('error', onError);
      this.server.once('listening', onListening);
      this.server.listen({ host: this.host, port });
    });
    return this.listenPromise;
  }

  public close(): Promise<void> {
    if (!this.server.listening) {
      return Promise.resolve();
    }
    if (this.closePromise !== undefined) {
      return this.closePromise;
    }

    this.closePromise = new Promise<void>((resolve, reject) => {
      this.server.close((error?: Error) => {
        this.closePromise = undefined;
        this.listenPromise = undefined;
        if (error !== undefined) {
          reject(error);
          return;
        }
        resolve();
      });
    });
    return this.closePromise;
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!this.isAuthorized(request)) {
      sendJson(response, 401, { error: 'Unauthorized' }, { 'WWW-Authenticate': 'Bearer' });
      return;
    }

    let url: URL;
    try {
      url = new URL(request.url ?? '/', 'http://127.0.0.1');
    } catch {
      sendJson(response, 400, { error: 'Bad Request' });
      return;
    }

    const route = decodeRoute(url.pathname);
    if (route === undefined) {
      sendJson(response, 404, { error: 'Not Found' });
      return;
    }
    const method = request.method ?? '';
    if (!route.methods.includes(method as never)) {
      sendJson(response, 405, { error: 'Method Not Allowed' });
      return;
    }

    try {
      const body = route.name === 'watchlist' && method === 'POST'
        ? await readJsonBody(request)
        : route.name === 'alerts' && method === 'POST'
          ? await readJsonBody(request)
          : route.name === 'alert-item' && method === 'PATCH'
            ? await readJsonBody(request)
            : route.name === 'settings' || (route.name === 'watchlist-item' && method === 'PATCH')
              ? await readJsonBody(request)
              : route.name === 'alert-test' || route.name === 'channel-test'
              ? await readJsonBody(request)
              : undefined;
      await this.dispatch(route, method, url, body, response);
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(response, error.status, error.body);
        return;
      }
      if (error instanceof ControlPlaneError) {
        sendJson(response, error.status, { error: error.message });
        return;
      }
      sendJson(response, 500, { error: 'Internal Server Error' });
    }
  }

  private isAuthorized(request: IncomingMessage): boolean {
    const header = request.headers.authorization;
    if (header === undefined) {
      return false;
    }
    const separator = header.indexOf(' ');
    if (separator <= 0 || header.slice(0, separator).toLowerCase() !== 'bearer') {
      return false;
    }
    const token = header.slice(separator + 1);
    return token.length > 0 && constantTimeTokenMatch(token, this.token);
  }

  private async dispatch(
    route: Route,
    method: string,
    url: URL,
    body: unknown,
    response: ServerResponse,
  ): Promise<void> {
    switch (route.name) {
      case 'health':
        sendJson(response, 200, { ok: true });
        return;
      case 'status':
        sendJson(response, 200, await resolveProvider(this.deps.status));
        return;
      case 'quotes':
        sendJson(response, 200, await resolveProvider(this.deps.quotes));
        return;
      case 'watchlist':
        if (method === 'GET') {
          sendJson(response, 200, await this.deps.watchlist.list());
          return;
        }
        sendJson(response, 200, await this.deps.watchlist.add(this.watchlistInput(body)));
        return;
      case 'watchlist-item': {
        if (method === 'PATCH') {
          const pinned = isRecord(body) ? body.pinned : undefined;
          if (typeof pinned !== 'boolean') {
            throw new HttpError(400, 'pinned must be true or false');
          }
          if (!(await this.deps.watchlist.setPinned(route.value, pinned))) {
            throw new HttpError(404, `not in watchlist: ${route.value}`);
          }
          sendJson(response, 200, { code: route.value, pinned });
          return;
        }
        sendJson(response, 200, { ok: await this.deps.watchlist.remove(route.value) });
        return;
      }
      case 'alerts':
        if (method === 'GET') {
          sendJson(response, 200, await resolveProvider(this.deps.alerts));
          return;
        }
        sendJson(response, 200, await this.callAlertMutation(this.deps.onCreateAlert, body));
        return;
      case 'alert-item':
        if (method === 'PATCH') {
          sendJson(
            response,
            200,
            await this.callAlertMutation(this.deps.onUpdateAlert, route.value, body),
          );
          return;
        }
        sendJson(
          response,
          200,
          await this.callAlertMutation(this.deps.onDeleteAlert, route.value),
        );
        return;
      case 'alert-test':
        sendJson(response, 200, bodyOrOk(await this.callOptionalTest(this.deps.onAlertTest, route.value, body)));
        return;
      case 'symbol':
        if (this.deps.onLookupSymbol === undefined) {
          throw new HttpError(501, 'Not Implemented');
        }
        sendJson(response, 200, await this.deps.onLookupSymbol(route.value));
        return;
      case 'overview':
        if (this.deps.overview === undefined) {
          throw new HttpError(501, 'Not Implemented');
        }
        sendJson(response, 200, await resolveProvider(this.deps.overview));
        return;
      case 'intraday':
        if (this.deps.onIntraday === undefined) {
          throw new HttpError(501, 'Not Implemented');
        }
        sendJson(
          response,
          200,
          await this.deps.onIntraday(
            (url.searchParams.get('codes') ?? '')
              .split(',')
              .map((code) => code.trim())
              .filter((code) => code !== ''),
          ),
        );
        return;
      case 'boards':
        if (this.deps.onSearchBoards === undefined) {
          throw new HttpError(501, 'Not Implemented');
        }
        sendJson(
          response,
          200,
          await this.deps.onSearchBoards(url.searchParams.get('q') ?? ''),
        );
        return;
      case 'events': {
        const limit = this.eventLimit(url.searchParams.get('limit'));
        sendJson(response, 200, await this.deps.events.listRecent(limit));
        return;
      }
      case 'logs': {
        if (this.deps.logs === undefined) {
          throw new HttpError(501, 'Not Implemented');
        }
        const level = url.searchParams.get('level') ?? undefined;
        if (level !== undefined && !['info', 'warn', 'error'].includes(level)) {
          throw new HttpError(400, 'Invalid level');
        }
        const limit = Math.min(this.eventLimit(url.searchParams.get('limit'), 200), 1000);
        sendJson(response, 200, await this.deps.logs(limit, level as 'info' | 'warn' | 'error' | undefined));
        return;
      }
      case 'channels':
        sendJson(response, 200, await resolveProvider(this.deps.channels));
        return;
      case 'channel-test':
        sendJson(
          response,
          200,
          bodyOrOk(await this.callOptionalTest(this.deps.onChannelTest, route.value, body)),
        );
        return;
      case 'settings':
        if (this.deps.onUpdateSettings === undefined) {
          throw new HttpError(501, 'Not Implemented');
        }
        sendJson(response, 200, await this.deps.onUpdateSettings(body));
        return;
      case 'reload':
        await this.deps.onReload?.();
        sendJson(response, 200, { ok: true });
        return;
      case 'shutdown':
        await this.deps.onShutdown?.();
        sendJson(response, 200, { ok: true });
        return;
      default: {
        const exhaustive: never = route;
        void exhaustive;
      }
    }
  }

  private watchlistInput(body: unknown): WatchlistInput {
    if (!isRecord(body) || typeof body.code !== 'string' || body.code.length === 0) {
      throw new HttpError(400, 'Invalid request body');
    }
    return {
      code: body.code,
      ...(typeof body.addedAt === 'string' ? { addedAt: body.addedAt } : {}),
      ...(typeof body.note === 'string' ? { note: body.note } : {}),
    };
  }

  private callAlertMutation<T extends unknown[]>(
    callback: ((...args: T) => unknown | Promise<unknown>) | undefined,
    ...args: T
  ): Promise<unknown> {
    if (callback === undefined) {
      return Promise.reject(new HttpError(501, 'Not Implemented'));
    }
    return Promise.resolve(callback(...args)).then(bodyOrOk);
  }

  private callOptionalTest(
    callback: ((id: string, body?: unknown) => unknown | Promise<unknown>) | undefined,
    id: string,
    body: unknown,
  ): Promise<unknown> {
    if (callback === undefined) {
      return Promise.reject(new HttpError(501, 'Not Implemented'));
    }
    return Promise.resolve(callback(id, body));
  }

  private eventLimit(raw: string | null, fallback = 100): number {
    if (raw === null || raw.length === 0) {
      return fallback;
    }
    const limit = Number(raw);
    if (!Number.isInteger(limit) || limit < 0) {
      throw new HttpError(400, 'Invalid limit');
    }
    return limit;
  }
}
