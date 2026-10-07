import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CliContext } from '../src/context.js';

export interface Harness {
  ctx: CliContext;
  home: string;
  out: string[];
  err: string[];
  requests: Array<{ method: string; path: string; body?: unknown }>;
  routes: Map<string, { status?: number; body: unknown } | (() => { status?: number; body: unknown })>;
}

export async function harness(options: { token?: string | null; env?: Record<string, string>; healthy?: boolean } = {}): Promise<Harness> {
  const home = await mkdtemp(join(tmpdir(), 'stock-alert-cli-'));
  await mkdir(join(home, '.stock-alert'), { recursive: true });
  if (options.token !== null) {
    await writeFile(join(home, '.stock-alert', 'daemon.token'), `${options.token ?? 'tok'}\n`);
  }
  const h: Harness = {
    home,
    out: [],
    err: [],
    requests: [],
    routes: new Map(),
    ctx: undefined as unknown as CliContext,
  };
  if (options.healthy !== false) {
    h.routes.set('GET /health', { body: { ok: true } });
  }
  h.ctx = {
    home,
    env: { ...options.env },
    stdout: (s) => void h.out.push(s),
    stderr: (s) => void h.err.push(s),
    fetch: (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const key = `${init?.method ?? 'GET'} ${url.pathname}${url.search}`;
      h.requests.push({
        method: init?.method ?? 'GET',
        path: url.pathname + url.search,
        ...(init?.body === undefined ? {} : { body: JSON.parse(String(init.body)) }),
      });
      const route = h.routes.get(key);
      if (route === undefined) {
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
      }
      const r = typeof route === 'function' ? route() : route;
      return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
    }) as typeof fetch,
    isAlive: () => false,
    kill: () => undefined,
    spawnDaemon: () => 0,
    sleep: async () => undefined,
  };
  return h;
}
