export const DEFAULT_EXCEL_FONT_FAMILY = '"Microsoft YaHei", sans-serif';
export const DEFAULT_EXCEL_FONT_SIZE = 13;
export const EXCEL_CELL_LINE_HEIGHT = 1.35;

export function excelFontFamily(family?: string) {
  return family ? `${JSON.stringify(family)}, ${DEFAULT_EXCEL_FONT_FAMILY}` : undefined;
}
