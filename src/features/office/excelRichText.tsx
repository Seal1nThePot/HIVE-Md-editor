import { excelFontFamily, excelTextDecoration } from './excelTypography';
import type { ExcelRichTextSpan } from './previewTypes';

export type ExcelRichEdit = { start: number; end: number; text: string };
export type ExcelTextFormat = { bold?: boolean; textColor?: string; fontFamily?: string; fontSize?: number };
export type ExcelRichInput = { start: number; end: number; type: string };

export function isExcelTextBoundary(text: string, offset: number): boolean {
  return offset <= 0 || offset >= text.length ||
    !(/[\uD800-\uDBFF]/.test(text[offset - 1]) && /[\uDC00-\uDFFF]/.test(text[offset]));
}

export function excelRichEdit(before: string, after: string, input?: ExcelRichInput): ExcelRichEdit | null | undefined {
  if (before === after) return null;
  function at(start: number, end: number) {
    const tail = after.length - (before.length - end);
    if (start < 0 || end > before.length || tail < start || !isExcelTextBoundary(before, start) ||
      !isExcelTextBoundary(before, end) || !isExcelTextBoundary(after, start) || !isExcelTextBoundary(after, tail) ||
      before.slice(0, start) !== after.slice(0, start) || before.slice(end) !== after.slice(tail)) return;
    return { start, end, text: after.slice(start, tail) };
  }
  if (input) {
    const removed = input.end === input.start ? Math.max(0, before.length - after.length) : 0;
    const start = input.type.endsWith('Backward') ? input.start - removed : input.start;
    const end = input.type.endsWith('Forward') ? input.end + removed : input.end;
    const exact = at(start, end);
    if (exact) return exact;
    if (input.type.startsWith('history')) return;
  }
  let start = 0;
  let end = before.length;
  let tail = after.length;
  while (start < end && start < tail && before[start] === after[start]) start++;
  while (!isExcelTextBoundary(before, start) || !isExcelTextBoundary(after, start)) start--;
  while (end > start && tail > start && before[end - 1] === after[tail - 1]) { end--; tail--; }
  while (!isExcelTextBoundary(before, end) || !isExcelTextBoundary(after, tail)) { end++; tail++; }
  if (at(start - 1, end - 1) || at(start + 1, end + 1)) return;
  return { start, end, text: after.slice(start, tail) };
}

export function excelTextareaOffset(value: string, offset: number) {
  let raw = 0;
  for (let normalized = 0; raw < value.length && normalized < offset; normalized++, raw++) {
    if (value[raw] === '\r' && value[raw + 1] === '\n') raw++;
  }
  return raw;
}

export function renderExcelRichText(runs: ExcelRichTextSpan[], scale: number, base?: { underline?: boolean; strike?: boolean }) {
  return runs.map((run, index) => <span key={index} data-excel-rich-run style={{
    fontWeight: typeof run.bold === 'boolean' ? run.bold ? 700 : 400 : undefined,
    fontStyle: typeof run.italic === 'boolean' ? run.italic ? 'italic' : 'normal' : undefined,
    color: run.color, fontFamily: excelFontFamily(run.fontFamily), fontSize: run.fontSize == null ? undefined : run.fontSize * scale,
    textDecoration: excelTextDecoration({ underline: run.underline ?? base?.underline, strike: run.strike ?? base?.strike,
      bold: false, italic: false, wrap: false }), verticalAlign: run.baseline,
  }}>{run.text}</span>);
}

const mirrorStyles = ['font', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing',
  'textAlign', 'direction', 'tabSize', 'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight', 'overflowWrap', 'wordBreak'] as const;

export function excelTextSelectionBox(field: HTMLTextAreaElement, start: number, end: number, backwards: boolean) {
  const owner = field.ownerDocument;
  const view = owner.defaultView;
  const bounds = field.getBoundingClientRect();
  if (!view || !bounds.width || !field.offsetWidth || field.dataset.offscreen === 'true' || end > field.value.length) return null;
  const scale = bounds.width / field.offsetWidth;
  const styles = view.getComputedStyle(field);
  const mirror = owner.createElement('div');
  for (const property of mirrorStyles) mirror.style[property] = styles[property];
  Object.assign(mirror.style, { position: 'fixed', top: '0', left: '-50000px', pointerEvents: 'none', visibility: 'hidden',
    boxSizing: 'border-box', width: field.clientWidth + 'px', whiteSpace: field.wrap === 'off' ? 'pre' : 'pre-wrap' });
  const text = owner.createTextNode(field.value.endsWith('\n') ? field.value + '\u200b' : field.value);
  mirror.append(text);
  owner.body.append(mirror);
  try {
    const range = owner.createRange();
    range.setStart(text, start);
    range.setEnd(text, end);
    const rects = [...range.getClientRects()].filter(rect => rect.height > 0 && rect.width > 0);
    const rect = backwards ? rects[0] : rects.at(-1);
    if (!rect) return null;
    const origin = mirror.getBoundingClientRect();
    const x = bounds.left + ((backwards ? rect.left : rect.right) - origin.left - field.scrollLeft) * scale;
    const top = bounds.top + (rect.top - origin.top - field.scrollTop) * scale;
    const bottom = bounds.top + (rect.bottom - origin.top - field.scrollTop) * scale;
    if (bottom < bounds.top || top > bounds.bottom) return null;
    return { x: Math.max(bounds.left, Math.min(x, bounds.right)), top: Math.max(top, bounds.top), bottom: Math.min(bottom, bounds.bottom) };
  } finally { mirror.remove(); }
}
