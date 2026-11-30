import { memo, useMemo, useState } from 'react';
import type { BeginOfficeEdit, ExcelCell, ExcelDocument, ExcelSheet } from './previewTypes';

function columnName(index: number) {
  let label = '';
  for (let column = index; column > 0; column = Math.floor((column - 1) / 26)) {
    label = String.fromCharCode(65 + (column - 1) % 26) + label;
  }
  return label;
}

function shownTracks(count: number, hidden: number[]) {
  const suppressed = new Set(hidden);
  return Array.from({ length: count }, (_, index) => index + 1).filter(index => !suppressed.has(index));
}

function ExcelGrid({ sheet, onEdit, editing }: { sheet: ExcelSheet; onEdit?: BeginOfficeEdit; editing?: string }) {
  const { rows, columns, cells, anchors, covered } = useMemo(() => {
    const rows = shownTracks(sheet.rowCount, sheet.hiddenRows);
    const columns = shownTracks(sheet.columnCount, sheet.hiddenColumns);
    const cells = new Map(sheet.cells.map(cell => [cell.row + ':' + cell.column, cell]));
    const anchors = new Map<string, { rows: number; columns: number; cell?: ExcelCell }>();
    const covered = new Set<string>();
    for (const merge of sheet.merges) {
      const rowSpan = rows.filter(row => row >= merge.row && row <= merge.lastRow);
      const colSpan = columns.filter(column => column >= merge.column && column <= merge.lastColumn);
      if (!rowSpan.length || !colSpan.length) continue;
      const anchor = rowSpan[0] + ':' + colSpan[0];
      anchors.set(anchor, { rows: rowSpan.length, columns: colSpan.length, cell: cells.get(merge.row + ':' + merge.column) });
      for (const row of rowSpan) for (const column of colSpan) {
        const key = row + ':' + column;
        if (key !== anchor) covered.add(key);
      }
    }
    return { rows, columns, cells, anchors, covered };
  }, [sheet]);
  const width = 48 + columns.reduce((total, column) => total + (sheet.widths[column] ?? 84), 0);

  return <div className="excel-preview-scroll" tabIndex={0} aria-label={sheet.name + ' 工作表'}>
    <table className="excel-preview-grid" aria-label={sheet.name} style={{ width }}>
      <colgroup><col style={{ width: 48 }}/>{columns.map(column =>
        <col key={column} style={{ width: sheet.widths[column] ?? 84 }}/>)}</colgroup>
      <thead><tr><th className="excel-preview-corner" aria-label="行列标题"/>{columns.map(column =>
        <th key={column} scope="col">{columnName(column)}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row} style={{ height: sheet.heights[row] ?? 23 }}>
        <th scope="row">{row}</th>
        {columns.map(column => {
          const key = row + ':' + column;
          if (covered.has(key)) return null;
          const span = anchors.get(key);
          const cell = span ? span.cell : cells.get(key);
          const style = cell?.style;
          const missing = cell?.cache === 'missing';
          const text = missing ? '无缓存' : cell?.text;
          const formula = cell?.cache && (cell.formula ? '=' + cell.formula : '公式');
          const address = columnName(column) + row;
          const type = cell?.editType;
          const value = cell?.editValue;
          const begin = onEdit && type && value !== undefined ? (element: HTMLElement) =>
            onEdit({ sheet: sheet.name, address, type }, value, element) : undefined;
          const tooltip = formula ? formula + ' · ' + (missing ? '文件未保存计算结果' : '文件已保存的计算结果，修改后可能过时') : text;
          return <td key={column} data-cell={address} data-formula-cache={cell?.cache} data-edit-cell={begin ? type : undefined}
            data-office-editing={begin && editing === address || undefined} tabIndex={begin ? 0 : undefined}
            aria-keyshortcuts={begin ? 'Enter' : undefined} colSpan={span?.columns} rowSpan={span?.rows}
            title={begin ? (tooltip ? tooltip + ' · ' : '') + '双击或按 Enter 编辑单元格' : tooltip}
            onDoubleClick={begin ? event => begin(event.currentTarget) : undefined}
            onKeyDown={begin ? event => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              begin(event.currentTarget);
            } : undefined}
            style={{ backgroundColor: style?.fill, color: style?.color, fontWeight: style?.bold ? 700 : undefined,
              fontStyle: style?.italic ? 'italic' : undefined, textAlign: style?.align ?? (cell?.numeric ? 'right' : undefined) }}>
            <div className={style?.wrap ? 'excel-preview-wrap' : undefined}>{text}</div>
          </td>;
        })}
      </tr>)}</tbody>
    </table>
  </div>;
}

export const ExcelPreview = memo(function ExcelPreview({ document, onEdit, editing }: {
  document: ExcelDocument; onEdit?: BeginOfficeEdit; editing?: string;
}) {
  const [selected, setSelected] = useState(document.active);
  return <>
    <ExcelGrid key={selected} sheet={document.sheets[selected]} onEdit={onEdit} editing={editing}/>
    <div className="excel-preview-tabs" role="group" aria-label="切换工作表">
      {document.sheets.map((sheet, index) => <button type="button" key={index} aria-pressed={index === selected}
        disabled={editing !== undefined && index !== selected} onClick={() => setSelected(index)}>{sheet.name}</button>)}
    </div>
  </>;
});
