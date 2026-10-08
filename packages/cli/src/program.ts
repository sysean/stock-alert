import { Command, CommanderError } from 'commander';
import { readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { ApiClient } from './client.js';
import { normalizeCode } from '@stock-alert/core';
import { probeDashboard, startUiServer } from './ui-server.js';
import { collectRows, renderLs } from './ls.js';
import { renderTable } from './table.js';
import type { AlertRow } from './types.js';
import { logPath, startDaemon, stopDaemon } from './daemon-control.js';
import { CliError, EXIT_UNREACHABLE, EXIT_USAGE, type CliContext } from './context.js';

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h > 0 ? `${h}h${m}m` : m > 0 ? `${m}m${s}s` : `${s}s`;
}

const SETTINGS = ['pollIntervalSec'];
const AUTOSTART_COMMANDS = ['add', 'ls', 'watch', 'ui'];
const DIRECTIONS = ['up', 'down'];
const REPEATS = ['once', 'rearm', 'every'];

function usage(message: string): CliError {
  return new CliError(message, EXIT_USAGE);
}

function parsePositive(raw: string, name: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw usage(`${name} must be a positive number`);
  }
  return value;
}

function shortId(id: string): string {
  return id.slice(0, 8);
}

function describe(alert: AlertRow): string {
  return `${alert.code} ${alert.direction === 'up' ? '↑' : '↓'} ${alert.level} (${alert.repeat})`;
}

export function buildProgram(ctx: CliContext): Command {
  const client = new ApiClient(ctx);
  const program = new Command('stockalert')
    .description('stock-alert command line client')
    .exitOverride()
    .configureOutput({
      writeOut: (s) => ctx.stdout(s),
      writeErr: (s) => ctx.stderr(s),
    });

  program.option('--no-autostart', 'do not start the daemon automatically');
  program.hook('preAction', async (_root, action) => {
    if (action.parent !== program || !AUTOSTART_COMMANDS.includes(action.name())) {
      return;
    }
    if (program.opts<{ autostart: boolean }>().autostart === false) {
      return;
    }
    try {
      await client.request('GET', '/health');
    } catch (error) {
      if (!(error instanceof CliError) || error.exitCode !== EXIT_UNREACHABLE) {
        throw error;
      }
      const { pid } = await startDaemon(ctx);
      ctx.stderr(`已启动后台服务 (pid=${pid})\n`);
    }
  });

  const daemon = program.command('daemon').description('manage the background daemon');
  daemon
    .command('status')
    .description('show daemon status')
    .option('--json', 'machine-readable output')
    .action(async (options: { json?: boolean }) => {
      const status = await client.request<{
        uptime: number;
        pid: number;
        pollIntervalSec: number;
        marketOpen: boolean;
        counts: { watchlist: number; alerts: number };
      }>('GET', '/status');
      if (options.json === true) {
        ctx.stdout(`${JSON.stringify(status)}\n`);
        return;
      }
      ctx.stdout(
        [
          `pid         ${status.pid}`,
          `uptime      ${formatDuration(status.uptime)}`,
          `poll        ${status.pollIntervalSec}s`,
          `market      ${status.marketOpen ? 'open' : 'closed'}`,
          `watchlist   ${status.counts.watchlist}`,
          `alerts      ${status.counts.alerts}`,
          '',
        ].join('\n'),
      );
    });

  daemon
    .command('start')
    .description('start the daemon in the background')
    .action(async () => {
      const { pid, alreadyRunning } = await startDaemon(ctx);
      ctx.stdout(alreadyRunning ? `daemon already running (pid=${pid})\n` : `daemon started (pid=${pid})\n`);
    });
  daemon
    .command('stop')
    .description('stop the daemon')
    .action(async () => {
      ctx.stdout(
        (await stopDaemon(ctx)) === 'stopped' ? 'daemon stopped\n' : 'daemon is not running\n',
      );
    });
  daemon
    .command('restart')
    .description('restart the daemon')
    .action(async () => {
      await stopDaemon(ctx);
      const { pid } = await startDaemon(ctx);
      ctx.stdout(`daemon restarted (pid=${pid})\n`);
    });
  daemon
    .command('logs')
    .description('show daemon logs')
    .option('-n, --lines <n>', 'number of lines', '50')
    .option('-f, --follow', 'keep streaming new lines')
    .action(async (options: { lines: string; follow?: boolean }) => {
      const path = logPath(ctx);
      let text: string;
      try {
        text = readFileSync(path, 'utf8');
      } catch {
        throw new CliError(`no log file at ${path}`);
      }
      const count = Number(options.lines);
      const lines = text.split('\n');
      if (lines[lines.length - 1] === '') {
        lines.pop();
      }
      ctx.stdout(`${lines.slice(-count).join('\n')}\n`);
      if (options.follow !== true) {
        return;
      }
      let offset = statSync(path).size;
      while (!(ctx.stopped?.() ?? false)) {
        await ctx.sleep(500);
        const size = statSync(path).size;
        if (size < offset) {
          offset = 0; // rotated
        }
        if (size > offset) {
          const fd = openSync(path, 'r');
          const buffer = Buffer.alloc(size - offset);
          readSync(fd, buffer, 0, buffer.length, offset);
          closeSync(fd);
          ctx.stdout(buffer.toString('utf8'));
          offset = size;
        }
      }
    });

  program
    .command('add')
    .description('add a price alert')
    .argument('<code>', 'stock code, e.g. 600519 or 600519.SH')
    .requiredOption('--at <price>', 'price level')
    .requiredOption('--direction <dir>', 'up or down')
    .option('--repeat <mode>', 'once | rearm | every', 'once')
    .option('--rearm <pct>', 'rearm threshold in percent (rearm mode)')
    .option('--cooldown <sec>', 'cooldown in seconds (every mode)')
    .option('--channel <id...>', 'notification channel ids')
    .option('--note <text>', 'free-form note')
    .option('--json', 'machine-readable output')
    .action(
      async (
        code: string,
        options: {
          at: string;
          direction: string;
          repeat: string;
          rearm?: string;
          cooldown?: string;
          channel?: string[];
          note?: string;
          json?: boolean;
        },
      ) => {
        const level = parsePositive(options.at, '--at');
        if (!DIRECTIONS.includes(options.direction)) {
          throw usage(`--direction must be one of: ${DIRECTIONS.join(', ')}`);
        }
        if (!REPEATS.includes(options.repeat)) {
          throw usage(`--repeat must be one of: ${REPEATS.join(', ')}`);
        }
        const alert = await client.request<AlertRow>('POST', '/alerts', {
          code,
          level,
          direction: options.direction,
          repeat: options.repeat,
          ...(options.rearm === undefined ? {} : { rearmPct: Number(options.rearm) }),
          ...(options.cooldown === undefined ? {} : { cooldownSec: Number(options.cooldown) }),
          ...(options.channel === undefined ? {} : { notifiers: options.channel }),
          ...(options.note === undefined ? {} : { note: options.note }),
        });
        ctx.stdout(
          options.json === true
            ? `${JSON.stringify(alert)}\n`
            : `added ${shortId(alert.id)}  ${describe(alert)}\n`,
        );
      },
    );

  program
    .command('alerts')
    .description('list alert rules and their state')
    .option('--code <code>', 'only this stock')
    .option('--json', 'machine-readable output')
    .action(async (options: { code?: string; json?: boolean }) => {
      const wanted = options.code === undefined ? undefined : normalizeCodeOrUsage(options.code);
      const alerts = (await client.request<AlertRow[]>('GET', '/alerts')).filter(
        (alert) => wanted === undefined || alert.code === wanted,
      );
      if (options.json === true) {
        ctx.stdout(`${JSON.stringify(alerts)}\n`);
        return;
      }
      ctx.stdout(
        renderTable(
          ['id', 'code', 'level', 'dir', 'repeat', 'state', 'enabled', 'note'],
          alerts.map((alert) => [
            shortId(alert.id),
            alert.code,
            String(alert.level),
            alert.direction,
            alert.repeat,
            alert.state ?? '-',
            alert.enabled ? 'yes' : 'no',
            alert.note ?? '',
          ]),
          { color: false },
        ),
      );
    });

  program
    .command('ls')
    .description('list watched stocks with prices and alert levels')
    .option('--json', 'machine-readable output')
    .action(async (options: { json?: boolean }) => {
      const rows = await collectRows(client);
      if (options.json === true) {
        ctx.stdout(`${JSON.stringify(rows)}\n`);
        return;
      }
      ctx.stdout(renderLs(rows, ctx.isTTY === true && ctx.env.NO_COLOR === undefined));
    });

  program
    .command('watch')
    .description('live-refreshing view of ls')
    .option('--interval <sec>', 'refresh interval in seconds', '3')
    .action(async (options: { interval: string }) => {
      const seconds = parsePositive(options.interval, '--interval');
      const color = ctx.isTTY === true && ctx.env.NO_COLOR === undefined;
      do {
        const frame = renderLs(await collectRows(client), color);
        ctx.stdout(ctx.isTTY === true ? `\u001b[2J\u001b[H${frame}` : frame);
        await ctx.sleep(seconds * 1000);
      } while (!(ctx.stopped?.() ?? false));
    });

  program
    .command('events')
    .description('show recent alert history')
    .option('--limit <n>', 'number of events', '20')
    .option('--json', 'machine-readable output')
    .action(async (options: { limit: string; json?: boolean }) => {
      const limit = parsePositive(options.limit, '--limit');
      const events = await client.request<
        Array<{
          code: string;
          kind: string;
          price?: number;
          level?: number;
          direction?: string;
          ts: string;
          message?: string;
        }>
      >('GET', `/events?limit=${limit}`);
      if (options.json === true) {
        ctx.stdout(`${JSON.stringify(events)}\n`);
        return;
      }
      ctx.stdout(
        renderTable(
          ['time', 'kind', 'code', 'price', 'level', 'dir', 'message'],
          events.map((event) => [
            event.ts,
            event.kind,
            event.code,
            event.price === undefined ? '-' : String(event.price),
            event.level === undefined ? '-' : String(event.level),
            event.direction ?? '-',
            event.message ?? '',
          ]),
          { color: false },
        ),
      );
    });

  const channels = program
    .command('channels')
    .description('list notification channels')
    .option('--json', 'machine-readable output')
    .action(async (options: { json?: boolean }) => {
      const list = await client.request<Array<{ id: string; kind: string }>>('GET', '/channels');
      ctx.stdout(
        options.json === true
          ? `${JSON.stringify(list)}\n`
          : renderTable(['id', 'kind'], list.map((c) => [c.id, c.kind]), { color: false }),
      );
    });
  channels
    .command('test')
    .description('send a test message through a channel')
    .argument('<id>', 'channel id')
    .action(async (id: string) => {
      const { results } = await client.request<{
        results: Array<{ channel: string; status: string; error?: string }>;
      }>('POST', `/channels/${encodeURIComponent(id)}/test`);
      const failed = results.filter((result) => result.status !== 'sent');
      if (failed.length > 0) {
        throw new CliError(
          failed.map((result) => `${result.channel}: ${result.error ?? result.status}`).join('\n'),
        );
      }
      ctx.stdout(`test message sent via ${id}\n`);
    });

  program
    .command('ui')
    .description('open the web dashboard')
    .option('--port <port>', 'port to listen on', '19480')
    .option('--no-open', 'do not open the browser')
    .action(async (options: { port: string; open: boolean }) => {
      if (ctx.uiAssetsDir === undefined) {
        throw new CliError('dashboard assets are not available in this build');
      }
      const port = Number(options.port);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw usage('--port must be a valid port number');
      }
      let server: Awaited<ReturnType<typeof startUiServer>>;
      try {
        server = await startUiServer({ ctx, assetsDir: ctx.uiAssetsDir, port });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') {
          throw error;
        }
        // Already running (for example in another terminal): just show it.
        if (!(await probeDashboard(port))) {
          throw new CliError(`port ${port} is in use by another program; try: stockalert ui --port <other port>`);
        }
        const url = `http://127.0.0.1:${port}`;
        ctx.stdout(`dashboard already running at ${url}\n`);
        if (options.open) {
          ctx.openUrl?.(url);
        }
        return;
      }
      ctx.stdout(`dashboard running at ${server.url} (Ctrl-C to stop)\n`);
      if (options.open) {
        ctx.openUrl?.(server.url);
      }
      try {
        while (!(ctx.stopped?.() ?? false)) {
          await ctx.sleep(500);
        }
      } finally {
        await server.close();
      }
    });

  program
    .command('source')
    .description('check market data sources')
    .command('test')
    .description('look up a stock code the way the daemon does when adding an alert')
    .argument('<code>', 'stock code, e.g. 600519')
    .option('--json', 'machine-readable output')
    .action(async (code: string, options: { json?: boolean }) => {
      const found = await client.request<{
        code: string;
        name: string;
        price?: number;
        prevClose?: number;
      }>('GET', `/symbols/${encodeURIComponent(code)}`);
      if (options.json === true) {
        ctx.stdout(`${JSON.stringify(found)}\n`);
        return;
      }
      const change =
        found.price === undefined || found.prevClose === undefined || found.prevClose === 0
          ? undefined
          : ((found.price - found.prevClose) / found.prevClose) * 100;
      ctx.stdout(
        [
          `${found.name}  ${found.code}`,
          found.price === undefined
            ? 'price      (no quote right now)'
            : `price      ${found.price}${change === undefined ? '' : `  ${change >= 0 ? '+' : ''}${change.toFixed(2)}%`}`,
          '',
        ].join('\n'),
      );
    });

  const config = program.command('config').description('read or change daemon settings');
  config
    .command('get')
    .description('show live settings')
    .argument('[key]', 'setting name')
    .action(async (key?: string) => {
      if (key !== undefined && !SETTINGS.includes(key)) {
        throw usage(`unknown setting: ${key} (available: ${SETTINGS.join(', ')})`);
      }
      const status = await client.request<Record<string, unknown>>('GET', '/status');
      if (key !== undefined) {
        ctx.stdout(`${String(status[key])}\n`);
        return;
      }
      ctx.stdout(`${SETTINGS.map((name) => `${name}=${String(status[name])}`).join('\n')}\n`);
    });
  config
    .command('set')
    .description('change a setting on the running daemon (kept across restarts)')
    .argument('<key>', 'setting name')
    .argument('<value>', 'new value')
    .action(async (key: string, value: string) => {
      if (!SETTINGS.includes(key)) {
        throw usage(`unknown setting: ${key} (available: ${SETTINGS.join(', ')})`);
      }
      const seconds = Number(value);
      if (!Number.isInteger(seconds)) {
        throw usage(`${key} must be a whole number of seconds`);
      }
      const result = await client.request<{ pollIntervalSec: number }>('PATCH', '/settings', {
        pollIntervalSec: seconds,
      });
      ctx.stdout(`${key}=${result.pollIntervalSec}\n`);
    });

  program
    .command('rm')
    .description('remove a stock (all its alerts) or one alert level')
    .argument('<code>', 'stock code')
    .option('--at <price>', 'only the alert at this level')
    .action(async (rawCode: string, options: { at?: string }) => {
      const code = normalizeCodeOrUsage(rawCode);
      const level = options.at === undefined ? undefined : parsePositive(options.at, '--at');
      const matching = (await client.request<AlertRow[]>('GET', '/alerts')).filter(
        (alert) => alert.code === code && (level === undefined || alert.level === level),
      );
      for (const alert of matching) {
        await client.request('DELETE', `/alerts/${encodeURIComponent(alert.id)}`);
      }
      let removedStock = false;
      if (level === undefined) {
        removedStock = (
          await client.request<{ ok: boolean }>('DELETE', `/watchlist/${encodeURIComponent(code)}`)
        ).ok;
      }
      if (matching.length === 0 && !removedStock) {
        throw new CliError(`nothing to remove for ${code}`);
      }
      ctx.stdout(`removed ${matching.length} alert(s) for ${code}\n`);
    });

  return program;
}

function normalizeCodeOrUsage(raw: string): string {
  try {
    return normalizeCode(raw);
  } catch (error) {
    throw usage(error instanceof Error ? error.message : 'invalid code');
  }
}

/** Runs the CLI and resolves to the process exit code. */
export async function run(argv: string[], ctx: CliContext): Promise<number> {
  const program = buildProgram(ctx);
  try {
    await program.parseAsync(argv, { from: 'user' });
    return 0;
  } catch (error) {
    if (error instanceof CommanderError) {
      return error.exitCode === 0 ? 0 : EXIT_USAGE;
    }
    if (error instanceof CliError) {
      ctx.stderr(`${error.message}\n`);
      return error.exitCode;
    }
    ctx.stderr(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
