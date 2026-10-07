import { Command, CommanderError } from 'commander';
import { ApiClient } from './client.js';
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
