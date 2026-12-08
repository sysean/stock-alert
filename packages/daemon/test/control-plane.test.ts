import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { openStorage, WatchlistRepository } from '@stock-alert/core/storage';
import {
  ControlPlaneServer,
  ControlPlaneError,
  ensureApiToken,
  type ControlPlaneDeps,
} from '../src/control-plane.js';

interface ResponseData {
  status: number;
  body: unknown;
}

function httpRequest(
  port: number,
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<ResponseData> {
  return new Promise((resolve, reject) => {
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    const req = request({
      host: '127.0.0.1',
      port,
      path,
      method: options.method ?? 'GET',
      headers: {
        ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
        ...(body === undefined
          ? {}
          : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
      },
    });
    const chunks: Buffer[] = [];
    req.on('response', (response) => {
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: response.statusCode ?? 0,
          body: text.length === 0 ? undefined : JSON.parse(text),
        });
      });
    });
    req.on('error', reject);
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

function listen(server: ControlPlaneServer): Promise<number> {
  return server.listen(0).then(() => {
    const address = server.server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('server did not bind to a TCP address');
    }
    return address.port;
  });
}

const openServers: ControlPlaneServer[] = [];

afterEach(async () => {
  await Promise.all(openServers.splice(0).map((server) => server.close()));
});

it('generates a private token file, reuses it, and prefers a configured token', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stock-alert-token-'));
  try {
    const tokenPath = join(directory, 'daemon.token');
    const generated = ensureApiToken(tokenPath);
    expect(generated).toBe((await readFile(tokenPath, 'utf8')).trim());
    expect((await stat(tokenPath)).mode & 0o777).toBe(0o600);
    expect(ensureApiToken(tokenPath)).toBe(generated);

    const configuredPath = join(directory, 'configured.token');
    expect(ensureApiToken(configuredPath, { apiToken: 'configured-token' })).toBe(
      'configured-token',
    );
    await expect(stat(configuredPath)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('serves the control plane with bearer auth and injected dependencies', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stock-alert-control-plane-'));
  const storage = openStorage(':memory:');
  const watchlist = new WatchlistRepository(storage);
  const reload = vi.fn();
  const shutdown = vi.fn();
  const alertTest = vi.fn(async (id: string) => ({ id, ok: true }));
  const channelTest = vi.fn(async (id: string) => ({ id, sent: true }));
  const eventsList = vi.fn((limit: number) => [{ limit }]);
  const createAlert = vi.fn(async (input: unknown) => ({
    id: 'alert-2',
    ...(input as Record<string, unknown>),
  }));
  const updateAlert = vi.fn(async (id: string, patch: unknown) => ({
    id,
    ...(patch as Record<string, unknown>),
  }));
  const deleteAlert = vi.fn(async (id: string) => ({ id, deleted: true }));
  const deps: ControlPlaneDeps = {
    status: {
      uptime: 12,
      pid: 1234,
      pollIntervalSec: 10,
      marketOpen: true,
      counts: { watchlist: 0, alerts: 0 },
    },
    quotes: [{ code: '600519.SH', price: 1500 }],
    watchlist,
    alerts: [{ id: 'alert-1', code: '600519.SH' }],
    events: { listRecent: eventsList },
    channels: [{ id: 'console', kind: 'push' }],
    onReload: reload,
    onShutdown: shutdown,
    onAlertTest: alertTest,
    onChannelTest: channelTest,
    onCreateAlert: createAlert,
    onUpdateAlert: updateAlert,
    onDeleteAlert: deleteAlert,
    onSearchBoards: (query: string) => [
      { code: 'BK0877', name: `PCB ${query}`.trim(), exchange: 'EM' },
    ],
  };
  const tokenPath = join(directory, 'daemon.token');
  const server = new ControlPlaneServer(deps, {
    tokenFile: tokenPath,
    host: '127.0.0.1',
    port: 0,
  });
  openServers.push(server);
  const token = server.token;

  try {
    const port = await listen(server);
    await expect(httpRequest(port, '/health')).resolves.toMatchObject({ status: 401 });
    await expect(httpRequest(port, '/health', { token: 'wrong-token' })).resolves.toMatchObject({
      status: 401,
    });
    await expect(httpRequest(port, '/health', { token })).resolves.toEqual({
      status: 200,
      body: { ok: true },
    });

    const created = await httpRequest(port, '/watchlist', {
      method: 'POST',
      token,
      body: { code: '600519.SH', note: 'breakout' },
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ code: '600519.SH', note: 'breakout' });
    expect(await httpRequest(port, '/watchlist', { token })).toMatchObject({
      status: 200,
      body: [{ code: '600519.SH', note: 'breakout' }],
    });
    expect(
      await httpRequest(port, '/watchlist/600519.SH', { method: 'DELETE', token }),
    ).toMatchObject({ status: 200 });
    expect(await httpRequest(port, '/watchlist', { token })).toEqual({ status: 200, body: [] });

    expect(await httpRequest(port, '/status', { token })).toEqual({
      status: 200,
      body: deps.status,
    });
    expect(await httpRequest(port, '/boards?q=PCB', { token })).toEqual({
      status: 200,
      body: [{ code: 'BK0877', name: 'PCB PCB', exchange: 'EM' }],
    });
    expect(await httpRequest(port, '/quotes', { token })).toEqual({
      status: 200,
      body: deps.quotes,
    });

    const alertInput = {
      code: '600519.SH',
      level: 1500,
      direction: 'up',
    };
    expect(
      await httpRequest(port, '/alerts', {
        method: 'POST',
        token,
        body: alertInput,
      }),
    ).toEqual({
      status: 200,
      body: { id: 'alert-2', ...alertInput },
    });
    expect(createAlert).toHaveBeenCalledWith(alertInput);

    const alertPatch = { enabled: false };
    expect(
      await httpRequest(port, '/alerts/alert-1', {
        method: 'PATCH',
        token,
        body: alertPatch,
      }),
    ).toEqual({
      status: 200,
      body: { id: 'alert-1', ...alertPatch },
    });
    expect(updateAlert).toHaveBeenCalledWith('alert-1', alertPatch);

    expect(
      await httpRequest(port, '/alerts/alert-1', { method: 'DELETE', token }),
    ).toEqual({
      status: 200,
      body: { id: 'alert-1', deleted: true },
    });
    expect(deleteAlert).toHaveBeenCalledWith('alert-1');

    expect(await httpRequest(port, '/alerts', { token })).toEqual({
      status: 200,
      body: [{ id: 'alert-1', code: '600519.SH' }],
    });
    expect(await httpRequest(port, '/events?limit=7', { token })).toEqual({
      status: 200,
      body: [{ limit: 7 }],
    });
    expect(await httpRequest(port, '/channels', { token })).toEqual({
      status: 200,
      body: [{ id: 'console', kind: 'push' }],
    });
    expect(await httpRequest(port, '/alerts/alert-1/test', { method: 'POST', token })).toEqual({
      status: 200,
      body: { id: 'alert-1', ok: true },
    });
    expect(alertTest).toHaveBeenCalledWith('alert-1', undefined);
    expect(await httpRequest(port, '/channels/console/test', { method: 'POST', token })).toEqual({
      status: 200,
      body: { id: 'console', sent: true },
    });
    expect(channelTest).toHaveBeenCalledWith('console', undefined);

    expect(await httpRequest(port, '/daemon/reload', { method: 'POST', token })).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(await httpRequest(port, '/daemon/shutdown', { method: 'POST', token })).toEqual({
      status: 200,
      body: { ok: true },
    });
    expect(reload).toHaveBeenCalledOnce();
    expect(shutdown).toHaveBeenCalledOnce();

    expect(await httpRequest(port, '/unknown', { token })).toEqual({
      status: 404,
      body: { error: 'Not Found' },
    });
    expect(await httpRequest(port, '/health', { method: 'POST', token })).toEqual({
      status: 405,
      body: { error: 'Method Not Allowed' },
    });
  } finally {
    storage.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('serves live providers and maps ControlPlaneError to its status', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stock-alert-live-'));
  const storage = openStorage(':memory:');
  let alerts: unknown[] = [];
  const deps: ControlPlaneDeps = {
    status: () => ({
      uptime: alerts.length,
      pid: 1,
      pollIntervalSec: 30,
      marketOpen: false,
      counts: { watchlist: 0, alerts: alerts.length },
    }),
    quotes: async () => [{ code: 'x' }],
    watchlist: new WatchlistRepository(storage),
    alerts: () => alerts,
    events: { listRecent: () => [] },
    channels: () => [{ id: 'console' }],
    onCreateAlert: () => {
      throw new ControlPlaneError(400, 'level must be positive');
    },
  };
  const server = new ControlPlaneServer(deps, { tokenFile: join(directory, 't'), port: 0 });
  openServers.push(server);
  try {
    const port = await listen(server);
    const token = server.token;
    expect(await httpRequest(port, '/alerts', { token })).toEqual({ status: 200, body: [] });
    alerts = [{ id: 'a' }];
    expect(await httpRequest(port, '/alerts', { token })).toEqual({
      status: 200,
      body: [{ id: 'a' }],
    });
    expect(await httpRequest(port, '/status', { token })).toMatchObject({
      status: 200,
      body: { counts: { alerts: 1 } },
    });
    expect(await httpRequest(port, '/quotes', { token })).toEqual({
      status: 200,
      body: [{ code: 'x' }],
    });
    expect(await httpRequest(port, '/alerts', { method: 'POST', token, body: {} })).toEqual({
      status: 400,
      body: { error: 'level must be positive' },
    });
  } finally {
    storage.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('serves symbol lookups through onLookupSymbol and 501s without it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stock-alert-symbol-'));
  const storage = openStorage(':memory:');
  const base: ControlPlaneDeps = {
    status: { uptime: 0, pid: 1, pollIntervalSec: 30, marketOpen: false, counts: { watchlist: 0, alerts: 0 } },
    quotes: [],
    watchlist: new WatchlistRepository(storage),
    alerts: [],
    events: { listRecent: () => [] },
    channels: [],
  };
  const withLookup = new ControlPlaneServer(
    { ...base, onLookupSymbol: (code) => ({ code, name: '贵州茅台' }) },
    { tokenFile: join(directory, 'a'), port: 0 },
  );
  const without = new ControlPlaneServer(base, { tokenFile: join(directory, 'b'), port: 0 });
  openServers.push(withLookup, without);
  try {
    const port = await listen(withLookup);
    expect(await httpRequest(port, '/symbols/600519', { token: withLookup.token })).toEqual({
      status: 200,
      body: { code: '600519', name: '贵州茅台' },
    });
    expect(await httpRequest(port, '/symbols/600519', { method: 'POST', token: withLookup.token })).toMatchObject({ status: 405 });
    const port2 = await listen(without);
    expect(await httpRequest(port2, '/symbols/600519', { token: without.token })).toMatchObject({ status: 501 });
  } finally {
    storage.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('routes PATCH /settings to onUpdateSettings and 501s without it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stock-alert-settings-'));
  const storage = openStorage(':memory:');
  const base: ControlPlaneDeps = {
    status: { uptime: 0, pid: 1, pollIntervalSec: 30, marketOpen: false, counts: { watchlist: 0, alerts: 0 } },
    quotes: [],
    watchlist: new WatchlistRepository(storage),
    alerts: [],
    events: { listRecent: () => [] },
    channels: [],
  };
  const received: unknown[] = [];
  const withSettings = new ControlPlaneServer(
    { ...base, onUpdateSettings: (body) => (received.push(body), { pollIntervalSec: 20 }) },
    { tokenFile: join(directory, 'a'), port: 0 },
  );
  const without = new ControlPlaneServer(base, { tokenFile: join(directory, 'b'), port: 0 });
  openServers.push(withSettings, without);
  try {
    const port = await listen(withSettings);
    expect(
      await httpRequest(port, '/settings', { method: 'PATCH', token: withSettings.token, body: { pollIntervalSec: 20 } }),
    ).toEqual({ status: 200, body: { pollIntervalSec: 20 } });
    expect(received).toEqual([{ pollIntervalSec: 20 }]);
    expect(await httpRequest(port, '/settings', { token: withSettings.token })).toMatchObject({ status: 405 });
    const port2 = await listen(without);
    expect(
      await httpRequest(port2, '/settings', { method: 'PATCH', token: without.token, body: {} }),
    ).toMatchObject({ status: 501 });
  } finally {
    storage.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('serves logs with a validated limit and level, and 501s without a provider', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stock-alert-logs-'));
  const storage = openStorage(':memory:');
  const base: ControlPlaneDeps = {
    status: { uptime: 0, pid: 1, pollIntervalSec: 30, marketOpen: false, counts: { watchlist: 0, alerts: 0 } },
    quotes: [],
    watchlist: new WatchlistRepository(storage),
    alerts: [],
    events: { listRecent: () => [] },
    channels: [],
  };
  const calls: Array<[number, string | undefined]> = [];
  const withLogs = new ControlPlaneServer(
    { ...base, logs: (limit, level) => (calls.push([limit, level]), [{ msg: 'x' }]) },
    { tokenFile: join(directory, 'a'), port: 0 },
  );
  const without = new ControlPlaneServer(base, { tokenFile: join(directory, 'b'), port: 0 });
  openServers.push(withLogs, without);
  try {
    const port = await listen(withLogs);
    const token = withLogs.token;
    expect(await httpRequest(port, '/logs?limit=5&level=error', { token })).toEqual({ status: 200, body: [{ msg: 'x' }] });
    expect(await httpRequest(port, '/logs', { token })).toMatchObject({ status: 200 });
    expect(calls).toEqual([[5, 'error'], [200, undefined]]);
    expect(await httpRequest(port, '/logs?level=debug', { token })).toMatchObject({ status: 400 });
    expect(await httpRequest(port, '/logs?limit=-1', { token })).toMatchObject({ status: 400 });
    const port2 = await listen(without);
    expect(await httpRequest(port2, '/logs', { token: without.token })).toMatchObject({ status: 501 });
  } finally {
    storage.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('pins and unpins a watchlist entry over PATCH /watchlist/:code', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stock-alert-pin-'));
  const storage = openStorage(':memory:');
  const watchlist = new WatchlistRepository(storage);
  watchlist.add({ code: '600519.SH' });
  const server = new ControlPlaneServer(
    {
      status: { uptime: 0, pid: 1, pollIntervalSec: 30, marketOpen: false, counts: { watchlist: 1, alerts: 0 } },
      quotes: [],
      watchlist,
      alerts: [],
      events: { listRecent: () => [] },
      channels: [],
    },
    { tokenFile: join(directory, 'a'), port: 0 },
  );
  openServers.push(server);
  try {
    const port = await listen(server);
    const token = server.token;
    expect(
      await httpRequest(port, '/watchlist/600519.SH', { method: 'PATCH', token, body: { pinned: true } }),
    ).toEqual({ status: 200, body: { code: '600519.SH', pinned: true } });
    expect(((await httpRequest(port, '/watchlist', { token })).body as Array<{ pinned: boolean }>)[0]?.pinned).toBe(true);
    expect(
      await httpRequest(port, '/watchlist/600519.SH', { method: 'PATCH', token, body: { pinned: false } }),
    ).toMatchObject({ status: 200, body: { pinned: false } });
    expect(
      await httpRequest(port, '/watchlist/999999.SH', { method: 'PATCH', token, body: { pinned: true } }),
    ).toMatchObject({ status: 404 });
    expect(
      await httpRequest(port, '/watchlist/600519.SH', { method: 'PATCH', token, body: { pinned: 'yes' } }),
    ).toMatchObject({ status: 400 });
    expect(await httpRequest(port, '/watchlist/600519.SH', { method: 'PATCH', token })).toMatchObject({ status: 400 });
  } finally {
    storage.close();
    await rm(directory, { recursive: true, force: true });
  }
});
