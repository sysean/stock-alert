import { expect, it, vi } from 'vitest';
import type { Quote } from '@stock-alert/core';
import { createQuoteBatch } from '../src/quote-batch.js';

const q = (code: string): Quote => ({ code, price: 1, ts: '2026-12-18T03:00:00.000Z', source: 'test' });
const isBoard = (code: string) => code.startsWith('BK');

it('splits codes between the main source and the board source', async () => {
  const main = vi.fn(async (codes: string[]) => codes.map(q));
  const boards = vi.fn(async (codes: string[]) => codes.map(q));
  const batch = createQuoteBatch({ main: { getQuotes: main }, boards: { getQuotes: boards }, isBoard });

  const quotes = await batch.getQuotes(['600519.SH', 'BK0877']);

  expect(quotes.map((quote) => quote.code)).toEqual(['600519.SH', 'BK0877']);
  expect(main).toHaveBeenCalledWith(['600519.SH']);
  expect(boards).toHaveBeenCalledWith(['BK0877']);
});

it('keeps stock quotes flowing when the board source fails, reporting each outage once', async () => {
  let boardsDown = true;
  const onBoardError = vi.fn();
  const onBoardRecovered = vi.fn();
  const batch = createQuoteBatch({
    main: { getQuotes: async (codes) => codes.map(q) },
    boards: {
      getQuotes: async (codes) => {
        if (boardsDown) {
          throw new Error('Eastmoney request failed: fetch failed');
        }
        return codes.map(q);
      },
    },
    isBoard,
    onBoardError,
    onBoardRecovered,
  });

  await expect(batch.getQuotes(['600519.SH', 'BK0877'])).resolves.toEqual([q('600519.SH')]);
  await expect(batch.getQuotes(['600519.SH', 'BK0877'])).resolves.toEqual([q('600519.SH')]);
  expect(onBoardError).toHaveBeenCalledTimes(1);
  expect(onBoardError.mock.calls[0]?.[0]).toBeInstanceOf(Error);

  boardsDown = false;
  await expect(batch.getQuotes(['600519.SH', 'BK0877'])).resolves.toHaveLength(2);
  await batch.getQuotes(['600519.SH', 'BK0877']);
  expect(onBoardRecovered).toHaveBeenCalledTimes(1);
});

it('still fails the poll when the main source fails', async () => {
  const batch = createQuoteBatch({
    main: {
      getQuotes: async () => {
        throw new Error('sina down');
      },
    },
    boards: { getQuotes: async (codes) => codes.map(q) },
    isBoard,
  });
  await expect(batch.getQuotes(['600519.SH', 'BK0877'])).rejects.toThrow('sina down');
});

it('does not call a source that has no codes to quote', async () => {
  const boards = vi.fn(async () => []);
  const batch = createQuoteBatch({ main: { getQuotes: async (codes) => codes.map(q) }, boards: { getQuotes: boards }, isBoard });
  await batch.getQuotes(['600519.SH']);
  expect(boards).not.toHaveBeenCalled();
});
