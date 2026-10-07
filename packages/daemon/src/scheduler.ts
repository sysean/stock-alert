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

  private inFlight: Promise<void> | undefined;

  public constructor(options: SchedulerOptions) {
    this.options = options;
  }

  public start(): void {
    this.running = true;
    this.schedule(0);
  }

  public async stop(): Promise<void> {
    this.running = false;
    if (this.timer !== undefined) {
      (this.options.clearTimer ?? ((h) => clearTimeout(h as NodeJS.Timeout)))(this.timer);
      this.timer = undefined;
    }
    await this.inFlight;
  }

  public async tick(): Promise<void> {
    const clock = this.options.clock ?? { now: () => new Date() };
    let delayMs = (this.options.idleIntervalSec ?? 60) * 1000;
    try {
      const now = clock.now();
      // Gate on market hours: outside them nothing is fetched or evaluated.
      if (await this.options.calendar.isMarketOpen(now)) {
        delayMs = this.options.pollIntervalSec * 1000;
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
