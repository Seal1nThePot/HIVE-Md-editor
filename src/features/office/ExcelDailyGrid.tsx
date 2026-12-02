import { memo, type CSSProperties, type HTMLAttributes, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { formulaTooltip } from './ExcelPreview';
import { excelCellBorderStyle } from './excelCellBorders';
import { renderExcelRichText } from './excelRichText';
import type { ExcelAxis, ExcelAxisBlock, ExcelAxisMode, ExcelDailyCell, ExcelDailySheet } from './excelDailyTypes';
import { containsPosition, excelAddress, excelColumnName, sameExcelPosition, type ExcelPosition, type ExcelRange } from './excelSelection';
import { DEFAULT_EXCEL_FONT_SIZE, excelFontFamily, excelTextDecoration } from './excelTypography';
import { EXCEL_COLUMNS, EXCEL_ROWS, type ExcelTrack, type excelAxisView } from './excelVirtualGeometry';
import { useExcelTrackSizing, type ExcelTrackSizing } from './useExcelTrackSizing';
import { ExcelChartsheet, ExcelWorksheetCharts } from './charts/ExcelWorksheetCharts';
import './excel-sizing.css';

type AxisView = ReturnType<typeof excelAxisView>;

type Merge = ExcelRange & { rowSpan: number; columnSpan: number; original: ExcelPosition; displayed: ExcelPosition;
  rowPaneStart?: number; columnPaneStart?: number };
const key = (row: number, column: number) => row + ':' + column;

function logicalMerge(merge: ExcelDailySheet['merges'][number], displayed = { row: merge.row, column: merge.column }): Merge {
  return { rowSpan: merge.lastRow - merge.row + 1, columnSpan: merge.lastColumn - merge.column + 1, top: merge.row, left: merge.column,
    bottom: merge.lastRow, right: merge.lastColumn, original: { row: merge.row, column: merge.column }, displayed };
}

export function makeExcelGrid(sheet: ExcelDailySheet, vertical: AxisView, horizontal: AxisView, cells: ReadonlyMap<string, ExcelDailyCell>) {
  const rows = vertical.tracks.map(track => track.index);
  const columns = horizontal.tracks.map(track => track.index);
  const merged = new Map<string, Merge>();
  for (const merge of sheet.merges) {
    const spanRows = rows.filter(row => row >= merge.row && row <= merge.lastRow);
    const spanColumns = columns.filter(column => column >= merge.column && column <= merge.lastColumn);
    if (spanRows.length === 0 || spanColumns.length === 0) continue;
    const model = logicalMerge(merge, { row: spanRows[0], column: spanColumns[0] });
    model.rowPaneStart = spanRows.find(row => row > vertical.frozenIndex);
    model.columnPaneStart = spanColumns.find(column => column > horizontal.frozenIndex);
    for (const row of spanRows) for (const column of spanColumns) merged.set(key(row, column), model);
    merged.set(key(merge.row, merge.column), model);
  }
  return { rows, columns, cells, merged, merges: sheet.merges };
}

export type ExcelGridModel = ReturnType<typeof makeExcelGrid>;
export function gridMerge(model: ExcelGridModel, position: ExcelPosition) {
  const mounted = model.merged.get(key(position.row, position.column));
  if (mounted) return mounted;
  const saved = model.merges.find(merge => position.row >= merge.row && position.row <= merge.lastRow &&
    position.column >= merge.column && position.column <= merge.lastColumn);
  return saved ? logicalMerge(saved) : undefined;
}

export function gridCell(model: ExcelGridModel, position: ExcelPosition) {
  return model.cells.get(key(position.row, position.column));
}

export function cellLabels(cell: ExcelDailyCell | undefined) {
  if (!cell?.cache) return { text: cell?.text, title: cell?.text };
  const text = cell.formulaStatus === 'skipped' ? '未重算' : cell.formulaStatus === 'unverified' ? '未核验' :
    cell.cache === 'missing' ? '无缓存' : cell.text;
  return { text, title: formulaTooltip(cell, false) };
}

export function excelCellClip(top: number, left: number) {
  return top || left ? `inset(${top}px 0 0 ${left}px)` : undefined;
}

export type ExcelPaintFormat = { range: ExcelRange; apply: (style: ExcelDailyCell['style']) => ExcelDailyCell['style'] };

type GridRow = {
  headingSelected: boolean;
  sizingEnabled: boolean;
  paintFormat?: ExcelPaintFormat;
  model: ExcelGridModel; sheet: ExcelDailySheet; row: number; selection?: ExcelRange; cut?: ExcelRange; active?: ExcelPosition; id: string;
  filter?: GridFilter;
  validation?: GridValidation;
  rowTrack: ExcelTrack;
  vertical: AxisView;
  horizontal: AxisView;
  ready: (position: ExcelPosition) => boolean;
};
type GridFilter = { row: number; first: number; last: number; expanded?: number; run: (column: number, anchor: HTMLButtonElement) => void };
type GridValidation = { expanded: boolean; run: (anchor: HTMLButtonElement) => void };
function TrackDivider({ axis, index }: { axis: ExcelAxis; index: number }) {
  return <span className="excel-track-divider" data-excel-resize-axis={axis} data-excel-resize-index={index}
    aria-hidden="true" title={axis === 'row' ? '拖动调整行高，双击自动适应' : '拖动调整列宽，双击自动适应'}/>;
}
const ExcelGridRow = memo(function ExcelGridRow({ model, sheet, row, selection, cut, active, id, headingSelected, filter, validation,
  sizingEnabled, paintFormat, rowTrack, vertical, horizontal, ready }: GridRow) {
  return <tr role="row" aria-rowindex={row} style={{ height: rowTrack.size }}>
    <th scope="row" role="rowheader" data-excel-axis="row" data-excel-index={row}
      data-excel-axis-selected={headingSelected || undefined}
      title="双击自动行高，拖动移动，Alt+拖动交换" style={{ left: 0, top: rowTrack.start, width: horizontal.header,
        height: rowTrack.size, zIndex: rowTrack.frozen ? 6 : 5, clipPath: excelCellClip(rowTrack.cut, 0) }}>{row}
      {sizingEnabled && <TrackDivider axis="row" index={row}/>}
    </th>
    {horizontal.tracks.map(columnTrack => {
      const column = columnTrack.index;
      const cellKey = key(row, column);
      const merge = model.merged.get(cellKey);
      const displayed = { row, column };
      if (merge && (row !== (rowTrack.frozen ? merge.displayed.row : merge.rowPaneStart) ||
        column !== (columnTrack.frozen ? merge.displayed.column : merge.columnPaneStart))) return null;
      const fragment = !!merge && !sameExcelPosition(merge.displayed, displayed);
      const position = merge?.original ?? displayed;
      const address = excelAddress(position);
      const cell = gridCell(model, position);
      const style = paintFormat && containsPosition(paintFormat.range, position) ? paintFormat.apply(cell?.style) : cell?.style;
      const conditional = cell?.conditionalStyle;
      const isActive = active && sameExcelPosition(active, position);
      const canFilter = filter && column >= filter.first && column <= filter.last;
      const filterColumn = canFilter ? sheet.filter?.columns.find(candidate => candidate.column === column) : undefined;
      const showValidation = isActive && validation;
      const isSelected = selection && (merge
        ? selection.top <= merge.bottom && selection.bottom >= merge.top && selection.left <= merge.right && selection.right >= merge.left
        : containsPosition(selection, position));
      const labels = cellLabels(cell);
      const frozen = rowTrack.frozen || columnTrack.frozen;
      const known = ready(position) || !!cell;
      const width = merge ? (horizontal.axis.offset(merge.right + 1) - horizontal.axis.offset(column)) * horizontal.scale : columnTrack.size;
      const height = merge ? (vertical.axis.offset(merge.bottom + 1) - vertical.axis.offset(row)) * vertical.scale : rowTrack.size;
      return <td key={column} id={fragment ? undefined : id + '-' + address} role="gridcell" aria-hidden={fragment || undefined}
        aria-colindex={position.column} aria-selected={!!isSelected}
        data-row={position.row} data-column={position.column} data-cell={fragment ? undefined : address} data-formula-cache={cell?.cache}
        data-excel-active={isActive || undefined} data-excel-frozen={frozen ? '' : undefined}
        data-excel-loading={!known || undefined} data-excel-vertical={style?.verticalAlign ?? 'top'}
        data-excel-filter-header={canFilter ? '' : undefined}
        data-excel-has-validation={showValidation && !fragment ? '' : undefined}
        data-excel-cut={cut && containsPosition(cut, position) || undefined}
        data-formula-status={cell?.formulaStatus} data-formula-reason={cell?.formulaReason}
        data-edit-cell={known && sheet.editable && (cell?.editable !== false || cell.richTextEditable) ? cell?.raw?.type ?? cell?.editType ?? 'blank' : undefined}
        colSpan={merge?.columnSpan} rowSpan={merge?.rowSpan} title={labels.title}
        style={{ left: columnTrack.start, top: rowTrack.start,
          width: columnTrack.frozen ? Math.min(width, horizontal.bodyOrigin - columnTrack.start) : width,
          height: rowTrack.frozen ? Math.min(height, vertical.bodyOrigin - rowTrack.start) : height,
          zIndex: frozen ? (rowTrack.frozen && columnTrack.frozen ? 4 : 3) : 1,
          ...excelCellBorderStyle(style?.borders, horizontal.scale),
          clipPath: excelCellClip(rowTrack.cut, columnTrack.cut), backgroundColor: conditional?.fill ?? style?.fill, color: conditional?.color ?? style?.color, fontWeight: style?.bold ? 700 : undefined,
          fontFamily: excelFontFamily(style?.fontFamily), fontSize: style?.fontSize === undefined ? undefined : style.fontSize * horizontal.scale,
          '--excel-cell-font-size': style?.fontSize === undefined ? undefined : style.fontSize + 'px',
          fontStyle: style?.italic ? 'italic' : undefined, textDecoration: cell?.richText ? undefined : excelTextDecoration(style),
          textAlign: style?.align ?? (cell?.numeric ? 'right' : undefined) } as CSSProperties}>
        <div className={style?.wrap ? 'excel-preview-wrap' : undefined}>{fragment ? undefined : cell?.richText ?
          renderExcelRichText(cell.richText, horizontal.scale, style) : labels.text}</div>
        {canFilter && !fragment && <button type="button" className="excel-grid-cell-action excel-grid-filter" aria-haspopup="dialog"
          aria-expanded={filter.expanded === column} aria-label={excelColumnName(column) + ' 列筛选'}
          title={filterColumn?.selected == null ? '筛选 ' + excelColumnName(column) + ' 列' : excelColumnName(column) + ' 列已筛选'}
          data-excel-filter-active={filterColumn?.selected != null || undefined} onClick={event => filter.run(column, event.currentTarget)}>▾</button>}
        {showValidation && !fragment && <button type="button" className="excel-grid-cell-action excel-grid-validation" data-excel-validation
          aria-haspopup="dialog" aria-expanded={showValidation.expanded} aria-label={address + ' 下拉列表'} title="下拉列表（Alt+↓）"
          onClick={event => showValidation.run(event.currentTarget)}>▾</button>}
      </td>;
    })}
  </tr>;
}, (previous, next) => previous.id === next.id && previous.sheet === next.sheet && previous.model === next.model &&
  previous.horizontal === next.horizontal && previous.vertical === next.vertical && previous.ready === next.ready &&
  previous.filter === next.filter && previous.validation === next.validation && previous.paintFormat === next.paintFormat &&
  previous.row === next.row && previous.headingSelected === next.headingSelected && previous.sizingEnabled === next.sizingEnabled &&
  previous.active?.row === next.active?.row && previous.active?.column === next.active?.column &&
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
  vertical: AxisView;
  horizontal: AxisView;
  bounds: { width: number; height: number };
  ready: (position: ExcelPosition) => boolean;
  id: string;
  root: RefObject<HTMLDivElement | null>;
  panning: boolean;
  sizing?: ExcelTrackSizing;
  paintFormat?: ExcelPaintFormat;
  defaultFontFamily?: string;
  defaultFontSize?: number;
  events: Pick<HTMLAttributes<HTMLDivElement>, 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' |
    'onPointerLeave' | 'onLostPointerCapture' | 'onDoubleClick' | 'onContextMenu' | 'onScroll'>;
  children: ReactNode;
};

export function ExcelDailyGrid({ sheet, model, selection, cut, active, id, root, events, children, axisSelection, axisGuide, quickSort, filter, validation,
  vertical, horizontal, bounds, ready, panning, sizing, paintFormat, defaultFontFamily, defaultFontSize }: ExcelGridProps) {
  const resize = useExcelTrackSizing(sheet.id, vertical, horizontal, bounds, axisSelection, sizing);
  if (sheet.chartSheet) return <div className="excel-preview-scroll excel-daily-grid" ref={root} id={id}
    role="region" aria-label={sheet.name + ' 图表工作表'}>
    <ExcelChartsheet charts={sheet.charts ?? []} width={bounds.width} height={bounds.height}/>
  </div>;
  const axisSelected = (axis: ExcelAxis, index: number) => axisSelection?.axis === axis &&
    index >= axisSelection.start && index < axisSelection.start + axisSelection.count;
  return <div className="excel-preview-scroll excel-daily-grid" data-panning={panning || undefined}
    ref={root} {...events} onPointerDown={event => { if (!resize.start(event)) events.onPointerDown?.(event); }}
    onPointerMove={event => { if (!resize.move(event)) events.onPointerMove?.(event); }}
    onPointerUp={event => { if (!resize.end(event)) events.onPointerUp?.(event); }}
    onPointerCancel={event => { if (!resize.end(event)) events.onPointerCancel?.(event); }}
    onPointerLeave={event => { if (!resize.leave(event)) events.onPointerLeave?.(event); }}
    onLostPointerCapture={event => { if (!resize.end(event)) events.onLostPointerCapture?.(event); }}
    onDoubleClick={event => { if (!resize.fit(event)) events.onDoubleClick?.(event); }}>
    <div className="excel-virtual-spacer" style={{ width: horizontal.extent, height: vertical.extent }}>
    <div className="excel-virtual-stage" style={{ width: bounds.width, height: bounds.height,
      '--excel-grid-scale': horizontal.scale, '--excel-grid-font-logical': (defaultFontSize ?? DEFAULT_EXCEL_FONT_SIZE) + 'px',
      '--excel-grid-font': (defaultFontSize ?? DEFAULT_EXCEL_FONT_SIZE) * horizontal.scale + 'px',
      '--excel-grid-font-family': excelFontFamily(defaultFontFamily) } as CSSProperties}>
    <table id={id} className="excel-preview-grid" role="grid" aria-label={sheet.name + ' 工作表'}
      aria-rowcount={EXCEL_ROWS} aria-colcount={EXCEL_COLUMNS} aria-multiselectable="true">
      <thead><tr role="row"><th className="excel-preview-corner" aria-label="行列标题"
        style={{ left: 0, top: 0, width: horizontal.header, height: vertical.header, zIndex: 7 }}/>{horizontal.tracks.map(track => {
        const column = track.index;
        return <th key={column} scope="col" role="columnheader" data-excel-axis="column" data-excel-index={column}
          data-excel-axis-selected={axisSelected('column', column) || undefined}
          title="双击自动列宽，拖动移动，Alt+拖动交换" style={{ left: track.start, top: 0, width: track.size, height: vertical.header,
            zIndex: track.frozen ? 6 : 5, clipPath: excelCellClip(0, track.cut) }}>
          {excelColumnName(column)}
          {quickSort && column >= quickSort.range.left && column <= quickSort.range.right &&
            <button type="button" className="excel-header-sort"
              data-sort-range={quickSort.label}
              title={'按 ' + excelColumnName(column) + ' 列排序 ' + quickSort.label + '，保留首行标题'}
              aria-label={'按 ' + excelColumnName(column) + ' 列' + (quickSort.column === column && !quickSort.descending ? '降序' : '升序') + '排序选区'}
              onClick={() => quickSort.run(column)}>{quickSort.column === column ? quickSort.descending ? '↓' : '↑' : '⇅'}</button>}
          {resize.enabled && <TrackDivider axis="column" index={column}/>}
        </th>;
      })}</tr></thead>
      <tbody>{vertical.tracks.map(track => {
        const row = track.index;
        return <ExcelGridRow key={row} id={id} row={row} rowTrack={track} vertical={vertical} horizontal={horizontal}
          ready={ready} model={model} sheet={sheet} headingSelected={axisSelected('row', row)}
          sizingEnabled={resize.enabled} paintFormat={paintFormat && row >= paintFormat.range.top && row <= paintFormat.range.bottom ? paintFormat : undefined}
          filter={filter?.row === row ? filter : undefined} validation={row === (gridMerge(model, active)?.displayed.row ?? active.row) ? validation : undefined}
          selection={row >= selection.top && row <= selection.bottom ? selection : undefined}
          cut={cut && row >= cut.top && row <= cut.bottom ? cut : undefined}
          active={row === (gridMerge(model, active)?.displayed.row ?? active.row) ? active : undefined}/>;
      })}</tbody>
    </table>
    {sheet.charts?.length ? <ExcelWorksheetCharts charts={sheet.charts} horizontal={horizontal} vertical={vertical} bounds={bounds}/> : null}
    {axisGuide && <div className="excel-axis-guide" data-axis={axisGuide.axis} data-mode={axisGuide.mode}
      data-target={axisGuide.target} aria-hidden="true" style={axisGuide.style}/>}
    <div ref={resize.line} className="excel-track-resize-guide" aria-hidden="true" hidden/>
    <div ref={resize.measure} className="excel-track-resize-measure" aria-hidden="true" hidden/>
    {children}
    </div>
    </div>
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
  const style = row ? { left: 0, top: edge, width: viewport.clientWidth, height: extent }
    : { top: 0, left: edge, height: viewport.clientHeight, width: extent };
  return { axis, mode, target, style };
}
