import { describe, expect, it } from 'vitest';
import { excelRichEdit, excelTextareaOffset, isExcelTextBoundary } from './excelRichText';

describe('Excel rich-text input ranges', () => {
  it('uses the selected duplicate character and does not guess between identical characters', () => {
    expect(excelRichEdit('AA', 'A', { start: 0, end: 1, type: 'deleteContentForward' })).toEqual({ start: 0, end: 1, text: '' });
    expect(excelRichEdit('AA', 'A', { start: 1, end: 1, type: 'deleteContentForward' })).toEqual({ start: 1, end: 2, text: '' });
    expect(excelRichEdit('AA', 'A')).toBeUndefined();
  });

  it('preserves UTF-16 character boundaries and maps textarea newlines back to the stored text', () => {
    const value = 'A\r\n😀Z';
    expect(excelTextareaOffset(value, 2)).toBe(3);
    expect(excelTextareaOffset(value, 4)).toBe(5);
    expect(isExcelTextBoundary(value, 4)).toBe(false);
    expect(excelRichEdit('a😀', 'a😁')).toEqual({ start: 1, end: 3, text: '😁' });
  });
});
