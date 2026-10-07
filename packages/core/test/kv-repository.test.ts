import { expect, it } from 'vitest';
import { openStorage } from '../src/storage/index.js';
import { KvRepository } from '../src/storage/kv.js';

it('gets missing values as undefined and stores strings', () => {
  const storage = openStorage(':memory:');
  const repository = new KvRepository(storage);

  expect(repository.get('trade_cal:20261007')).toBeUndefined();

  repository.set('trade_cal:20261007', 'open');

  expect(repository.get('trade_cal:20261007')).toBe('open');
  storage.close();
});

it('overwrites an existing value and reports delete behavior', () => {
  const storage = openStorage(':memory:');
  const repository = new KvRepository(storage);

  repository.set('trade_cal:20261007', 'open');
  repository.set('trade_cal:20261007', 'closed');

  expect(repository.get('trade_cal:20261007')).toBe('closed');
  expect(repository.delete('trade_cal:20261007')).toBe(true);
  expect(repository.get('trade_cal:20261007')).toBeUndefined();
  expect(repository.delete('trade_cal:20261007')).toBe(false);
  storage.close();
});
