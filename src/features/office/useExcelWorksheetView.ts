import { useEffect, useMemo, useState } from 'react';
import { makeExcelGrid, type ExcelPaintFormat } from './ExcelDailyGrid';
import type { ExcelAxis, ExcelDailyCell, ExcelDailySheet, ExcelEditorModel } from './excelDailyTypes';
import { containsPosition, type ExcelPosition, type ExcelSelection } from './excelSelection';
import { COLUMN_HEADER_HEIGHT, EXCEL_COLUMNS, EXCEL_ROWS, ROW_HEADER_WIDTH, excelAxis, excelAxisView } from './excelVirtualGeometry';
import { excelViewportKey, useExcelViewport } from './useExcelViewport';

type WorksheetView = { selection: ExcelSelection; x: number; y: number; zoom: number };
type Bounds = { width: number; height: number };
type VisualEdit = { sheetId: string; generation: number; format?: ExcelPaintFormat;
  resize?: { axis: ExcelAxis; start: number; end: number; pixels: number } };
type VisualEditKind = 'format' | 'copyFormat' | 'resizeRows' | 'resizeColumns';
export type RunExcelVisualEdit = (
  kind: VisualEditKind,
  target: string,
  args: object,
  change: Pick<VisualEdit, 'format' | 'resize'>,
) => ReturnType<ExcelEditorModel['action']>;

function resizedTracks(sizes: Record<number, number>, axis: ExcelAxis, resize?: VisualEdit['resize']) {
  if (!resize || resize.axis !== axis) return sizes;
  const updated = { ...sizes };
  for (let index = resize.start; index <= resize.end; index++) updated[index] = resize.pixels;
  return updated;
}

export function useExcelWorksheetView(
  summary: ExcelDailySheet,
  editor: ExcelEditorModel,
  view: WorksheetView,
  bounds: Bounds,
  draftCell?: ExcelPosition,
) {
  const [visualEdit, setVisualEdit] = useState<VisualEdit | null>(null);
  // Keep the displayed cells through acknowledgement. The previous generation is available for display only.
  const transition = visualEdit?.sheetId === summary.id &&
    (editor.generation === visualEdit.generation || editor.generation === visualEdit.generation + 1) ? visualEdit : null;
  const viewport = useExcelViewport(summary, editor, transition?.generation);
  const sheet = viewport.sheet;
  const renderResize = transition?.resize;
  const rows = useMemo(() => excelAxis(EXCEL_ROWS, viewport.defaultHeight, resizedTracks(sheet.heights, 'row', renderResize), sheet.hiddenRows),
    [viewport.defaultHeight, sheet.heights, sheet.hiddenRows, renderResize]);
  const columns = useMemo(() => excelAxis(EXCEL_COLUMNS, viewport.defaultWidth, resizedTracks(sheet.widths, 'column', renderResize), sheet.hiddenColumns),
    [viewport.defaultWidth, sheet.widths, sheet.hiddenColumns, renderResize]);
  const vertical = useMemo(() => excelAxisView(rows, bounds.height, COLUMN_HEADER_HEIGHT, sheet.freeze?.rows ?? 0, view.zoom, view.y),
    [rows, bounds.height, sheet.freeze?.rows, view.zoom, view.y]);
  const horizontal = useMemo(() => excelAxisView(columns, bounds.width, ROW_HEADER_WIDTH, sheet.freeze?.columns ?? 0, view.zoom, view.x),
    [columns, bounds.width, sheet.freeze?.columns, view.zoom, view.x]);
  const model = useMemo(() => makeExcelGrid(sheet, vertical, horizontal, viewport.cells),
    [sheet, vertical, horizontal, viewport.cells]);
  const requests = excelViewportKey(vertical.tracks, horizontal.tracks, view.selection.anchor, view.selection.focus, ...(draftCell ? [draftCell] : []));
  useEffect(() => sheet.chartSheet ? undefined : viewport.load(requests), [viewport.load, requests, sheet.chartSheet]);
  const viewportFailed = !sheet.chartSheet && viewport.failed(requests);
  const visualSettled = !!transition && editor.generation > transition.generation && viewport.loaded(requests);
  useEffect(() => {
    if (visualSettled) setVisualEdit(previous => previous === transition ? null : previous);
  }, [visualSettled, transition]);
  const paintFormat = visualSettled ? undefined : transition?.format;
  const ribbonBusy = editor.busy && (!transition || editor.generation > transition.generation);

  function paintCell(position: ExcelPosition, cell: ExcelDailyCell | undefined) {
    if (!paintFormat || !containsPosition(paintFormat.range, position)) return cell;
    return { ...(cell ?? { ...position, text: '', numeric: false }), style: paintFormat.apply(cell?.style) };
  }

  const runVisualEdit: RunExcelVisualEdit = async (kind, target, args, change) => {
    const transition = { sheetId: target, generation: editor.currentGeneration(), ...change };
    setVisualEdit(transition);
    let applied = false;
    try {
      const result = await editor.action(kind, target, args);
      applied = !!result;
      return result;
    } finally {
      if (!applied) setVisualEdit(previous => previous === transition ? null : previous);
    }
  };

  function clearVisualEdit() {
    setVisualEdit(null);
  }

  return {
    sheet, rows, columns, vertical, horizontal, model, viewport, viewportFailed,
    paintFormat, paintCell, ribbonBusy, runVisualEdit, clearVisualEdit,
  };
}
