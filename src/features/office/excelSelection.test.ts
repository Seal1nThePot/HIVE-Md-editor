import { describe, expect, it } from 'vitest';
import {
  containsPosition, excelAddress, excelRangeAddress, moveExcelPosition, parseExcelAddress, parseExcelRange,
  rangeCellCount, selectionRange, selectPosition, visibleTracks,
} from './excelSelection';

describe('Excel selection geometry', () => {
  it('round-trips sheet limits and mixed A1 anchors', () => {
    const last = { row: 1048576, column: 16384 };
    expect(excelAddress(last)).toBe('XFD1048576');
    expect(parseExcelAddress(' $xFd$1048576 ')).toEqual(last);
    for (const invalid of ['XFE1', 'A1048577', 'A01', 'Sheet!A1', 'R1C1', 'A0', 'A 1'])
      expect(parseExcelAddress(invalid)).toBeNull();
  });

  it('normalizes reversed ranges and keeps the anchor during extension', () => {
    const anchor = { row: 8, column: 7 };
    const focus = { row: 2, column: 3 };
    const selection = selectPosition({ anchor, focus: anchor }, focus, true);
    expect(selection).toEqual({ anchor, focus });
    const range = selectionRange(selection);
    expect(parseExcelRange('G8:$C$2')).toEqual(range);
    expect(excelRangeAddress(range)).toBe('C2:G8');
    expect(rangeCellCount(range)).toBe(35);
    expect(containsPosition(range, { row: 6, column: 2 })).toBe(false);
    expect(selectPosition(selection, focus, false)).toEqual({ anchor: focus, focus });
  });

  it('skips hidden tracks and clamps movement to the visible extent', () => {
    const rows = visibleTracks(300, [1, 3]);
    const columns = visibleTracks(60, [2, 4]);
    expect(moveExcelPosition({ row: 2, column: 1 }, 'down', rows, columns)).toEqual({ row: 4, column: 1 });
    expect(moveExcelPosition({ row: 2, column: 1 }, 'right', rows, columns)).toEqual({ row: 2, column: 3 });
    expect(moveExcelPosition({ row: 300, column: 60 }, 'right', rows, columns)).toEqual({ row: 300, column: 60 });
    expect(moveExcelPosition({ row: 300, column: 60 }, 'home', rows, columns)).toEqual({ row: 300, column: 1 });
  });
});
