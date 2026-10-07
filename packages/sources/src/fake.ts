import { MarketDataError, type MarketDataSource, type Quote } from '@stock-alert/core';

export class FakeSource implements MarketDataSource {
  public readonly id = 'fake';

  private readonly quotes = new Map<string, Quote>();

  public constructor(quotes: Iterable<Quote> = []) {
    this.setQuotes(quotes);
  }

  public setQuote(quote: Quote): void {
    this.quotes.set(quote.code, { ...quote, source: this.id });
  }

  public setQuotes(quotes: Iterable<Quote>): void {
    this.quotes.clear();
    for (const quote of quotes) {
      this.setQuote(quote);
    }
  }

  public async getQuote(code: string): Promise<Quote> {
    const quote = this.quotes.get(code);
    if (quote === undefined) {
      throw new MarketDataError(`No fake quote configured for ${code}`, {
        retryable: false,
        reason: 'not-found',
      });
    }

    return { ...quote };
  }

  public async getQuotes(codes: string[]): Promise<Quote[]> {
    return Promise.all(codes.map((code) => this.getQuote(code)));
  }
}
