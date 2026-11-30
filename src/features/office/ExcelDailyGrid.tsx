import { memo, useMemo, type CSSProperties, type HTMLAttributes, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { formulaTooltip } from './ExcelPreview';
import type { ExcelAxis, ExcelDailyCell, ExcelDailySheet } from './excelDailyTypes';
import { containsPosition, excelAddress, excelColumnName, sameExcelPosition, visibleTracks, type ExcelPosition, type ExcelRange } from './excelSelection';

export const EXCEL_PREVIEW_ROWS = 300;
export const EXCEL_PREVIEW_COLUMNS = 60;
const ROW_HEADER = 48;
const COLUMN_HEADER = 25;

type Merge = ExcelRange & { rowSpan: number; columnSpan: number; original: ExcelPosition; displayed: ExcelPosition };
const key = (row: number, column: number) => row + ':' + column;

export function makeExcelGrid(sheet: ExcelDailySheet, rowCount: number, columnCount: number) {
  const rows = visibleTracks(Math.max(sheet.rowCount, rowCount), sheet.hiddenRows);
  const columns = visibleTracks(Math.max(sheet.columnCount, columnCount), sheet.hiddenColumns);
  const cells = new Map(sheet.cells.map(cell => [key(cell.row, cell.column), cell]));
  const merged = new Map<string, Merge>();
  for (const merge of sheet.merges) {
    const spanRows = rows.filter(row => row >= merge.row && row <= merge.lastRow);
    const spanColumns = columns.filter(column => column >= merge.column && column <= merge.lastColumn);
    if (spanRows.length === 0 || spanColumns.length === 0) continue;
    const model = {
      rowSpan: spanRows.length, columnSpan: spanColumns.length,
      top: merge.row, left: merge.column, bottom: merge.lastRow, right: merge.lastColumn,
      original: { row: merge.row, column: merge.column }, displayed: { row: spanRows[0], column: spanColumns[0] },
    };
    for (const row of spanRows) for (const column of spanColumns) merged.set(key(row, column), model);
    merged.set(key(merge.row, merge.column), model);
  }
  const frozenRows = offsets(rows, sheet.freeze?.rows ?? 0, COLUMN_HEADER, row => sheet.heights[row] ?? 23);
  const frozenColumns = offsets(columns, sheet.freeze?.columns ?? 0, ROW_HEADER, column => sheet.widths[column] ?? 84);
  return { rows, columns, cells, merged, frozenRows, frozenColumns };
}

function offsets(tracks: number[], frozen: number, initial: number, size: (track: number) => number) {
  let position = initial;
  const result = new Map<number, number>();
  for (const track of tracks) {
    if (track > frozen) break;
    result.set(track, position);
    position += size(track);
  }
  return result;
}

export type ExcelGridModel = ReturnType<typeof makeExcelGrid>;
export function gridMerge(model: ExcelGridModel, position: ExcelPosition) {
  return model.merged.get(key(position.row, position.column));
}

export function gridCell(model: ExcelGridModel, position: ExcelPosition) {
  return model.cells.get(key(position.row, position.column));
}

function cellLabels(cell: ExcelDailyCell | undefined) {
  if (!cell?.cache) return { text: cell?.text, title: cell?.text };
  const text = cell.formulaStatus === 'skipped' ? '未重算' : cell.formulaStatus === 'unverified' ? '未核验' :
    cell.cache === 'missing' ? '无缓存' : cell.text;
  return { text, title: formulaTooltip(cell, false) };
}

function stickyCell(top?: number, left?: number): CSSProperties | undefined {
  if (top === undefined && left === undefined) return undefined;
  return { position: 'sticky', top, left, zIndex: top !== undefined && left !== undefined ? 4 : 3 };
}

type GridRow = {
  model: ExcelGridModel; sheet: ExcelDailySheet; row: number; selection?: ExcelRange; cut?: ExcelRange; active?: ExcelPosition; id: string;
};
const ExcelGridRow = memo(function ExcelGridRow({ model, sheet, row, selection, cut, active, id }: GridRow) {
  const top = model.frozenRows.get(row);
  return <tr role="row" aria-rowindex={row} style={{ height: sheet.heights[row] ?? 23 }}>
    <th scope="row" role="rowheader" data-excel-axis="row" data-excel-index={row} title="双击自动调整行高" style={top !== undefined ? { top, zIndex: 5 } : undefined}>{row}</th>
    {model.columns.map(column => {
      const cellKey = key(row, column);
      const merge = model.merged.get(cellKey);
      const displayed = { row, column };
      if (merge && !sameExcelPosition(merge.displayed, displayed)) return null;
      const position = merge?.original ?? displayed;
      const address = excelAddress(position);
      const cell = gridCell(model, position);
      const style = cell?.style;
      const isActive = active && sameExcelPosition(active, position);
      const isSelected = selection && (merge
        ? selection.top <= merge.bottom && selection.bottom >= merge.top && selection.left <= merge.right && selection.right >= merge.left
        : containsPosition(selection, position));
      const labels = cellLabels(cell);
      const frozen = stickyCell(top, model.frozenColumns.get(column));
      return <td key={column} id={id + '-' + address} role="gridcell" aria-colindex={position.column} aria-selected={!!isSelected}
        data-row={position.row} data-column={position.column} data-cell={address} data-formula-cache={cell?.cache}
        data-excel-active={isActive || undefined} data-excel-frozen={frozen ? '' : undefined}
        data-excel-cut={cut && containsPosition(cut, position) || undefined}
        data-formula-status={cell?.formulaStatus} data-formula-reason={cell?.formulaReason}
        data-edit-cell={sheet.editable && cell?.editable !== false ? cell?.raw?.type ?? cell?.editType ?? 'blank' : undefined}
        colSpan={merge?.columnSpan} rowSpan={merge?.rowSpan} title={labels.title}
        style={{ ...frozen, backgroundColor: style?.fill, color: style?.color, fontWeight: style?.bold ? 700 : undefined,
          fontStyle: style?.italic ? 'italic' : undefined, textDecoration: style?.underline ? 'underline' : undefined, textAlign: style?.align ?? (cell?.numeric ? 'right' : undefined) }}>
        <div className={style?.wrap ? 'excel-preview-wrap' : undefined}>{labels.text}</div>
      </td>;
    })}
  </tr>;
}, (previous, next) => previous.id === next.id && previous.sheet === next.sheet && previous.model === next.model &&
  previous.row === next.row && previous.active?.row === next.active?.row && previous.active?.column === next.active?.column &&
  previous.selection?.left === next.selection?.left && previous.selection?.right === next.selection?.right &&
  previous.selection?.top === next.selection?.top && previous.selection?.bottom === next.selection?.bottom &&
  previous.cut?.left === next.cut?.left && previous.cut?.right === next.cut?.right &&
  previous.cut?.top === next.cut?.top && previous.cut?.bottom === next.cut?.bottom);

type ExcelGridProps = {
  sheet: ExcelDailySheet;
  model: ExcelGridModel;
  selection: ExcelRange;
  cut?: ExcelRange;
  active: ExcelPosition;
  id: string;
  root: RefObject<HTMLDivElement | null>;
  events: Pick<HTMLAttributes<HTMLDivElement>, 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onDoubleClick' | 'onScroll'>;
  children: ReactNode;
};

export function ExcelDailyGrid({ sheet, model, selection, cut, active, id, root, events, children }: ExcelGridProps) {
  const width = useMemo(() => ROW_HEADER + model.columns.reduce((total, column) => total + (sheet.widths[column] ?? 84), 0),
    [model, sheet.widths]);
  return <div className="excel-preview-scroll excel-daily-grid" ref={root} {...events}>
    <table id={id} className="excel-preview-grid" role="grid" aria-label={sheet.name + ' 工作表'}
      aria-rowcount={model.rows.at(-1) ?? 0} aria-colcount={model.columns.at(-1) ?? 0} aria-multiselectable="true" style={{ width }}>
      <colgroup><col style={{ width: ROW_HEADER }}/>{model.columns.map(column =>
        <col key={column} style={{ width: sheet.widths[column] ?? 84 }}/>)}</colgroup>
      <thead><tr role="row"><th className="excel-preview-corner" aria-label="行列标题"/>{model.columns.map(column =>
        <th key={column} scope="col" role="columnheader" data-excel-axis="column" data-excel-index={column} title="双击自动调整列宽" style={model.frozenColumns.has(column)
          ? { left: model.frozenColumns.get(column), zIndex: 6 } : undefined}>{excelColumnName(column)}</th>)}</tr></thead>
      <tbody>{model.rows.map(row => <ExcelGridRow key={row} id={id} row={row} model={model} sheet={sheet}
        selection={row >= selection.top && row <= selection.bottom ? selection : undefined}
        cut={cut && row >= cut.top && row <= cut.bottom ? cut : undefined}
        active={row === (gridMerge(model, active)?.displayed.row ?? active.row) ? active : undefined}/>)}</tbody>
    </table>
    {children}
  </div>;
}

export function gridPointerPosition(event: PointerEvent<HTMLDivElement>, fromPoint = false): ExcelPosition | null {
  const element = fromPoint ? event.currentTarget.ownerDocument.elementFromPoint(event.clientX, event.clientY) : event.target as HTMLElement;
  const cell = element?.closest<HTMLTableCellElement>('td[data-row][data-column]');
  return cell && event.currentTarget.contains(cell) ? { row: Number(cell.dataset.row), column: Number(cell.dataset.column) } : null;
}

export function gridHeaderPosition(element: Element | null) {
  const header = element?.closest<HTMLElement>('th[data-excel-axis][data-excel-index]');
  if (!header) return null;
  return { axis: header.dataset.excelAxis as ExcelAxis, index: Number(header.dataset.excelIndex), element: header };
}