import { gridMerge, type ExcelGridModel } from './ExcelDailyGrid';
import type { ExcelAutoFit, ExcelAxis, ExcelDailySheet } from './excelDailyTypes';
import { containsPosition, type ExcelRange } from './excelSelection';

type Overrides = {
  texts?: ReadonlyMap<string, string>;
  wrapRange?: ExcelRange;
  growOnly?: boolean;
};

const DEFAULT_HEIGHT = 23;
const MAX_ROW_PX = 545;
const MAX_COLUMN_PREVIEW_PX = 600;
const sizePx = (value: string) => Number.parseFloat(value) || 0;

function visibleSize(sheet: ExcelDailySheet, axis: ExcelAxis, track: number) {
  return axis === 'row' ? sheet.heights[track] ?? DEFAULT_HEIGHT : sheet.widths[track] ?? 84;
}

export function fitTracks(viewport: HTMLDivElement, sheet: ExcelDailySheet, model: ExcelGridModel, axis: ExcelAxis,
  selected: readonly number[], overrides: Overrides = {}): ExcelAutoFit {
  const tracks = axis === 'row' ? model.rows : model.columns;
  const target = new Set(selected.filter(index => tracks.includes(index)));
  const sizes = new Map([...target].map(index => [index, overrides.growOnly ? visibleSize(sheet, axis, index) :
    axis === 'row' ? DEFAULT_HEIGHT : 30]));
  const measurement = viewport.ownerDocument.createElement('div');
  Object.assign(measurement.style, {
    position: 'fixed', left: '-100000px', top: '0', visibility: 'hidden', pointerEvents: 'none',
    display: 'block', margin: '0', padding: '0', border: '0', boxSizing: 'content-box',
  });
  const view = viewport.ownerDocument.defaultView!;
  const spans: { selected: number[]; fixed: number; measured: number }[] = [];
  const measurements = new Map<string, number>();
  viewport.ownerDocument.body.append(measurement);
  try {
    for (const node of viewport.querySelectorAll<HTMLTableCellElement>('td[data-row][data-column]')) {
      const position = { row: Number(node.dataset.row), column: Number(node.dataset.column) };
      const merge = gridMerge(model, position);
      const track = axis === 'row' ? position.row : position.column;
      const span = !merge ? [track] : tracks.filter(index => axis === 'row'
        ? index >= merge.top && index <= merge.bottom : index >= merge.left && index <= merge.right);
      const adjustable = span.filter(index => target.has(index));
      if (!adjustable.length) continue;
      const content = node.firstElementChild;
      const text = overrides.texts?.get(node.dataset.cell ?? '') ?? content?.textContent;
      if (!content || !text) continue;
      const cellStyle = view.getComputedStyle(node);
      const style = view.getComputedStyle(content);
      const wrap = axis === 'row' && (overrides.texts?.has(node.dataset.cell ?? '') ||
        !!overrides.wrapRange && containsPosition(overrides.wrapRange, position) ||
        content.classList.contains('excel-preview-wrap'));
      const horizontal = sizePx(cellStyle.paddingLeft) + sizePx(cellStyle.paddingRight) +
        sizePx(cellStyle.borderLeftWidth) + sizePx(cellStyle.borderRightWidth);
      const vertical = sizePx(cellStyle.paddingTop) + sizePx(cellStyle.paddingBottom) +
        sizePx(cellStyle.borderTopWidth) + sizePx(cellStyle.borderBottomWidth);
      const width = wrap ? Math.max(1, (content as HTMLElement).offsetWidth) : 0;
      const font = [style.fontFamily, style.fontSize, style.fontStyle, style.fontWeight, style.fontStretch,
        style.fontVariant, style.lineHeight, style.letterSpacing, style.wordSpacing, style.tabSize];
      const cacheKey = JSON.stringify([font, width, text]);
      let pixels = measurements.get(cacheKey);
      if (pixels === undefined) {
        const lineHeight = sizePx(style.lineHeight);
        if (axis === 'row' && !wrap && lineHeight > 0) {
          pixels = Math.ceil(lineHeight * text.split(/\r\n|\r|\n/).length);
        } else {
          Object.assign(measurement.style, {
            fontFamily: style.fontFamily, fontSize: style.fontSize, fontStyle: style.fontStyle, fontWeight: style.fontWeight,
            fontStretch: style.fontStretch, fontVariant: style.fontVariant, lineHeight: style.lineHeight,
            letterSpacing: style.letterSpacing, wordSpacing: style.wordSpacing, tabSize: style.tabSize,
            width: wrap ? width + 'px' : 'max-content',
            whiteSpace: wrap ? 'pre-wrap' : 'pre', overflowWrap: wrap ? 'anywhere' : 'normal',
          });
          measurement.textContent = axis === 'row' && /[\r\n]$/.test(text) ? text + '\u200b' : text;
          pixels = axis === 'row' ? measurement.offsetHeight : measurement.offsetWidth;
        }
        measurements.set(cacheKey, pixels);
      }
      const measured = Math.ceil(pixels + (axis === 'row' ? vertical : horizontal) + 2);
      if (span.length === 1) sizes.set(adjustable[0], Math.max(sizes.get(adjustable[0])!, measured));
      else spans.push({ selected: adjustable, measured,
        fixed: span.filter(index => !target.has(index)).reduce((sum, index) => sum + visibleSize(sheet, axis, index), 0) });
    }
  } finally {
    measurement.remove();
  }
  for (const span of spans) {
    const total = span.fixed + span.selected.reduce((sum, index) => sum + sizes.get(index)!, 0);
    if (total >= span.measured) continue;
    const additional = Math.ceil((span.measured - total) / span.selected.length);
    for (const index of span.selected) sizes.set(index, sizes.get(index)! + additional);
  }
  return { axis, sizes: [...sizes].map(([index, value]) => ({
    index,
    size: axis === 'row' ? Math.round(Math.min(MAX_ROW_PX, value) * 75) / 100 :
      Math.round((Math.min(MAX_COLUMN_PREVIEW_PX, value) - 5) / 7 * 100) / 100,
  })) };
}
