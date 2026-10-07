import type { AlertNotification, Notifier } from '@stock-alert/core';
import type { Delivery } from '@stock-alert/core/storage';

export interface DeliveryLedger {
  upsert(delivery: Delivery): void;
}

export type SleepFn = (milliseconds: number) => Promise<void>;

export interface Clock {
  now(): Date;
}

export interface DispatchOptions {
  repository: DeliveryLedger;
  sleep?: SleepFn;
  clock?: Clock;
}

export interface DispatchResult {
  channel: string;
  status: 'sent' | 'failed';
  attempts: number;
  error?: string;
}

const RETRY_DELAYS = [1000, 5000, 30000] as const;

const defaultSleep: SleepFn = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const defaultClock: Clock = {
  now: () => new Date(),
};

type SendFailure = {
  error: string;
  retryable: boolean;
};

function failureFromThrown(error: unknown): SendFailure {
  return {
    error: error instanceof Error ? error.message : String(error),
    retryable: true,
  };
}

async function dispatchToNotifier(
  notification: AlertNotification,
  notifier: Notifier,
  options: Required<DispatchOptions>,
): Promise<DispatchResult> {
  let attempts = 0;
  let lastFailure: SendFailure | undefined;

  while (attempts <= RETRY_DELAYS.length) {
    attempts += 1;
    let result: Awaited<ReturnType<Notifier['send']>>;
    try {
      result = await notifier.send(notification);
    } catch (error) {
      lastFailure = failureFromThrown(error);
      result = {
        ok: false,
        error: lastFailure.error,
        retryable: lastFailure.retryable,
      };
    }

    if (result.ok) {
      options.repository.upsert({
        eventId: notification.eventId,
        channel: notifier.id,
        status: 'sent',
        attempts,
        sentAt: options.clock.now().toISOString(),
      });
      return { channel: notifier.id, status: 'sent', attempts };
    }

    lastFailure = {
      error: result.error,
      retryable: result.retryable,
    };
    const canRetry = result.retryable && attempts <= RETRY_DELAYS.length;
    options.repository.upsert({
      eventId: notification.eventId,
      channel: notifier.id,
      status: canRetry ? 'pending' : 'failed',
      attempts,
      error: result.error,
    });

    if (!canRetry) {
      return {
        channel: notifier.id,
        status: 'failed',
        attempts,
        error: result.error,
      };
    }

    await options.sleep(RETRY_DELAYS[attempts - 1]);
  }

  return {
    channel: notifier.id,
    status: 'failed',
    attempts,
    error: lastFailure?.error,
  };
}

export async function dispatchNotification(
  notification: AlertNotification,
  notifiers: Notifier[],
  options: DispatchOptions,
): Promise<DispatchResult[]> {
  const resolvedOptions: Required<DispatchOptions> = {
    repository: options.repository,
    sleep: options.sleep ?? defaultSleep,
    clock: options.clock ?? defaultClock,
  };
  return Promise.all(
    notifiers.map((notifier) =>
      dispatchToNotifier(notification, notifier, resolvedOptions),
    ),
  );
}
