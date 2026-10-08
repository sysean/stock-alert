import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { startUiServer } from '../src/ui-server.js';
import { run } from '../src/program.js';
import { harness, type Harness } from './helpers.js';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function boot(h: Harness) {
  const assets = await mkdtemp(join(tmpdir(), 'stock-alert-ui-'));
  await writeFile(join(assets, 'index.html'), '<h1>board</h1>');
  await writeFile(join(assets, 'app.js'), 'export {}');
  await mkdir(join(assets, 'sub'));
  await writeFile(join(tmpdir(), 'secret.txt'), 'nope');
  const server = await startUiServer({ ctx: h.ctx, assetsDir: assets, port: 0 });
  closers.push(server.close);
  return server;
}

function raw(port: number, path: string, headers: Record<string, string>, method = 'GET'): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end();
  });
}

it('serves static assets with the right content type', async () => {
  const server = await boot(await harness());
  const index = await fetch(`${server.url}/`);
  expect(index.status).toBe(200);
  expect(index.headers.get('content-type')).toContain('text/html');
  expect(await index.text()).toContain('board');
  expect((await fetch(`${server.url}/app.js`)).headers.get('content-type')).toContain('javascript');
  expect((await fetch(`${server.url}/missing.css`)).status).toBe(404);
});

it('refuses path traversal', async () => {
  const server = await boot(await harness());
  const res = await raw(server.port, '/..%2Fsecret.txt', { host: `127.0.0.1:${server.port}` });
  expect(res.status).toBe(404);
});

it('proxies api calls to the daemon with the token injected server-side', async () => {
  const h = await harness({ token: 'secret-token' });
  h.routes.set('GET /status', { body: { pid: 7 } });
  h.routes.set('POST /alerts', { status: 200, body: { id: 'x' } });
  const server = await boot(h);
  const status = await fetch(`${server.url}/api/status`);
  expect(await status.json()).toEqual({ pid: 7 });
  const created = await fetch(`${server.url}/api/alerts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: server.url },
    body: JSON.stringify({ code: '600519', level: 1, direction: 'up' }),
  });
  expect(created.status).toBe(200);
  expect(h.requests.find((r) => r.method === 'POST')?.body).toMatchObject({ code: '600519' });
});

it('passes daemon errors through and reports 502 when the daemon is down', async () => {
  const h = await harness();
  h.routes.set('POST /alerts', { status: 400, body: { error: 'level must be positive' } });
  const server = await boot(h);
  const bad = await fetch(`${server.url}/api/alerts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: server.url },
    body: '{}',
  });
  expect(bad.status).toBe(400);
  expect(await bad.json()).toEqual({ error: 'level must be positive' });
  const down = await fetch(`${server.url}/api/quotes`);
  expect(down.status).toBe(502);
});

it('only proxies the whitelisted daemon paths', async () => {
  const h = await harness();
  h.routes.set('POST /daemon/shutdown', { body: { ok: true } });
  const server = await boot(h);
  const res = await fetch(`${server.url}/api/daemon/shutdown`, {
    method: 'POST',
    headers: { origin: server.url },
  });
  expect(res.status).toBe(404);
  expect(h.requests.some((r) => r.path === '/daemon/shutdown')).toBe(false);
});

it('rejects foreign Host headers (DNS rebinding) and cross-origin writes (CSRF)', async () => {
  const h = await harness();
  h.routes.set('GET /status', { body: {} });
  h.routes.set('DELETE /alerts/a', { body: {} });
  const server = await boot(h);
  expect((await raw(server.port, '/api/status', { host: 'evil.example' })).status).toBe(403);
  const foreign = await raw(server.port, '/api/alerts/a', {
    host: `127.0.0.1:${server.port}`,
    origin: 'http://evil.example',
  }, 'DELETE');
  expect(foreign.status).toBe(403);
  const noOrigin = await raw(server.port, '/api/alerts/a', { host: `127.0.0.1:${server.port}` }, 'DELETE');
  expect(noOrigin.status).toBe(403);
  expect(h.requests.some((r) => r.method === 'DELETE')).toBe(false);
});

it('stockalert ui starts the server, opens the browser and stops when asked', async () => {
  const h = await harness();
  const opened: string[] = [];
  h.ctx.openUrl = (url) => void opened.push(url);
  h.ctx.uiAssetsDir = await mkdtemp(join(tmpdir(), 'stock-alert-ui-'));
  await writeFile(join(h.ctx.uiAssetsDir, 'index.html'), 'x');
  h.ctx.stopped = () => true;
  expect(await run(['ui', '--port', '0'], h.ctx)).toBe(0);
  expect(opened[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/?$/);
  expect(h.out.join('')).toContain('http://127.0.0.1:');
  h.out.length = 0;
  opened.length = 0;
  expect(await run(['ui', '--port', '0', '--no-open'], h.ctx)).toBe(0);
  expect(opened).toHaveLength(0);
});

it('serves assets when the assets directory is given with a trailing slash', async () => {
  const h = await harness();
  const assets = await mkdtemp(join(tmpdir(), 'stock-alert-ui-'));
  await writeFile(join(assets, 'index.html'), '<h1>slash</h1>');
  const server = await startUiServer({ ctx: h.ctx, assetsDir: `${assets}/`, port: 0 });
  closers.push(server.close);
  expect(await (await fetch(`${server.url}/`)).text()).toContain('slash');
});

it('proxies symbol lookups for the add dialog', async () => {
  const h = await harness();
  h.routes.set('GET /symbols/600519', { body: { code: '600519.SH', name: '贵州茅台' } });
  const server = await boot(h);
  expect(await (await fetch(`${server.url}/api/symbols/600519`)).json()).toMatchObject({ name: '贵州茅台' });
});

it('proxies settings changes with a same-origin PATCH only', async () => {
  const h = await harness();
  h.routes.set('PATCH /settings', { body: { pollIntervalSec: 20 } });
  const server = await boot(h);
  const ok = await fetch(`${server.url}/api/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', origin: server.url },
    body: JSON.stringify({ pollIntervalSec: 20 }),
  });
  expect(await ok.json()).toEqual({ pollIntervalSec: 20 });
  const foreign = await fetch(`${server.url}/api/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', origin: 'http://evil.example' },
    body: '{}',
  });
  expect(foreign.status).toBe(403);
});

it('proxies the log list', async () => {
  const h = await harness();
  h.routes.set('GET /logs?level=error', { body: [{ msg: 'poll failed' }] });
  const server = await boot(h);
  expect(await (await fetch(`${server.url}/api/logs?level=error`)).json()).toEqual([{ msg: 'poll failed' }]);
});

it('opens the browser at the running dashboard instead of failing when the port is taken', async () => {
  const first = await harness();
  const assets = await mkdtemp(join(tmpdir(), 'stock-alert-ui-'));
  await writeFile(join(assets, 'index.html'), 'x');
  const running = await startUiServer({ ctx: first.ctx, assetsDir: assets, port: 0 });
  closers.push(running.close);

  const h = await harness();
  const opened: string[] = [];
  h.ctx.openUrl = (url) => void opened.push(url);
  h.ctx.uiAssetsDir = assets;
  h.ctx.stopped = () => true;
  expect(await run(['ui', '--port', String(running.port)], h.ctx)).toBe(0);
  expect(opened).toEqual([`http://127.0.0.1:${running.port}`]);
  expect(h.out.join('')).toContain('already running');

  opened.length = 0;
  expect(await run(['ui', '--port', String(running.port), '--no-open'], h.ctx)).toBe(0);
  expect(opened).toEqual([]);
});

it('refuses to open the browser when the port is held by some other program', async () => {
  const { createServer } = await import('node:http');
  const foreign = createServer((_req, res) => res.end('hello'));
  await new Promise<void>((resolve) => foreign.listen(0, '127.0.0.1', resolve));
  closers.push(() => new Promise<void>((resolve) => foreign.close(() => resolve())));
  const port = (foreign.address() as { port: number }).port;

  const h = await harness();
  const opened: string[] = [];
  h.ctx.openUrl = (url) => void opened.push(url);
  h.ctx.uiAssetsDir = await mkdtemp(join(tmpdir(), 'stock-alert-ui-'));
  h.ctx.stopped = () => true;
  expect(await run(['ui', '--port', String(port)], h.ctx)).toBe(1);
  expect(h.err.join('')).toContain('in use by another program');
  expect(opened).toEqual([]);
});
