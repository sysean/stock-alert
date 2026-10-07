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
      },
      {
        code: '000001.SZ',
        addedAt: '2026-10-07T01:01:00.000Z',
      },
    ]);

    expect(repository.remove('600519.SH')).toBe(true);
    expect(repository.remove('600519.SH')).toBe(false);
    expect(repository.list()).toEqual([
      {
        code: '000001.SZ',
        addedAt: '2026-10-07T01:01:00.000Z',
      },
    ]);
  } finally {
    storage.close();
  }
});
