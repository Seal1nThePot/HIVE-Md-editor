export type ExcelPosition = { row: number; column: number };
export type ExcelRange = { top: number; left: number; bottom: number; right: number };
export type ExcelSelection = { anchor: ExcelPosition; focus: ExcelPosition };

const MAX_ROW = 1_048_576;
const MAX_COLUMN = 16_384;

// Column letters are 1..3 ASCII letters; the row starts with 1..9 so leading
// zeroes are rejected. The upper bounds are checked after conversion.
const ADDRESS_PATTERN = /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,6})$/;

function isIntegerInRange(value: number, minimum: number, maximum: number): boolean {
  return Number.isInteger(value) && value >= minimum && value <= maximum;
}

export function excelColumnName(column: number): string {
  let remaining = column;
  let letters = '';

  while (remaining > 0) {
    const offset = (remaining - 1) % 26;
    letters = String.fromCharCode(65 + offset) + letters;
    remaining = Math.floor((remaining - 1) / 26);
  }

  return letters;
}

function lettersToColumn(letters: string): number {
  let column = 0;

  for (const letter of letters.toUpperCase()) {
    column = column * 26 + (letter.charCodeAt(0) - 64);
  }

  return column;
}

export function excelAddress(position: ExcelPosition): string {
  if (!isIntegerInRange(position.row, 1, MAX_ROW)) {
    throw new RangeError(`Excel row must be an integer from 1 to ${MAX_ROW}.`);
  }
  if (!isIntegerInRange(position.column, 1, MAX_COLUMN)) {
    throw new RangeError(`Excel column must be an integer from 1 to ${MAX_COLUMN}.`);
  }

  return `${excelColumnName(position.column)}${position.row}`;
}

export function parseExcelAddress(input: string): ExcelPosition | null {
  const match = ADDRESS_PATTERN.exec(input.trim());
  if (match === null) {
    return null;
  }

  const column = lettersToColumn(match[1]);
  const row = Number(match[2]);

  if (!isIntegerInRange(row, 1, MAX_ROW) || !isIntegerInRange(column, 1, MAX_COLUMN)) {
    return null;
  }

  return { row, column };
}

export function selectionRange(selection: ExcelSelection): ExcelRange {
  const { anchor, focus } = selection;

  return {
    top: Math.min(anchor.row, focus.row),
    left: Math.min(anchor.column, focus.column),
    bottom: Math.max(anchor.row, focus.row),
    right: Math.max(anchor.column, focus.column),
  };
}

export function containsPosition(range: ExcelRange, position: ExcelPosition): boolean {
  return (
    position.row >= range.top &&
    position.row <= range.bottom &&
    position.column >= range.left &&
    position.column <= range.right
  );
}

/**
 * Steps from `current` to the next visible value in `direction`, or clamps to
 * the nearest end when there is no visible value in that direction.
 */
function stepVisible(current: number, track: readonly number[], step: -1 | 1): number {
  if (track.length === 0) {
    return current;
  }

  if (step > 0) {
    for (const candidate of track) {
      if (candidate > current) {
        return candidate;
      }
    }
    return track[track.length - 1] as number;
  }

  for (let index = track.length - 1; index >= 0; index -= 1) {
    const candidate = track[index];
    if (candidate !== undefined && candidate < current) {
      return candidate;
    }
  }
  return track[0] as number;
}

export function moveExcelPosition(
  current: ExcelPosition,
  direction: 'up' | 'down' | 'left' | 'right' | 'home' | 'end',
  rows: readonly number[],
  columns: readonly number[],
): ExcelPosition {
  switch (direction) {
    case 'up':
      return rows.length === 0
        ? current
        : { row: stepVisible(current.row, rows, -1), column: current.column };
    case 'down':
      return rows.length === 0
        ? current
        : { row: stepVisible(current.row, rows, 1), column: current.column };
    case 'left':
      return columns.length === 0
        ? current
        : { row: current.row, column: stepVisible(current.column, columns, -1) };
    case 'right':
      return columns.length === 0
        ? current
        : { row: current.row, column: stepVisible(current.column, columns, 1) };
    case 'home':
      return columns.length === 0
        ? current
        : { row: current.row, column: columns[0] as number };
    case 'end':
      return columns.length === 0
        ? current
        : { row: current.row, column: columns[columns.length - 1] as number };
    default:
      return current;
  }
}

export function selectPosition(
  previous: ExcelSelection,
  target: ExcelPosition,
  extend: boolean,
): ExcelSelection {
  if (extend) {
    return {
      anchor: { row: previous.anchor.row, column: previous.anchor.column },
      focus: { row: target.row, column: target.column },
    };
  }

  return {
    anchor: { row: target.row, column: target.column },
    focus: { row: target.row, column: target.column },
  };
}

export function parseExcelRange(input: string): ExcelRange | null {
  const parts = input.trim().split(':');
  if (parts.length > 2) {
    return null;
  }

  const first = parseExcelAddress(parts[0] ?? '');
  if (first === null) {
    return null;
  }

  const second = parts.length === 1 ? first : parseExcelAddress(parts[1]);
  return second && selectionRange({ anchor: first, focus: second });
}

export function excelRangeAddress(range: ExcelRange): string {
  const first = excelAddress({ row: range.top, column: range.left });
  const last = excelAddress({ row: range.bottom, column: range.right });
  return first === last ? first : first + ':' + last;
}

export function sameExcelPosition(left: ExcelPosition, right: ExcelPosition): boolean {
  return left.row === right.row && left.column === right.column;
}

export function rangeCellCount(range: ExcelRange): number {
  return (range.bottom - range.top + 1) * (range.right - range.left + 1);
}

export function visibleTracks(count: number, hidden: readonly number[]): number[] {
  const excluded = new Set(hidden);
  return Array.from({ length: count }, (_, i) => i + 1).filter(index => !excluded.has(index));
}
