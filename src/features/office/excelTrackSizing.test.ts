import { describe, expect, it, vi } from 'vitest';
import { autoFitIndices, fitTracks, fitWorksheetTracks, fitWrappedRows } from './excelAutoFit';
import { ExcelFitLimitError, type ExcelDailySheet, type ExcelEditorModel } from './excelDailyTypes';
import { bindResizeCancel, resizeBlock, trackDimensions } from './useExcelTrackSizing';

function measurementDocument() {
  const ruler = { style: {}, textContent: '', offsetWidth: 164, offsetHeight: 63, remove: vi.fn() };
  const append = vi.fn();
  const owner = { createElement: () => ruler, body: { append } } as unknown as Document;
  return { owner, ruler, append };
}

const sheet = {
  id: '1', name: 'Sizing', rowCount: 300, columnCount: 60, editable: true, cells: [], merges: [],
  widths: { 2: 55 }, heights: { 8: 32 }, hiddenRows: [], hiddenColumns: [], manualRows: [8],
} satisfies ExcelDailySheet;

describe('Excel track sizing', () => {
  it('round trips the guide width through the viewport width conversion', () => {
    for (const pixels of [18, 26, 84, 97, 230, 599, 600, 1055, 1534, 1789, 1790])
      expect(Math.floor(trackDimensions('column', pixels).size * 7 + 5)).toBe(pixels);
    expect(trackDimensions('column', -42).pixels).toBe(18);
    expect(trackDimensions('column', 9_000)).toEqual({ size: 255, pixels: 1790 });
    expect(trackDimensions('row', 44)).toEqual({ size: 33, pixels: 44 });
    expect(trackDimensions('row', 9_000).size).toBe(409);
  });

  it('uses the selected contiguous block only for its own divider', () => {
    const selected = { axis: 'column', start: 800, count: 3 } as const;
    expect(resizeBlock('column', 802, selected)).toBe(selected);
    expect(resizeBlock('column', 803, selected)).toEqual({ axis: 'column', start: 803, count: 1 });
    expect(resizeBlock('row', 802, selected)).toEqual({ axis: 'row', start: 802, count: 1 });
  });

  it('only cancels from the window that owns the dragged worksheet', () => {
    const original = new EventTarget();
    const detached = new EventTarget();
    const cancel = vi.fn();
    const remove = bindResizeCancel(detached as unknown as Window, cancel);
    const key = (key: string) => Object.assign(new Event('keydown', { cancelable: true }), { key });
    original.dispatchEvent(key('Escape'));
    original.dispatchEvent(new Event('blur'));
    detached.dispatchEvent(key('Enter'));
    expect(cancel).not.toHaveBeenCalled();
    expect(detached.dispatchEvent(key('Escape'))).toBe(false);
    detached.dispatchEvent(new Event('blur'));
    expect(cancel).toHaveBeenCalledTimes(2);
    remove();
    detached.dispatchEvent(new Event('blur'));
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it('bounds full-range AutoFit without substituting the visible subset', () => {
    expect(autoFitIndices('row', 30_400, 30_402)).toEqual([30_400, 30_401, 30_402]);
    expect(autoFitIndices('column', 16_383, 16_384)).toEqual([16_383, 16_384]);
    expect(() => autoFitIndices('row', 1, 301)).toThrow('300 行');
    expect(() => autoFitIndices('column', 400, 500)).toThrow('100 列');
  });

  it('grows unpinned wrapped rows while preserving manually sized rows', () => {
    const { owner, ruler } = measurementDocument();
    const edits = new Map([['B8', 'Wrapped\nmanual'], ['B9', 'Wrapped\nautomatic']]);
    const result = fitTracks(owner, sheet, 'row', [8, 9], { texts: edits, growOnly: true });
    expect(result.sizes).toEqual([{ index: 9, size: 49.5 }]);
    expect(ruler.remove).toHaveBeenCalledOnce();
  });

  it('measures staged offscreen entries and leaves blank tracks alone', async () => {
    const { owner } = measurementDocument();
    const fitSource = vi.fn(async () => ({
      sheetId: '1', axis: 'column', generation: 5, revision: 0, defaultPixels: 84,
      tracks: [{ index: 2, pixels: 55 }, { index: 104, pixels: 84 }],
      entries: [{ index: 2, text: 'This cell is offscreen', wrap: false, bold: false, italic: false }],
    }));
    const editor = { fitSource, currentGeneration: () => 5 } as unknown as ExcelEditorModel;
    const result = await fitWorksheetTracks(owner, sheet, editor, 'column', [2, 104, 2]);
    expect(fitSource).toHaveBeenCalledWith({ sheetId: '1', axis: 'column', indices: [2, 104] }, undefined);
    expect(result.sizes).toEqual([{ index: 2, size: trackDimensions('column', 177).size }]);
  });

  it('rejects a measurement from an older working copy before fitting', async () => {
    const { owner, append } = measurementDocument();
    const editor = { fitSource: async () => ({ generation: 4 }), currentGeneration: () => 5 } as unknown as ExcelEditorModel;
    await expect(fitWorksheetTracks(owner, sheet, editor, 'row', [9])).rejects.toThrow('已更新');
    expect(append).not.toHaveBeenCalled();
  });

  it('measures the complete wrap range in the working copy and only grows returned rows', async () => {
    const { owner, ruler } = measurementDocument();
    const fitSource = vi.fn(async () => ({
      sheetId: '1', axis: 'row', generation: 5, revision: 0, defaultPixels: 20,
      tracks: [{ index: 2, pixels: 20 }, { index: 40, pixels: 85 }, { index: 119, pixels: 20 }],
      entries: [2, 40, 119].map(index => ({ index, text: 'Wrapped off-screen content', wrap: true, bold: false, italic: false, columnWidth: 103 })),
    }));
    const editor = { fitSource, currentGeneration: () => 5 } as unknown as ExcelEditorModel;
    const range = { top: 2, bottom: 119, left: 2, right: 2 };
    const fit = await fitWrappedRows(owner, sheet.id, editor, range);
    const request = fitSource.mock.calls[0] as unknown as [{ indices: number[]; wrapRange: typeof range }];
    expect(request[0].indices).toHaveLength(118);
    expect(request[0].indices).toContain(62);
    expect(request[0].wrapRange).toEqual(range);
    expect(fit).toEqual({ dimensions: { axis: 'row', sizes: [{ index: 2, size: 49.5 }, { index: 119, size: 49.5 }] }, capped: false });
    expect(ruler.remove).toHaveBeenCalledOnce();
  });

  it('reports the measurement budget before reading a range over 300 rows', async () => {
    const { owner } = measurementDocument();
    const fitSource = vi.fn();
    const editor = { fitSource, currentGeneration: () => 5 } as unknown as ExcelEditorModel;
    await expect(fitWrappedRows(owner, sheet.id, editor, { top: 25, bottom: 325, left: 40, right: 60 }))
      .rejects.toBeInstanceOf(ExcelFitLimitError);
    expect(fitSource).not.toHaveBeenCalled();
  });

  it('accounts for a larger supplied cell font in row measurement', async () => {
    const { owner } = measurementDocument();
    const fitSource = async () => ({
      sheetId: '1', axis: 'row', generation: 5, revision: 0, defaultPixels: 20,
      tracks: [{ index: 15, pixels: 20 }],
      entries: [{ index: 15, text: 'Title', wrap: false, bold: false, italic: false, fontFamily: 'Microsoft YaHei', fontSize: 35 }],
    });
    const editor = { fitSource, currentGeneration: () => 5 } as unknown as ExcelEditorModel;
    expect(await fitWorksheetTracks(owner, sheet, editor, 'row', [15])).toEqual({ axis: 'row', sizes: [{ index: 15, size: 38.25 }] });
  });
});
