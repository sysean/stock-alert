import { describe, expect, it } from 'vitest';
import { normalizeCode } from '../src/normalizeCode.js';

describe('normalizeCode', () => {
  it.each([
    ['600519', '600519.SH'],
    ['000001', '000001.SZ'],
    ['300750', '300750.SZ'],
    ['688981', '688981.SH'],
    ['430047', '430047.BJ'],
    ['800001', '800001.BJ'],
    ['830047.BJ', '830047.BJ'],
    ['512800', '512800.SH'],
    ['588000', '588000.SH'],
    ['159915', '159915.SZ'],
    ['161725', '161725.SZ'],
    ['000001.SH', '000001.SH'],
    ['BK0877', 'BK0877'],
    ['bk1128', 'BK1128'],
  ])('normalizes %s to %s', (input, expected) => {
    expect(normalizeCode(input)).toBe(expected);
  });
});
