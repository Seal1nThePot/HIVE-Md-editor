import { describe, expect, it } from 'vitest';
import { decodeExcelTsv, encodeExcelTsv, excelCellInput, excelPasteChanges, excelScalar } from './excelClipboard';

describe('Excel clipboard', () => {
  it('preserves escaped quotes, tabs, multilingual multiline values and terminal blanks', () => {
    const rows = [['你好\tHIVE', 'a"b', '行1\n行2', ''], ['', 'x', '', '']];
    expect(decodeExcelTsv(encodeExcelTsv(rows))).toEqual(rows);
    expect(decodeExcelTsv('A\tB\r\n1\t\r\n')).toEqual([['A', 'B'], ['1', '']]);
    expect(() => decodeExcelTsv('"unclosed')).toThrow();
  });

  it('preserves explicit text types and classifies formula, numeric, boolean and clear values', () => {
    expect(excelScalar("'007")).toEqual({ type: 'text', value: '007' });
    expect(excelScalar("'=B2")).toEqual({ type: 'text', value: '=B2' });
    expect(excelScalar(' 4.5e+2 ')).toEqual({ type: 'number', value: '4.5e+2' });
    expect(excelScalar('true')).toEqual({ type: 'boolean', value: 'TRUE' });
    expect(excelScalar('=B2+1')).toEqual({ type: 'formula', value: 'B2+1' });
    expect(excelScalar('')).toEqual({ type: 'blank', value: '' });
    expect(excelCellInput({ row: 1, column: 1, text: '007', numeric: false, raw: { type: 'text', value: '007' } })).toBe("'007");
  });

  it('uses rectangular model positions and gives the entire paste one validation boundary', () => {
    expect(excelPasteChanges("10\t'10\n=A1\tTRUE", { row: 4, column: 26 })).toEqual([
      { address: 'Z4', type: 'number', value: '10' }, { address: 'AA4', type: 'text', value: '10' },
      { address: 'Z5', type: 'formula', value: 'A1' }, { address: 'AA5', type: 'boolean', value: 'TRUE' },
    ]);
    expect(excelPasteChanges('a\tb\nc', { row: 1, column: 1 }).at(-1)).toEqual({ address: 'B2', type: 'blank', value: '' });
    expect(() => excelPasteChanges('a\tb', { row: 1, column: 16384 })).toThrow();
    expect(() => excelPasteChanges('1\t'.repeat(5000), { row: 1, column: 1 })).toThrow();
  });
});
