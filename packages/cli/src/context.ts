export interface CliContext {
  home: string;
  env: Record<string, string | undefined>;
  stdout(text: string): void;
  stderr(text: string): void;
  isTTY?: boolean;
  fetch: typeof fetch;
  isAlive(pid: number): boolean;
  kill(pid: number, signal: NodeJS.Signals): void;
  /** Starts the daemon detached and returns its pid. */
  spawnDaemon(): number;
  sleep(ms: number): Promise<void>;
  /** Lets `logs -f` end; unset means run until interrupted. */
  stopped?: () => boolean;
}

export class CliError extends Error {
  public readonly exitCode: number;

  public constructor(message: string, exitCode = 1) {
    super(message);
    this.name = 'CliError';
    this.exitCode = exitCode;
  }
}

export const EXIT_UNREACHABLE = 3;
export const EXIT_USAGE = 2;
