export interface SchedulerOptions {
  pollIntervalSec: number;
  idleIntervalSec?: number;
  calendar: { isMarketOpen(date: Date): Promise<boolean> };
  poll: (now: Date) => Promise<unknown>;
  clock?: { now(): Date };
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  onError?: (error: unknown) => FailureDirective | void | Promise<FailureDirective | void>;
  onSuccess?: () => void;
}

export interface FailureDirective {
  delayMs?: number;
  stop?: boolean;
}

export class PollScheduler {
  private readonly options: SchedulerOptions;

  private timer: unknown;

  private running = false;

  private pollIntervalSec: number;

  private mode: 'open' | 'idle' = 'idle';

  private inFlight: Promise<void> | undefined;

  public constructor(options: SchedulerOptions) {
    this.options = options;
    this.pollIntervalSec = options.pollIntervalSec;
  }

  public start(): void {
    this.running = true;
    this.schedule(0);
  }

  /** Applies a new interval at once while polling; the closed-market idle check is never shortened. */
  public setPollInterval(seconds: number): void {
    this.pollIntervalSec = seconds;
    if (this.running && this.timer !== undefined && this.mode === 'open') {
      this.cancelTimer();
      this.schedule(seconds * 1000);
    }
  }

  private cancelTimer(): void {
    if (this.timer !== undefined) {
      (this.options.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout)))(this.timer);
      this.timer = undefined;
    }
  }

  public async stop(): Promise<void> {
    this.running = false;
    this.cancelTimer();
    await this.inFlight;
  }

  public async tick(): Promise<void> {
    const clock = this.options.clock ?? { now: () => new Date() };
    let delayMs = (this.options.idleIntervalSec ?? 60) * 1000;
    try {
      const now = clock.now();
      // Gate on market hours: outside them nothing is fetched or evaluated.
      const open = await this.options.calendar.isMarketOpen(now);
      this.mode = open ? 'open' : 'idle';
      if (open) {
        delayMs = this.pollIntervalSec * 1000;
        await this.options.poll(now);
        this.options.onSuccess?.();
      }
    } catch (error) {
      const directive = await this.options.onError?.(error);
      if (directive?.stop === true) {
        this.running = false;
      }
      delayMs = directive?.delayMs ?? delayMs;
    }
    if (this.running) {
      this.schedule(delayMs);
    }
  }

  private schedule(ms: number): void {
    const setTimer = this.options.setTimer ?? ((fn, delay) => setTimeout(fn, delay));
    this.timer = setTimer(() => {
      this.timer = undefined;
      this.inFlight = this.tick().finally(() => {
        this.inFlight = undefined;
      });
    }, ms);
  }
}
