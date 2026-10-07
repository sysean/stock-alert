export interface SignalSource {
  once(signal: 'SIGTERM' | 'SIGINT', listener: () => void): unknown;
}

export type ShutdownStep = () => void | Promise<void>;

export interface ShutdownHooks {
  onDone?: () => void;
  onError?: (error: unknown) => void;
}

/** Runs the steps once, in order, on the first SIGTERM/SIGINT; a failing step does not skip the rest. */
export function registerShutdown(
  source: SignalSource,
  steps: ShutdownStep[],
  hooks: ShutdownHooks = {},
): () => Promise<void> {
  let running: Promise<void> | undefined;
  const run = (): Promise<void> => {
    running ??= (async () => {
      for (const step of steps) {
        try {
          await step();
        } catch (error) {
          hooks.onError?.(error);
        }
      }
      hooks.onDone?.();
    })();
    return running;
  };
  source.once('SIGTERM', () => void run());
  source.once('SIGINT', () => void run());
  return run;
}
