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

export function evaluateAlert(
  alert: Alert,
  state: AlertState,
  prev: Quote | undefined,
  curr: Quote,
  now: Date,
): AlertEvaluation {
  const previousPrice = prev?.price ?? state.lastPrice;
  const crossed =
    previousPrice !== undefined &&
    (alert.direction === 'up'
      ? previousPrice < alert.level && curr.price >= alert.level
      : previousPrice > alert.level && curr.price <= alert.level);

  if (crossed) {
    return {
      fire: true,
      next: {
        name: 'fired',
        lastPrice: curr.price,
        lastFiredAt: now.toISOString(),
      },
    };
  }

  return {
    fire: false,
    reason: 'no-crossing',
    next: { ...state, lastPrice: curr.price },
  };
}
