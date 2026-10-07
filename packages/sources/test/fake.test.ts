import { expect, it } from 'vitest';
import type { Quote } from '@stock-alert/core';
import { FakeSource } from '../src/fake.js';
import { runMarketDataSourceContract } from './contract.js';

function quote(code: string, price: number): Quote {
  return {
    code,
    price,
    ts: '2026-10-07T01:00:00.000Z',
    source: 'fake',
  };
}

runMarketDataSourceContract(
  'FakeSource',
  () => new FakeSource([quote('600519.SH', 1500), quote('000001.SZ', 12)]),
);

it('throws when a quote has not been fed into the source', async () => {
  const source = new FakeSource();

  await expect(source.getQuote('600519.SH')).rejects.toThrow(
    'No fake quote configured for 600519.SH',
  );
});

it('allows tests to feed and replace quotes', async () => {
  const source = new FakeSource();
  source.setQuote(quote('600519.SH', 1500));

  expect(await source.getQuote('600519.SH')).toEqual(quote('600519.SH', 1500));

  source.setQuotes([quote('600519.SH', 1501)]);
  await expect(source.getQuote('000001.SZ')).rejects.toThrow(
    'No fake quote configured for 000001.SZ',
  );
  expect(await source.getQuote('600519.SH')).toEqual(quote('600519.SH', 1501));
});

it('reports a missing quote as a non-retryable not-found error', async () => {
  await expect(new FakeSource().getQuote('600519.SH')).rejects.toMatchObject({
    name: 'MarketDataError',
    reason: 'not-found',
    retryable: false,
  });
});
