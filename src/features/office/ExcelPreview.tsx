import { memo, useMemo, useState } from 'react';
import { excelFontFamily } from './excelTypography';
import { excelCellBorderStyle } from './excelCellBorders';
import { renderExcelRichText } from './excelRichText';
import type { BeginOfficeEdit, ExcelCell, ExcelDocument, ExcelFormulaReason, ExcelSheet } from './previewTypes';

const formulaReasons: Record<ExcelFormulaReason, string> = {
  unsupportedSyntax: '公式语法或函数暂未支持',
  unsupportedFormulaKind: '此类公式暂未支持',
  externalReference: '包含外部工作簿引用',
  unsupportedDependency: '依赖的单元格或计算结果无法核验',
  cycle: '存在循环引用',
  resourceLimit: '超过当前重算容量',
  manualCalculation: '工作簿设为手动计算',
  unsupportedInput: '输入或计算设置暂未支持',
};

export function formulaTooltip(cell: ExcelCell, saved = true) {
  const formula = cell.formula ? '=' + cell.formula : '公式';
  const status = cell.formulaStatus;
  const reason = cell.formulaReason && formulaReasons[cell.formulaReason];
  const value = cell.cache === 'missing' ? '文件没有保存计算结果' : '文件缓存 ' + cell.text;
  if (status === 'recalculated') return `${formula} · 已重算${saved ? '并保存' : ''} ${cell.text}`;
  if (status === 'skipped') return [formula, '本次未重算', reason, value].filter(Boolean).join(' · ');
  if (status === 'unverified') return [formula, '计算结果未核验', reason, value].filter(Boolean).join(' · ');
  return `${formula} · ${value}`;
}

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
          const unchecked = cell?.formulaStatus === 'skipped' || cell?.formulaStatus === 'unverified';
          const text = unchecked ? (cell.formulaStatus === 'skipped' ? '未重算' : '未核验') : missing ? '无缓存' : cell?.text;
          const address = columnName(column) + row;
          const type = cell?.editType;
          const value = cell?.editValue;
          const begin = onEdit && type && value !== undefined ? (element: HTMLElement) =>
            onEdit({ sheet: sheet.name, address, type }, value, element) : undefined;
          const tooltip = cell?.cache ? formulaTooltip(cell) : text;
          return <td key={column} data-cell={address} data-formula-cache={cell?.cache} data-edit-cell={begin ? type : undefined}
            data-formula-status={cell?.formulaStatus} data-formula-reason={cell?.formulaReason}
            data-office-editing={begin && editing === address || undefined} tabIndex={begin ? 0 : undefined}
            aria-keyshortcuts={begin ? 'Enter' : undefined} colSpan={span?.columns} rowSpan={span?.rows}
            title={begin ? (tooltip ? tooltip + ' · ' : '') + '双击或按 Enter 编辑单元格' : tooltip}
            onDoubleClick={begin ? event => begin(event.currentTarget) : undefined}
            onKeyDown={begin ? event => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              begin(event.currentTarget);
            } : undefined}
            style={{ ...excelCellBorderStyle(style?.borders), backgroundColor: style?.fill, color: style?.color, fontWeight: style?.bold ? 700 : undefined,
              fontFamily: excelFontFamily(style?.fontFamily), fontSize: style?.fontSize,
              fontStyle: style?.italic ? 'italic' : undefined, textAlign: style?.align ?? (cell?.numeric ? 'right' : undefined) }}>
            <div className={style?.wrap ? 'excel-preview-wrap' : undefined}>{cell?.richText ? renderExcelRichText(cell.richText, 1) : text}</div>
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
