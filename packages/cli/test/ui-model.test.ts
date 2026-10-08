import { expect, it } from 'vitest';
import {
  buildRows,
  changePct,
  formatPct,
  liveAlerts,
  nearestLevel,
  positionPct,
  scaleFor,
} from '../ui/model.js';

const alert = (over: Record<string, unknown>) => ({
  id: 'a',
  code: '600519.SH',
  level: 1550,
  direction: 'up',
  repeat: 'once',
  enabled: true,
  state: 'armed',
  ...over,
});

it('computes change percent and formats signed percentages', () => {
  expect(changePct(1500, 1450)).toBeCloseTo(3.448, 2);
  expect(changePct(1500, undefined)).toBeNull();
  expect(changePct(1500, 0)).toBeNull();
  expect(formatPct(3.448)).toBe('+3.45%');
  expect(formatPct(-0.5)).toBe('-0.50%');
  expect(formatPct(0)).toBe('0.00%');
  expect(formatPct(null)).toBe('-');
});

it('keeps only enabled, non-expired alerts as live', () => {
  const rows = [
    alert({ id: '1' }),
    alert({ id: '2', enabled: false }),
    alert({ id: '3', state: 'expired' }),
    alert({ id: '4', state: 'disarmed' }),
  ];
  expect(liveAlerts(rows).map((a) => a.id)).toEqual(['1', '4']);
});

it('finds the nearest live level and its signed distance', () => {
  const near = nearestLevel(1500, [alert({ level: 1550 }), alert({ id: 'b', level: 1400, direction: 'down' })]);
  expect(near?.alert.level).toBe(1550);
  expect(near?.distancePct).toBeCloseTo(3.333, 2);
  expect(nearestLevel(1500, [])).toBeNull();
  expect(nearestLevel(null, [alert({})])).toBeNull();
});

it('builds a padded scale that always contains the price and every level', () => {
  const scale = scaleFor(1500, [1400, 1550]);
  expect(scale.min).toBeLessThan(1400);
  expect(scale.max).toBeGreaterThan(1550);
  const flat = scaleFor(100, []);
  expect(flat.min).toBeLessThan(100);
  expect(flat.max).toBeGreaterThan(100);
  const noPrice = scaleFor(null, [10, 20]);
  expect(noPrice.min).toBeLessThan(10);
});

it('maps values onto 0-100 and clamps', () => {
  const scale = { min: 0, max: 200 };
  expect(positionPct(50, scale)).toBe(25);
  expect(positionPct(-10, scale)).toBe(0);
  expect(positionPct(999, scale)).toBe(100);
});

it('joins watchlist, quotes and alerts into sorted rows', () => {
  const rows = buildRows(
    [{ code: '600519.SH' }, { code: '000001.SZ' }],
    [{ code: '600519.SH', name: '贵州茅台', price: 1500, prevClose: 1450 }],
    [alert({ level: 1550 })],
  );
  expect(rows.map((r) => r.code)).toEqual(['000001.SZ', '600519.SH']);
  const moutai = rows[1];
  expect(moutai.name).toBe('贵州茅台');
  expect(moutai.alerts).toHaveLength(1);
  expect(moutai.liveAlerts).toHaveLength(1);
  expect(moutai.nearest?.alert.level).toBe(1550);
  expect(rows[0].price).toBeNull();
});

import {
  deviationPct,
  filterRows,
  proximityOf,
  quoteFreshness,
  sortRows,
  summarize,
} from '../ui/model.js';

const row = (over: Record<string, unknown>) => ({
  code: '600519.SH',
  name: '贵州茅台',
  price: 100,
  changePct: 0,
  nearest: null,
  liveAlerts: [],
  alerts: [],
  ...over,
});
const near = (d: number) => ({ alert: { level: 100 * (1 + d / 100) }, distancePct: d });

it('computes the signed deviation of a level from the price', () => {
  expect(deviationPct(100, 103)).toBeCloseTo(3);
  expect(deviationPct(100, 97)).toBeCloseTo(-3);
  expect(deviationPct(null, 97)).toBeNull();
  expect(deviationPct(0, 97)).toBeNull();
});

it('classifies proximity: near within 1%, otherwise far, none without a level', () => {
  expect(proximityOf(row({ nearest: near(0.4) }))).toBe('near');
  expect(proximityOf(row({ nearest: near(-1) }))).toBe('near');
  expect(proximityOf(row({ nearest: near(1.01) }))).toBe('far');
  expect(proximityOf(row({ nearest: null }))).toBe('none');
});

it('sorts by proximity (closest first, rows without levels last), change or code', () => {
  const rows = [
    row({ code: 'B', changePct: 1, nearest: near(5) }),
    row({ code: 'A', changePct: -3, nearest: near(-0.5) }),
    row({ code: 'C', changePct: null, nearest: null }),
  ];
  expect(sortRows(rows, 'proximity').map((r) => r.code)).toEqual(['A', 'B', 'C']);
  expect(sortRows(rows, 'change').map((r) => r.code)).toEqual(['B', 'A', 'C']);
  expect(sortRows(rows, 'code').map((r) => r.code)).toEqual(['A', 'B', 'C']);
  expect(rows.map((r) => r.code)).toEqual(['B', 'A', 'C']);
});

it('filters rows by code or name, case-insensitively', () => {
  const rows = [row({ code: '600519.SH', name: '贵州茅台' }), row({ code: '000001.SZ', name: '平安银行' })];
  expect(filterRows(rows, '茅台')).toHaveLength(1);
  expect(filterRows(rows, '0000')).toHaveLength(1);
  expect(filterRows(rows, '  ')).toHaveLength(2);
  expect(filterRows(rows, 'zzz')).toHaveLength(0);
});

it('summarizes near-trigger counts and fires from the last 24 hours', () => {
  const now = new Date('2026-10-08T01:00:00Z');
  const rows = [row({ nearest: near(0.5) }), row({ code: 'X', nearest: near(4) })];
  const events = [
    { kind: 'fired', code: '600519.SH', ts: '2026-10-07T23:00:00Z' },
    { kind: 'fired', code: '600519.SH', ts: '2026-10-06T01:00:00Z' },
    { kind: 'error', code: 'system', ts: '2026-10-07T23:30:00Z' },
  ];
  const summary = summarize(rows, events, now);
  expect(summary.nearCount).toBe(1);
  expect(summary.recentFires).toHaveLength(1);
  expect(summary.recentErrors).toHaveLength(1);
});

it('describes quote freshness: closing price when closed, stale when open and old', () => {
  const now = new Date('2026-10-08T02:00:00Z');
  expect(quoteFreshness(null, now, true)).toEqual({ label: '无行情', stale: false });
  const closed = quoteFreshness('2026-09-30T15:34:59+08:00', now, false);
  expect(closed.label).toMatch(/收盘/);
  expect(closed.stale).toBe(false);
  expect(quoteFreshness('2026-10-08T01:59:30Z', now, true).stale).toBe(false);
  const stale = quoteFreshness('2026-10-08T01:50:00Z', now, true);
  expect(stale.stale).toBe(true);
  expect(stale.label).toMatch(/滞后/);
});

import { formatLogFields } from '../ui/model.js';

it('formats the extra fields of a log entry as key=value pairs', () => {
  expect(formatLogFields({ ts: 't', level: 'error', msg: 'poll failed', error: 'boom', code: '600519.SH' })).toBe(
    'error=boom code=600519.SH',
  );
  expect(formatLogFields({ ts: 't', level: 'info', msg: 'x' })).toBe('');
  expect(formatLogFields({ ts: 't', level: 'info', msg: 'x', n: 3, nested: { a: 1 } })).toBe('n=3 nested={"a":1}');
});

import { firedTodayByCode } from '../ui/model.js';

it('counts fired events per stock for the local calendar day only', () => {
  const now = new Date(2026, 9, 8, 10, 0, 0);
  const at = (d: number, h: number) => new Date(2026, 9, d, h, 0, 0).toISOString();
  const events = [
    { kind: 'fired', code: 'A', ts: at(8, 9) },
    { kind: 'fired', code: 'A', ts: at(8, 9) },
    { kind: 'fired', code: 'B', ts: at(8, 0) },
    { kind: 'fired', code: 'A', ts: at(7, 23) },
    { kind: 'error', code: 'system', ts: at(8, 9) },
    { kind: 'test', code: 'A', ts: at(8, 9) },
  ];
  expect(firedTodayByCode(events, now)).toEqual({ A: 2, B: 1 });
  expect(firedTodayByCode([], now)).toEqual({});
});

it('summarize reports the fires of today, not of the last 24 hours', () => {
  const now = new Date(2026, 9, 8, 10, 0, 0);
  const events = [
    { kind: 'fired', code: 'A', ts: new Date(2026, 9, 8, 9, 0, 0).toISOString() },
    { kind: 'fired', code: 'A', ts: new Date(2026, 9, 7, 23, 0, 0).toISOString() },
  ];
  expect(summarize([], events, now).todayFires).toHaveLength(1);
});

import { limitRange, referencePrice, reachabilityOf } from '../ui/model.js';

const localIso = (d: number, h = 10) => new Date(2026, 9, d, h, 0, 0).toISOString();

it('estimates today\'s limit prices as the reference price +-10%, rounded to 2 decimals', () => {
  expect(limitRange(13.14)).toEqual({ up: 14.45, down: 11.83 });
  expect(limitRange(10)).toEqual({ up: 11, down: 9 });
  expect(limitRange(1258.62)).toEqual({ up: 1384.48, down: 1132.76 });
  expect(limitRange(null)).toBeNull();
  expect(limitRange(0)).toBeNull();
});

it('uses yesterday\'s close while today\'s quote is live, and the last close otherwise', () => {
  const now = new Date(2026, 9, 8, 10, 0, 0);
  expect(referencePrice({ quoteTs: localIso(8), prevClose: 13.14, price: 14.1 }, now)).toBe(13.14);
  expect(referencePrice({ quoteTs: localIso(7, 15), prevClose: 13.0, price: 13.14 }, now)).toBe(13.14);
  expect(referencePrice({ quoteTs: null, prevClose: 13.14, price: null }, now)).toBeNull();
  expect(referencePrice({ quoteTs: localIso(8), prevClose: null, price: 14.1 }, now)).toBeNull();
});

it('classifies a level as reachable today, unreachable, or unknown', () => {
  const now = new Date(2026, 9, 8, 10, 0, 0);
  const row = { quoteTs: localIso(8), prevClose: 10, price: 10.5 };
  expect(reachabilityOf(11, row, now)).toBe('reachable');
  expect(reachabilityOf(9, row, now)).toBe('reachable');
  expect(reachabilityOf(11.01, row, now)).toBe('unreachable');
  expect(reachabilityOf(8.99, row, now)).toBe('unreachable');
  expect(reachabilityOf(11, { quoteTs: null, prevClose: null, price: null }, now)).toBe('unknown');
});

it('buildRows marks each alert and the stock with today\'s reachability', () => {
  const now = new Date(2026, 9, 8, 10, 0, 0);
  const rows = buildRows(
    [],
    [
      { code: 'A', name: 'a', price: 10.5, prevClose: 10, ts: localIso(8) },
      { code: 'B', name: 'b', price: 10.5, prevClose: 10, ts: localIso(8) },
      { code: 'C', name: 'c', price: 10.5, prevClose: 10, ts: localIso(8) },
    ],
    [
      alert({ id: '1', code: 'A', level: 11 }),
      alert({ id: '2', code: 'A', level: 20 }),
      alert({ id: '3', code: 'B', level: 20 }),
      alert({ id: '4', code: 'C', level: 20, enabled: false }),
    ],
    now,
  );
  const a = rows.find((r: { code: string }) => r.code === 'A')!;
  const b = rows.find((r: { code: string }) => r.code === 'B')!;
  const c = rows.find((r: { code: string }) => r.code === 'C')!;
  expect(a.alerts.map((x: { reach: string }) => x.reach)).toEqual(['unreachable', 'reachable']);
  expect(a.reach).toBe('reachable');
  expect(b.reach).toBe('unreachable');
  expect(c.reach).toBe('none');
  expect(a.limits).toEqual({ up: 11, down: 9 });
});

it('sorts stocks whose live levels are all unreachable today after the rest, whatever the sort mode', () => {
  const rows = [
    row({ code: 'A', changePct: 5, nearest: near(0.2), reach: 'unreachable' }),
    row({ code: 'B', changePct: 1, nearest: near(5), reach: 'reachable' }),
    row({ code: 'C', changePct: 3, nearest: near(2), reach: 'unknown' }),
    row({ code: 'D', changePct: 9, nearest: null, reach: 'none' }),
  ];
  expect(sortRows(rows, 'proximity').map((r) => r.code)).toEqual(['C', 'B', 'D', 'A']);
  expect(sortRows(rows, 'change').map((r) => r.code)).toEqual(['D', 'C', 'B', 'A']);
  expect(sortRows(rows, 'code').map((r) => r.code)).toEqual(['B', 'C', 'D', 'A']);
});

it('marks rows pinned from the watchlist', () => {
  const rows = buildRows([{ code: 'A', pinned: true }, { code: 'B', pinned: false }, { code: 'C' }], [], []);
  expect(rows.map((r: { code: string; pinned: boolean }) => [r.code, r.pinned])).toEqual([
    ['A', true],
    ['B', false],
    ['C', false],
  ]);
});

it('lists pinned stocks first, each group keeping the chosen order and the unreachable-last rule', () => {
  const rows = [
    row({ code: 'A', pinned: false, nearest: near(0.5), reach: 'reachable', changePct: 1 }),
    row({ code: 'B', pinned: true, nearest: near(3), reach: 'reachable', changePct: 2 }),
    row({ code: 'C', pinned: true, nearest: near(1), reach: 'unreachable', changePct: 3 }),
    row({ code: 'D', pinned: false, nearest: near(2), reach: 'unreachable', changePct: 4 }),
    row({ code: 'E', pinned: true, nearest: near(0.2), reach: 'reachable', changePct: 5 }),
  ];
  expect(sortRows(rows, 'proximity').map((r) => r.code)).toEqual(['E', 'B', 'C', 'A', 'D']);
  expect(sortRows(rows, 'code').map((r) => r.code)).toEqual(['B', 'E', 'C', 'A', 'D']);
  expect(sortRows(rows, 'change').map((r) => r.code)).toEqual(['E', 'B', 'C', 'A', 'D']);
});
