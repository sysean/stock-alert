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

/**
 * Daily price-limit percentage of a stock, from its code (and name for the ST rule):
 * 创业板 / 科创板 20%, 北交所 30%, 主板 ST 5%, every other board 10%.
 * 创业板 and 科创板 ST stocks keep their 20% limit, so the board is checked before the ST rule.
 */
export function limitPctOf(code, name) {
  const head = String(code ?? '').replace(/\D/g, '').slice(0, 6);
  if (/^(300|301|302)/.test(head)) return 20;
  if (/^(688|689)/.test(head)) return 20;
  if (/^(43|83|87|88|920)/.test(head)) return 30;
  if (typeof name === 'string' && /ST/i.test(name)) return 5;
  return LIMIT_PCT;
}

/** Estimated limit-up / limit-down prices for a reference price, rounded to 2 decimals. `pct` echoes the limit used. */
export function limitRange(reference, code, name) {
  if (typeof reference !== 'number' || !(reference > 0)) {
    return null;
  }
  const pct = limitPctOf(code, name);
  return {
    up: round2(reference * (1 + pct / 100)),
    down: round2(reference * (1 - pct / 100)),
    pct,
  };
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
  const range = limitRange(referencePrice(row, now), row.code, row.name);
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

/**
 * Joins the three daemon collections into one row per monitored code, sorted by code.
 * `kind` comes from the daemon (stock / etf / index) and decides which board a row belongs to;
 * indices have no price limits, so their reachability is left unknown.
 */
export function buildRows(watchlist, quotes, alerts, now = new Date()) {
  const codes = [...new Set([...watchlist.map((w) => w.code), ...alerts.map((a) => a.code)])].sort();
  return codes.map((code) => {
    const quote = quotes.find((q) => q.code === code);
    const price = quote ? quote.price : null;
    const name = quote?.name ?? null;
    const kind = quote?.kind ?? 'stock';
    const base = { code, name, quoteTs: quote?.ts ?? null, prevClose: quote?.prevClose ?? null, price };
    const own = alerts
      .filter((a) => a.code === code)
      .sort((a, b) => b.level - a.level)
      .map((a) => ({
        ...a,
        reach: kind === 'index' ? 'unknown' : reachabilityOf(a.level, base, now),
      }));
    const live = liveAlerts(own);
    return {
      code,
      kind,
      pinned: watchlist.find((w) => w.code === code)?.pinned === true,
      name,
      price,
      prevClose: base.prevClose,
      changePct: quote ? changePct(quote.price, quote.prevClose) : null,
      quoteTs: base.quoteTs,
      limits: kind === 'index' ? null : limitRange(referencePrice(base, now), code, name),
      alerts: own,
      liveAlerts: live,
      nearest: nearestLevel(price, live),
      reach: stockReach(live),
    };
  });
}

/** Splits rows into the stock board (stocks + ETFs) and the index board. */
export function splitByKind(rows) {
  return {
    stocks: rows.filter((row) => row.kind !== 'index'),
    indexes: rows.filter((row) => row.kind === 'index'),
  };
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

/* ---------- intraday sparkline ---------- */

/**
 * Where a clock time sits on the compressed trading-day axis: 09:30 → 0, 11:30 → 0.5,
 * 13:00 → 0.5 (lunch does not take horizontal space), 15:00 → 1.
 * @param {string} hhmm "HH:mm"
 */
export function sessionFraction(hhmm) {
  const [hour, minute] = String(hhmm ?? '').split(':').map(Number);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
    return 0;
  }
  const minutes = hour * 60 + minute;
  let elapsed;
  if (minutes < 570) {
    elapsed = 0; // before the open
  } else if (minutes < 690) {
    elapsed = minutes - 570; // 09:30–11:30
  } else if (minutes < 780) {
    elapsed = 120; // lunch break, pinned to the middle of the axis
  } else if (minutes < 900) {
    elapsed = 120 + (minutes - 780); // 13:00–15:00
  } else {
    elapsed = 240; // after the close
  }
  return Math.min(1, Math.max(0, elapsed / 240));
}

/**
 * SVG geometry for the intraday preview: a smoothed line over the fixed session axis, the
 * previous close as a dashed baseline, and the last sample marked with a dot.
 * Returns null when there is nothing worth drawing (< 2 samples).
 * @param {Array<{time:string, price:number}>} points
 * @param {number|null|undefined} prevClose
 */
export function sparkGeometry(points, prevClose, width = 132, height = 30, pad = 3) {
  const valid = (points ?? []).filter(
    (point) =>
      point &&
      typeof point.price === 'number' &&
      Number.isFinite(point.price) &&
      point.price > 0 &&
      typeof point.time === 'string' &&
      point.time.length >= 16,
  );
  if (valid.length < 2) {
    return null;
  }
  const values = valid.map((point) => point.price);
  if (typeof prevClose === 'number' && prevClose > 0) {
    values.push(prevClose);
  }
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const innerW = width - pad * 2;
  const innerH = height - pad * 2;
  const xOf = (time) => pad + sessionFraction(time.slice(11, 16)) * innerW;
  const yOf = (value) => pad + (1 - (value - min) / (max - min)) * innerH;

  let line = `M ${xOf(valid[0].time).toFixed(1)} ${yOf(valid[0].price).toFixed(1)}`;
  for (let index = 1; index < valid.length; index += 1) {
    const px = xOf(valid[index - 1].time);
    const py = yOf(valid[index - 1].price);
    const cx = xOf(valid[index].time);
    const cy = yOf(valid[index].price);
    line += ` Q ${px.toFixed(1)} ${py.toFixed(1)} ${((px + cx) / 2).toFixed(1)} ${((py + cy) / 2).toFixed(1)}`;
    if (index === valid.length - 1) {
      line += ` L ${cx.toFixed(1)} ${cy.toFixed(1)}`;
    }
  }
  const last = valid[valid.length - 1];
  const lastX = xOf(last.time);
  const lastY = yOf(last.price);
  const area = `${line} L ${lastX.toFixed(1)} ${height} L ${xOf(valid[0].time).toFixed(1)} ${height} Z`;
  return {
    line,
    area,
    lastX,
    lastY,
    baselineY: typeof prevClose === 'number' && prevClose > 0 ? yOf(prevClose) : null,
  };
}
