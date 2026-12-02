import type { ExcelCell, ExcelDocument, ExcelSheet, PreviewContent } from './previewTypes';
import type { ExcelRange } from './excelSelection';

export type ExcelScalarType = 'number' | 'text' | 'boolean' | 'blank' | 'formula';
export type ExcelScalar = { type: ExcelScalarType; value: string };
export type ExcelChange = ExcelScalar & { address: string };
export type ExcelFilterColumn = { column: number; selected: string[] | null; options: { value: string; label: string }[]; complete?: boolean };
export type ExcelFilter = { range: string; editable: boolean; canClear?: boolean; columns: ExcelFilterColumn[] };
export type ExcelValidationOption = { type: 'text' | 'number' | 'boolean'; value: string };
export type ExcelValidation = {
  ranges: string[]; values?: string[]; sourceRange?: string; allowBlank: boolean; options: ExcelValidationOption[]; editable: boolean;
  showDropdown?: boolean;
};
export const excelConditionalOperators = {
  greaterThan: '大于', lessThan: '小于', numberEqual: '数值等于', textEqual: '文本等于', textContains: '文本包含',
};
export type ExcelConditionalRule = {
  priority: number; ranges: string[]; operator: keyof typeof excelConditionalOperators; value: string; fill?: string; color?: string;
};

export type ExcelDailyCell = ExcelCell & {
  readonly style?: ExcelCell['style'] & { underline?: boolean; strike?: boolean; verticalAlign?: 'top' | 'center' | 'bottom' };
  readonly editable?: boolean;
  readonly richTextEditable?: boolean;
  readonly raw?: { type: ExcelScalarType | 'error'; value: string };
  readonly conditionalStyle?: { fill?: string; color?: string };
};
export type ExcelFormatPatch = {
  range: string; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; wrapText?: boolean;
  fontFamily?: string; fontSize?: number; horizontalAlignment?: 'left' | 'center' | 'right';
  verticalAlignment?: 'top' | 'center' | 'bottom'; textColor?: string; fillColor?: string; borderColor?: string;
};

export type ExcelDailySheet = Omit<ExcelSheet, 'cells'> & {
  id: string;
  editable: boolean;
  cells: ExcelDailyCell[];
  freeze?: { rows: number; columns: number };
  defaultWidth?: number;
  defaultHeight?: number;
  manualRows?: number[];
  filter?: ExcelFilter;
  validations?: ExcelValidation[];
  conditionalFormats?: ExcelConditionalRule[];
};
export type ExcelDailyDocument = Omit<ExcelDocument, 'sheets'> & {
  sheets: ExcelDailySheet[]; editable?: boolean; structureEditable?: boolean; defaultFontFamily?: string; defaultFontSize?: number;
};

export type ExcelAxis = 'row' | 'column';
export type ExcelAxisMode = 'move' | 'swap';
export type ExcelAxisBlock = { axis: ExcelAxis; start: number; count: number };
export type ExcelAutoFit = { axis: ExcelAxis; sizes: { index: number; size: number }[] };
export type ExcelFitSourceRequest = { sheetId: string; axis: ExcelAxis; indices: readonly number[]; wrapRange?: ExcelRange };
export class ExcelFitLimitError extends Error {}
export type ExcelFitTrack = { index: number; pixels: number };
export type ExcelFitEntry = {
  index: number; text: string; wrap: boolean; bold: boolean; italic: boolean; columnWidth?: number; fontFamily?: string; fontSize?: number;
};
export type ExcelFitSource = { sheetId: string; axis: ExcelAxis; generation: number; revision: number; defaultPixels: number;
  tracks: ExcelFitTrack[]; entries: ExcelFitEntry[] };

export type ExcelActionKind = 'setCells' | 'copyCells' | 'moveCells' | 'fill' | 'format' | 'formatRichText' | 'copyFormat' | 'resizeRows' | 'resizeColumns' | 'autoFit' | 'reorderAxis' | 'freeze' |
  'merge' | 'split' | 'sort' | 'filter' | 'find' | 'replace' | 'insertRows' | 'deleteRows' | 'insertColumns' |
  'validation' | 'conditionalFormat' | 'deleteColumns' | 'addSheet' | 'renameSheet' | 'moveSheet' | 'copySheet' | 'deleteSheet' | 'undo' | 'redo' | 'save' | 'discard';

export type ExcelEditorResult = {
  content: ExcelDailyDocument;
  generation: number;
  revision: number;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  matches?: string[];
};
export type ExcelViewportRequest = ExcelRange & { sheetId: string; filterColumn?: number };
export type ExcelViewport = ExcelRange & {
  sheetId: string; generation: number; revision: number; editable: boolean;
  cells: ExcelDailyCell[]; merges: ExcelSheet['merges']; blocked?: ExcelSheet['merges'];
  widths: Record<number, number>; heights: Record<number, number>; hiddenRows: number[]; hiddenColumns: number[];
  freeze?: ExcelDailySheet['freeze']; defaultWidth?: number; defaultHeight?: number; filterColumn?: ExcelFilterColumn; manualRows?: number[];
};
export type ExcelDraftState = { dirty: boolean; composing: boolean };
export type ExcelEditorModel = {
  busy: boolean;
  generation: number;
  revision: number;
  currentGeneration: () => number;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  action: (kind: ExcelActionKind, sheetId?: string, args?: object) => Promise<ExcelEditorResult | null>;
  operationError: () => string;
  viewport: (request: ExcelViewportRequest, signal?: AbortSignal) => Promise<ExcelViewport | null>;
  fitSource: (request: ExcelFitSourceRequest, signal?: AbortSignal) => Promise<ExcelFitSource | null>;
  setDraftState: (state: ExcelDraftState) => void;
  registerDraftCommit: (commit: () => Promise<boolean>) => () => void;
};

export function isExcelDailyDocument(content: PreviewContent | null | undefined): content is ExcelDailyDocument {
  return !!content && content.kind === 'cell' && Array.isArray(content.sheets) && content.sheets.length > 0 &&
    content.sheets.every(sheet => typeof (sheet as Partial<ExcelDailySheet>).id === 'string');
}
