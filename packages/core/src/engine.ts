import type { Alert, Quote } from './ports.js';

export type AlertStateName = 'armed' | 'fired' | 'disarmed' | 'expired';

export interface AlertState {
  name: AlertStateName;
  lastPrice?: number;
  lastFiredAt?: string;
}

export interface AlertEvaluation {
  fire: boolean;
  reason?: string;
  next: AlertState;
}

function fired(alert: Alert, curr: Quote, now: Date): AlertEvaluation {
  return {
    fire: true,
    next: {
      name:
        alert.repeat === 'once'
          ? 'expired'
          : alert.repeat === 'rearm'
            ? 'disarmed'
            : 'fired',
      lastPrice: curr.price,
      lastFiredAt: now.toISOString(),
    },
  };
}

export function evaluateAlert(
  alert: Alert,
  state: AlertState,
  prev: Quote | undefined,
  curr: Quote,
  now: Date,
): AlertEvaluation {
  if (curr.price <= 0 || (prev !== undefined && prev.price <= 0)) {
    return { fire: false, reason: 'invalid-price', next: state };
  }

  if (prev !== undefined && curr.ts === prev.ts) {
    return { fire: false, reason: 'stale-quote', next: state };
  }

  if (state.name === 'expired') {
    return { fire: false, reason: 'expired', next: state };
  }

  if (alert.repeat === 'rearm' && state.name === 'disarmed') {
    const rearmLevel =
      alert.direction === 'up'
        ? alert.level * (1 - alert.rearmPct / 100)
        : alert.level * (1 + alert.rearmPct / 100);
    const hasRearmed =
      alert.direction === 'up'
        ? curr.price < rearmLevel
        : curr.price > rearmLevel;

    return {
      fire: false,
      reason: hasRearmed ? 'rearmed' : 'disarmed',
      next: {
        ...state,
        name: hasRearmed ? 'armed' : 'disarmed',
        lastPrice: curr.price,
      },
    };
  }

  if (alert.repeat === 'every' && state.name === 'fired') {
    const onCrossingSide =
      alert.direction === 'up'
        ? curr.price >= alert.level
        : curr.price <= alert.level;

    if (!onCrossingSide) {
      return {
        fire: false,
        reason: 'no-crossing',
        next: { ...state, name: 'armed', lastPrice: curr.price },
      };
    }

    const lastFiredAt = state.lastFiredAt
      ? Date.parse(state.lastFiredAt)
      : Number.NEGATIVE_INFINITY;
    if (now.getTime() - lastFiredAt >= alert.cooldownSec * 1000) {
      return fired(alert, curr, now);
    }

    return {
      fire: false,
      reason: 'cooldown',
      next: { ...state, lastPrice: curr.price },
    };
  }

  const previousPrice = prev?.price ?? state.lastPrice;
  const crossed =
    state.name === 'armed' &&
    previousPrice !== undefined &&
    (alert.direction === 'up'
      ? previousPrice < alert.level && curr.price >= alert.level
      : previousPrice > alert.level && curr.price <= alert.level);

  if (crossed) {
    return fired(alert, curr, now);
  }

  return {
    fire: false,
    reason: 'no-crossing',
    next: { ...state, lastPrice: curr.price },
  };
}
