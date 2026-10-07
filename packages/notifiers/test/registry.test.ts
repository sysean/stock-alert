import { expect, it } from 'vitest';
import type { Notifier } from '@stock-alert/core';
import {
  NotifierRegistry,
  createDefaultNotifierRegistry,
} from '../src/registry.js';

function notifier(id: string): Notifier {
  return {
    id,
    kind: 'push',
    send: async () => ({ ok: true }),
    healthcheck: async () => undefined,
  };
}

it('registers factories and creates notifiers from config', () => {
  const registry = new NotifierRegistry();
  const received: Record<string, unknown>[] = [];
  registry.register('custom', (config) => {
    received.push(config);
    return notifier('custom');
  });

  expect(registry.has('custom')).toBe(true);
  expect(registry.ids()).toEqual(['custom']);
  expect(registry.create({ id: 'custom', endpoint: 'local' }).id).toBe('custom');
  expect(received).toEqual([{ id: 'custom', endpoint: 'local' }]);
});

it('returns stable sorted ids and rejects unknown notifier ids', () => {
  const registry = new NotifierRegistry();
  registry.register('zeta', () => notifier('zeta'));
  registry.register('alpha', () => notifier('alpha'));

  expect(registry.ids()).toEqual(['alpha', 'zeta']);
  expect(() => registry.create({ id: 'missing' })).toThrow('Unknown notifier: missing');
});

it('registers console in the default registry', () => {
  const registry = createDefaultNotifierRegistry();

  expect(registry.has('console')).toBe(true);
  expect(registry.ids()).toEqual(['console']);
  expect(registry.create({ id: 'console' }).id).toBe('console');
});
