import { cellLabels } from './ExcelDailyGrid';
import { ExcelFitLimitError, type ExcelAutoFit, type ExcelAxis, type ExcelDailySheet, type ExcelEditorModel,
  type ExcelFitSource, type ExcelFitSourceRequest } from './excelDailyTypes';
import { containsPosition, excelAddress, parseExcelAddress, type ExcelRange } from './excelSelection';
import { DEFAULT_EXCEL_FONT_FAMILY, DEFAULT_EXCEL_FONT_SIZE, EXCEL_CELL_LINE_HEIGHT, excelFontFamily } from './excelTypography';
import { EXCEL_COLUMNS, EXCEL_ROWS, excelAxis } from './excelVirtualGeometry';
import { trackDimensions } from './useExcelTrackSizing';

type Overrides = { texts?: ReadonlyMap<string, string>; wrapRange?: ExcelRange; growOnly?: boolean; defaultFont?: FontMetrics };
type FontMetrics = { bold?: boolean; italic?: boolean; fontFamily?: string; fontSize?: number };
const trackCap = (axis: ExcelAxis) => axis === 'row' ? 300 : 100;

function fitLimit(axis: ExcelAxis) {
  return `每次最多可自动适应 ${trackCap(axis)} ${axis === 'row' ? '行' : '列'}。`;
}

export function autoFitIndices(axis: ExcelAxis, start: number, end: number) {
  const count = end - start + 1;
  if (count > trackCap(axis)) throw new ExcelFitLimitError(fitLimit(axis));
  return Array.from({ length: Math.max(0, count) }, (_, index) => start + index);
}

function fitRuler(owner: Document) {
  const element = owner.createElement('div');
  const measured = new Map<string, number>();
  Object.assign(element.style, { position: 'fixed', left: '-100000px', top: '0', visibility: 'hidden', pointerEvents: 'none',
    display: 'block', margin: '0', padding: '0', border: '0', boxSizing: 'content-box' });
  owner.body.append(element);
  function measure(row: boolean, text: string, width: number, font: FontMetrics = {}) {
    const fontFamily = excelFontFamily(font.fontFamily) ?? DEFAULT_EXCEL_FONT_FAMILY;
    const fontSize = font.fontSize ?? DEFAULT_EXCEL_FONT_SIZE;
    const lineHeight = fontSize * EXCEL_CELL_LINE_HEIGHT;
    const key = JSON.stringify([row, width, Boolean(font.bold), Boolean(font.italic), fontFamily, fontSize, text]);
    let pixels = measured.get(key);
    if (pixels === undefined) {
      if (row && !width) pixels = Math.ceil(lineHeight * text.split(/\r\n|\r|\n/).length);
      else {
        Object.assign(element.style, { fontFamily, fontSize: fontSize + 'px', lineHeight: lineHeight + 'px',
          fontWeight: font.bold ? '700' : '400', fontStyle: font.italic ? 'italic' : 'normal',
          width: width ? width + 'px' : 'max-content', whiteSpace: width ? 'pre-wrap' : 'pre', overflowWrap: width ? 'anywhere' : 'normal' });
        element.textContent = row && /[\r\n]$/.test(text) ? text + '\u200b' : text;
        pixels = row ? element.offsetHeight : element.offsetWidth;
      }
      measured.set(key, pixels);
    }
    return pixels + (row ? 3 : 13);
  }
  return { measure, remove: () => element.remove() };
}

async function readFitSource(editor: ExcelEditorModel, request: ExcelFitSourceRequest, signal?: AbortSignal) {
  const generation = editor.currentGeneration();
  const source = await editor.fitSource(request, signal);
  if (!source || source.generation !== generation || editor.currentGeneration() !== generation)
    throw new Error('工作表已更新，请重新自动适应。');
  return source;
}

function measureWorksheetTracks(owner: Document, source: ExcelFitSource, growOnly: boolean) {
  const row = source.axis === 'row';
  const sizes = new Map<number, number>();
  const ruler = fitRuler(owner);
  try {
    for (const value of source.entries) {
      const width = row && value.wrap ? Math.max(1, (value.columnWidth ?? 84) - 11) : 0;
      const pixels = ruler.measure(row, value.text, width, value);
      sizes.set(value.index, Math.max(sizes.get(value.index) ?? (row ? source.defaultPixels : 30), pixels));
    }
  } finally {
    ruler.remove();
  }
  let capped = false;
  const dimensions: ExcelAutoFit = { axis: source.axis, sizes: source.tracks.flatMap(({ index, pixels }) => {
    const fit = sizes.get(index);
    if (fit == null) return [];
    const target = trackDimensions(source.axis, fit);
    if (growOnly && fit - target.pixels > 0.05) capped = true;
    const change = target.pixels - pixels;
    return (growOnly ? change : Math.abs(change)) > 0.05 ? [{ index, size: target.size }] : [];
  }) };
  return { dimensions, capped };
}

export async function fitWorksheetTracks(owner: Document, sheet: ExcelDailySheet, editor: ExcelEditorModel, axis: ExcelAxis,
  selected: readonly number[], signal?: AbortSignal): Promise<ExcelAutoFit> {
  const indices = [...new Set(selected)];
  if (!indices.length) return { axis, sizes: [] };
  if (indices.length > trackCap(axis)) throw new ExcelFitLimitError(fitLimit(axis));
  const source = await readFitSource(editor, { sheetId: sheet.id, axis, indices }, signal);
  return measureWorksheetTracks(owner, source, false).dimensions;
}

export async function fitWrappedRows(owner: Document, sheetId: string, editor: ExcelEditorModel, wrapRange: ExcelRange,
  signal?: AbortSignal) {
  const indices = autoFitIndices('row', wrapRange.top, wrapRange.bottom);
  const source = await readFitSource(editor, { sheetId, axis: 'row', indices, wrapRange }, signal);
  return measureWorksheetTracks(owner, source, true);
}

export function fitTracks(owner: Document, sheet: ExcelDailySheet, axis: ExcelAxis, selected: readonly number[], overrides: Overrides = {}): ExcelAutoFit {
  const row = axis === 'row';
  const columns = excelAxis(EXCEL_COLUMNS, sheet.defaultWidth ?? 84, sheet.widths, sheet.hiddenColumns);
  const tracks = row ? excelAxis(EXCEL_ROWS, sheet.defaultHeight ?? 23, sheet.heights, sheet.hiddenRows) : columns;
  const manual = new Set(sheet.manualRows);
  const target = selected.filter(index => tracks.size(index) > 0 && !(row && overrides.growOnly && manual.has(index)));
  if (!target.length || target.length > trackCap(axis)) return { axis, sizes: [] };
  const sizes = new Map(target.map(index => [index, overrides.growOnly ? tracks.size(index) : row ? sheet.defaultHeight ?? 23 : 30]));
  const rowHidden = new Set(sheet.hiddenRows);
  const columnHidden = new Set(sheet.hiddenColumns);
  const mergeOwners = new Map(sheet.merges.map(merge => [merge.row + ':' + merge.column, merge]));
  const entries = new Map(sheet.cells.map(cell => [cell.row + ':' + cell.column, cell]));
  const spans: { adjustable: number[]; fixed: number; pixels: number }[] = [];
  const ruler = fitRuler(owner);

  function measure(at: { row: number; column: number }, text: string | undefined, wrap: boolean, font?: FontMetrics) {
    if (!text || rowHidden.has(at.row) || columnHidden.has(at.column)) return;
    const merge = mergeOwners.get(at.row + ':' + at.column);
    const first = row ? at.row : at.column;
    const last = merge ? row ? merge.lastRow : merge.lastColumn : first;
    if (first === last && !sizes.has(first)) return;
    const adjustable = first === last ? [first] : target.filter(index => index >= first && index <= last);
    if (!adjustable.length) return;
    const right = merge?.lastColumn ?? at.column;
    const width = wrap ? Math.max(1, columns.offset(right + 1) - columns.offset(at.column) - 11) : 0;
    const metrics = { ...font, fontFamily: font?.fontFamily ?? overrides.defaultFont?.fontFamily, fontSize: font?.fontSize ?? overrides.defaultFont?.fontSize };
    const pixels = ruler.measure(row, text, width, metrics);
    if (first === last) sizes.set(first, Math.max(sizes.get(first)!, pixels));
    else spans.push({ adjustable, pixels, fixed: tracks.offset(last + 1) - tracks.offset(first) -
      adjustable.reduce((total, index) => total + tracks.size(index), 0) });
  }

  try {
    for (const cell of sheet.cells) {
      const address = excelAddress(cell);
      const edited = overrides.texts?.has(address);
      const wrap = row && (edited || !!overrides.wrapRange && containsPosition(overrides.wrapRange, cell) || cell.style?.wrap === true);
      measure(cell, edited ? overrides.texts!.get(address) : cellLabels(cell).text, wrap, cell.style);
    }
    for (const [address, text] of overrides.texts ?? []) {
      const position = parseExcelAddress(address);
      if (position && !entries.has(position.row + ':' + position.column)) measure(position, text, row);
    }
  } finally {
    ruler.remove();
  }
  for (const span of spans) {
    const required = span.pixels - span.fixed - span.adjustable.reduce((sum, index) => sum + sizes.get(index)!, 0);
    if (required <= 0) continue;
    const increase = Math.ceil(required / span.adjustable.length);
    for (const index of span.adjustable) sizes.set(index, sizes.get(index)! + increase);
  }
  return { axis, sizes: [...sizes].flatMap(([index, pixels]) => {
    const target = trackDimensions(axis, pixels);
    return !overrides.growOnly || target.pixels - tracks.size(index) > 0.05 ? [{ index, size: target.size }] : [];
  }) };
}
