export interface AlertRow {
  id: string;
  code: string;
  level: number;
  direction: 'up' | 'down';
  repeat: 'once' | 'rearm' | 'every';
  rearmPct: number;
  cooldownSec: number;
  notifiers: string[];
  note?: string;
  enabled: boolean;
  state?: string;
  createdAt: string;
}
