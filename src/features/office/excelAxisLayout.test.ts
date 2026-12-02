import { describe, expect, it } from 'vitest';
import { axisDestination, hasClearSortSides, hasClearTableBoundary, hasSortableHeader, inferTableRange, quickSortHeader, selectedAxisBlock } from './excelAxisLayout';
import type { ExcelDailyCell } from './excelDailyTypes';

describe('Excel layout selection', () => {
  it('moves using an original insert-before boundary and rejects overlapping swaps', () => {
    const block = selectedAxisBlock({ top: 2, bottom: 3, left: 1, right: 4 }, 'row');
    expect(axisDestination(block, 6, 'move', 300)).toBe(4);
    expect(axisDestination(block, 1, 'move', 300)).toBe(1);
    expect(axisDestination(block, 4, 'move', 300)).toBeNull();
    expect(axisDestination(block, 301, 'move', 300)).toBe(299);
    expect(axisDestination(block, 3, 'swap', 300)).toBeNull();
    expect(axisDestination(block, 299, 'swap', 300)).toBe(299);
    expect(axisDestination(block, 300, 'swap', 300)).toBeNull();
  });

  it('recognizes distinct named headers and two populated data rows', () => {
    const cells = new Map<string, ExcelDailyCell>([
      ['1:1', { row: 1, column: 1, text: '名称', numeric: false, raw: { type: 'text', value: '名称' } }],
      ['1:2', { row: 1, column: 2, text: '价格', numeric: false, raw: { type: 'text', value: '价格' } }],
      ['2:2', { row: 2, column: 2, text: '4', numeric: true, raw: { type: 'number', value: '4' } }],
      ['3:1', { row: 3, column: 1, text: '甲', numeric: false, raw: { type: 'text', value: '甲' } }],
    ]);
    const range = { top: 1, left: 1, bottom: 3, right: 2 };
    const read = (row: number, column: number) => cells.get(row + ':' + column);
    expect(hasSortableHeader(range, read, () => true, () => false)).toBe(true);
    expect(hasSortableHeader(range, read, row => row !== 2, () => false)).toBe(false);
    expect(hasSortableHeader(range, read, () => true, (row, column) => row === 2 && column === 2)).toBe(false);
    expect(hasSortableHeader({ ...range, right: 3 }, read, () => true, () => false)).toBe(false);
    expect(quickSortHeader(range, read)).toBe(true);
    cells.set('2:2', { row: 2, column: 2, text: '乙', numeric: false, raw: { type: 'text', value: '乙' } });
    expect(quickSortHeader(range, read)).toBeUndefined();
    cells.set('1:2', { row: 1, column: 2, text: '4', numeric: true, raw: { type: 'number', value: '4' } });
    expect(quickSortHeader(range, read)).toBeUndefined();
    cells.set('1:1', { row: 1, column: 1, text: '1', numeric: true, raw: { type: 'number', value: '1' } });
    expect(quickSortHeader(range, read)).toBe(false);
  });

  it('infers a complete table from a body cell and rejects adjacent fragments and a partial range', () => {
    const occupied = new Set(['2:2', '2:3', '3:2', '3:3', '4:2', '4:3']);
    const read = (row: number, column: number): ExcelDailyCell | undefined => occupied.has(row + ':' + column)
      ? { row, column, text: '1', numeric: true, raw: { type: 'number', value: '1' } } : undefined;
    const table = { top: 2, bottom: 4, left: 2, right: 3 };
    expect(inferTableRange({ row: 3, column: 2 }, read, 300, 60)).toEqual(table);
    expect(inferTableRange({ row: 2, column: 2 }, read, 300, 60)).toBeNull();
    expect(inferTableRange({ row: 2, column: 2 }, read, 300, 60, true)).toEqual(table);
    expect(hasClearTableBoundary({ ...table, right: 2 }, read, 300, 60)).toBe(false);
    expect(hasClearSortSides({ ...table, right: 2 }, read, 60)).toBe(false);
    occupied.add('1:2');
    expect(inferTableRange({ row: 3, column: 2 }, read, 300, 60)).toBeNull();
    expect(hasClearTableBoundary(table, read, 300, 60)).toBe(false);
    expect(hasClearSortSides(table, read, 60)).toBe(true);
  });
});
