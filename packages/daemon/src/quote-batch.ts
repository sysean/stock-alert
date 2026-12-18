import type { Quote } from '@stock-alert/core';
import type { MarketDataBatch } from './run-once.js';

export interface QuoteBatchOptions {
  /** Stocks, ETFs and indices (Sina / tushare). A failure here fails the poll. */
  main: MarketDataBatch;
  /** Concept boards (Eastmoney). A failure here only drops the board quotes. */
  boards: MarketDataBatch;
  isBoard: (code: string) => boolean;
  /** Called once when board quotes start failing. */
  onBoardError?: (error: unknown) => void;
  /** Called once when board quotes work again after a failure. */
  onBoardRecovered?: () => void;
}

/**
 * Routes codes to the main and board sources and merges the answers, so a refusing board API
 * cannot stop stock quotes and stock alerts.
 */
export function createQuoteBatch(options: QuoteBatchOptions): MarketDataBatch {
  let boardsFailing = false;

  const boardQuotes = async (codes: string[]): Promise<Quote[]> => {
    if (codes.length === 0) {
      return [];
    }
    try {
      const quotes = await options.boards.getQuotes(codes);
      if (boardsFailing) {
        boardsFailing = false;
        options.onBoardRecovered?.();
      }
      return quotes;
    } catch (error) {
      if (!boardsFailing) {
        boardsFailing = true;
        options.onBoardError?.(error);
      }
      return [];
    }
  };

  return {
    getQuotes: async (codes: string[]) => {
      const boardCodes = codes.filter((code) => options.isBoard(code));
      const otherCodes = codes.filter((code) => !options.isBoard(code));
      const [quotes, boards] = await Promise.all([
        otherCodes.length === 0 ? Promise.resolve([]) : options.main.getQuotes(otherCodes),
        boardQuotes(boardCodes),
      ]);
      return [...quotes, ...boards];
    },
  };
}
