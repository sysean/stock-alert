import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { daemonTarget } from './client.js';
import type { CliContext } from './context.js';

export interface UiServerOptions {
  ctx: CliContext;
  assetsDir: string;
  port: number;
  host?: string;
}

export interface UiServer {
  port: number;
  url: string;
  close(): Promise<void>;
}

/** Lets `stockalert ui` tell its own dashboard apart from another program that holds the port. */
const DASHBOARD_HEADER = 'x-stock-alert-ui';

export async function probeDashboard(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) });
    await response.arrayBuffer();
    return response.headers.get(DASHBOARD_HEADER) === '1';
  } catch {
    return false;
  }
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

// The dashboard only needs these daemon routes; everything else (shutdown, reload, ...) stays CLI-only.
const PROXY_PREFIXES = ['health', 'status', 'quotes', 'overview', 'boards', 'intraday', 'watchlist', 'alerts', 'events', 'channels', 'symbols', 'settings', 'logs'];
const PROXY_METHODS = ['GET', 'POST', 'PATCH', 'DELETE'];

function send(response: ServerResponse, status: number, body: string, type = 'application/json'): void {
  response.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    [DASHBOARD_HEADER]: '1',
  });
  response.end(body);
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function startUiServer(options: UiServerOptions): Promise<UiServer> {
  const { ctx } = options;
  const assetsDir = resolve(options.assetsDir);
  const host = options.host ?? '127.0.0.1';
  let allowedHosts: string[] = [];

  async function proxy(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const method = request.method ?? 'GET';
    const rest = url.pathname.slice('/api/'.length);
    const first = rest.split('/')[0] ?? '';
    if (!PROXY_PREFIXES.includes(first) || !PROXY_METHODS.includes(method)) {
      send(response, 404, JSON.stringify({ error: 'Not Found' }));
      return;
    }
    if (method !== 'GET') {
      const origin = request.headers.origin;
      if (origin === undefined || !allowedHosts.some((h) => origin === `http://${h}`)) {
        send(response, 403, JSON.stringify({ error: 'Forbidden origin' }));
        return;
      }
    }
    const target = daemonTarget(ctx);
    if (target === undefined) {
      send(response, 502, JSON.stringify({ error: 'daemon unreachable' }));
      return;
    }
    const body = method === 'GET' || method === 'DELETE' ? undefined : await readBody(request);
    try {
      const upstream = await ctx.fetch(`${target.base}/${rest}${url.search}`, {
        method,
        headers: {
          authorization: `Bearer ${target.token}`,
          ...(body === undefined || body === '' ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined || body === '' ? {} : { body }),
      });
      send(response, upstream.status, await upstream.text());
    } catch {
      send(response, 502, JSON.stringify({ error: 'daemon unreachable' }));
    }
  }

  async function serveStatic(response: ServerResponse, pathname: string): Promise<void> {
    const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
    const full = normalize(join(assetsDir, relative));
    const type = CONTENT_TYPES[extname(full)];
    if (!full.startsWith(assetsDir + sep) || type === undefined) {
      send(response, 404, 'Not Found', 'text/plain');
      return;
    }
    try {
      send(response, 200, (await readFile(full)).toString('utf8'), type);
    } catch {
      send(response, 404, 'Not Found', 'text/plain');
    }
  }

  const server = createServer((request, response) => {
    void (async () => {
      // Reject unknown Host headers so a rebound DNS name cannot reach the token-injecting proxy.
      if (!allowedHosts.includes(request.headers.host ?? '')) {
        send(response, 403, JSON.stringify({ error: 'Forbidden host' }));
        return;
      }
      let url: URL;
      try {
        url = new URL(request.url ?? '/', 'http://localhost');
      } catch {
        send(response, 400, 'Bad Request', 'text/plain');
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        await proxy(request, response, url);
        return;
      }
      await serveStatic(response, url.pathname);
    })().catch(() => {
      if (!response.headersSent) {
        send(response, 500, JSON.stringify({ error: 'Internal Server Error' }));
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host, port: options.port }, () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : options.port;
      allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      resolve({
        port,
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}
