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
