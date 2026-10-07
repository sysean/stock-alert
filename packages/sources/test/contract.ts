import { describe, expect, it } from 'vitest';
import type { MarketDataSource } from '@stock-alert/core';

export function runMarketDataSourceContract(
  name: string,
  create: () => MarketDataSource,
): void {
  describe(`${name} MarketDataSource contract`, () => {
    it('returns a quote for the requested code', async () => {
      const code = '600519.SH';
      const quote = await create().getQuote(code);

      expect(quote.code).toBe(code);
      expect(quote.source).toBeTruthy();
      expect(quote.ts).toBeTruthy();
    });

    it('returns one quote for every requested code', async () => {
      const codes = ['600519.SH', '000001.SZ'];
      const quotes = await create().getQuotes(codes);

      expect(quotes).toHaveLength(codes.length);
      expect(new Set(quotes.map((quote) => quote.code))).toEqual(new Set(codes));
    });
  });
}
