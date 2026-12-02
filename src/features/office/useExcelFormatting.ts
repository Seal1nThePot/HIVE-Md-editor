import { useRef, useState, type RefObject } from 'react';
import { autoFitIndices, fitWorksheetTracks, fitWrappedRows } from './excelAutoFit';
import { MAX_EXCEL_ACTION_CELLS } from './excelClipboard';
import { ExcelFitLimitError, type ExcelAutoFit, type ExcelAxis, type ExcelDailyCell, type ExcelDailySheet,
  type ExcelEditorModel, type ExcelFormatPatch } from './excelDailyTypes';
import { excelAddress, excelRangeAddress, parseExcelRange, rangeCellCount, type ExcelPosition, type ExcelRange } from './excelSelection';
import { excelFormatStyle } from './excelTypography';
import type { RunExcelVisualEdit } from './useExcelWorksheetView';

type FormatBrush = { sheetId: string; generation: number; source: string };
type FormattingContext = {
  editor: ExcelEditorModel;
  sheet: ExcelDailySheet;
  sheetWritable: boolean;
  active: ExcelPosition;
  range: ExcelRange;
  currentCell?: ExcelDailyCell;
  composing: RefObject<boolean>;
  scroll: RefObject<HTMLDivElement | null>;
  commitDraft: () => Promise<boolean>;
  knowsCell: (position: ExcelPosition) => boolean;
  guardHidden: (range: ExcelRange) => boolean;
  runVisualEdit: RunExcelVisualEdit;
  setNotice: (message: string) => void;
  focusGrid: () => void;
};

export function useExcelFormatting({ editor, sheet, sheetWritable, active, range, currentCell, composing, scroll, commitDraft,
  knowsCell, guardHidden, runVisualEdit, setNotice, focusGrid }: FormattingContext) {
  const [formatBrush, setFormatBrush] = useState<FormatBrush | null>(null);
  const fitRequest = useRef<AbortController | null>(null);
  const brush = formatBrush?.sheetId === sheet.id && formatBrush.generation === editor.generation ? formatBrush : null;

  function clearBrush() {
    setFormatBrush(null);
  }

  function abortFit() {
    fitRequest.current?.abort();
  }

  function startFit() {
    abortFit();
    const controller = new AbortController();
    fitRequest.current = controller;
    return controller;
  }

  async function autoFit(axis: ExcelAxis, indices?: number[]) {
    if (!sheetWritable || editor.busy || composing.current || !await commitDraft() || !scroll.current) return false;
    const owner = scroll.current.ownerDocument;
    const controller = startFit();
    const generation = editor.currentGeneration();
    try {
      const selected = indices ?? autoFitIndices(axis, axis === 'row' ? range.top : range.left,
        axis === 'row' ? range.bottom : range.right);
      const dimensions = await fitWorksheetTracks(owner, sheet, editor, axis, selected, controller.signal);
      if (controller.signal.aborted || generation !== editor.currentGeneration()) return false;
      const applied = !dimensions.sizes.length || !!await editor.action('autoFit', sheet.id, dimensions);
      if (applied) { setNotice(''); focusGrid(); }
      return applied;
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      if (fitRequest.current === controller) fitRequest.current = null;
    }
  }

  async function resizeTracks(axis: ExcelAxis, start: number, end: number, size: number, pixels: number) {
    if (!sheetWritable || editor.busy || composing.current) return;
    const result = await runVisualEdit(axis === 'row' ? 'resizeRows' : 'resizeColumns', sheet.id, { start, end, size },
      { resize: { axis, start, end, pixels } });
    if (result) { setNotice(''); focusGrid(); }
  }

  async function toggleWrap() {
    if (!sheetWritable || editor.busy || composing.current || !await commitDraft()) return;
    const wrapText = !currentCell?.style?.wrap;
    const controller = startFit();
    const generation = editor.currentGeneration();
    let dimensions: ExcelAutoFit | undefined;
    let feedback = '';
    try {
      if (wrapText) {
        const owner = scroll.current?.ownerDocument;
        if (!owner) throw new Error('工作表尚未就绪，请重新设置自动换行。');
        try {
          const fit = await fitWrappedRows(owner, sheet.id, editor, range, controller.signal);
          dimensions = fit.dimensions;
          if (fit.capped) feedback = '部分选中行已达到 Excel 409 磅上限，内容可能未完整显示。';
        } catch (error) {
          if (!(error instanceof ExcelFitLimitError)) throw error;
          feedback = `自动换行已应用。${error.message}行高保持当前值。`;
        }
      }
      if (controller.signal.aborted) return;
      if (generation !== editor.currentGeneration()) {
        setNotice('工作表已更新，请重新设置自动换行。');
        return;
      }
      const args = { range: excelRangeAddress(range), wrapText, autoFit: dimensions?.sizes.length ? dimensions : undefined };
      if (await formatCells(sheet.id, args)) { setNotice(feedback); focusGrid(); }
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      if (fitRequest.current === controller) fitRequest.current = null;
    }
  }

  function formatCells(target: string, patch: ExcelFormatPatch) {
    const range = parseExcelRange(patch.range);
    if (!range) return Promise.resolve(null);
    return runVisualEdit('format', target, patch, { format: { range, apply: style => excelFormatStyle(style, patch) } });
  }

  async function toggleBrush() {
    if (brush) { clearBrush(); setNotice(''); focusGrid(); return; }
    if (!sheetWritable || editor.busy || composing.current || !knowsCell(active) || !await commitDraft()) return;
    setFormatBrush({ sheetId: sheet.id, generation: editor.currentGeneration(), source: excelAddress(active) });
    focusGrid();
  }

  async function applyBrush(destination: ExcelRange) {
    if (!brush || editor.busy || composing.current) return;
    clearBrush();
    if (rangeCellCount(destination) > MAX_EXCEL_ACTION_CELLS) {
      setNotice('选区超出单次格式刷上限。');
      return;
    }
    if (guardHidden(destination)) return;
    const result = await runVisualEdit('copyFormat', sheet.id, { source: brush.source, range: excelRangeAddress(destination) }, {});
    if (result) { setNotice(''); focusGrid(); }
  }

  return { brushArmed: !!brush, formatCells, autoFit, resizeTracks, toggleWrap, toggleBrush, applyBrush, clearBrush, abortFit };
}
