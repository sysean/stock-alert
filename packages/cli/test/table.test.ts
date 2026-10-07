import { expect, it } from 'vitest';
import { displayWidth, renderTable } from '../src/table.js';

it('counts CJK characters as two columns', () => {
  expect(displayWidth('abc')).toBe(3);
  expect(displayWidth('贵州茅台')).toBe(8);
});

it('aligns columns by display width without colour', () => {
  const out = renderTable(['code', 'name'], [['600519.SH', '贵州茅台'], ['1', 'ab']], { color: false });
  expect(out).toBe(
    ['code       name', '600519.SH  贵州茅台', '1          ab', ''].join('\n'),
  );
});

it('colours cells but keeps alignment based on plain text', () => {
  const out = renderTable(['x'], [[{ text: '+1.2%', color: 'red' }], ['a']], { color: true });
  expect(out).toContain('\u001b[31m+1.2%\u001b[0m');
  const plain = out.replace(/\u001b\[\d+m/g, '').split('\n');
  expect(plain[1]).toBe('+1.2%');
});
