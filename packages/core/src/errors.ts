export interface MarketDataErrorOptions {
  retryable: boolean;
  reason: string;
  code?: number | string;
}

export class MarketDataError extends Error {
  public readonly retryable: boolean;

  public readonly reason: string;

  public readonly code?: number | string;

  public constructor(message: string, options: MarketDataErrorOptions) {
    super(message);
    this.name = 'MarketDataError';
    this.retryable = options.retryable;
    this.reason = options.reason;
    this.code = options.code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
