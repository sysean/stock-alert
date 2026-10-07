import { Command, CommanderError } from 'commander';
import { readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { ApiClient } from './client.js';
import { logPath, startDaemon, stopDaemon } from './daemon-control.js';
import { CliError, EXIT_USAGE, type CliContext } from './context.js';

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h > 0 ? `${h}h${m}m` : m > 0 ? `${m}m${s}s` : `${s}s`;
}

export function buildProgram(ctx: CliContext): Command {
  const client = new ApiClient(ctx);
  const program = new Command('sa')
    .description('stock-alert command line client')
    .exitOverride()
    .configureOutput({
      writeOut: (s) => ctx.stdout(s),
      writeErr: (s) => ctx.stderr(s),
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

  return program;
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
