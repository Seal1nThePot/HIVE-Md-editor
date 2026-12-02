import type { ExcelAxis, ExcelAxisBlock, ExcelAxisMode, ExcelDailyCell } from './excelDailyTypes';
import type { ExcelRange } from './excelSelection';

export function selectedAxisBlock(range: ExcelRange, axis: ExcelAxis): ExcelAxisBlock {
  return axis === 'row'
    ? { axis, start: range.top, count: range.bottom - range.top + 1 }
    : { axis, start: range.left, count: range.right - range.left + 1 };
}

export function axisDestination(block: ExcelAxisBlock, target: number, mode: ExcelAxisMode, limit: number): number | null {
  if (!Number.isInteger(target) || target < 1 || target > limit + (mode === 'move' ? 1 : 0)) return null;
  const end = block.start + block.count;
  if (mode === 'swap') {
    if (target + block.count - 1 > limit || target < end && target + block.count > block.start) return null;
    return target;
  }
  if (target >= block.start && target <= end) return null;
  const destination = target < block.start ? target : target - block.count;
  return destination + block.count - 1 <= limit ? destination : null;
}

export function hasSortableHeader(range: ExcelRange, read: (row: number, column: number) => ExcelDailyCell | undefined,
  isVisible: (row: number, column: number) => boolean, isMerged: (row: number, column: number) => boolean): boolean {
  if (range.bottom - range.top < 2) return false;
  const headers = new Set<string>();
  for (let column = range.left; column <= range.right; column++) {
    const cell = read(range.top, column);
    const title = cell?.raw?.type === 'text' ? cell.raw.value.trim().toLocaleLowerCase() : '';
    if (!title || headers.has(title) || !isVisible(range.top, column)) return false;
    headers.add(title);
  }
  let dataRows = 0;
  for (let row = range.top; row <= range.bottom; row++) {
    let hasData = false;
    for (let column = range.left; column <= range.right; column++) {
      if (!isVisible(row, column) || isMerged(row, column)) return false;
      if (row > range.top) {
        const raw = read(row, column)?.raw;
        if (raw && raw.type !== 'blank') hasData = true;
      }
    }
    if (hasData) dataRows++;
  }
  return dataRows >= 2;
}

type CellReader = (row: number, column: number) => ExcelDailyCell | undefined;
const occupied = (cell: ExcelDailyCell | undefined) => !!cell?.raw &&
  cell.raw.type !== 'blank' && (cell.raw.type !== 'text' || cell.raw.value.trim().length > 0);

export function hasClearSortSides(range: ExcelRange, read: CellReader, maxColumn: number) {
  for (let row = range.top; row <= range.bottom; row++) {
    if (range.left > 1 && occupied(read(row, range.left - 1)) ||
        range.right < maxColumn && occupied(read(row, range.right + 1))) return false;
  }
  return true;
}

export function hasClearTableBoundary(range: ExcelRange, read: CellReader, maxRow: number, maxColumn: number) {
  if (range.bottom >= maxRow || range.right >= maxColumn) return false;
  if (!hasClearSortSides(range, read, maxColumn)) return false;
  for (let column = range.left; column <= range.right; column++) {
    if (range.top > 1 && occupied(read(range.top - 1, column)) || occupied(read(range.bottom + 1, column))) return false;
  }
  return true;
}

export function inferTableRange(position: { row: number; column: number }, read: CellReader, maxRow: number, maxColumn: number, includeFirstRow = false) {
  if (!occupied(read(position.row, position.column))) return null;
  let left = position.column;
  let right = position.column;
  while (left > 1 && occupied(read(position.row, left - 1))) left--;
  while (right < maxColumn && occupied(read(position.row, right + 1))) right++;
  const rowDensity = (row: number) => {
    let count = 0;
    for (let column = left; column <= right; column++) if (occupied(read(row, column))) count++;
    return count;
  };
  const width = right - left + 1;
  let top = position.row;
  let bottom = position.row;
  while (top > 1) {
    const count = rowDensity(top - 1);
    if (count === 0) break;
    if (count !== width) return null;
    top--;
  }
  while (bottom < maxRow) {
    const count = rowDensity(bottom + 1);
    if (count === 0) break;
    if (count !== width) return null;
    bottom++;
  }
  const inferred = { top, left, bottom, right };
  return (includeFirstRow || position.row > top) && hasClearTableBoundary(inferred, read, maxRow, maxColumn) ? inferred : null;
}

export function quickSortHeader(range: ExcelRange, read: CellReader): boolean | undefined {
  const typed = (cell: ExcelDailyCell | undefined) => cell?.numeric || cell?.raw?.type === 'number' || cell?.raw?.type === 'boolean';
  let typedCells = 0;
  for (let column = range.left; column <= range.right; column++) {
    if (typed(read(range.top, column))) typedCells++;
  }
  if (typedCells > 0) return typedCells === range.right - range.left + 1 ? false : undefined;
  if (!hasSortableHeader(range, read, () => true, () => false)) return undefined;
  for (let row = range.top + 1; row <= range.bottom; row++) {
    for (let column = range.left; column <= range.right; column++) {
      if (typed(read(row, column))) return true;
    }
  }
  return undefined;
}
