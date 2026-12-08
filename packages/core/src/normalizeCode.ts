import { isBoardCode } from './market.js';

const exchangeByPrefix: Record<string, string> = {
  '0': 'SZ',
  '1': 'SZ',
  '3': 'SZ',
  '4': 'BJ',
  '5': 'SH',
  '6': 'SH',
  '8': 'BJ',
  '9': 'SH',
};

export function normalizeCode(code: string): string {
  // Board codes (BK0877) have no exchange suffix of their own and stay as typed, upper-cased.
  if (isBoardCode(code)) {
    return code.trim().toUpperCase();
  }

  const qualifiedCode = /^(\d{6})\.(SH|SZ|BJ)$/i.exec(code);
  if (qualifiedCode) {
    return `${qualifiedCode[1]}.${qualifiedCode[2].toUpperCase()}`;
  }

  if (!/^\d{6}$/.test(code)) {
    throw new Error(`Invalid stock code: ${code}`);
  }

  const exchange = exchangeByPrefix[code[0]];
  if (!exchange) {
    throw new Error(`Cannot determine exchange for stock code: ${code}`);
  }

  return `${code}.${exchange}`;
}
