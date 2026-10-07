export type CellColor = 'red' | 'green' | 'dim';
export type Cell = string | { text: string; color?: CellColor };

const ANSI: Record<CellColor, string> = { red: '\u001b[31m', green: '\u001b[32m', dim: '\u001b[2m' };
const RESET = '\u001b[0m';

function isWide(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6)
  );
}

export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    width += isWide(char.codePointAt(0) as number) ? 2 : 1;
  }
  return width;
}

function plain(cell: Cell): string {
  return typeof cell === 'string' ? cell : cell.text;
}

export function renderTable(
  headers: string[],
  rows: Cell[][],
  options: { color: boolean },
): string {
  const widths = headers.map((header, index) =>
    Math.max(displayWidth(header), ...rows.map((row) => displayWidth(plain(row[index] ?? '')))),
  );
  const line = (cells: Cell[]): string =>
    cells
      .map((cell, index) => {
        const text = plain(cell);
        const color = typeof cell === 'string' ? undefined : cell.color;
        const padding = ' '.repeat(widths[index] - displayWidth(text));
        const shown =
          options.color && color !== undefined ? `${ANSI[color]}${text}${RESET}` : text;
        return index === cells.length - 1 ? shown : `${shown}${padding}`;
      })
      .join('  ');
  return `${[line(headers), ...rows.map(line)].join('\n')}\n`;
}
