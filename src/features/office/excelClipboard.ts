import { excelAddress, type ExcelPosition } from './excelSelection';
import type { ExcelChange, ExcelDailyCell, ExcelScalar } from './excelDailyTypes';

const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
export const MAX_EXCEL_ACTION_CELLS = 5000;
const MAX_CLIPBOARD_CHARACTERS = 1_000_000;
const MAX_EXCEL_ROW = 1_048_576;
const MAX_EXCEL_COLUMN = 16_384;

export function excelScalar(input: string): ExcelScalar {
  if (input.startsWith("'")) return { type: 'text', value: input.slice(1) };
  if (!input) return { type: 'blank', value: '' };
  if (input.startsWith('=') && input.length > 1) return { type: 'formula', value: input.slice(1) };
  const normalized = input.trim();
  if (NUMBER.test(normalized) && Number.isFinite(Number(normalized))) return { type: 'number', value: normalized };
  if (/^(?:TRUE|FALSE)$/i.test(normalized)) return { type: 'boolean', value: normalized.toUpperCase() };
  return { type: 'text', value: input };
}

function textInputValue(value: string): string {
  const parsed = excelScalar(value);
  return parsed.type === 'text' && parsed.value === value ? value : "'" + value;
}

export function excelCellInput(cell: ExcelDailyCell | undefined): string {
  if (!cell) return '';
  if (cell.formula !== undefined && cell.formula !== null) return cell.formula ? '=' + cell.formula : '';
  const raw = cell.raw?.value ?? cell.editValue;
  const type = cell.raw?.type ?? cell.editType;
  if (type === 'text') return textInputValue(raw ?? cell.text);
  if (raw !== undefined && raw !== null) return raw;
  if (!cell.text) return '';
  if (type === 'boolean') return cell.text.toUpperCase();
  return textInputValue(cell.text);
}

export function encodeExcelTsv(rows: readonly (readonly string[])[]): string {
  return rows.map(row => row.map(value => /["\r\n\t]/.test(value)
    ? '"' + value.replaceAll('"', '""') + '"' : value).join('\t')).join('\r\n');
}

export function decodeExcelTsv(text: string): string[][] {
  if (text.length > MAX_CLIPBOARD_CHARACTERS) throw new Error('剪贴板内容超出单次粘贴上限。');
  const rows: string[][] = [];
  let row: string[] = [];
  let offset = 0;
  let count = 0;
  while (true) {
    let field = '';
    if (text[offset] === '"') {
      offset++;
      let closed = false;
      while (offset < text.length) {
        const start = offset;
        const quote = text.indexOf('"', start);
        if (quote < 0) break;
        field += text.slice(start, quote);
        offset = quote + 1;
        if (text[offset] !== '"') {
          closed = true;
          break;
        }
        field += '"';
        offset++;
      }
      if (!closed || offset < text.length && !/^[\t\r\n]$/.test(text[offset]))
        throw new Error('剪贴板中的引号格式无效。');
    } else {
      const start = offset;
      while (offset < text.length && !/^[\t\r\n]$/.test(text[offset])) offset++;
      field = text.slice(start, offset);
    }
    row.push(field);
    if (++count > MAX_EXCEL_ACTION_CELLS) throw new Error('剪贴板单元格数量超出单次粘贴上限。');
    if (offset >= text.length) {
      rows.push(row);
      return rows;
    }
    if (text[offset++] === '\t') continue;
    if (text[offset - 1] === '\r' && text[offset] === '\n') offset++;
    rows.push(row);
    if (offset >= text.length) return rows;
    row = [];
  }
}

export function excelPasteChanges(text: string, target: ExcelPosition): ExcelChange[] {
  const rows = decodeExcelTsv(text);
  const width = Math.max(...rows.map(row => row.length));
  if (rows.length * width > MAX_EXCEL_ACTION_CELLS || target.row + rows.length - 1 > MAX_EXCEL_ROW ||
    target.column + width - 1 > MAX_EXCEL_COLUMN) throw new Error('粘贴区域超出单次粘贴上限或工作表边界。');
  return rows.flatMap((row, i) => Array.from({ length: width }, (_, j) => ({
    address: excelAddress({ row: target.row + i, column: target.column + j }),
    ...excelScalar(row[j] ?? ''),
  })));
}
