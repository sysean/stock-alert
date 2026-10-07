import type { Notifier } from '@stock-alert/core';
import { ConsoleNotifier, type ConsoleSink } from './console.js';

export type NotifierConfig = {
  id: string;
  [key: string]: unknown;
};

export type NotifierFactory = (config: NotifierConfig) => Notifier;

export class NotifierRegistry {
  private readonly factories = new Map<string, NotifierFactory>();

  public register(id: string, factory: NotifierFactory): void {
    this.factories.set(id, factory);
  }

  public has(id: string): boolean {
    return this.factories.has(id);
  }

  public ids(): string[] {
    return [...this.factories.keys()].sort();
  }

  public create(config: NotifierConfig): Notifier {
    const factory = this.factories.get(config.id);
    if (factory === undefined) {
      throw new Error(`Unknown notifier: ${config.id}`);
    }
    return factory(config);
  }
}

export interface DefaultNotifierRegistryOptions {
  consoleSink?: ConsoleSink;
}

export function createDefaultNotifierRegistry(
  options: DefaultNotifierRegistryOptions = {},
): NotifierRegistry {
  const registry = new NotifierRegistry();
  registry.register(
    'console',
    () => new ConsoleNotifier(options.consoleSink),
  );
  return registry;
}
