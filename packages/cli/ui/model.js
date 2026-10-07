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

/** Joins the three daemon collections into one row per stock, sorted by code. */
export function buildRows(watchlist, quotes, alerts) {
  const codes = [...new Set([...watchlist.map((w) => w.code), ...alerts.map((a) => a.code)])].sort();
  return codes.map((code) => {
    const quote = quotes.find((q) => q.code === code);
    const own = alerts.filter((a) => a.code === code).sort((a, b) => b.level - a.level);
    const live = liveAlerts(own);
    const price = quote ? quote.price : null;
    return {
      code,
      name: quote?.name ?? null,
      price,
      prevClose: quote?.prevClose ?? null,
      changePct: quote ? changePct(quote.price, quote.prevClose) : null,
      quoteTs: quote?.ts ?? null,
      alerts: own,
      liveAlerts: live,
      nearest: nearestLevel(price, live),
    };
  });
}
