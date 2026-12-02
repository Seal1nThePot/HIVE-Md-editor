import type { CSSProperties } from 'react';

type ExcelBorderEdge = { style: string; color?: string };
export type ExcelCellBorders = Partial<Record<'left' | 'right' | 'top' | 'bottom', ExcelBorderEdge>>;

export function recolorExcelBorders(borders: ExcelCellBorders | undefined, color: string): ExcelCellBorders {
  if (!borders || !Object.values(borders).some(Boolean)) return { bottom: { style: 'thin', color } };
  return {
    left: borders.left ? { ...borders.left, color } : undefined,
    right: borders.right ? { ...borders.right, color } : undefined,
    top: borders.top ? { ...borders.top, color } : undefined,
    bottom: borders.bottom ? { ...borders.bottom, color } : undefined,
  };
}

export function excelCellBorderStyle(borders?: ExcelCellBorders, scale?: number): CSSProperties | undefined {
  if (!borders) return;
  const { left, right, top, bottom } = borders;
  const border = (edge?: ExcelBorderEdge) => {
    if (!edge) return;
    const line = edge.style === 'dotted' || edge.style === 'hair' ? 'dotted' :
      edge.style === 'double' ? 'double' : /dash/i.test(edge.style) ? 'dashed' : 'solid';
    const width = line === 'double' || edge.style === 'thick' ? 3 : edge.style.startsWith('medium') ? 2 : 1;
    return Math.max(line === 'double' ? 3 : 1, Math.round(width * (scale ?? 1))) + 'px ' + line + ' ' +
      (edge.color ?? 'var(--office-preview-ink)');
  };
  const shadow = scale === undefined ? undefined : [
    right ? null : 'inset -1px 0 var(--office-preview-grid-line)',
    bottom ? null : 'inset 0 -1px var(--office-preview-grid-line)',
  ].filter(Boolean).join(', ') || 'none';
  return { borderLeft: border(left), borderRight: border(right), borderTop: border(top), borderBottom: border(bottom), boxShadow: shadow };
}
