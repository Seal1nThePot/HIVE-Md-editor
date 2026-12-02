import type { ExcelCellBorders } from './excelCellBorders';
import type { ExcelChart } from './charts/excelChartTypes';

export type PreviewContent = WordDocument | ExcelDocument;

export type OfficeEditTarget = { paragraph: number } | { sheet: string; address: string; type: 'number' | 'text' };
export type OfficeEditDraft = { target: OfficeEditTarget; original: string; value: string };
export type BeginOfficeEdit = (target: OfficeEditTarget, value: string, element: HTMLElement) => void;

export type WordDocument = {
  kind: 'word';
  sections: WordSection[];
  images: Record<string, string>;
  warnings: string[];
  stories?: Record<string, WordStory>;
};

export type WordSection = { layout: PageLayout; blocks: WordBlock[]; stories?: WordSectionStories };
export type WordStory = { blocks: WordBlock[]; images?: Record<string, string> };
export type WordStorySlot = 'default' | 'first' | 'even';
export type WordStoryRegion = 'header' | 'footer';
export type WordSectionStories = {
  titlePage: boolean; evenAndOddPages: boolean;
  header?: Partial<Record<WordStorySlot, string>>; footer?: Partial<Record<WordStorySlot, string>>;
  headerDistance: number; footerDistance: number; pageVariantsReliable?: false;
};

export type PageLayout = {
  width: number; height: number; top: number; right: number; bottom: number; left: number;
};

export type WordBlock = { paragraph?: WordParagraph; table?: WordTable; pageBreak?: 'before' | 'explicit' };
export type WordParagraph = {
  editIndex?: number;
  editAddress?: string;
  editText?: string;
  paragraphInsertion?: { before: boolean; after: boolean };
  canSplit?: boolean;
  readOnlyReason?: 'document' | 'field' | 'link' | 'revision' | 'protected' | 'structure';
  runs: WordRun[];
  heading: number;
  align?: 'center' | 'right' | 'justify';
  before: number; after: number; left: number; right: number; firstLine: number;
  lineHeight?: number;
  fixedLineHeight: boolean;
  keepNext: boolean;
  fontSize: number;
};
type WordRun = {
  text?: string;
  style?: { font?: string; fontSize: number; bold: boolean; italic: boolean; underline: boolean; strike: boolean; color?: string };
  image?: string;
  width?: number; height?: number; alt?: string;
  lineBreak?: boolean;
};
type WordTable = {
  columns: number[];
  width?: number;
  percentage?: number;
  align?: 'center' | 'right';
  rows: { cells: { span: number; fill?: string; paragraphs: WordParagraph[] }[] }[];
};

export type ExcelDocument = {
  kind: 'cell';
  active: number;
  sheets: ExcelSheet[];
  warnings: string[];
  formulaCalculation?: { recalculated: number; skipped: number; limited: boolean };
  themeColors?: string[];
};
export type ExcelSheet = {
  name: string;
  rowCount: number;
  columnCount: number;
  cells: ExcelCell[];
  merges: { row: number; column: number; lastRow: number; lastColumn: number }[];
  widths: Record<number, number>;
  heights: Record<number, number>;
  hiddenRows: number[];
  hiddenColumns: number[];
  charts?: ExcelChart[];
  chartSheet?: boolean;
};
export type ExcelCell = {
  row: number;
  column: number;
  text: string;
  formula?: string;
  cache?: 'stored' | 'missing';
  formulaStatus?: 'recalculated' | 'skipped' | 'unverified';
  formulaReason?: ExcelFormulaReason;
  numeric: boolean;
  editType?: 'number' | 'text';
  editValue?: string;
  richText?: ExcelRichTextSpan[];
  style?: { fill?: string; color?: string; bold: boolean; italic: boolean; align?: 'left' | 'center' | 'right'; wrap: boolean;
    fontFamily?: string; fontSize?: number; borders?: ExcelCellBorders };
};

export type ExcelRichTextSpan = {
  text: string; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; color?: string;
  fontFamily?: string; fontSize?: number; baseline?: 'super' | 'sub';
};

export type ExcelFormulaReason = 'unsupportedSyntax' | 'unsupportedFormulaKind' | 'externalReference' |
  'unsupportedDependency' | 'cycle' | 'resourceLimit' | 'manualCalculation' | 'unsupportedInput';
