import type { ExcelCell, ExcelDocument, ExcelSheet, PreviewContent } from './previewTypes';

export type ExcelScalarType = 'number' | 'text' | 'boolean' | 'blank' | 'formula';
export type ExcelScalar = { type: ExcelScalarType; value: string };
export type ExcelChange = ExcelScalar & { address: string };

export type ExcelDailyCell = ExcelCell & {
  readonly style?: ExcelCell['style'] & { underline?: boolean };
  readonly editable?: boolean;
  readonly raw?: { type: ExcelScalarType | 'error'; value: string };
};
export type ExcelDailySheet = Omit<ExcelSheet, 'cells'> & {
  id: string;
  editable: boolean;
  cells: ExcelDailyCell[];
  freeze?: { rows: number; columns: number };
};
export type ExcelDailyDocument = Omit<ExcelDocument, 'sheets'> & { sheets: ExcelDailySheet[]; editable?: boolean; structureEditable?: boolean };

export type ExcelAxis = 'row' | 'column';
export type ExcelAxisMode = 'move' | 'swap';
export type ExcelAxisBlock = { axis: ExcelAxis; start: number; count: number };
export type ExcelAutoFit = { axis: ExcelAxis; sizes: { index: number; size: number }[] };

export type ExcelActionKind = 'setCells' | 'copyCells' | 'moveCells' | 'fill' | 'format' | 'resizeRows' | 'resizeColumns' | 'autoFit' | 'reorderAxis' | 'freeze' |
  'merge' | 'split' | 'sort' | 'filter' | 'find' | 'replace' | 'insertRows' | 'deleteRows' | 'insertColumns' |
  'deleteColumns' | 'addSheet' | 'renameSheet' | 'moveSheet' | 'deleteSheet' | 'undo' | 'redo' | 'save' | 'discard';

export type ExcelEditorResult = {
  content: ExcelDailyDocument;
  generation: number;
  revision: number;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  matches?: string[];
};
export type ExcelDraftState = { dirty: boolean; composing: boolean };
export type ExcelEditorModel = {
  busy: boolean;
  generation: number;
  currentGeneration: () => number;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  action: (kind: ExcelActionKind, sheetId?: string, args?: object) => Promise<ExcelEditorResult | null>;
  setDraftState: (state: ExcelDraftState) => void;
  registerDraftCommit: (commit: () => Promise<boolean>) => () => void;
};

export function isExcelDailyDocument(content: PreviewContent | null | undefined): content is ExcelDailyDocument {
  return !!content && content.kind === 'cell' && Array.isArray(content.sheets) && content.sheets.length > 0 &&
    content.sheets.every(sheet => typeof (sheet as Partial<ExcelDailySheet>).id === 'string');
}