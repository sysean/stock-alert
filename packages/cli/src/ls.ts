import type { ApiClient } from './client.js';
import { renderTable, type Cell } from './table.js';
import type { AlertRow } from './types.js';

interface QuoteRow {
  code: string;
  name?: string;
  price: number;
  prevClose?: number;
}

export interface LsRow {
  code: string;
  name: string | null;
  price: number | null;
  changePct: number | null;
  alerts: Array<{ level: number; direction: 'up' | 'down' }>;
}

export async function collectRows(client: ApiClient): Promise<LsRow[]> {
  const [watchlist, quotes, alerts] = await Promise.all([
    client.request<Array<{ code: string }>>('GET', '/watchlist'),
    client.request<QuoteRow[]>('GET', '/quotes'),
    client.request<AlertRow[]>('GET', '/alerts'),
  ]);
  const codes = [...new Set([...watchlist.map((w) => w.code), ...alerts.map((a) => a.code)])];
  return codes.sort().map((code) => {
    const quote = quotes.find((q) => q.code === code);
    const changePct =
      quote?.prevClose === undefined || quote.prevClose === 0
        ? null
        : ((quote.price - quote.prevClose) / quote.prevClose) * 100;
    return {
      code,
      name: quote?.name ?? null,
      price: quote?.price ?? null,
      changePct,
      alerts: alerts
        .filter((a) => a.code === code && a.enabled && a.state !== 'expired')
        .sort((a, b) => b.level - a.level)
        .map((a) => ({ level: a.level, direction: a.direction })),
    };
  });
}

function nextLevel(row: LsRow): string {
  if (row.price === null || row.alerts.length === 0) {
    return '-';
  }
  const price = row.price;
  const nearest = [...row.alerts].sort(
    (a, b) => Math.abs(a.level - price) - Math.abs(b.level - price),
  )[0];
  const distance = ((nearest.level - price) / price) * 100;
  return `${nearest.direction === 'up' ? '↑' : '↓'}${nearest.level} (${distance >= 0 ? '+' : ''}${distance.toFixed(2)}%)`;
}

export function renderLs(rows: LsRow[], color: boolean): string {
  const cells: Cell[][] = rows.map((row) => {
    const change: Cell =
      row.changePct === null
        ? '-'
        : {
            text: `${row.changePct >= 0 ? '+' : ''}${row.changePct.toFixed(2)}%`,
            // A-share convention: red = up, green = down.
            color: row.changePct > 0 ? 'red' : row.changePct < 0 ? 'green' : undefined,
          };
    return [
      row.code,
      row.name ?? '-',
      row.price === null ? '-' : String(row.price),
      change,
      row.alerts.map((a) => `${a.direction === 'up' ? '↑' : '↓'}${a.level}`).join(' ') || '-',
      nextLevel(row),
    ];
  });
  return renderTable(['code', 'name', 'price', 'chg', 'levels', 'next'], cells, { color });
}
