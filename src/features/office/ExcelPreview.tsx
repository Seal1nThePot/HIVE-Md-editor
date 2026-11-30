import { useMemo, useState } from 'react';
import type { ExcelCell, ExcelDocument, ExcelSheet } from './previewTypes';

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

function ExcelGrid({ sheet }: { sheet: ExcelSheet }) {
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
          return <td key={column} data-cell={columnName(column) + row} data-formula-cache={cell?.cache}
            colSpan={span?.columns} rowSpan={span?.rows} title={formula ? formula + ' · ' + (missing ? '文件未保存计算结果' : '文件已保存的计算结果') : text}
            style={{ backgroundColor: style?.fill, color: style?.color, fontWeight: style?.bold ? 700 : undefined,
              fontStyle: style?.italic ? 'italic' : undefined, textAlign: style?.align ?? (cell?.numeric ? 'right' : undefined) }}>
            <div className={style?.wrap ? 'excel-preview-wrap' : undefined}>{text}</div>
          </td>;
        })}
      </tr>)}</tbody>
    </table>
  </div>;
}

export function ExcelPreview({ document }: { document: ExcelDocument }) {
  const [selected, setSelected] = useState(document.active);
  return <>
    <ExcelGrid key={selected} sheet={document.sheets[selected]}/>
    <div className="excel-preview-tabs" role="group" aria-label="切换工作表">
      {document.sheets.map((sheet, index) => <button type="button" key={index} aria-pressed={index === selected}
        onClick={() => setSelected(index)}>{sheet.name}</button>)}
    </div>
  </>;
}
