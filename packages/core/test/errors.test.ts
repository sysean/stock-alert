import { expect, it } from 'vitest';
import { MarketDataError } from '../src/errors.js';

it('exposes retry metadata and remains an Error', () => {
  const error = new MarketDataError('permission denied', {
    retryable: false,
    reason: 'permission',
    code: 40203,
  });

  expect(error).toBeInstanceOf(Error);
  expect(error).toBeInstanceOf(MarketDataError);
  expect(error.message).toBe('permission denied');
  expect(error.retryable).toBe(false);
  expect(error.reason).toBe('permission');
  expect(error.code).toBe(40203);
});
