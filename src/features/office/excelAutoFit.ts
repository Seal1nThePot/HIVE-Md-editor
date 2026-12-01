import { cellLabels } from './ExcelDailyGrid';
import type { ExcelAutoFit, ExcelAxis, ExcelDailySheet } from './excelDailyTypes';
import { containsPosition, excelAddress, parseExcelAddress, type ExcelRange } from './excelSelection';
import { EXCEL_COLUMNS, EXCEL_ROWS, excelAxis } from './excelVirtualGeometry';

type Overrides = { texts?: ReadonlyMap<string, string>; wrapRange?: ExcelRange; growOnly?: boolean };
const FONT = '"Microsoft YaHei", sans-serif';
const LINE_HEIGHT = 13 * 1.35;

export function fitTracks(owner: Document, sheet: ExcelDailySheet, axis: ExcelAxis, selected: readonly number[], overrides: Overrides = {}): ExcelAutoFit {
  const row = axis === 'row';
  const columns = excelAxis(EXCEL_COLUMNS, sheet.defaultWidth ?? 84, sheet.widths, sheet.hiddenColumns);
  const tracks = row ? excelAxis(EXCEL_ROWS, sheet.defaultHeight ?? 23, sheet.heights, sheet.hiddenRows) : columns;
  const target = selected.filter(index => tracks.size(index) > 0);
  const sizes = new Map(target.map(index => [index, overrides.growOnly ? tracks.size(index) : row ? sheet.defaultHeight ?? 23 : 30]));
  const rowHidden = new Set(sheet.hiddenRows);
  const columnHidden = new Set(sheet.hiddenColumns);
  const mergeOwners = new Map(sheet.merges.map(merge => [merge.row + ':' + merge.column, merge]));
  const entries = new Map(sheet.cells.map(cell => [cell.row + ':' + cell.column, cell]));
  const measured = new Map<string, number>();
  const spans: { adjustable: number[]; fixed: number; pixels: number }[] = [];
  const ruler = owner.createElement('div');
  Object.assign(ruler.style, { position: 'fixed', left: '-100000px', top: '0', visibility: 'hidden', pointerEvents: 'none',
    display: 'block', margin: '0', padding: '0', border: '0', boxSizing: 'content-box', fontFamily: FONT, fontSize: '13px',
    lineHeight: LINE_HEIGHT + 'px' });
  owner.body.append(ruler);

  function measure(at: { row: number; column: number }, text: string | undefined, wrap: boolean, bold = false, italic = false) {
    if (!text || rowHidden.has(at.row) || columnHidden.has(at.column)) return;
    const merge = mergeOwners.get(at.row + ':' + at.column);
    const first = row ? at.row : at.column;
    const last = merge ? row ? merge.lastRow : merge.lastColumn : first;
    if (first === last && !sizes.has(first)) return;
    const adjustable = first === last ? [first] : target.filter(index => index >= first && index <= last);
    if (!adjustable.length) return;
    const right = merge?.lastColumn ?? at.column;
    const width = wrap ? Math.max(1, columns.offset(right + 1) - columns.offset(at.column) - 11) : 0;
    const key = JSON.stringify([width, bold, italic, text]);
    let pixels = measured.get(key);
    if (pixels === undefined) {
      if (row && !wrap) pixels = Math.ceil(LINE_HEIGHT * text.split(/\r\n|\r|\n/).length);
      else {
        Object.assign(ruler.style, { fontWeight: bold ? '700' : '400', fontStyle: italic ? 'italic' : 'normal',
          width: wrap ? width + 'px' : 'max-content', whiteSpace: wrap ? 'pre-wrap' : 'pre', overflowWrap: wrap ? 'anywhere' : 'normal' });
        ruler.textContent = row && /[\r\n]$/.test(text) ? text + '\u200b' : text;
        pixels = row ? ruler.offsetHeight : ruler.offsetWidth;
      }
      measured.set(key, pixels);
    }
    pixels += row ? 3 : 13;
    if (first === last) sizes.set(first, Math.max(sizes.get(first)!, pixels));
    else spans.push({ adjustable, pixels, fixed: tracks.offset(last + 1) - tracks.offset(first) -
      adjustable.reduce((total, index) => total + tracks.size(index), 0) });
  }

  try {
    for (const cell of sheet.cells) {
      const address = excelAddress(cell);
      const edited = overrides.texts?.has(address);
      const wrap = row && (edited || !!overrides.wrapRange && containsPosition(overrides.wrapRange, cell) || cell.style?.wrap === true);
      measure(cell, edited ? overrides.texts!.get(address) : cellLabels(cell).text, wrap, cell.style?.bold, cell.style?.italic);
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
  return { axis, sizes: [...sizes].map(([index, pixels]) => ({ index, size: row
    ? Math.round(Math.min(545, pixels) * 75) / 100
    : Math.round((Math.min(600, pixels) - 5) / 7 * 100) / 100 })) };
}
