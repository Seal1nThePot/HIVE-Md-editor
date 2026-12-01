import { memo, useMemo, type CSSProperties, type HTMLAttributes, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { formulaTooltip } from './ExcelPreview';
import type { ExcelAxis, ExcelAxisBlock, ExcelAxisMode, ExcelDailyCell, ExcelDailySheet } from './excelDailyTypes';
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
  headingSelected: boolean;
  model: ExcelGridModel; sheet: ExcelDailySheet; row: number; selection?: ExcelRange; cut?: ExcelRange; active?: ExcelPosition; id: string;
  filter?: GridFilter;
  validation?: GridValidation;
};
type GridFilter = { row: number; expanded?: number; run: (column: number, anchor: HTMLButtonElement) => void };
type GridValidation = { expanded: boolean; run: (anchor: HTMLButtonElement) => void };
const ExcelGridRow = memo(function ExcelGridRow({ model, sheet, row, selection, cut, active, id, headingSelected, filter, validation }: GridRow) {
  const top = model.frozenRows.get(row);
  return <tr role="row" aria-rowindex={row} style={{ height: sheet.heights[row] ?? 23 }}>
    <th scope="row" role="rowheader" data-excel-axis="row" data-excel-index={row}
      data-excel-axis-selected={headingSelected || undefined}
      title="双击自动行高，拖动移动，Alt+拖动交换" style={top !== undefined ? { top, zIndex: 5 } : undefined}>{row}</th>
    {model.columns.map(column => {
      const cellKey = key(row, column);
      const merge = model.merged.get(cellKey);
      const displayed = { row, column };
      if (merge && !sameExcelPosition(merge.displayed, displayed)) return null;
      const position = merge?.original ?? displayed;
      const address = excelAddress(position);
      const cell = gridCell(model, position);
      const style = cell?.style;
      const conditional = cell?.conditionalStyle;
      const isActive = active && sameExcelPosition(active, position);
      const filterColumn = filter && sheet.filter?.columns.find(candidate => candidate.column === column);
      const showValidation = isActive && validation;
      const isSelected = selection && (merge
        ? selection.top <= merge.bottom && selection.bottom >= merge.top && selection.left <= merge.right && selection.right >= merge.left
        : containsPosition(selection, position));
      const labels = cellLabels(cell);
      const frozen = stickyCell(top, model.frozenColumns.get(column));
      return <td key={column} id={id + '-' + address} role="gridcell" aria-colindex={position.column} aria-selected={!!isSelected}
        data-row={position.row} data-column={position.column} data-cell={address} data-formula-cache={cell?.cache}
        data-excel-active={isActive || undefined} data-excel-frozen={frozen ? '' : undefined}
        data-excel-filter-header={filterColumn ? '' : undefined}
        data-excel-has-validation={showValidation ? '' : undefined}
        data-excel-cut={cut && containsPosition(cut, position) || undefined}
        data-formula-status={cell?.formulaStatus} data-formula-reason={cell?.formulaReason}
        data-edit-cell={sheet.editable && cell?.editable !== false ? cell?.raw?.type ?? cell?.editType ?? 'blank' : undefined}
        colSpan={merge?.columnSpan} rowSpan={merge?.rowSpan} title={labels.title}
        style={{ ...frozen, backgroundColor: conditional?.fill ?? style?.fill, color: conditional?.color ?? style?.color, fontWeight: style?.bold ? 700 : undefined,
          fontStyle: style?.italic ? 'italic' : undefined, textDecoration: style?.underline ? 'underline' : undefined, textAlign: style?.align ?? (cell?.numeric ? 'right' : undefined) }}>
        <div className={style?.wrap ? 'excel-preview-wrap' : undefined}>{labels.text}</div>
        {filterColumn && <button type="button" className="excel-grid-cell-action excel-grid-filter" aria-haspopup="dialog"
          aria-expanded={filter.expanded === column} aria-label={excelColumnName(column) + ' 列筛选'}
          title={filterColumn.selected == null ? '筛选 ' + excelColumnName(column) + ' 列' : excelColumnName(column) + ' 列已筛选'}
          data-excel-filter-active={filterColumn.selected != null || undefined} onClick={event => filter.run(column, event.currentTarget)}>▾</button>}
        {showValidation && <button type="button" className="excel-grid-cell-action excel-grid-validation" data-excel-validation
          aria-haspopup="dialog" aria-expanded={showValidation.expanded} aria-label={address + ' 下拉列表'} title="下拉列表（Alt+↓）"
          onClick={event => showValidation.run(event.currentTarget)}>▾</button>}
      </td>;
    })}
  </tr>;
}, (previous, next) => previous.id === next.id && previous.sheet === next.sheet && previous.model === next.model &&
  previous.filter === next.filter && previous.validation === next.validation &&
  previous.row === next.row && previous.headingSelected === next.headingSelected && previous.active?.row === next.active?.row && previous.active?.column === next.active?.column &&
  previous.selection?.left === next.selection?.left && previous.selection?.right === next.selection?.right &&
  previous.selection?.top === next.selection?.top && previous.selection?.bottom === next.selection?.bottom &&
  previous.cut?.left === next.cut?.left && previous.cut?.right === next.cut?.right &&
  previous.cut?.top === next.cut?.top && previous.cut?.bottom === next.cut?.bottom);

export type ExcelAxisGuide = { axis: ExcelAxis; mode: ExcelAxisMode; target: number; style: CSSProperties };

type ExcelGridProps = {
  axisSelection?: ExcelAxisBlock;
  axisGuide?: ExcelAxisGuide | null;
  quickSort?: { range: ExcelRange; label: string; column?: number; descending?: boolean; run: (column: number) => void };
  filter?: GridFilter;
  validation?: GridValidation;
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

export function ExcelDailyGrid({ sheet, model, selection, cut, active, id, root, events, children, axisSelection, axisGuide, quickSort, filter, validation }: ExcelGridProps) {
  const width = useMemo(() => ROW_HEADER + model.columns.reduce((total, column) => total + (sheet.widths[column] ?? 84), 0),
    [model, sheet.widths]);
  const axisSelected = (axis: ExcelAxis, index: number) => axisSelection?.axis === axis &&
    index >= axisSelection.start && index < axisSelection.start + axisSelection.count;
  return <div className="excel-preview-scroll excel-daily-grid" ref={root} {...events}>
    <table id={id} className="excel-preview-grid" role="grid" aria-label={sheet.name + ' 工作表'}
      aria-rowcount={model.rows.at(-1) ?? 0} aria-colcount={model.columns.at(-1) ?? 0} aria-multiselectable="true" style={{ width }}>
      <colgroup><col style={{ width: ROW_HEADER }}/>{model.columns.map(column =>
        <col key={column} style={{ width: sheet.widths[column] ?? 84 }}/>)}</colgroup>
      <thead><tr role="row"><th className="excel-preview-corner" aria-label="行列标题"/>{model.columns.map(column =>
        <th key={column} scope="col" role="columnheader" data-excel-axis="column" data-excel-index={column}
          data-excel-axis-selected={axisSelected('column', column) || undefined}
          title="双击自动列宽，拖动移动，Alt+拖动交换" style={model.frozenColumns.has(column)
            ? { left: model.frozenColumns.get(column), zIndex: 6 } : undefined}>
          {excelColumnName(column)}
          {quickSort && column >= quickSort.range.left && column <= quickSort.range.right &&
            <button type="button" className="excel-header-sort"
              data-sort-range={quickSort.label}
              title={'按 ' + excelColumnName(column) + ' 列排序 ' + quickSort.label + '，保留首行标题'}
              aria-label={'按 ' + excelColumnName(column) + ' 列' + (quickSort.column === column && !quickSort.descending ? '降序' : '升序') + '排序选区'}
              onClick={() => quickSort.run(column)}>{quickSort.column === column ? quickSort.descending ? '↓' : '↑' : '⇅'}</button>}
        </th>)}</tr></thead>
      <tbody>{model.rows.map(row => <ExcelGridRow key={row} id={id} row={row} model={model} sheet={sheet} headingSelected={axisSelected('row', row)}
        filter={filter?.row === row ? filter : undefined} validation={row === (gridMerge(model, active)?.displayed.row ?? active.row) ? validation : undefined}
        selection={row >= selection.top && row <= selection.bottom ? selection : undefined}
        cut={cut && row >= cut.top && row <= cut.bottom ? cut : undefined}
        active={row === (gridMerge(model, active)?.displayed.row ?? active.row) ? active : undefined}/>)}</tbody>
    </table>
    {axisGuide && <div className="excel-axis-guide" data-axis={axisGuide.axis} data-mode={axisGuide.mode}
      data-target={axisGuide.target} aria-hidden="true" style={axisGuide.style}/>}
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
export function gridAxisDrop(viewport: HTMLDivElement, axis: ExcelAxis, mode: ExcelAxisMode, count: number,
  clientX: number, clientY: number): ExcelAxisGuide | null {
  const frame = viewport.getBoundingClientRect();
  if (clientX < frame.left || clientX >= frame.right || clientY < frame.top || clientY >= frame.bottom) return null;
  const row = axis === 'row';
  const coordinate = row ? clientY : clientX;
  const low = (rect: DOMRect) => row ? rect.top : rect.left;
  const high = (rect: DOMRect) => row ? rect.bottom : rect.right;
  const headers = [...viewport.querySelectorAll<HTMLElement>('th[data-excel-axis=' + axis + ']')].map(element => ({
    index: Number(element.dataset.excelIndex), rect: element.getBoundingClientRect(), element,
  }));
  if (!headers.length) return null;
  const hits = viewport.ownerDocument.elementsFromPoint(clientX, clientY);
  const directHeader = hits.find(element => element.matches('th[data-excel-axis=' + axis + ']'));
  const header = headers.find(item => item.element === directHeader) ??
    headers.find(item => coordinate >= low(item.rect) && coordinate < high(item.rect));
  const last = headers.at(-1)!;
  const first = headers[0];
  const nearest = header ?? (coordinate < low(first.rect) ? first : last);
  const after = mode === 'move' && coordinate >= (low(nearest.rect) + high(nearest.rect)) / 2;
  if (mode === 'swap' && !header) return null;
  const target = nearest.index + Number(after);
  const edge = (after ? high(nearest.rect) : low(nearest.rect)) - low(frame);
  const spanEnd = mode === 'swap' ? headers.filter(item => item.index >= target && item.index < target + count).at(-1) : null;
  const extent = spanEnd ? Math.max(3, high(spanEnd.rect) - low(nearest.rect)) : 3;
  const style = row ? { left: viewport.scrollLeft, top: viewport.scrollTop + edge, width: viewport.clientWidth, height: extent }
    : { top: viewport.scrollTop, left: viewport.scrollLeft + edge, height: viewport.clientHeight, width: extent };
  return { axis, mode, target, style };
}
