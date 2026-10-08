import { expect, it } from 'vitest';
import { openStorage, WatchlistRepository } from '../src/storage/index.js';

it('adds, lists, and removes watchlist entries', () => {
  const storage = openStorage(':memory:');
  const repository = new WatchlistRepository(storage);

  try {
    repository.add({
      code: '600519.SH',
      addedAt: '2026-10-07T01:00:00.000Z',
      note: 'core holding',
    });
    repository.add({
      code: '000001.SZ',
      addedAt: '2026-10-07T01:01:00.000Z',
    });

    expect(repository.list()).toEqual([
      {
        code: '600519.SH',
        addedAt: '2026-10-07T01:00:00.000Z',
        note: 'core holding',
        pinned: false,
      },
      {
        code: '000001.SZ',
        addedAt: '2026-10-07T01:01:00.000Z',
        pinned: false,
      },
    ]);

    expect(repository.remove('600519.SH')).toBe(true);
    expect(repository.remove('600519.SH')).toBe(false);
    expect(repository.list()).toEqual([
      {
        code: '000001.SZ',
        addedAt: '2026-10-07T01:01:00.000Z',
        pinned: false,
      },
    ]);
  } finally {
    storage.close();
  }
});

it('pins and unpins entries, keeps the pin when an entry is re-added, and reports unknown codes', () => {
  const storage = openStorage(':memory:');
  const repository = new WatchlistRepository(storage);
  try {
    repository.add({ code: '600519.SH', addedAt: '2026-10-07T01:00:00.000Z' });
    repository.add({ code: '000001.SZ', addedAt: '2026-10-07T01:01:00.000Z' });

    expect(repository.setPinned('000001.SZ', true)).toBe(true);
    expect(repository.list().map((e) => [e.code, e.pinned])).toEqual([
      ['600519.SH', false],
      ['000001.SZ', true],
    ]);

    repository.add({ code: '000001.SZ', addedAt: '2026-10-08T00:00:00.000Z', note: 'again' });
    expect(repository.list().find((e) => e.code === '000001.SZ')?.pinned).toBe(true);

    expect(repository.setPinned('000001.SZ', false)).toBe(true);
    expect(repository.list().every((e) => e.pinned === false)).toBe(true);
    expect(repository.setPinned('999999.SH', true)).toBe(false);
  } finally {
    storage.close();
  }
});
