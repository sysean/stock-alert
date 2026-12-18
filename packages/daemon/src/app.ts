import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  MarketDataError,
  classifySymbol,
  indexSymbol,
  isBoardCode,
  normalizeCode,
  type Alert,
  type AlertNotification,
  type Notifier,
  type Quote,
  type SymbolInfo,
} from '@stock-alert/core';
import {
  AlertRepository,
  DeliveriesRepository,
  EventRepository,
  KvRepository,
  openStorage,
  QuoteCacheRepository,
  WatchlistRepository,
} from '@stock-alert/core/storage';
import {
  createDefaultNotifierRegistry,
  DiscordNotifier,
  dispatchNotification,
  FeishuNotifier,
  MacNotifier,
  WindowsNotifier,
  type MacExec,
  type SleepFn,
  type WindowsExec,
} from '@stock-alert/notifiers';
import { createMarketDataRouter, createSourceRegistry, EastmoneyBoardSource } from '@stock-alert/sources';
import { ControlPlaneError, ControlPlaneServer } from './control-plane.js';
import type { DaemonConfig } from './config.js';
import { FailureMonitor } from './failure-monitor.js';
import { Logger } from './logger.js';
import { MarketCalendar, type TradeCalendarProvider } from './market-calendar.js';
import { IntradayService } from './intraday.js';
import { OverviewService } from './overview.js';
import { acquirePidfile, removePidfile } from './pidfile.js';
import { alertBody, alertTitle, runOnce, type MarketDataBatch } from './run-once.js';
import { createQuoteBatch } from './quote-batch.js';
import { PollScheduler } from './scheduler.js';

export interface DaemonOptions {
  config: DaemonConfig;
  dataDir: string;
  marketData?: MarketDataBatch;
  calendar?: { isMarketOpen(date: Date): Promise<boolean> };
  /** Authoritative stock list (tushare stock_basic). Without it the quote source verifies codes. */
  symbols?: { search(query: string): Promise<SymbolInfo[]> };
  calendarProvider?: TradeCalendarProvider;
  consoleSink?: (line: string) => void;
  clock?: { now(): Date };
  sleep?: SleepFn;
  pid?: number;
  isAlive?: (pid: number) => boolean;
  /** Set to false to drive polling manually through `tick()` (tests). */
  autoSchedule?: boolean;
  /** macOS and Windows get a native notification channel automatically. */
  platform?: NodeJS.Platform;
  macExec?: MacExec;
  windowsExec?: WindowsExec;
  /** Called after `POST /daemon/shutdown` has been answered. */
  onShutdownRequested?: () => void;
  reloadConfig?: () => Promise<DaemonConfig>;
}

export const MIN_POLL_SEC = 5;
export const MAX_POLL_SEC = 3600;
const POLL_KEY = 'poll_interval_sec';
const REPEATS = ['once', 'rearm', 'every'] as const;
const DIRECTIONS = ['up', 'down'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bad(message: string): ControlPlaneError {
  return new ControlPlaneError(400, message);
}

interface DesktopOptions {
  platform?: NodeJS.Platform;
  macExec?: MacExec;
  windowsExec?: WindowsExec;
}

/** The native notification channel for the running OS, if there is one. */
function desktopChannel(platform: NodeJS.Platform): 'mac' | 'windows' | undefined {
  if (platform === 'darwin') {
    return 'mac';
  }
  return platform === 'win32' ? 'windows' : undefined;
}

function buildNotifiers(
  config: DaemonConfig,
  consoleSink?: (line: string) => void,
  desktop: DesktopOptions = {},
): Notifier[] {
  const registry = createDefaultNotifierRegistry({ consoleSink });
  const { secrets } = config;
  registry.register(
    'discord',
    (entry) =>
      new DiscordNotifier({
        transport:
          typeof entry.transport === 'string'
            ? entry.transport
            : secrets.discordBotToken !== undefined && secrets.discordWebhookUrl === undefined
              ? 'bot'
              : 'webhook',
        webhookUrl: secrets.discordWebhookUrl,
        token: secrets.discordBotToken,
        channelId: secrets.discordChannelId,
        env: {},
      }),
  );
  registry.register(
    'feishu',
    () =>
      new FeishuNotifier({
        webhookUrl: secrets.feishuWebhookUrl,
        secret: secrets.feishuSecret,
        env: {},
      }),
  );
  registry.register('mac', () => new MacNotifier({ platform: desktop.platform, exec: desktop.macExec }));
  registry.register(
    'windows',
    () => new WindowsNotifier({ platform: desktop.platform, exec: desktop.windowsExec }),
  );
  const entries = [...config.notifiers];
  const native = desktopChannel(desktop.platform ?? process.platform);
  if (native !== undefined && !entries.some((entry) => entry.id === native)) {
    entries.push({ id: native });
  }
  const discordConfigured =
    secrets.discordWebhookUrl !== undefined || secrets.discordBotToken !== undefined;
  if (discordConfigured && !entries.some((entry) => entry.id === 'discord')) {
    entries.push({ id: 'discord' });
  }
  if (secrets.feishuWebhookUrl !== undefined && !entries.some((entry) => entry.id === 'feishu')) {
    entries.push({ id: 'feishu' });
  }
  return entries.map((entry) => registry.create(entry));
}

export class Daemon {
  public port = 0;

  public token = '';

  private readonly options: DaemonOptions;

  private config: DaemonConfig;

  private readonly clock: { now(): Date };

  private readonly startedAt: number;

  private readonly pid: number;

  private readonly storage;

  private readonly kv: KvRepository;

  private readonly alerts;

  private readonly quotes;

  private readonly events;

  private readonly deliveries;

  private readonly watchlist;

  private readonly logger: Logger;

  /** Codes of alerts skipped last poll for lack of a quote, so the warning is logged once per change. */
  private lastUnquoted = '';

  private readonly calendar: { isMarketOpen(date: Date): Promise<boolean> };

  private readonly marketData: MarketDataBatch;

  private readonly symbols: DaemonOptions['symbols'];

  private readonly overview: OverviewService;

  private readonly boards: EastmoneyBoardSource;

  private readonly intraday: IntradayService;

  /** Sina 5-minute bars; absent when a market data source is injected (tests). */
  private sinaIntraday?: (code: string) => Promise<Array<{ time: string; price: number }>>;

  private notifiers: Notifier[];

  private readonly monitor: FailureMonitor;

  private readonly scheduler: PollScheduler;

  private controlPlane?: ControlPlaneServer;

  private stopping?: Promise<void>;

  public backfillDone: Promise<void> = Promise.resolve();

  public constructor(options: DaemonOptions) {
    this.options = options;
    this.config = options.config;
    this.clock = options.clock ?? { now: () => new Date() };
    this.startedAt = this.clock.now().getTime();
    this.pid = options.pid ?? process.pid;
    mkdirSync(options.dataDir, { recursive: true });
    this.storage = openStorage(join(options.dataDir, 'stock-alert.db'));
    this.alerts = new AlertRepository(this.storage);
    this.quotes = new QuoteCacheRepository(this.storage);
    this.events = new EventRepository(this.storage);
    this.deliveries = new DeliveriesRepository(this.storage);
    this.watchlist = new WatchlistRepository(this.storage);
    this.logger = new Logger({
      dir: join(options.dataDir, 'logs'),
      clock: this.clock,
      secrets: Object.values(this.config.secrets).filter(
        (value): value is string => typeof value === 'string',
      ),
    });
    this.notifiers = buildNotifiers(this.config, options.consoleSink, this.desktopOptions());

    const kv = new KvRepository(this.storage);
    this.kv = kv;
    this.boards = new EastmoneyBoardSource({
      clock: this.clock,
      cachePath: join(options.dataDir, 'boards.json'),
    });
    this.applySavedInterval();
    this.symbols = options.symbols;
    if (options.marketData !== undefined) {
      this.marketData = options.marketData;
      this.calendar =
        options.calendar ??
        new MarketCalendar({
          repository: kv,
          provider: options.calendarProvider ?? (() => Promise.reject(new Error('no provider'))),
          clock: this.clock,
        });
    } else {
      const registry = createSourceRegistry({
        token: this.config.secrets.tushareToken,
        sinaBatchSize: 800,
      });
      // The breadth sweep asks for the whole market at once, so Sina batches are much larger than a poll.
      const router = createMarketDataRouter(registry);
      const sina = registry.realtime as {
        getIntraday?: (code: string, scale?: number, datalen?: number) => Promise<Array<{ time: string; price: number }>>;
      };
      if (typeof sina.getIntraday === 'function') {
        this.sinaIntraday = (code) => sina.getIntraday!(code);
      }
      // Concept boards (BK codes) come from Eastmoney; everything else stays on the Sina/tushare path.
      // A board outage only drops board quotes; stocks keep polling and alerting.
      this.marketData = createQuoteBatch({
        main: router,
        boards: this.boards,
        isBoard: isBoardCode,
        onBoardError: (error) =>
          this.logger.warn('board quotes unavailable, stocks keep polling', {
            error: error instanceof Error ? error.message : String(error),
          }),
        onBoardRecovered: () => this.logger.info('board quotes recovered'),
      });
      if (this.symbols === undefined && this.config.secrets.tushareToken !== undefined) {
        this.symbols = router;
      }
      const hasToken = this.config.secrets.tushareToken !== undefined;
      this.calendar =
        options.calendar ??
        new MarketCalendar({
          repository: kv,
          provider:
            options.calendarProvider ??
            (hasToken
              ? (date) => router.getTradeCalendar(date)
              : () => Promise.reject(new Error('no tushare token'))),
          clock: this.clock,
          warn: (message) => this.logger.warn(message),
        });
    }

    this.intraday = new IntradayService({
      fetchSina: (code) => this.sinaIntraday?.(code) ?? Promise.resolve([]),
      fetchBoard: (code) => this.boards.getIntraday(code),
      quoteOf: (code) => this.quotes.get(code),
      clock: this.clock,
      isMarketOpen: () => this.calendar.isMarketOpen(this.clock.now()),
      warn: (message, fields) => this.logger.warn(message, fields),
    });

    this.overview = new OverviewService({
      marketData: this.marketData,
      symbols: this.symbols,
      clock: this.clock,
      isMarketOpen: () => this.calendar.isMarketOpen(this.clock.now()),
      warn: (message, fields) => this.logger.warn(message, fields),
    });

    this.monitor = new FailureMonitor({
      pollIntervalSec: this.config.pollIntervalSec,
      events: this.events,
      notify: (notification) => this.dispatch(notification),
    });
    this.scheduler = new PollScheduler({
      pollIntervalSec: this.config.pollIntervalSec,
      calendar: this.calendar,
      poll: (now) => this.poll(now),
      clock: this.clock,
      onSuccess: () => this.monitor.recordSuccess(),
      onError: async (error) => {
        this.logger.error('poll failed', {
          error: error instanceof Error ? error.message : String(error),
        });
        const outcome = await this.monitor.recordFailure(error, this.clock.now());
        if (outcome.stop === true) {
          this.logger.error('polling stopped: data source credentials rejected');
        }
        return outcome;
      },
    });
  }

  public async start(overrides: { port?: number } = {}): Promise<void> {
    acquirePidfile(join(this.options.dataDir, 'daemon.pid'), this.pid, {
      isAlive: this.options.isAlive,
    });
    try {
      this.controlPlane = new ControlPlaneServer(this.controlPlaneDeps(), {
        tokenFile: join(this.options.dataDir, 'daemon.token'),
        host: this.config.host,
        port: overrides.port ?? this.config.port,
        apiToken: this.config.secrets.apiToken,
      });
      this.token = this.controlPlane.token;
      await this.controlPlane.listen(overrides.port ?? this.config.port);
      const address = this.controlPlane.server.address();
      this.port = typeof address === 'object' && address !== null ? address.port : 0;
    } catch (error) {
      removePidfile(join(this.options.dataDir, 'daemon.pid'), this.pid);
      throw error;
    }
    this.logger.info('daemon started', { pid: this.pid, port: this.port });
    this.backfillDone = this.backfill();
    this.boards.warm();
    if (this.options.autoSchedule !== false) {
      this.scheduler.start();
    }
  }

  public stop(): Promise<void> {
    this.stopping ??= (async () => {
      await this.scheduler.stop();
      await this.backfillDone;
      await this.controlPlane?.close();
      this.storage.close();
      removePidfile(join(this.options.dataDir, 'daemon.pid'), this.pid);
      this.logger.info('daemon stopped');
    })();
    return this.stopping;
  }

  /** Runs one scheduler cycle: market-hours gate, poll, failure handling. */
  public tick(): Promise<void> {
    return this.scheduler.tick();
  }

  private async poll(now: Date): Promise<void> {
    if (
      !this.alerts.list().some((alert) => alert.enabled) &&
      this.watchlist.list().length === 0
    ) {
      return;
    }
    const result = await runOnce(
      {
        marketData: this.marketData,
        alerts: this.alerts,
        quotes: this.quotes,
        events: this.events,
        deliveries: this.deliveries,
        notifiers: this.notifiers,
        watchlist: this.watchlist,
        sleep: this.options.sleep,
        clock: this.clock,
      },
      now,
    );
    if (result.firedEventIds.length > 0) {
      this.logger.info('alerts fired', { count: result.firedEventIds.length });
    }
    const unquoted = result.unquotedCodes.join(',');
    if (unquoted !== this.lastUnquoted && unquoted !== '') {
      this.logger.warn('alerts skipped: no quote', { codes: result.unquotedCodes });
    }
    this.lastUnquoted = unquoted;
  }

  private dispatch(notification: AlertNotification): Promise<unknown> {
    return dispatchNotification(notification, this.notifiers, {
      repository: this.deliveries,
      sleep: this.options.sleep,
      clock: this.clock,
    });
  }

  private controlPlaneDeps(): ConstructorParameters<typeof ControlPlaneServer>[0] {
    return {
      status: async () => ({
        uptime: Math.floor((this.clock.now().getTime() - this.startedAt) / 1000),
        pid: this.pid,
        pollIntervalSec: this.config.pollIntervalSec,
        marketOpen: await this.calendar.isMarketOpen(this.clock.now()),
        counts: { watchlist: this.watchlist.list().length, alerts: this.alerts.list().length },
      }),
      quotes: () =>
        this.quotes.list().map((quote) => ({ ...quote, kind: classifySymbol(quote.code) })),
      overview: () => this.overview.get(),
      onSearchBoards: (query) => this.boards.search(query),
      onIntraday: (codes) => this.intraday.get(codes),
      watchlist: this.watchlist,
      alerts: () =>
        this.alerts.list().map((alert) => ({
          ...alert,
          state: this.alerts.getState(alert.id)?.name ?? 'armed',
        })),
      events: this.events,
      channels: () => this.notifiers.map((n) => ({ id: n.id, kind: n.kind })),
      onCreateAlert: (input) => this.createAlert(input),
      onUpdateAlert: (id, patch) => this.updateAlert(id, patch),
      logs: (limit, level) => this.logger.tail(limit, level),
      onLookupSymbol: (code) => this.lookupSymbol(code),
      onUpdateSettings: (body) => this.updateSettings(body),
      onDeleteAlert: (id) => {
        if (!this.alerts.delete(id)) {
          throw new ControlPlaneError(404, `alert not found: ${id}`);
        }
        return { id, deleted: true };
      },
      onAlertTest: async (id) => {
        const alert = this.alerts.get(id);
        if (alert === undefined) {
          throw new ControlPlaneError(404, `alert not found: ${id}`);
        }
        return this.sendTest(this.notifiers, alert.code, alert.level, alert.direction, id, alert.note);
      },
      onChannelTest: async (id) => {
        const notifier = this.notifiers.find((n) => n.id === id);
        if (notifier === undefined) {
          throw new ControlPlaneError(404, `channel not found: ${id}`);
        }
        return this.sendTest([notifier], 'test', 0, 'up', 'test');
      },
      onReload: async () => {
        if (this.options.reloadConfig === undefined) {
          return;
        }
        this.config = await this.options.reloadConfig();
        this.applySavedInterval();
        this.notifiers = buildNotifiers(this.config, this.options.consoleSink, this.desktopOptions());
        this.logger.info('config reloaded (notifiers rebuilt; restart to change polling)');
      },
      onShutdown: () => {
        setImmediate(() => this.options.onShutdownRequested?.());
      },
    };
  }

  /** A poll interval chosen at runtime wins over the config files, so it survives restarts. */
  private applySavedInterval(): void {
    const saved = Number(this.kv.get(POLL_KEY));
    if (Number.isInteger(saved) && saved >= MIN_POLL_SEC && saved <= MAX_POLL_SEC) {
      this.config = { ...this.config, pollIntervalSec: saved };
    }
  }

  private updateSettings(body: unknown): { pollIntervalSec: number } {
    const value = isRecord(body) ? body.pollIntervalSec : undefined;
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < MIN_POLL_SEC ||
      value > MAX_POLL_SEC
    ) {
      throw bad(`pollIntervalSec must be an integer between ${MIN_POLL_SEC} and ${MAX_POLL_SEC}`);
    }
    this.config = { ...this.config, pollIntervalSec: value };
    this.kv.set(POLL_KEY, String(value));
    this.scheduler.setPollInterval(value);
    this.monitor.setPollInterval(value);
    this.logger.info('poll interval changed', { pollIntervalSec: value });
    return { pollIntervalSec: value };
  }

  private desktopOptions(): DesktopOptions {
    return {
      platform: this.options.platform,
      macExec: this.options.macExec,
      windowsExec: this.options.windowsExec,
    };
  }

  private async sendTest(
    notifiers: Notifier[],
    code: string,
    level: number,
    direction: 'up' | 'down',
    alertId: string,
    note?: string,
  ): Promise<unknown> {
    const now = this.clock.now();
    const event = this.events.create({ code, kind: 'test', ts: now.toISOString() });
    const cached = this.quotes.get(code);
    const isChannelTest = code === 'test';
    try {
      const results = await dispatchNotification(
        {
          title: isChannelTest ? '测试通知' : `测试：${alertTitle(code, cached?.name)}`,
          body: isChannelTest ? 'stock-alert 渠道测试' : `这是测试通知：${alertBody(direction, level, note)}`,
          severity: 'info',
          alertId,
          eventId: event.id,
          code,
            price: cached?.price ?? 0,
          level,
          direction,
          firedAt: now.toISOString(),
        },
        notifiers,
        { repository: this.deliveries, sleep: this.options.sleep, clock: this.clock },
      );
      return { results };
    } finally {
      // Test sends are not history: the temporary event exists only so deliveries have a parent row.
      this.events.delete(event.id);
    }
  }

  private async createAlert(input: unknown): Promise<Alert> {
    if (!isRecord(input)) {
      throw bad('request body must be an object');
    }
    const alert: Alert = {
      id: randomUUID(),
      code: this.parseCode(input.code),
      level: this.parseLevel(input.level),
      direction: this.parseEnum(input.direction, DIRECTIONS, 'direction', undefined),
      repeat: this.parseEnum(input.repeat, REPEATS, 'repeat', 'once'),
      rearmPct: this.parseNumber(input.rearmPct, 'rearmPct', 0.3),
      cooldownSec: this.parseNumber(input.cooldownSec, 'cooldownSec', 900),
      notifiers: this.parseNotifiers(input.notifiers),
      ...(typeof input.note === 'string' && input.note.trim() !== '' ? { note: input.note.trim() } : {}),
      enabled: input.enabled === false ? false : true,
      createdAt: this.clock.now().toISOString(),
    };
    await this.verifyStock(alert.code);
    this.alerts.create(alert);
    this.watchlist.add({ code: alert.code, addedAt: alert.createdAt });
    return alert;
  }

  /**
   * Rejects unknown codes and caches the name and last close so the UI can show them even when the market is closed.
   * tushare's stock list is authoritative for stocks; ETFs and indices are proved by the quote source instead,
   * because stock_basic only lists equities.
   */
  private async verifyStock(code: string): Promise<void> {
    const kind = classifySymbol(code);
    const name = kind === 'stock' ? await this.lookupName(code) : undefined;
    let quote: Quote | undefined;
    let failure: unknown;
    try {
      quote = (await this.marketData.getQuotes([code])).find((candidate) => candidate.code === code);
    } catch (error) {
      failure = error;
    }

    if (kind === 'stock' && name === undefined) {
      if (failure !== undefined) {
        if (failure instanceof MarketDataError && failure.reason === 'not-found') {
          throw bad(`stock not found: ${code}`);
        }
        const message = failure instanceof Error ? failure.message : String(failure);
        throw new ControlPlaneError(502, `cannot verify ${code} right now: ${message}`);
      }
      if (quote === undefined) {
        throw bad(`stock not found: ${code}`);
      }
    }

    if (quote !== undefined) {
      const resolvedName =
        name ?? (kind === 'index' ? indexSymbol(code)?.name : undefined) ?? quote.name;
      this.quotes.upsert(
        { ...quote, ...(resolvedName === undefined ? {} : { name: resolvedName }) },
        this.clock.now().toISOString(),
      );
      return;
    }
    if (kind !== 'stock') {
      if (failure !== undefined && !(failure instanceof MarketDataError && failure.reason === 'not-found')) {
        const message = failure instanceof Error ? failure.message : String(failure);
        throw new ControlPlaneError(502, `cannot verify ${code} right now: ${message}`);
      }
      throw bad(`stock not found: ${code}`);
    }
    if (failure !== undefined) {
      this.logger.warn('stock verified but no quote yet', { code });
    }
  }

  /** Name from tushare, undefined when tushare cannot answer; throws 400 when it answers and the code is not listed. */
  private async lookupName(code: string): Promise<string | undefined> {
    if (this.symbols === undefined) {
      return undefined;
    }
    let listed: SymbolInfo[];
    try {
      listed = await this.symbols.search('');
    } catch (error) {
      this.logger.warn('tushare stock list unavailable, falling back to quote source', {
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
    if (listed.length === 0) {
      return undefined;
    }
    const hit = listed.find((symbol) => symbol.code === code);
    if (hit === undefined) {
      throw bad(`stock not found: ${code}`);
    }
    return hit.name;
  }

  /** Name (and last price when available) for a code, used to confirm the target before adding an alert. */
  private async lookupSymbol(raw: string): Promise<Record<string, unknown>> {
    const code = this.parseCode(raw);
    const kind = classifySymbol(code);
    let name: string | undefined = kind === 'index' ? indexSymbol(code)?.name : undefined;
    if (kind === 'stock') {
      try {
        name = await this.lookupName(code);
      } catch {
        throw new ControlPlaneError(404, `stock not found: ${code}`);
      }
    }
    let quote: Quote | undefined;
    try {
      quote = (await this.marketData.getQuotes([code])).find((candidate) => candidate.code === code);
    } catch (error) {
      if (name === undefined) {
        if (error instanceof MarketDataError && error.reason === 'not-found') {
          throw new ControlPlaneError(404, `stock not found: ${code}`);
        }
        throw new ControlPlaneError(502, `cannot look up ${code} right now`);
      }
    }
    if (name === undefined && quote === undefined) {
      throw new ControlPlaneError(404, `stock not found: ${code}`);
    }
    return {
      code,
      kind,
      name: name ?? quote?.name ?? code,
      ...(quote === undefined ? {} : { price: quote.price, prevClose: quote.prevClose, ts: quote.ts }),
    };
  }

  /** Fills in names for stocks that were added before a quote was ever cached. */
  private async backfill(): Promise<void> {
    const cached = new Set(this.quotes.list().map((quote) => quote.code));
    const codes = new Set([
      ...this.watchlist.list().map((entry) => entry.code),
      ...this.alerts.list().map((alert) => alert.code),
    ]);
    for (const code of codes) {
      if (cached.has(code)) {
        continue;
      }
      try {
        await this.verifyStock(code);
      } catch (error) {
        this.logger.warn('quote backfill failed', {
          code,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private updateAlert(id: string, patch: unknown): Alert {
    const existing = this.alerts.get(id);
    if (existing === undefined) {
      throw new ControlPlaneError(404, `alert not found: ${id}`);
    }
    if (!isRecord(patch)) {
      throw bad('request body must be an object');
    }
    const next: Alert = {
      ...existing,
      ...(patch.level === undefined ? {} : { level: this.parseLevel(patch.level) }),
      ...(patch.direction === undefined
        ? {}
        : { direction: this.parseEnum(patch.direction, DIRECTIONS, 'direction', undefined) }),
      ...(patch.repeat === undefined
        ? {}
        : { repeat: this.parseEnum(patch.repeat, REPEATS, 'repeat', undefined) }),
      ...(patch.rearmPct === undefined
        ? {}
        : { rearmPct: this.parseNumber(patch.rearmPct, 'rearmPct', 0) }),
      ...(patch.cooldownSec === undefined
        ? {}
        : { cooldownSec: this.parseNumber(patch.cooldownSec, 'cooldownSec', 0) }),
      ...(patch.notifiers === undefined ? {} : { notifiers: this.parseNotifiers(patch.notifiers) }),
      ...(typeof patch.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
    };
    if (patch.note !== undefined) {
      if (patch.note !== null && typeof patch.note !== 'string') {
        throw bad('note must be a string');
      }
      const trimmed = typeof patch.note === 'string' ? patch.note.trim() : '';
      if (trimmed === '') {
        delete next.note;
      } else {
        next.note = trimmed;
      }
    }
    this.alerts.update(next);
    return next;
  }

  private parseCode(value: unknown): string {
    if (typeof value !== 'string') {
      throw bad('code is required');
    }
    try {
      return normalizeCode(value);
    } catch (error) {
      throw bad(error instanceof Error ? error.message : 'invalid code');
    }
  }

  private parseLevel(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw bad('level must be a positive number');
    }
    return value;
  }

  private parseNumber(value: unknown, name: string, fallback: number): number {
    if (value === undefined) {
      return fallback;
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw bad(`${name} must be a non-negative number`);
    }
    return value;
  }

  private parseEnum<T extends string>(
    value: unknown,
    allowed: readonly T[],
    name: string,
    fallback: T | undefined,
  ): T {
    if (value === undefined && fallback !== undefined) {
      return fallback;
    }
    if (typeof value !== 'string' || !allowed.includes(value as T)) {
      throw bad(`${name} must be one of: ${allowed.join(', ')}`);
    }
    return value as T;
  }

  private parseNotifiers(value: unknown): string[] {
    if (value === undefined) {
      return [];
    }
    if (!Array.isArray(value) || value.some((id) => typeof id !== 'string')) {
      throw bad('notifiers must be an array of channel ids');
    }
    const known = new Set(this.notifiers.map((n) => n.id));
    const unknown = (value as string[]).filter((id) => !known.has(id));
    if (unknown.length > 0) {
      throw bad(`unknown notifier: ${unknown.join(', ')}`);
    }
    return value as string[];
  }
}

export function createDaemon(options: DaemonOptions): Daemon {
  return new Daemon(options);
}
