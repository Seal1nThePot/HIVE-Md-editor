import type { ExcelDailyCell, ExcelFormatPatch } from './excelDailyTypes';
import { recolorExcelBorders } from './excelCellBorders';

export const DEFAULT_EXCEL_FONT_FAMILY = '"Microsoft YaHei", sans-serif';
export const DEFAULT_EXCEL_FONT_SIZE = 13;
export const EXCEL_CELL_LINE_HEIGHT = 1.35;

export function excelFontFamily(family?: string) {
  return family ? JSON.stringify(family) + ', ' + DEFAULT_EXCEL_FONT_FAMILY : undefined;
}

export function excelFormatStyle(style: ExcelDailyCell['style'], patch: ExcelFormatPatch): ExcelDailyCell['style'] {
  return {
    ...style,
    bold: patch.bold ?? style?.bold ?? false,
    italic: patch.italic ?? style?.italic ?? false,
    underline: patch.underline ?? style?.underline,
    strike: patch.strike ?? style?.strike,
    wrap: patch.wrapText ?? style?.wrap ?? false,
    align: patch.horizontalAlignment ?? style?.align,
    verticalAlign: patch.verticalAlignment ?? style?.verticalAlign,
    fontFamily: patch.fontFamily ?? style?.fontFamily,
    fontSize: patch.fontSize === undefined ? style?.fontSize : patch.fontSize * 4 / 3,
    color: patch.textColor ?? style?.color,
    fill: patch.fillColor === 'none' ? undefined : patch.fillColor ?? style?.fill,
    borders: patch.borderColor ? recolorExcelBorders(style?.borders, patch.borderColor) : style?.borders,
  };
}

export function excelTextDecoration(style?: ExcelDailyCell['style']) {
  if (style?.strike && style.underline) return 'underline line-through';
  if (style?.strike) return 'line-through';
  return style?.underline ? 'underline' : undefined;
}
