// Pure view-model helpers shared by the dashboard and its tests (no DOM access here).

/** @param {number|null|undefined} price @param {number|null|undefined} prevClose */
export function changePct(price, prevClose) {
  if (typeof price !== 'number' || typeof prevClose !== 'number' || prevClose === 0) {
    return null;
  }
  return ((price - prevClose) / prevClose) * 100;
}

/** @param {number|null|undefined} value */
export function formatPct(value) {
  if (typeof value !== 'number') {
    return '-';
  }
  const fixed = value.toFixed(2);
  return value > 0 ? `+${fixed}%` : `${fixed}%`;
}

/**
 * @template {{enabled:boolean,state?:string}} T
 * @param {T[]} alerts
 * @returns {T[]}
 */
export function liveAlerts(alerts) {
  return alerts.filter((a) => a.enabled && a.state !== 'expired');
}

/**
 * Nearest live level to the price, with the signed distance from the price in percent.
 * @param {number|null|undefined} price
 * @template {{level:number}} T
 * @param {T[]} alerts
 * @returns {{alert:T,distancePct:number}|null}
 */
export function nearestLevel(price, alerts) {
  if (typeof price !== 'number' || price === 0 || alerts.length === 0) {
    return null;
  }
  let best = alerts[0];
  for (const candidate of alerts) {
    if (Math.abs(candidate.level - price) < Math.abs(best.level - price)) {
      best = candidate;
    }
  }
  return { alert: best, distancePct: ((best.level - price) / price) * 100 };
}

/** Padded value range for the ladder so ticks and the needle never touch the edges. */
export function scaleFor(price, levels) {
  const values = [...levels];
  if (typeof price === 'number') {
    values.push(price);
  }
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return { min: 0, max: 1 };
  }
  if (min === max) {
    const spread = Math.abs(min) * 0.01 || 1;
    min -= spread;
    max += spread;
  }
  const pad = (max - min) * 0.12;
  return { min: min - pad, max: max + pad };
}

export function positionPct(value, scale) {
  const raw = ((value - scale.min) / (scale.max - scale.min)) * 100;
  return Math.min(100, Math.max(0, raw));
}

export const LIMIT_PCT = 10;

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Estimated limit-up / limit-down prices for a reference price (flat +-10%, rounded to 2 decimals). */
export function limitRange(reference) {
  if (typeof reference !== 'number' || !(reference > 0)) {
    return null;
  }
  return { up: round2(reference * (1 + LIMIT_PCT / 100)), down: round2(reference * (1 - LIMIT_PCT / 100)) };
}

const sameLocalDay = (a, b) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/**
 * The price today's limits are based on: yesterday's close while the quote is from today, otherwise the quote
 * itself is the last close and therefore tomorrow's (= today's) reference.
 */
export function referencePrice(row, now) {
  if (!row.quoteTs) {
    return null;
  }
  const at = new Date(row.quoteTs);
  if (Number.isNaN(at.getTime())) {
    return null;
  }
  const ref = sameLocalDay(at, now) ? row.prevClose : row.price;
  return typeof ref === 'number' && ref > 0 ? ref : null;
}

/** 'reachable' when the level lies within today's estimated limits, 'unreachable' when it cannot be touched today. */
export function reachabilityOf(level, row, now) {
  const range = limitRange(referencePrice(row, now));
  if (!range) {
    return 'unknown';
  }
  return level >= range.down && level <= range.up ? 'reachable' : 'unreachable';
}

function stockReach(live) {
  if (live.length === 0) {
    return 'none';
  }
  if (live.some((a) => a.reach === 'reachable')) {
    return 'reachable';
  }
  return live.every((a) => a.reach === 'unreachable') ? 'unreachable' : 'unknown';
}

/** Joins the three daemon collections into one row per stock, sorted by code. */
export function buildRows(watchlist, quotes, alerts, now = new Date()) {
  const codes = [...new Set([...watchlist.map((w) => w.code), ...alerts.map((a) => a.code)])].sort();
  return codes.map((code) => {
    const quote = quotes.find((q) => q.code === code);
    const price = quote ? quote.price : null;
    const base = { quoteTs: quote?.ts ?? null, prevClose: quote?.prevClose ?? null, price };
    const own = alerts
      .filter((a) => a.code === code)
      .sort((a, b) => b.level - a.level)
      .map((a) => ({ ...a, reach: reachabilityOf(a.level, base, now) }));
    const live = liveAlerts(own);
    return {
      code,
      pinned: watchlist.find((w) => w.code === code)?.pinned === true,
      name: quote?.name ?? null,
      price,
      prevClose: base.prevClose,
      changePct: quote ? changePct(quote.price, quote.prevClose) : null,
      quoteTs: base.quoteTs,
      limits: limitRange(referencePrice(base, now)),
      alerts: own,
      liveAlerts: live,
      nearest: nearestLevel(price, live),
      reach: stockReach(live),
    };
  });
}

/** Signed distance of a level from the price, in percent of the price. */
export function deviationPct(price, level) {
  if (typeof price !== 'number' || price === 0) {
    return null;
  }
  return ((level - price) / price) * 100;
}

export const NEAR_PCT = 1;

/** 'near' = the nearest live level is within NEAR_PCT of the price; 'none' = nothing to watch. */
export function proximityOf(row) {
  if (!row.nearest) {
    return 'none';
  }
  return Math.abs(row.nearest.distancePct) <= NEAR_PCT ? 'near' : 'far';
}

export function sortRows(rows, mode) {
  // Pinned stocks come first; inside each group stocks whose live levels cannot be touched today go last.
  const order = (group) => {
    const sorted = sortWithin(group, mode);
    return [...sorted.filter((r) => r.reach !== 'unreachable'), ...sorted.filter((r) => r.reach === 'unreachable')];
  };
  return [...order(rows.filter((r) => r.pinned === true)), ...order(rows.filter((r) => r.pinned !== true))];
}

function sortWithin(rows, mode) {
  const copy = [...rows];
  const nullsLast = (value, dir) => (value === null || value === undefined ? Infinity : dir * value);
  if (mode === 'change') {
    return copy.sort((a, b) => nullsLast(a.changePct, -1) - nullsLast(b.changePct, -1));
  }
  if (mode === 'code') {
    return copy.sort((a, b) => a.code.localeCompare(b.code));
  }
  return copy.sort(
    (a, b) =>
      (a.nearest ? Math.abs(a.nearest.distancePct) : Infinity) -
        (b.nearest ? Math.abs(b.nearest.distancePct) : Infinity) || a.code.localeCompare(b.code),
  );
}

export function filterRows(rows, query) {
  const q = query.trim().toLowerCase();
  if (q === '') {
    return rows;
  }
  return rows.filter((r) => r.code.toLowerCase().includes(q) || (r.name ?? '').toLowerCase().includes(q));
}

const DAY_MS = 24 * 60 * 60 * 1000;

const startOfDay = (now) => new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
const firedToday = (events, now) =>
  events.filter((e) => e.kind === 'fired' && new Date(e.ts).getTime() >= startOfDay(now));

/** How many times each stock's alerts fired since local midnight. */
export function firedTodayByCode(events, now) {
  const counts = {};
  for (const e of firedToday(events, now)) {
    counts[e.code] = (counts[e.code] ?? 0) + 1;
  }
  return counts;
}

export function summarize(rows, events, now) {
  const recent = events.filter((e) => now.getTime() - new Date(e.ts).getTime() <= DAY_MS);
  return {
    nearCount: rows.filter((r) => proximityOf(r) === 'near').length,
    todayFires: firedToday(events, now),
    recentFires: recent.filter((e) => e.kind === 'fired'),
    recentErrors: recent.filter((e) => e.kind === 'error'),
  };
}

const STALE_AFTER_MS = 3 * 60 * 1000;
const pad = (n) => String(n).padStart(2, '0');

/** Human label for how fresh a quote is. While the market is open an old quote is flagged as stale. */
export function quoteFreshness(ts, now, marketOpen) {
  if (!ts) {
    return { label: '无行情', stale: false };
  }
  const at = new Date(ts);
  if (Number.isNaN(at.getTime())) {
    return { label: '无行情', stale: false };
  }
  if (!marketOpen) {
    return { label: `收盘 ${pad(at.getMonth() + 1)}-${pad(at.getDate())}`, stale: false };
  }
  const hm = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  if (now.getTime() - at.getTime() > STALE_AFTER_MS) {
    return { label: `${hm} 行情滞后`, stale: true };
  }
  return { label: `${hm}:${pad(at.getSeconds())}`, stale: false };
}

/** Extra fields of a log entry (everything but ts/level/msg) as `key=value` text. */
export function formatLogFields(entry) {
  return Object.entries(entry)
    .filter(([key]) => !['ts', 'level', 'msg'].includes(key))
    .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join(' ');
}
