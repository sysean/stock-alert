import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Logger, redact } from '../src/logger.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'stock-alert-log-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

it('redacts known secrets, bearer tokens and discord webhook urls', () => {
  const text =
    'token=abc123 Authorization: Bearer xyz.789 https://discord.com/api/webhooks/1/secretpart';
  const out = redact(text, ['abc123']);
  expect(out).not.toContain('abc123');
  expect(out).not.toContain('xyz.789');
  expect(out).not.toContain('secretpart');
  expect(out).toContain('[REDACTED]');
});

it('redacts feishu and lark webhook urls', () => {
  const out = redact(
    'POST https://open.feishu.cn/open-apis/bot/v2/hook/feishu-part and https://open.larksuite.com/open-apis/bot/v2/hook/lark-part',
  );
  expect(out).not.toContain('feishu-part');
  expect(out).not.toContain('lark-part');
});

it('ignores empty secrets when redacting', () => {
  expect(redact('hello', [''])).toBe('hello');
});

it('writes redacted json lines to daemon.log', async () => {
  const now = new Date(2026, 9, 7, 10, 0, 0);
  const logger = new Logger({ dir, clock: { now: () => now }, secrets: ['s3cret'] });
  logger.info('started with s3cret', { port: 8787 });
  const lines = (await readFile(join(dir, 'daemon.log'), 'utf8')).trim().split('\n');
  expect(lines).toHaveLength(1);
  const entry = JSON.parse(lines[0] as string);
  expect(entry).toMatchObject({ level: 'info', msg: 'started with [REDACTED]', port: 8787 });
  expect(entry.ts).toBe(now.toISOString());
});

it('rotates on day change and prunes files older than retention', async () => {
  let now = new Date(2026, 9, 7, 23, 59, 0);
  const logger = new Logger({ dir, clock: { now: () => now }, retentionDays: 7 });
  logger.info('day one');
  await writeFile(join(dir, 'daemon.log.2026-09-20'), 'old');
  await writeFile(join(dir, 'daemon.log.2026-10-05'), 'recent');
  now = new Date(2026, 9, 8, 0, 1, 0);
  logger.info('day two');
  const files = (await readdir(dir)).sort();
  expect(files).toEqual(['daemon.log', 'daemon.log.2026-10-05', 'daemon.log.2026-10-07']);
  expect(await readFile(join(dir, 'daemon.log'), 'utf8')).toContain('day two');
  expect(await readFile(join(dir, 'daemon.log.2026-10-07'), 'utf8')).toContain('day one');
});

it('rotates a stale daemon.log left from a previous day at startup', async () => {
  await writeFile(join(dir, 'daemon.log'), 'yesterday\n');
  const yesterday = new Date(2026, 9, 6, 12, 0, 0);
  await utimes(join(dir, 'daemon.log'), yesterday, yesterday);
  const logger = new Logger({ dir, clock: { now: () => new Date(2026, 9, 7, 9, 0, 0) } });
  logger.info('today');
  expect(await readFile(join(dir, 'daemon.log.2026-10-06'), 'utf8')).toBe('yesterday\n');
});

it('tails recent entries newest first, filtered by level, skipping garbage lines', async () => {
  let t = 0;
  const logger = new Logger({ dir, clock: { now: () => new Date(2026, 9, 7, 10, 0, t++) } });
  logger.info('one');
  logger.error('two', { error: 'boom' });
  logger.warn('three');
  await writeFile(join(dir, 'daemon.log'), `${await readFile(join(dir, 'daemon.log'), 'utf8')}not json\n`);
  logger.error('four');
  expect(logger.tail(10).map((e) => e.msg)).toEqual(['four', 'three', 'two', 'one']);
  expect(logger.tail(10, 'error').map((e) => e.msg)).toEqual(['four', 'two']);
  expect(logger.tail(2).map((e) => e.msg)).toEqual(['four', 'three']);
  expect(logger.tail(10, 'error')[1]).toMatchObject({ level: 'error', error: 'boom' });
});

it('tail still redacts secrets and falls back to the previous day when today has few entries', async () => {
  let now = new Date(2026, 9, 7, 23, 0, 0);
  const logger = new Logger({ dir, clock: { now: () => now }, secrets: ['s3cret'] });
  logger.info('yesterday has s3cret');
  now = new Date(2026, 9, 8, 0, 5, 0);
  logger.info('today');
  const msgs = logger.tail(10).map((e) => e.msg);
  expect(msgs).toEqual(['today', 'yesterday has [REDACTED]']);
});

it('tail on a missing log returns an empty list', () => {
  expect(new Logger({ dir }).tail(10)).toEqual([]);
});
