import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ClipboardEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { ToolbarTooltip } from '../../shared/ToolbarTooltip';
import { fitTracks } from './excelAutoFit';
import { axisDestination, hasClearSortSides, hasSortableHeader, inferTableRange, quickSortHeader, selectedAxisBlock } from './excelAxisLayout';
import { ExcelFilterMenu, ExcelValidationMenu } from './ExcelDailyCellMenus';
import { ExcelDailyCommands, type ExcelRibbonTab } from './ExcelDailyCommands';
import { ExcelDailyGrid, excelCellClip, gridAxisDrop, gridCell, gridHeaderPosition, gridMerge, gridPointerPosition, type ExcelAxisGuide } from './ExcelDailyGrid';
import ExcelSortDialog, { type ExcelSortRequest } from './ExcelSortDialog';
import { ExcelWorksheetStrip } from './ExcelWorksheetStrip';
import { ExcelQuickTools, type ExcelQuickToolStyle } from './ExcelQuickTools';
import { encodeExcelTsv, excelCellInput, excelPasteChanges, excelScalar, MAX_EXCEL_ACTION_CELLS } from './excelClipboard';
import { containsPosition, excelAddress, excelRangeAddress, parseExcelAddress, parseExcelRange, rangeCellCount, sameExcelPosition,
  selectionRange, selectPosition, type ExcelPosition, type ExcelRange, type ExcelSelection } from './excelSelection';
import type { ExcelActionKind, ExcelAxis, ExcelAxisBlock, ExcelAxisMode, ExcelChange, ExcelDailyDocument, ExcelFormatPatch,
  ExcelDailySheet, ExcelEditorModel, ExcelFilterColumn, ExcelScalar } from './excelDailyTypes';
import { DEFAULT_EXCEL_FONT_SIZE, excelFontFamily, excelTextDecoration } from './excelTypography';
import { excelRichEdit, excelTextareaOffset, excelTextSelectionBox, isExcelTextBoundary,
  type ExcelRichEdit, type ExcelRichInput, type ExcelTextFormat } from './excelRichText';
import { COLUMN_HEADER_HEIGHT, EXCEL_COLUMNS, EXCEL_ROWS, ROW_HEADER_WIDTH, excelAxisView } from './excelVirtualGeometry';
import { useExcelFormatting } from './useExcelFormatting';
import { useExcelWorksheetView } from './useExcelWorksheetView';
import './excel-daily.css';

type Draft = { cell: ExcelPosition; original: string; value: string; source: 'bar' | 'grid'; richEdits?: ExcelRichEdit[];
  richUncertain?: boolean; postFormatGeneration?: number };
type AxisSelection = ExcelAxisBlock & { anchor: number };
type SheetView = { selection: ExcelSelection; x: number; y: number; zoom: number; axis?: AxisSelection };
type SortDialog = { sheetId: string; range: ExcelRange; activeColumn: number; owner: Document; header?: boolean; labels: Map<number, string> };
type HeaderDrag = { block: AxisSelection; pointer: number; capture: HTMLElement; x: number; y: number; moved: boolean };
type Direction = 'up' | 'down' | 'left' | 'right' | 'home' | 'end';
type CellMenu = { sheetId: string; anchor: HTMLButtonElement } & ({ kind: 'filter'; column: number; values?: ExcelFilterColumn } | { kind: 'validation'; address: string });
type Pan = { pointer: number; capture: HTMLDivElement; clientX: number; clientY: number; left: number; top: number };
type QuickCell = { sheetId: string; anchor: HTMLElement; x: number; y: number; current: ExcelPosition; range: string; generation: number };
type QuickText = { sheetId: string; field: HTMLTextAreaElement; cell: ExcelPosition; value: string; start: number; end: number;
  anchorStart: number; anchorEnd: number; backwards: boolean; generation: number };
type SelectedClipboard = {
  id: string; sheetId: string; range: ExcelRange; generation: number; cutting: boolean;
  text: string; hasFormula: boolean; localOnly?: boolean;
};
const selectionMime = 'application/x-hive-excel-selection';
const webSelectionMime = 'web ' + selectionMime;
const MAX_EXCEL_SORT_CELLS = 100_000;
const directions: Record<string, Direction> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Home: 'home', End: 'end',
};

const selectionAt = (position: ExcelPosition): ExcelSelection => ({ anchor: position, focus: position });
const defaultView = (): SheetView => ({ selection: selectionAt({ row: 1, column: 1 }), x: 0, y: 0, zoom: 100 });
const isComposingKey = (event: KeyboardEvent) => event.nativeEvent.isComposing || event.keyCode === 229;
const draftText = (value: string) => value.startsWith("'") ? value.slice(1) : value;
const ribbonTabs: Record<ExcelRibbonTab, string> = { home: '开始', insert: '插入', formula: '公式', data: '数据', view: '视图' };

export function ExcelDailyEditor({ document, editor }: { document: ExcelDailyDocument; editor: ExcelEditorModel }) {
  const gridId = useId();
  const [sheetId, setSheetId] = useState(document.sheets[document.active]?.id ?? document.sheets[0].id);
  const [views, setViews] = useState<Record<string, SheetView>>({});
  const [ribbon, setRibbon] = useState<ExcelRibbonTab>('home');
  const [bounds, setBounds] = useState({ width: 800, height: 500 });
  const [panning, setPanning] = useState(false);
  const [addressDraft, setAddressDraft] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [formulaExpanded, setFormulaExpanded] = useState(false);
  const [clip, setClip] = useState<SelectedClipboard | null>(null);
  const [axisGuide, setAxisGuide] = useState<ExcelAxisGuide | null>(null);
  const [cellMenu, setCellMenu] = useState<CellMenu | null>(null);
  const [quickCell, setQuickCell] = useState<QuickCell | null>(null);
  const [quickText, setQuickText] = useState<QuickText | null>(null);
  const [sortDialog, setSortDialog] = useState<SortDialog | null>(null);
  const draftRef = useRef<Draft | null>(null);
  const composing = useRef(false);
  const published = useRef({ composing: false, dirty: false });
  const scroll = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const formulaBar = useRef<HTMLTextAreaElement>(null);
  const drag = useRef<{ pointer: number; anchor: ExcelPosition; capture: HTMLElement } | null>(null);
  const headerDrag = useRef<HeaderDrag | null>(null);
  const preventReveal = useRef(false);
  const completedCut = useRef<string | null>(null);
  const pan = useRef<Pan | null>(null);
  const space = useRef<{ used: boolean } | null>(null);
  const scrollFrame = useRef<number | null>(null);
  const filterRequest = useRef<AbortController | null>(null);
  const syncScroll = useRef(false);
  const contextRequest = useRef(0);
  const richInput = useRef<{ field: HTMLTextAreaElement; draft: Draft; input: ExcelRichInput } | null>(null);

  const summary = document.sheets.find(candidate => candidate.id === sheetId) ?? document.sheets[document.active] ?? document.sheets[0];
  const displayedSheet = useRef(summary.id);
  displayedSheet.current = summary.id;
  const view = views[summary.id] ?? defaultView();
  const { sheet, rows, columns, vertical, horizontal, model, viewport, viewportFailed, paintFormat, paintCell, ribbonBusy,
    runVisualEdit, clearVisualEdit } = useExcelWorksheetView(summary, editor, view, bounds, draft?.cell);
  const fallback = { row: rows.at(0), column: columns.at(0) };
  const filterRange = sheet.filter && parseExcelRange(sheet.filter.range);
  function visiblePosition(position: ExcelPosition) {
    const merge = gridMerge(model, position);
    if (merge) return merge.original;
    if (rows.size(position.row) > 0 && columns.size(position.column) > 0) return position;
    if (filterRange && position.row > filterRange.top && position.row <= filterRange.bottom && columns.size(position.column) > 0) {
      const next = rows.step(position.row, 1);
      const row = next > position.row && next <= filterRange.bottom ? next : rows.size(filterRange.top) ? filterRange.top : fallback.row;
      return { row, column: position.column };
    }
    return { row: rows.size(position.row) ? position.row : rows.at(rows.offset(position.row)),
      column: columns.size(position.column) ? position.column : columns.at(columns.offset(position.column)) };
  }
  const selection = { anchor: visiblePosition(view.selection.anchor), focus: visiblePosition(view.selection.focus) };
  const active = selection.anchor;
  const range = selectionRange(view.axis ? view.selection : selection);
  const address = excelAddress(active);
  const rangeLabel = excelRangeAddress(range);
  const currentCell = gridCell(model, active);
  const currentValue = excelCellInput(currentCell);
  const paintedCell = paintCell(active, currentCell);
  const editedCell = draft?.source === 'grid' ? gridCell(model, draft.cell) : currentCell;
  const editedStyle = editedCell?.style;
  const gridWrap = !!editedStyle?.wrap || !!draft?.value.includes('\n');
  const composerStyle = {
    fontFamily: excelFontFamily(editedStyle?.fontFamily ?? document.defaultFontFamily),
    '--excel-cell-font-size': (editedStyle?.fontSize ?? document.defaultFontSize ?? DEFAULT_EXCEL_FONT_SIZE) + 'px',
    fontWeight: editedStyle?.bold ? 700 : undefined,
    fontStyle: editedStyle?.italic ? 'italic' : undefined,
    textAlign: editedStyle?.align ?? (editedCell?.numeric ? 'right' : undefined),
    textDecoration: excelTextDecoration(editedStyle),
    color: editedCell?.conditionalStyle?.color ?? editedStyle?.color,
    backgroundColor: editedCell?.conditionalStyle?.fill ?? editedStyle?.fill,
  } as CSSProperties;
  const formulaValue = draft?.value ?? currentValue;
  useLayoutEffect(() => {
    const field = formulaBar.current;
    if (!field) return;
    field.style.height = '';
    if (!formulaExpanded) return;
    field.style.height = '0px';
    const border = field.offsetHeight - field.clientHeight;
    field.style.height = field.scrollHeight + border + 'px';
  }, [formulaExpanded, formulaValue, bounds.width]);
  const validation = sheet.validations?.find(rule => rule.showDropdown !== false && rule.ranges.some(address => {
    const scope = parseExcelRange(address);
    return !!scope && containsPosition(scope, active);
  }));
  const openMenu = cellMenu?.sheetId === sheet.id ? cellMenu : null;
  const currentQuickCell = quickCell?.sheetId === sheet.id && quickCell.generation === editor.generation && quickCell.range === rangeLabel ? quickCell : null;
  const openFilterColumn = openMenu?.kind === 'filter' ? openMenu.values ?? sheet.filter?.columns.find(item => item.column === openMenu.column) : undefined;
  const hasVisibleCells = !sheet.chartSheet && rows.total > 0 && columns.total > 0;
  const sheetWritable = sheet.editable && hasVisibleCells;
  const filterTableRange = useMemo(() => {
    if (!sheetWritable || view.axis || rangeCellCount(range) !== 1) return null;
    const read = (row: number, column: number) => gridCell(model, { row, column });
    const candidate = inferTableRange(active, read, EXCEL_ROWS, EXCEL_COLUMNS);
    return candidate && viewport.known({ top: Math.max(1, candidate.top - 1), left: Math.max(1, candidate.left - 1),
      bottom: Math.min(EXCEL_ROWS, candidate.bottom + 1), right: Math.min(EXCEL_COLUMNS, candidate.right + 1) }) &&
      hasSortableHeader(candidate, read, (row, column) => rows.size(row) > 0 && columns.size(column) > 0,
      (row, column) => !!gridMerge(model, { row, column })) ? candidate : null;
  }, [sheetWritable, view.axis, model, rows, columns, range.top, range.bottom, range.left, range.right]);
  function canWrite(position: ExcelPosition, rich = false) {
    const merge = gridMerge(model, position);
    const cell = gridCell(model, position);
    return sheetWritable && viewport.knowsCell(position) && (!merge || sameExcelPosition(merge.original, position)) &&
      (cell?.editable !== false || rich && cell.richTextEditable === true) && rows.size(position.row) > 0 && columns.size(position.column) > 0 &&
      !viewport.blocked.some(rule => position.row >= rule.row && position.row <= rule.lastRow && position.column >= rule.column && position.column <= rule.lastColumn);
  }

  function crossesHidden(scope: ExcelRange) {
    return sheet.hiddenRows.some(row => row >= scope.top && row <= scope.bottom) ||
      sheet.hiddenColumns.some(column => column >= scope.left && column <= scope.right);
  }

  function guardHidden(scope: ExcelRange) {
    if (!crossesHidden(scope)) return false;
    setNotice('选区包含隐藏的行或列。请选择连续可见的区域后重试。');
    return true;
  }

  function guardKnown(scope: ExcelRange) {
    if (viewport.known(scope)) return false;
    setNotice('这个选区尚未完整载入。请滚动到相关区域，或缩小选区后重试。');
    return true;
  }

  function updateDraft(next: Draft | null, input?: ExcelRichInput) {
    const prior = draftRef.current;
    if (next?.richEdits) {
      const same = prior && sameExcelPosition(prior.cell, next.cell);
      const previous = draftText(same ? prior.value : next.original);
      const value = draftText(next.value);
      const edit = excelRichEdit(previous, value, input ?? (same ? undefined : { start: 0, end: previous.length, type: 'insertReplacementText' }));
      if (edit) {
        const last = next.richEdits.at(-1);
        if (last && edit.start >= last.start && edit.end <= last.start + last.text.length) {
          const start = edit.start - last.start;
          const end = edit.end - last.start;
          next = { ...next, richEdits: [...next.richEdits.slice(0, -1), { ...last, text: last.text.slice(0, start) + edit.text + last.text.slice(end) }] };
        } else next = { ...next, richEdits: [...next.richEdits, edit] };
      } else if (edit === undefined) next = { ...next, richUncertain: true };
      if (value === draftText(next.original)) next = { ...next, richEdits: [], richUncertain: false };
    }
    if (next?.postFormatGeneration !== undefined && next.value !== next.original) next = { ...next, postFormatGeneration: undefined };
    if (composing.current || next?.source !== 'grid' || prior?.value !== next.value) setQuickText(null);
    draftRef.current = next;
    setDraft(next);
    setFormulaExpanded(next?.source === 'bar');
    const dirty = !!next && next.original !== next.value;
    if (dirty !== published.current.dirty || composing.current !== published.current.composing) {
      published.current = { dirty, composing: composing.current };
      editor.setDraftState(published.current);
    }
  }

  function focusGrid() {
    input.current?.focus({ preventScroll: true });
  }

  function closeQuickTools(restoreFocus = false) {
    contextRequest.current++;
    setQuickCell(null);
    setQuickText(null);
    if (restoreFocus) focusGrid();
  }

  function closeCellMenu(restoreFocus = false) {
    filterRequest.current?.abort();
    setCellMenu(null);
    if (!restoreFocus || !openMenu) return;
    if (openMenu.kind === 'validation') {
      if (draftRef.current?.source === 'bar') formulaBar.current?.focus({ preventScroll: true });
      else focusGrid();
    } else openMenu.anchor.focus({ preventScroll: true });
  }

  async function openFilter(column: number, anchor: HTMLButtonElement) {
    if (openMenu?.kind === 'filter' && openMenu.column === column) { closeCellMenu(true); return; }
    if (composing.current || editor.busy || !await commitDraft() || !anchor.isConnected) return;
    const existing = sheet.filter?.columns.find(item => item.column === column);
    if (existing || !filterRange) {
      setCellMenu({ sheetId: sheet.id, kind: 'filter', column, anchor });
      return;
    }
    filterRequest.current?.abort();
    const controller = new AbortController();
    filterRequest.current = controller;
    const row = filterRange.top;
    try {
      const result = await editor.viewport({ sheetId: sheet.id, top: row, bottom: row, left: column, right: column, filterColumn: column }, controller.signal);
      if (!controller.signal.aborted && anchor.isConnected && result?.filterColumn)
        setCellMenu({ sheetId: sheet.id, kind: 'filter', column, anchor, values: result.filterColumn });
      else if (!controller.signal.aborted && anchor.isConnected) setNotice('当前筛选值无法载入。');
    } catch {
      if (!controller.signal.aborted) setNotice('筛选值读取失败，请重试。');
    }
  }

  function openValidation(anchor: HTMLButtonElement) {
    if (openMenu?.kind === 'validation') { closeCellMenu(true); return; }
    if (!validation || composing.current || editor.busy || !canWrite(active)) return;
    setCellMenu({ sheetId: sheet.id, kind: 'validation', address, anchor });
  }

  async function applyFilter(values: string[] | null) {
    if (!sheet.filter?.editable || openMenu?.kind !== 'filter') return;
    const args = { range: sheet.filter.range, keyColumn: openMenu.column };
    if (await editor.action('filter', sheet.id, values === null ? { ...args, clear: true } : { ...args, values })) {
      setCellMenu(null);
      setNotice('');
      focusGrid();
    }
  }

  async function chooseValidation(value: ExcelScalar) {
    if (openMenu?.kind !== 'validation' || openMenu.address !== address || !canWrite(active)) return;
    if (await editor.action('setCells', sheet.id, { cells: [{ address, ...value }] })) {
      updateDraft(null);
      setCellMenu(null);
      setNotice('');
      focusGrid();
    }
  }

  function beginDraft(position: ExcelPosition, source: Draft['source'], replacement?: string) {
    if (!canWrite(position, true) || editor.busy) return false;
    const previous = draftRef.current;
    const cell = gridCell(model, position);
    const original = excelCellInput(cell);
    const same = previous && sameExcelPosition(previous.cell, position);
    const value = replacement ?? (same ? previous.value : original);
    const richEdits = cell?.richTextEditable && cell.richText ? (same ? previous.richEdits ?? [] : []) : undefined;
    updateDraft({ cell: position, original, value, source, richEdits });
    if (source === 'grid') reveal(position);
    setNotice('');
    return true;
  }

  async function commitDraft(fillSelection = false) {
    const current = draftRef.current;
    if (!current) return true;
    if (composing.current || editor.busy) return false;
    const field = current.source === 'bar' ? formulaBar.current : input.current;
    const trigger = field?.ownerDocument.activeElement;
    const applied = await applyDraft(current, fillSelection);
    if (applied || !field?.isConnected || draftRef.current !== current || displayedSheet.current !== sheet.id) return applied;
    const owner = field.ownerDocument;
    // A control that was disabled while the draft was checked can leave focus on the document body.
    if (owner.activeElement === trigger || owner.activeElement === owner.body) field.focus({ preventScroll: true });
    return false;
  }

  async function applyDraft(current: Draft, fillSelection: boolean) {
    const origin = excelAddress(current.cell);
    const scalar = excelScalar(current.value);
    const bulk = fillSelection && rangeCellCount(range) > 1;
    if (current.richEdits && (current.value !== current.original || bulk)) {
      if (bulk || scalar.type !== 'text' && scalar.type !== 'blank') {
        setNotice('含字符格式的单元格可编辑为文本。请在原单元格提交，或在内容前加上英文单引号。');
        return false;
      }
      return saveRichDraft(current, scalar.value);
    }
    if (bulk || current.value !== current.original) {
      if (bulk && rangeCellCount(range) > MAX_EXCEL_ACTION_CELLS) {
        setNotice('选区超出单次批量输入上限。');
        return false;
      }
      if (bulk && (guardKnown(range) || guardHidden(range))) return false;
      const rows = bulk ? Array.from({ length: range.bottom - range.top + 1 }, (_, index) => range.top + index) : [current.cell.row];
      const columns = bulk ? Array.from({ length: range.right - range.left + 1 }, (_, index) => range.left + index) : [current.cell.column];
      const changes = rows.flatMap(row => columns.map(column => ({ address: excelAddress({ row, column }), ...scalar })));
      if (!changes.length || !validateChanges(changes)) return false;
      const multiline = scalar.type === 'text' && scalar.value.includes('\n');
      const fitted = multiline && scroll.current ? fitTracks(scroll.current.ownerDocument, sheet, 'row', rows,
        { texts: new Map(changes.map(change => [change.address, change.value])), growOnly: true,
          defaultFont: { fontFamily: document.defaultFontFamily, fontSize: document.defaultFontSize } }) : undefined;
      if (!await editor.action('setCells', sheet.id, {
        cells: changes, formulaOrigin: bulk && scalar.type === 'formula' ? origin : undefined,
        wrapText: multiline ? true : undefined, autoFit: fitted?.sizes.length ? fitted : undefined,
      })) return false;
    }
    updateDraft(null);
    setNotice('');
    return true;
  }

  async function saveRichDraft(current: Draft, value: string, selection?: { range: QuickText; format: ExcelTextFormat }) {
    if (editor.busy || composing.current || draftRef.current !== current || !canWrite(current.cell, true)) return false;
    if (current.richUncertain) {
      setNotice('这次输入的字符范围无法确认。请取消输入后重新编辑，以保留已有字符格式。');
      return false;
    }
    const address = excelAddress(current.cell);
    const original = draftText(current.original);
    const multiline = value !== original && value.includes('\n');
    const fitted = multiline && scroll.current ? fitTracks(scroll.current.ownerDocument, sheet, 'row', [current.cell.row], {
      texts: new Map([[address, value]]), growOnly: true,
      defaultFont: { fontFamily: document.defaultFontFamily, fontSize: document.defaultFontSize },
    }) : undefined;
    const result = await editor.action('formatRichText', sheet.id, { address, original, value, edits: current.richEdits,
      start: selection?.range.start, end: selection?.range.end, format: selection?.format,
      wrapText: multiline || undefined, autoFit: fitted?.sizes.length ? fitted : undefined });
    if (!result || draftRef.current !== current || displayedSheet.current !== sheet.id) return false;
    if (selection) {
      const saved = { ...current, original: current.value, richEdits: [], richUncertain: false, postFormatGeneration: result.generation };
      updateDraft(saved);
      setQuickText({ ...selection.range, generation: result.generation });
      const { field, anchorStart, anchorEnd, backwards } = selection.range;
      field.focus({ preventScroll: true });
      field.setSelectionRange(anchorStart, anchorEnd, backwards ? 'backward' : 'forward');
    } else updateDraft(null);
    setNotice('');
    focusGrid();
    return true;
  }

  const commitRef = useRef(commitDraft);
  commitRef.current = commitDraft;
  const selectComposer = useRef(onComposerSelect);
  selectComposer.current = onComposerSelect;
  useEffect(() => editor.registerDraftCommit(() => commitRef.current()), [editor.registerDraftCommit]);

  useEffect(() => {
    const fields = [input.current, formulaBar.current];
    const capture = (event: Event) => {
      const current = draftRef.current;
      const field = event.currentTarget as HTMLTextAreaElement;
      richInput.current = current?.richEdits ? { field, draft: current,
        input: composerEditRange(current.value, field.selectionStart, field.selectionEnd, (event as InputEvent).inputType) } : null;
    };
    const composer = input.current;
    const select = () => { if (composer) selectComposer.current(composer); };
    fields.forEach(field => field?.addEventListener('beforeinput', capture));
    composer?.addEventListener('select', select);
    return () => {
      fields.forEach(field => field?.removeEventListener('beforeinput', capture));
      composer?.removeEventListener('select', select);
    };
  }, []);

  function composerEditRange(value: string, start: number, end: number, type: string) {
    const prefix = value.startsWith("'") ? 1 : 0;
    return { start: Math.max(0, excelTextareaOffset(value, start) - prefix),
      end: Math.max(0, excelTextareaOffset(value, end) - prefix), type };
  }

  const { brushArmed, formatCells, autoFit, resizeTracks, toggleWrap, toggleBrush, applyBrush, clearBrush, abortFit } = useExcelFormatting({
    editor, sheet, sheetWritable, active, range, currentCell, composing, scroll, commitDraft, knowsCell: viewport.knowsCell,
    guardHidden, runVisualEdit, setNotice, focusGrid,
  });

  function reveal(position: ExcelPosition, center = false) {
    setCamera(horizontal.reveal(position.column, center), vertical.reveal(position.row, center));
  }

  function setCamera(x: number, y: number, zoom = view.zoom) {
    if (x === view.x && y === view.y && zoom === view.zoom) return;
    syncScroll.current = true;
    setViews(previous => {
      const current = previous[sheet.id] ?? defaultView();
      return x === current.x && y === current.y && zoom === current.zoom ? previous :
        { ...previous, [sheet.id]: { ...current, x, y, zoom } };
    });
  }

  function onScroll() {
    const node = scroll.current;
    if (!node || scrollFrame.current !== null) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = null;
      if (scroll.current !== node) return;
      const x = node.scrollLeft;
      const y = node.scrollTop;
      setViews(previous => {
        const current = previous[sheet.id] ?? defaultView();
        return Math.abs(x - current.x) < 1 && Math.abs(y - current.y) < 1 ? previous : { ...previous, [sheet.id]: { ...current, x, y } };
      });
    });
  }

  function changeZoom(next: number, point?: { x: number; y: number }) {
    const zoom = Math.max(25, Math.min(200, Math.round(next)));
    if (zoom === view.zoom) return;
    const row = vertical.tracks.find(track => track.index === active.row);
    const column = horizontal.tracks.find(track => track.index === active.column);
    const x = point?.x ?? (column && !column.frozen ? column.start + column.size / 2 : horizontal.bodyOrigin);
    const y = point?.y ?? (row && !row.frozen ? row.start + row.size / 2 : vertical.bodyOrigin);
    const nextHorizontal = excelAxisView(columns, bounds.width, ROW_HEADER_WIDTH, sheet.freeze?.columns ?? 0, zoom, 0);
    const nextVertical = excelAxisView(rows, bounds.height, COLUMN_HEADER_HEIGHT, sheet.freeze?.rows ?? 0, zoom, 0);
    setCamera(horizontal.align(nextHorizontal, x), vertical.align(nextVertical, y), zoom);
  }

  function placeComposer() {
    const position = draftRef.current?.cell ?? active;
    const target = input.current;
    const viewport = scroll.current;
    const cell = viewport?.ownerDocument.getElementById(gridId + '-' + excelAddress(position));
    if (!viewport || !target) return;
    target.dataset.offscreen = cell ? 'false' : 'true';
    if (!cell) return;
    const frame = viewport.getBoundingClientRect();
    const bounds = cell.getBoundingClientRect();
    const scale = horizontal.scale;
    const displayed = gridMerge(model, position)?.displayed ?? position;
    const cutTop = vertical.tracks.find(track => track.index === displayed.row)?.cut ?? 0;
    const cutLeft = horizontal.tracks.find(track => track.index === displayed.column)?.cut ?? 0;
    target.style.clipPath = excelCellClip(cutTop / scale, cutLeft / scale) ?? '';
    target.style.left = ((bounds.left - frame.left) / scale) + 'px';
    target.style.top = ((bounds.top - frame.top) / scale) + 'px';
    target.style.width = (bounds.width / scale) + 'px';
    const cellCss = viewport.ownerDocument.defaultView!.getComputedStyle(cell);
    target.style.paddingRight = (Number.parseFloat(cellCss.paddingRight) / scale) + 'px';
    target.style.paddingTop = '0px';
    const height = bounds.height / scale;
    if (draftRef.current?.source !== 'grid') {
      target.style.height = height + 'px';
      return;
    }
    target.style.height = '0px';
    const textHeight = target.scrollHeight;
    const spare = Math.max(0, height - textHeight);
    target.style.height = Math.max(height, Math.min(180, textHeight)) + 'px';
    target.style.paddingTop = (cell.dataset.excelVertical === 'bottom' ? spare :
      cell.dataset.excelVertical === 'center' ? spare / 2 : 0) + 'px';
  }

  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const measure = () => {
      const width = node.clientWidth;
      const height = node.clientHeight;
      if (width && height) setBounds(previous => previous.width === width && previous.height === height ? previous : { width, height });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, []);

  const previousView = useRef<{ sheet: string; zoom: number; horizontal: typeof horizontal; vertical: typeof vertical } | null>(null);
  useLayoutEffect(() => {
    const element = scroll.current;
    const previous = previousView.current;
    previousView.current = { sheet: sheet.id, zoom: view.zoom, horizontal, vertical };
    if (!element) return;
    if (syncScroll.current || previous?.sheet !== sheet.id) {
      syncScroll.current = false;
      element.scrollLeft = view.x;
      element.scrollTop = view.y;
    } else if (previous.zoom === view.zoom && (previous.horizontal.axis !== columns || previous.vertical.axis !== rows)) {
      const remap = (before: typeof horizontal, after: typeof horizontal) => {
        const absolute = before.frozen + before.logical;
        const first = before.axis.at(absolute);
        const within = Math.min(absolute - before.axis.offset(first), Math.max(0, after.axis.size(first) - .01));
        return after.toScroll(after.axis.offset(first) + within - after.frozen);
      };
      const x = remap(previous.horizontal, horizontal);
      const y = remap(previous.vertical, vertical);
      if (Math.abs(view.x - x) >= 1 || Math.abs(view.y - y) >= 1) setCamera(x, y);
    }
    placeComposer();
  }, [sheet.id, horizontal, vertical, active.row, active.column, draft?.source, draft?.cell.row, draft?.cell.column, draft?.value, editedStyle, document.defaultFontFamily, document.defaultFontSize]);

  const wheel = useRef<(event: WheelEvent) => void>(() => {});
  wheel.current = event => {
    if ((!event.ctrlKey && !event.metaKey) || !event.deltaY || !scroll.current) return;
    event.preventDefault();
    const box = scroll.current.getBoundingClientRect();
    changeZoom(view.zoom - Math.sign(event.deltaY) * 10, { x: event.clientX - box.left, y: event.clientY - box.top });
  };
  useEffect(() => {
    const element = scroll.current;
    if (!element) return;
    const handle = (event: WheelEvent) => wheel.current(event);
    element.addEventListener('wheel', handle, { passive: false });
    const release = () => { space.current = null; };
    element.ownerDocument.defaultView?.addEventListener('blur', release);
    return () => {
      element.removeEventListener('wheel', handle);
      element.ownerDocument.defaultView?.removeEventListener('blur', release);
      if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
      filterRequest.current?.abort();
      abortFit();
    };
  }, []);

  function setSelection(next: ExcelSelection, _expand?: ExcelRange, axis?: AxisSelection, center = false) {
    setViews(previous => {
      const current = previous[sheet.id] ?? defaultView();
      return { ...previous, [sheet.id]: { ...current, selection: next, axis } };
    });
    setAddressDraft(null);
    if (!preventReveal.current) reveal(next.focus, center);
    preventReveal.current = false;
  }

  function setAxisBlock(block: AxisSelection, updatedSheet: ExcelDailySheet = sheet) {
    const row = block.axis === 'row';
    const end = block.start + block.count - 1;
    const lastRow = Math.max(updatedSheet.rowCount, model.rows.at(-1) ?? 1);
    const lastColumn = Math.max(updatedSheet.columnCount, model.columns.at(-1) ?? 1);
    const next = {
      anchor: visiblePosition({ row: row ? block.start : fallback.row, column: row ? fallback.column : block.start }),
      focus: visiblePosition({ row: row ? end : lastRow, column: row ? lastColumn : end }),
    };
    preventReveal.current = true;
    setSelection(next, selectionRange(next), block);
  }

  function applyAddress(next: string) {
    const parsed = parseExcelRange(next);
    if (!parsed) {
      setNotice('请输入 A1 至 XFD1048576 内的地址或选区。');
      return false;
    }
    if (sheet.hiddenRows.includes(parsed.top) || sheet.hiddenRows.includes(parsed.bottom) ||
      sheet.hiddenColumns.includes(parsed.left) || sheet.hiddenColumns.includes(parsed.right)) {
      setNotice('无法定位到隐藏的行或列。');
      return false;
    }
    setSelection({ anchor: { row: parsed.top, column: parsed.left }, focus: { row: parsed.bottom, column: parsed.right } }, parsed, undefined, true);
    setNotice('');
    return true;
  }

  function move(direction: Direction, extend: boolean) {
    const focus = selection.focus;
    const merged = gridMerge(model, focus);
    const start = { row: direction === 'down' && merged ? merged.bottom : focus.row,
      column: direction === 'right' && merged ? merged.right : focus.column };
    const next = { ...start };
    if (direction === 'up' || direction === 'down') next.row = rows.step(start.row, direction === 'up' ? -1 : 1);
    if (direction === 'left' || direction === 'right') next.column = columns.step(start.column, direction === 'left' ? -1 : 1);
    if (direction === 'home') next.column = columns.at(0);
    if (direction === 'end') next.column = columns.at(columns.total);
    setSelection(selectPosition(selection, visiblePosition(next), extend));
  }

  function pressHeader(event: PointerEvent<HTMLDivElement>, header: NonNullable<ReturnType<typeof gridHeaderPosition>>) {
    const prior = view.axis?.axis === header.axis ? view.axis : undefined;
    const inside = prior && header.index >= prior.start && header.index < prior.start + prior.count;
    const anchor = event.shiftKey ? prior?.anchor ?? header.index : header.index;
    const block = !event.shiftKey && inside ? prior : {
      axis: header.axis, anchor, start: Math.min(anchor, header.index), count: Math.abs(anchor - header.index) + 1,
    };
    const select = () => {
      setNotice('');
      preventReveal.current = true;
      setAxisBlock(block);
      focusGrid();
    };
    event.preventDefault();
    if (draftRef.current) {
      void commitDraft().then(ok => { if (ok) select(); });
      return;
    }
    if (sheetWritable && !event.shiftKey) {
      headerDrag.current = { block, pointer: event.pointerId, capture: event.currentTarget, x: event.clientX, y: event.clientY, moved: false };
    }
    select();
  }

  function moveHeader(event: PointerEvent<HTMLDivElement>, gesture: HeaderDrag) {
    const distance = gesture.block.axis === 'row' ? Math.abs(event.clientY - gesture.y) : Math.abs(event.clientX - gesture.x);
    if (!gesture.moved && distance < 4) return;
    if (!gesture.capture.hasPointerCapture(event.pointerId)) gesture.capture.setPointerCapture(event.pointerId);
    gesture.moved = true;
    const mode = event.altKey ? 'swap' : 'move';
    const guide = gridAxisDrop(event.currentTarget, gesture.block.axis, mode, gesture.block.count, event.clientX, event.clientY);
    const limit = gesture.block.axis === 'row' ? EXCEL_ROWS : EXCEL_COLUMNS;
    setAxisGuide(guide && axisDestination(gesture.block, guide.target, mode, limit) != null ? guide : null);
  }

  function endHeader(event: PointerEvent<HTMLDivElement>, gesture: HeaderDrag) {
    headerDrag.current = null;
    setAxisGuide(null);
    if (gesture.capture.hasPointerCapture(event.pointerId)) gesture.capture.releasePointerCapture(event.pointerId);
    if (!gesture.moved || event.type !== 'pointerup') return;
    const mode = event.altKey ? 'swap' : 'move';
    const guide = gridAxisDrop(event.currentTarget, gesture.block.axis, mode, gesture.block.count, event.clientX, event.clientY);
    if (guide) void reorderAxis(gesture.block.axis, guide.target, mode, gesture.block);
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button === 0) contextRequest.current++;
    if (event.button === 2 && (event.target as HTMLElement).closest('td[data-row][data-column]')) {
      event.preventDefault();
      return;
    }
    if (event.button === 1 || event.button === 0 && space.current) {
      if (!(event.target as HTMLElement).closest('.excel-virtual-stage')) return;
      event.preventDefault();
      if (space.current) space.current.used = true;
      const capture = event.currentTarget;
      capture.setPointerCapture(event.pointerId);
      pan.current = { pointer: event.pointerId, capture, clientX: event.clientX, clientY: event.clientY,
        left: horizontal.toLogical(capture.scrollLeft), top: vertical.toLogical(capture.scrollTop) };
      setPanning(true);
      return;
    }
    if (event.button !== 0 || composing.current || editor.busy || (event.target as HTMLElement).closest('button')) return;
    const header = gridHeaderPosition(event.target as HTMLElement);
    if (header) {
      pressHeader(event, header);
      return;
    }
    const position = gridPointerPosition(event);
    if (!position) return;
    event.preventDefault();
    const picked = visiblePosition(position);
    const previousDraft = draftRef.current;
    const anchor = event.shiftKey ? selection.anchor : picked;
    const select = () => {
      setNotice('');
      focusGrid();
      preventReveal.current = true;
      setSelection({ anchor, focus: picked });
    };
    if (previousDraft) {
      if (previousDraft.source === 'grid' && sameExcelPosition(previousDraft.cell, picked)) return;
      void commitDraft().then(ok => { if (ok) select(); });
      return;
    }
    const capture = event.currentTarget;
    drag.current = { pointer: event.pointerId, anchor, capture };
    select();
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const grab = pan.current;
    if (grab?.pointer === event.pointerId) {
      const x = horizontal.toScroll(grab.left - (event.clientX - grab.clientX) / horizontal.scale);
      const y = vertical.toScroll(grab.top - (event.clientY - grab.clientY) / vertical.scale);
      grab.capture.scrollLeft = x;
      grab.capture.scrollTop = y;
      setCamera(x, y);
      return;
    }
    const trackGesture = headerDrag.current;
    if (trackGesture?.pointer === event.pointerId) {
      moveHeader(event, trackGesture);
      return;
    }
    const gesture = drag.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    const position = gridPointerPosition(event, true);
    if (!position) return;
    const picked = visiblePosition(position);
    if (sameExcelPosition(selection.focus, picked)) return;
    if (!gesture.capture.hasPointerCapture(event.pointerId)) gesture.capture.setPointerCapture(event.pointerId);
    preventReveal.current = true;
    setSelection({ anchor: gesture.anchor, focus: picked });
  }

  function onPointerEnd(event: PointerEvent<HTMLDivElement>) {
    const grab = pan.current;
    if (grab?.pointer === event.pointerId) {
      pan.current = null;
      if (grab.capture.hasPointerCapture(event.pointerId)) grab.capture.releasePointerCapture(event.pointerId);
      setPanning(false);
      return;
    }
    const trackGesture = headerDrag.current;
    if (trackGesture?.pointer === event.pointerId) {
      endHeader(event, trackGesture);
      return;
    }
    const gesture = drag.current;
    if (gesture?.pointer !== event.pointerId) return;
    drag.current = null;
    if (gesture.capture.hasPointerCapture(event.pointerId)) gesture.capture.releasePointerCapture(event.pointerId);
    if (!brushArmed || event.type !== 'pointerup') return;
    const hit = gridPointerPosition(event, true);
    if (hit) void applyBrush(selectionRange({ anchor: gesture.anchor, focus: visiblePosition(hit) }));
  }

  async function openCellTools(anchor: HTMLElement, x: number, y: number) {
    const picked = visiblePosition({ row: Number(anchor.dataset.row), column: Number(anchor.dataset.column) });
    const rect = anchor.getBoundingClientRect();
    if (composing.current || editor.busy) return;
    const request = ++contextRequest.current;
    if (!await commitDraft()) return;
    if (request !== contextRequest.current || displayedSheet.current !== sheet.id || !anchor.isConnected) return;
    closeCellMenu();
    setQuickText(null);
    const inside = containsPosition(range, picked);
    if (!inside) {
      preventReveal.current = true;
      setSelection(selectionAt(picked));
    }
    setQuickCell({ sheetId: sheet.id, anchor, x: x - rect.left, y: y - rect.top, current: picked,
      range: inside ? rangeLabel : excelAddress(picked), generation: editor.currentGeneration() });
  }

  function onCellContextMenu(event: MouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    const anchor = target.closest<HTMLElement>('td[data-row][data-column]');
    if (!anchor || target.closest('button') || !event.currentTarget.contains(anchor)) return;
    event.preventDefault();
    void openCellTools(anchor, event.clientX, event.clientY);
  }

  function onComposerSelect(field: HTMLTextAreaElement) {
    const current = draftRef.current;
    const cell = current && gridCell(model, current.cell);
    const start = field.selectionStart;
    const end = field.selectionEnd;
    if (!current || current.source !== 'grid' || composing.current || editor.busy || start === end ||
      field !== field.ownerDocument.activeElement || !canWrite(current.cell, true) ||
      !!cell && !cell.richTextEditable && (cell.raw?.type !== 'blank' || !cell.editable) || excelScalar(current.value).type !== 'text') {
      setQuickText(null);
      return;
    }
    const value = draftText(current.value);
    const { start: textStart, end: textEnd } = composerEditRange(current.value, start, end, '');
    if (textEnd <= textStart || !isExcelTextBoundary(value, textStart) || !isExcelTextBoundary(value, textEnd)) {
      setQuickText(null);
      return;
    }
    setQuickText({ sheetId: sheet.id, field, cell: current.cell, value: current.value, start: textStart, end: textEnd,
      anchorStart: start, anchorEnd: end, backwards: field.selectionDirection === 'backward', generation: editor.currentGeneration() });
  }

  function quickStyle(position: ExcelPosition, selected?: QuickText): ExcelQuickToolStyle {
    const cell = gridCell(model, position);
    const style = cell?.style;
    let offset = 0;
    const runs = selected && draftRef.current?.original === selected.value ? cell?.richText?.filter(run => {
      const start = offset;
      offset += run.text.length;
      return start < selected.end && offset > selected.start;
    }) : undefined;
    const font = runs?.[0];
    return {
      bold: runs?.length ? runs.every(run => run.bold ?? style?.bold) : !!style?.bold,
      family: font?.fontFamily ?? style?.fontFamily ?? document.defaultFontFamily ?? 'Microsoft YaHei',
      points: Math.round((font?.fontSize ?? style?.fontSize ?? document.defaultFontSize ?? DEFAULT_EXCEL_FONT_SIZE) * 75) / 100,
      textColor: font?.color ?? style?.color, fillColor: style?.fill,
    };
  }

  async function applyCellTool(format: Omit<ExcelFormatPatch, 'range'>) {
    if (!currentQuickCell || editor.busy || composing.current || currentQuickCell.generation !== editor.currentGeneration() ||
      guardKnown(range) || guardHidden(range)) return;
    const request = contextRequest.current;
    if (await command('format', currentQuickCell.sheetId, { range: currentQuickCell.range, ...format }) &&
      contextRequest.current === request) closeQuickTools(true);
  }

  async function applyTextTool(format: ExcelTextFormat) {
    const current = draftRef.current;
    const captured = quickText;
    if (!captured || !current || current.source !== 'grid' || current.value !== captured.value ||
      captured.sheetId !== sheet.id || !sameExcelPosition(current.cell, captured.cell) ||
      editor.currentGeneration() !== captured.generation) return;
    await saveRichDraft(current, draftText(current.value), { range: captured, format });
  }

  async function doubleClick(target: HTMLElement) {
    if (target.closest('button') || composing.current || editor.busy) return;
    const header = gridHeaderPosition(target);
    if (header) {
      void autoFit(header.axis, [header.index]);
      return;
    }
    const cell = target.closest<HTMLElement>('td[data-row][data-column]');
    if (!cell) return;
    const position = { row: Number(cell.dataset.row), column: Number(cell.dataset.column) };
    const previous = draftRef.current;
    if (previous && !sameExcelPosition(previous.cell, position) && !await commitDraft()) return;
    if (beginDraft(position, 'grid')) {
      setSelection(selectionAt(position));
      focusGrid();
    }
  }

  function validateChanges(changes: ExcelChange[]) {
    for (const change of changes) {
      const position = parseExcelAddress(change.address);
      if (position && (sheet.hiddenRows.includes(position.row) || sheet.hiddenColumns.includes(position.column))) {
        setNotice('本次操作会写入隐藏的行或列，未提交。');
        return false;
      }
      if (position && !viewport.knowsCell(position)) {
        setNotice('本次操作涉及尚未载入的单元格，未提交。');
        return false;
      }
      if (!position || !canWrite(position)) {
        setNotice(change.address + ' 不在可编辑区域内，未提交本次操作。');
        return false;
      }
    }
    return true;
  }

  async function pasteText(text: string) {
    if (!text || !sheetWritable || editor.busy || !await commitDraft()) return;
    try {
      const changes = excelPasteChanges(text, { row: range.top, column: range.left });
      if (!validateChanges(changes)) return;
      const result = await editor.action('setCells', sheet.id, { cells: changes });
      if (!result) return;
      const last = parseExcelAddress(changes.at(-1)!.address)!;
      const anchor = { row: range.top, column: range.left };
      const next = { anchor, focus: last };
      setSelection(next, selectionRange(next));
      setNotice('');
      focusGrid();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  }

  function copyText() {
    if (rangeCellCount(range) > MAX_EXCEL_ACTION_CELLS) {
      setNotice('选区超出单次复制上限。');
      return null;
    }
    if (guardKnown(range) || guardHidden(range)) return null;
    const rows: string[][] = [];
    for (let row = range.top; row <= range.bottom; row++) {
      const values: string[] = [];
      for (let column = range.left; column <= range.right; column++)
        values.push(excelCellInput(gridCell(model, { row, column })));
      rows.push(values);
    }
    setNotice('');
    return encodeExcelTsv(rows);
  }

  function makeClip(cutting: boolean): SelectedClipboard | null {
    if (cutting && !sheetWritable) return null;
    const text = copyText();
    if (text === null) return null;
    let hasFormula = false;
    for (let row = range.top; row <= range.bottom && !hasFormula; row++) {
      for (let column = range.left; column <= range.right; column++) {
        if (gridCell(model, { row, column })?.formula != null) { hasFormula = true; break; }
      }
    }
    return { id: crypto.randomUUID(), sheetId: sheet.id, range, generation: editor.currentGeneration(), cutting, text, hasFormula };
  }

  function onClipboardWrite(event: ClipboardEvent<HTMLTextAreaElement>, cutting: boolean) {
    if (draftRef.current) return;
    event.preventDefault();
    if (editor.busy || composing.current) return;
    const selectedClip = makeClip(cutting);
    if (!selectedClip) return;
    event.clipboardData.setData('text/plain', selectedClip.text);
    event.clipboardData.setData(selectionMime, selectedClip.id);
    setClip(selectedClip);
  }

  async function menuCopy(cutting: boolean) {
    if (!await commitDraft()) return;
    const selectedClip = makeClip(cutting);
    if (!selectedClip) return;
    try {
      try {
        await navigator.clipboard.write([new ClipboardItem({
          'text/plain': new Blob([selectedClip.text], { type: 'text/plain' }),
          [webSelectionMime]: new Blob([selectedClip.id], { type: selectionMime }),
        })]);
        setClip(selectedClip);
      } catch {
        await navigator.clipboard.writeText(selectedClip.text);
        setClip({ ...selectedClip, localOnly: true });
      }
      focusGrid();
    } catch {
      setNotice('无法写入系统剪贴板，可以在网格中使用复制或剪切快捷键。');
    }
  }

  async function pasteSelection(selectedClip: SelectedClipboard) {
    if (editor.busy || !sheetWritable || !await commitDraft()) return;
    if (selectedClip.generation !== editor.currentGeneration()) {
      setNotice('工作簿已修改，请重新复制或剪切选区。');
      return;
    }
    if (selectedClip.sheetId !== sheet.id) {
      if (selectedClip.cutting) setNotice('请在原工作表内粘贴剪切后的选区。');
      else if (selectedClip.hasFormula) setNotice('含公式的选区需在同一工作表内粘贴。');
      else await pasteText(selectedClip.text);
      return;
    }
    const anchor = { row: range.top, column: range.left };
    const focus = {
      row: anchor.row + selectedClip.range.bottom - selectedClip.range.top,
      column: anchor.column + selectedClip.range.right - selectedClip.range.left,
    };
    if (focus.row > EXCEL_ROWS || focus.column > EXCEL_COLUMNS) {
      setNotice('粘贴选区超出当前可编辑范围。');
      return;
    }
    const next = { anchor, focus };
    const destination = selectionRange(next);
    if (guardKnown(selectedClip.range) || guardKnown(destination) || guardHidden(selectedClip.range) || guardHidden(destination)) return;
    const result = await editor.action(selectedClip.cutting ? 'moveCells' : 'copyCells', sheet.id, {
      source: excelRangeAddress(selectedClip.range), target: excelAddress(anchor),
    });
    if (!result) return;
    const overlapsSource = destination.top <= selectedClip.range.bottom && destination.bottom >= selectedClip.range.top &&
      destination.left <= selectedClip.range.right && destination.right >= selectedClip.range.left;
    if (selectedClip.cutting) completedCut.current = selectedClip.id;
    setClip(selectedClip.cutting || overlapsSource ? null : { ...selectedClip, generation: result.generation });
    setSelection(next, destination);
    setNotice('');
    focusGrid();
  }

  function pasteClipboard(text: string, id = '') {
    if (id && completedCut.current === id) {
      setNotice('该剪切选区已移动。');
      return;
    }
    if (id && clip?.id === id && clip.text === text) return pasteSelection(clip);
    return pasteText(text);
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (draftRef.current) return;
    event.preventDefault();
    const id = event.clipboardData.getData(selectionMime) || event.clipboardData.getData(webSelectionMime);
    void pasteClipboard(event.clipboardData.getData('text/plain'), id);
  }

  async function menuPaste() {
    if (editor.busy || composing.current) return;
    try {
      const items = await navigator.clipboard.read().catch(() => []);
      for (const item of items) {
        if (!item.types.includes('text/plain')) continue;
        const mime = item.types.find(type => type === selectionMime || type === webSelectionMime);
        const id = mime ? await item.getType(mime).then(blob => blob.text()) : '';
        await pasteClipboard(await item.getType('text/plain').then(blob => blob.text()), id);
        return;
      }
      await pasteClipboard(await navigator.clipboard.readText());
    } catch {
      setNotice('无法读取系统剪贴板，可以在网格中使用粘贴快捷键。');
    }
  }

  async function clearSelection() {
    if (!sheetWritable || editor.busy || !await commitDraft()) return;
    if (rangeCellCount(range) > MAX_EXCEL_ACTION_CELLS) {
      setNotice('选区超出单次清除上限。');
      return;
    }
    const changes: ExcelChange[] = [];
    for (let row = range.top; row <= range.bottom; row++)
      for (let column = range.left; column <= range.right; column++)
        changes.push({ address: excelAddress({ row, column }), type: 'blank', value: '' });
    if (validateChanges(changes)) {
      await editor.action('setCells', sheet.id, { cells: changes });
      focusGrid();
    }
  }

  async function command(kind: ExcelActionKind, target?: string, args?: object) {
    if (composing.current || editor.busy) return null;
    if (kind === 'discard') {
      if (composing.current || editor.busy) return null;
      const result = await editor.action(kind);
      if (result) {
        updateDraft(null);
        setNotice('');
      }
      return result;
    }
    if (!await commitDraft()) return null;
    if (kind === 'format' && target && args && 'range' in args) return formatCells(target, args as ExcelFormatPatch);
    if (kind === 'fill' && args && 'source' in args && 'target' in args) {
      const source = parseExcelRange(String(args.source));
      const destination = parseExcelRange(String(args.target));
      if (source && (guardKnown(source) || guardHidden(source)) || destination && (guardKnown(destination) || guardHidden(destination))) return null;
    }
    return editor.action(kind, target, args);
  }

  function onEditorKey(event: KeyboardEvent<HTMLTextAreaElement>, source: Draft['source']) {
    if (isComposingKey(event) || composing.current || editor.busy) return;
    if (source === 'grid' && (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) && !draftRef.current) {
      const anchor = scroll.current?.ownerDocument.getElementById(gridId + '-' + address);
      if (anchor) {
        event.preventDefault();
        const rect = anchor.getBoundingClientRect();
        void openCellTools(anchor, rect.left + 5, rect.bottom);
      }
      return;
    }
    if (source === 'grid' && event.key === 'F6' && quickText) {
      const first = event.currentTarget.ownerDocument.getElementById(gridId + '-quick-text')?.querySelector<HTMLElement>('button');
      if (first) { event.preventDefault(); first.focus({ preventScroll: true }); }
      return;
    }
    if (event.key === ' ' && source === 'grid' && !draftRef.current && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      if (!space.current) space.current = { used: false };
      return;
    }
    if (event.key === 'ArrowDown' && event.altKey && !event.metaKey && !event.ctrlKey) {
      const cell = scroll.current?.ownerDocument.getElementById(gridId + '-' + address);
      const filter = cell?.querySelector<HTMLButtonElement>('.excel-grid-filter');
      const dropdown = cell?.querySelector<HTMLButtonElement>('[data-excel-validation]');
      if (filter || dropdown) {
        event.preventDefault();
        event.stopPropagation();
        if (filter) void openFilter(active.column, filter);
        else if (dropdown) openValidation(dropdown);
        return;
      }
    }
    if (event.key === 'Enter' && event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      event.stopPropagation();
      const node = event.currentTarget;
      const current = draftRef.current;
      const value = current?.value ?? node.value;
      const start = node.selectionStart ?? value.length;
      const end = node.selectionEnd ?? start;
      const next = value.slice(0, start) + '\n' + value.slice(end);
      if (current) updateDraft({ ...current, value: next }, composerEditRange(value, start, end, 'insertLineBreak'));
      else if (!beginDraft(active, source, next)) return;
      requestAnimationFrame(() => node.setSelectionRange(start + 1, start + 1));
      return;
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      if (draftRef.current) void commitDraft(true).then(ok => { if (ok) focusGrid(); });
      return;
    }
    const retained = draftRef.current;
    if (source === 'grid' && retained?.postFormatGeneration === editor.currentGeneration() &&
      (event.ctrlKey || event.metaKey) && !event.altKey && ['z', 'y'].includes(event.key.toLowerCase())) {
      event.preventDefault();
      event.stopPropagation();
      const redo = event.key.toLowerCase() === 'y' || event.shiftKey;
      if (redo ? editor.canRedo : editor.canUndo) void editor.action(redo ? 'redo' : 'undo').then(result => {
        if (!result || draftRef.current !== retained) return;
        updateDraft(null);
        closeQuickTools(true);
      });
      return;
    }
    if (draftRef.current) {
      if (event.key === 'Escape') {
        event.preventDefault();
        updateDraft(null);
        focusGrid();
      } else if ((event.key === 'Enter' && !event.altKey) || event.key === 'Tab') {
        event.preventDefault();
        const next = event.key === 'Tab' ? event.shiftKey ? 'left' : 'right' : event.shiftKey ? 'up' : 'down';
        void commitDraft().then(ok => {
          if (ok) {
            move(next, false);
            focusGrid();
          }
        });
      }
      return;
    }
    if (event.key === 'Escape' && headerDrag.current) {
      event.preventDefault();
      const gesture = headerDrag.current;
      headerDrag.current = null;
      if (gesture.capture.hasPointerCapture(gesture.pointer)) gesture.capture.releasePointerCapture(gesture.pointer);
      setAxisGuide(null);
      return;
    }
    if (event.key === ' ' && !event.altKey && (event.shiftKey || event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      const block = selectedAxisBlock(range, event.shiftKey ? 'row' : 'column');
      setAxisBlock({ ...block, anchor: block.start });
      return;
    }
    if (brushArmed && (event.key === 'Escape' || event.key === 'Enter')) {
      event.preventDefault();
      if (event.key === 'Escape') clearBrush();
      else void applyBrush(range);
      return;
    }
    if (event.key === 'Escape' && clip?.cutting) {
      event.preventDefault();
      completedCut.current = clip.id;
      setClip(null);
      return;
    }
    const direction = directions[event.key];
    if (direction && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      move(direction, event.shiftKey);
    } else if (event.key === 'Enter' || event.key === 'F2') {
      event.preventDefault();
      beginDraft(active, 'grid');
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      void clearSelection();
    } else if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 'z' || key === 'y') {
        event.preventDefault();
        const redo = key === 'y' || event.shiftKey;
        if (redo ? editor.canRedo : editor.canUndo) void command(redo ? 'redo' : 'undo');
      }
    }
  }

  function onInput(field: HTMLTextAreaElement, source: Draft['source']) {
    const current = draftRef.current;
    const captured = richInput.current;
    richInput.current = null;
    const value = field.value;
    if (current) updateDraft({ ...current, value, source }, captured?.draft === current && captured.field === field ? captured.input : undefined);
    else beginDraft(active, source, value);
  }

  const inputEvents = (source: Draft['source']) => ({
    onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => onInput(event.currentTarget, source),
    onCompositionStart: () => {
      composing.current = true;
      if (!draftRef.current) beginDraft(active, source, source === 'grid' ? '' : undefined);
      else updateDraft(draftRef.current);
    },
    onCompositionEnd: (event: React.CompositionEvent<HTMLTextAreaElement>) => {
      composing.current = false;
      onInput(event.currentTarget, source);
    },
    onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => onEditorKey(event, source),
    onKeyUp: (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key !== ' ' || !space.current) return;
      const wasPan = space.current.used;
      space.current = null;
      if (!wasPan && !draftRef.current) beginDraft(active, 'grid', ' ');
    },
    onBlur: () => { space.current = null; },
  });

  async function insertTracks(axis: ExcelAxis, after: boolean, single = false) {
    if (!sheetWritable || editor.busy || composing.current || !await commitDraft()) return false;
    const first = axis === 'row' ? range.top : range.left;
    const last = axis === 'row' ? range.bottom : range.right;
    const start = after ? last + 1 : first;
    const count = single ? 1 : last - first + 1;
    const limit = axis === 'row' ? EXCEL_ROWS : EXCEL_COLUMNS;
    if (start + count - 1 > limit) {
      setNotice('插入位置超出当前可编辑区域。');
      return false;
    }
    const result = await editor.action(axis === 'row' ? 'insertRows' : 'insertColumns', sheet.id, { start, count });
    if (!result) return false;
    const position = axis === 'row' ? { ...active, row: start } : { ...active, column: start };
    const selected = selectionAt(position);
    setSelection(selected, selectionRange(selected));
    setNotice('');
    focusGrid();
    return true;
  }

  async function reorderAxis(axis: ExcelAxis, target: number, mode: ExcelAxisMode, block = view.axis?.axis === axis
    ? view.axis : selectedAxisBlock(range, axis)) {
    if (!sheetWritable || editor.busy || composing.current) return false;
    const limit = axis === 'row' ? EXCEL_ROWS : EXCEL_COLUMNS;
    const destination = axisDestination(block, target, mode, limit);
    if (destination === null) {
      if (mode === 'swap' && target !== block.start) setNotice('交换需要两个分开的等长区域，且都在当前视图内。');
      else if (mode === 'move' && (target < 1 || target > limit + 1)) setNotice('移动目标超出当前视图。');
      return false;
    }
    if (!await commitDraft()) return false;
    const result = await editor.action('reorderAxis', sheet.id, { axis, start: block.start, count: block.count, target, mode });
    if (!result) return false;
    const updated = result.content.sheets.find(item => item.id === sheet.id);
    setAxisBlock({ ...block, start: destination, anchor: destination }, updated);
    setNotice('');
    focusGrid();
    return true;
  }

  async function startSort(descending?: boolean) {
    const owner = scroll.current?.ownerDocument;
    if (!owner || !sheetWritable || editor.busy || composing.current) return;
    if (view.axis) { setNotice('请选择要排序的单元格区域。'); return; }
    const draft = draftRef.current;
    const read = (row: number, column: number) => {
      const current = gridCell(model, { row, column });
      if (!draft || draft.value === draft.original || !sameExcelPosition(draft.cell, { row, column })) return current;
      const raw = excelScalar(draft.value);
      return { ...current, row, column, raw, text: raw.value, numeric: raw.type === 'number' };
    };
    const explicit = rangeCellCount(range) > 1;
    const target = explicit ? range : inferTableRange(active, read, EXCEL_ROWS, EXCEL_COLUMNS, true);
    if (!target || target.bottom <= target.top || rangeCellCount(target) > MAX_EXCEL_SORT_CELLS) {
      setNotice('请选择边界明确、至少包含两行的排序区域。区域过大时请缩小范围。');
      return;
    }
    const vicinity = {
      top: explicit ? target.top : Math.max(1, target.top - 1), bottom: explicit ? target.bottom : Math.min(EXCEL_ROWS, target.bottom + 1),
      left: Math.max(1, target.left - 1), right: Math.min(EXCEL_COLUMNS, target.right + 1),
    };
    if ((!explicit && guardKnown(vicinity)) || guardHidden(target)) return;
    if (!hasClearSortSides(target, read, EXCEL_COLUMNS)) {
      setNotice('排序区域两侧存在相邻数据，请选中每条记录的完整列。');
      return;
    }
    const header = viewport.known({ ...target, bottom: target.top }) ? quickSortHeader(target, read) : undefined;
    if (descending !== undefined && header === undefined) {
      setNotice('无法确定选区首行是不是标题。请使用自定义排序确认。');
      return;
    }
    if (!await commitDraft() || displayedSheet.current !== sheet.id) return;
    if (descending === undefined) {
      const labels = new Map<number, string>();
      for (let column = target.left; column <= target.right; column++) {
        const raw = read(target.top, column)?.raw;
        if (raw?.type === 'text' && raw.value.trim()) labels.set(column, raw.value.trim());
      }
      setNotice('');
      setSortDialog({ sheetId: sheet.id, range: target, header, activeColumn: active.column, owner, labels });
    } else if (await editor.action('sort', sheet.id, { range: excelRangeAddress(target), keyColumn: active.column, descending, header, completeRecords: true })) {
      setNotice('');
      focusGrid();
    }
  }

  async function submitSort(args: ExcelSortRequest) {
    if (!sortDialog || sortDialog.sheetId !== sheet.id || editor.busy) return false;
    if (!await editor.action('sort', sheet.id, { ...args, completeRecords: true })) {
      const reason = editor.operationError();
      if (reason) throw new Error(reason);
      return false;
    }
    setSortDialog(null);
    setNotice('');
    sortDialog.owner.defaultView?.requestAnimationFrame(focusGrid);
    return true;
  }

  async function freezeFirstRow() {
    if (!sheetWritable || editor.busy || composing.current || !await commitDraft()) return;
    const rows = sheet.freeze?.rows === 1 ? 0 : 1;
    if (await editor.action('freeze', sheet.id, { rows, columns: sheet.freeze?.columns ?? 0 })) focusGrid();
  }

  async function switchSheet(next: string) {
    if (next === sheet.id) return true;
    if (composing.current || editor.busy || !await commitDraft()) return false;
    if (scrollFrame.current !== null) { cancelAnimationFrame(scrollFrame.current); scrollFrame.current = null; }
    filterRequest.current?.abort();
    abortFit();
    setSheetId(next);
    clearBrush();
    clearVisualEdit();
    setCellMenu(null);
    closeQuickTools();
    setAddressDraft(null);
    setNotice('');
    return true;
  }

  function expandFormula() {
    if (draftRef.current?.source !== 'bar') beginDraft(active, 'bar');
    setFormulaExpanded(true);
  }

  function startFormula(text: string) {
    if (!beginDraft(active, 'bar', text)) return;
    const formula = formulaBar.current;
    formula?.focus({ preventScroll: true });
    requestAnimationFrame(() => formula?.setSelectionRange(text.length - 1, text.length - 1));
  }

  async function addSheet(beforeSheetId?: string) {
    if (!document.structureEditable || editor.busy || composing.current) return false;
    const existing = new Set(document.sheets.map(item => item.name.toLowerCase()));
    let index = 1;
    while (existing.has('工作表' + index)) index++;
    const name = '工作表' + index;
    const result = await command('addSheet', undefined, { name, beforeSheetId });
    const added = result?.content.sheets.find(item => item.name === name);
    if (!beforeSheetId && added && await switchSheet(added.id)) requestAnimationFrame(focusGrid);
    return !!added;
  }

  return <>
    <div className="excel-daily-actions excel-ribbon-heading">
      <div className="excel-ribbon-tabs" role="tablist" aria-label="Excel 功能选项卡">
        {(Object.keys(ribbonTabs) as ExcelRibbonTab[]).map((tab, index, tabs) => <button type="button" key={tab} role="tab"
          id={gridId + '-ribbon-' + tab} aria-controls={gridId + '-commands'} aria-selected={ribbon === tab} tabIndex={ribbon === tab ? 0 : -1}
          onClick={() => setRibbon(tab)} onKeyDown={event => {
            const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length :
              event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
            if (next >= 0) {
              event.preventDefault();
              setRibbon(tabs[next]);
              event.currentTarget.ownerDocument.getElementById(gridId + '-ribbon-' + tabs[next])?.focus();
            }
          }}>{ribbonTabs[tab]}</button>)}
      </div>
    </div>
    <div className="excel-daily-actions" id={gridId + '-commands'} role="tabpanel" aria-labelledby={gridId + '-ribbon-' + ribbon}>
      {ribbon === 'view' && <button type="button" aria-pressed={sheet.freeze?.rows === 1} title="冻结或取消冻结首行"
        disabled={editor.busy || !sheetWritable || composing.current} onClick={() => void freezeFirstRow()}>冻结首行</button>}
      <ExcelDailyCommands key={sheet.id + ':' + ribbon} tab={ribbon} sheet={sheet} sheets={document.sheets} width={bounds.width}
        range={range} merge={gridMerge(model, active)} filterDefaultRange={rangeCellCount(range) === 1 ?
          filterTableRange ? excelRangeAddress(filterTableRange) : undefined : rangeLabel}
        cell={paintedCell} structureEditable={document.structureEditable === true}
        brush={{ armed: brushArmed, toggle: () => void toggleBrush() }}
        sort={descending => void startSort(descending)} customSort={() => void startSort()}
        defaultFontFamily={document.defaultFontFamily} defaultFontSize={document.defaultFontSize} themeColors={document.themeColors}
        toggleWrap={() => void toggleWrap()} clearContents={() => void clearSelection()} addSheet={addSheet}
        freezeFirst={() => void freezeFirstRow()}
        disabled={ribbonBusy || composing.current} colorBusy={editor.busy} execute={command} startFormula={startFormula}
        locate={applyAddress} notice={setNotice} autoFit={autoFit} insertTracks={insertTracks}
        axisSelection={view.axis} reorderAxis={reorderAxis} restoreGridFocus={focusGrid}/>
    </div>
    <div className="excel-daily-formula" role="group" aria-label="编辑栏">
      <input className="excel-daily-address" aria-label="单元格地址" value={addressDraft ?? rangeLabel}
        onFocus={event => { setAddressDraft(rangeLabel); event.currentTarget.select(); }}
        onChange={event => setAddressDraft(event.currentTarget.value)} onBlur={() => setAddressDraft(null)}
        onKeyDown={event => {
          if (isComposingKey(event)) return;
          if (event.key === 'Enter') {
            event.preventDefault();
            const value = event.currentTarget.value;
            void commitDraft().then(ok => { if (ok && applyAddress(value)) focusGrid(); });
          }
          if (event.key === 'Escape') {
            setAddressDraft(null);
            focusGrid();
          }
        }}/>
      <label htmlFor={gridId + '-formula'} title="公式与单元格内容">ƒx</label>
      <textarea ref={formulaBar} id={gridId + '-formula'} aria-label="公式与单元格内容"
        rows={formulaExpanded ? 3 : 1} data-expanded={formulaExpanded || undefined}
        value={formulaValue} readOnly={!canWrite(active, true) || editor.busy}
        {...inputEvents('bar')} onFocus={expandFormula} onClick={expandFormula}
        onBlur={() => { space.current = null; if (!draftRef.current) setFormulaExpanded(false); }}/>
      {draft && <div className="excel-formula-actions">
        <ToolbarTooltip label="应用输入" description="将输入应用到当前单元格。" anchor=".excel-daily-formula">{trigger =>
          <button {...trigger} type="button" className="excel-formula-action" aria-label="应用输入" disabled={editor.busy}
            onClick={() => void commitDraft().then(ok => { if (ok) focusGrid(); })}>✓</button>}
        </ToolbarTooltip>
        {rangeCellCount(range) > 1 && <ToolbarTooltip label="填入选区" description="将输入应用到整个选区，也可按 Ctrl+Enter。"
          anchor=".excel-daily-formula">{trigger =>
          <button {...trigger} type="button" disabled={editor.busy || composing.current}
            onClick={() => void commitDraft(true).then(ok => { if (ok) focusGrid(); })}>填入选区</button>}
        </ToolbarTooltip>}
        <ToolbarTooltip label="取消输入" description="取消这次编辑，恢复单元格内容。" anchor=".excel-daily-formula">{trigger =>
          <button {...trigger} type="button" className="excel-formula-action" aria-label="取消输入" disabled={editor.busy}
            onClick={() => { if (!composing.current) { updateDraft(null); focusGrid(); } }}>×</button>}
        </ToolbarTooltip>
      </div>}
    </div>
    {notice && <p className="excel-daily-notice" role="status">{notice}</p>}
    {viewportFailed && <p className="excel-daily-notice excel-viewport-error" role="status">
      部分单元格暂未载入。<button type="button" onClick={viewport.retry}>重试</button>
    </p>}
    <ExcelDailyGrid sheet={sheet} model={model} selection={range} axisSelection={view.axis} axisGuide={axisGuide}
      vertical={vertical} horizontal={horizontal} bounds={bounds} ready={viewport.displaysCell} panning={panning}
      paintFormat={paintFormat}
      defaultFontFamily={document.defaultFontFamily} defaultFontSize={document.defaultFontSize}
      sizing={{ disabled: !sheetWritable, before: commitDraft, notice: setNotice,
        skipPointer: () => !!space.current || editor.busy || composing.current, commit: resizeTracks, fit: autoFit }}
      filter={filterRange ? { row: filterRange.top, first: filterRange.left, last: filterRange.right, expanded: openMenu?.kind === 'filter' ? openMenu.column : undefined,
        run: (column, anchor) => void openFilter(column, anchor) } : undefined}
      validation={validation && canWrite(active) ? { expanded: openMenu?.kind === 'validation', run: openValidation } : undefined}
      cut={clip?.cutting && clip.sheetId === sheet.id && clip.generation === editor.generation ? clip.range : undefined}
      active={active} id={gridId} root={scroll}
      events={{ onPointerDown, onPointerMove, onPointerUp: onPointerEnd, onPointerCancel: onPointerEnd,
        onPointerLeave: event => { if (!event.currentTarget.hasPointerCapture(event.pointerId)) onPointerEnd(event); },
        onLostPointerCapture: onPointerEnd, onDoubleClick: event => doubleClick(event.target as HTMLElement), onContextMenu: onCellContextMenu, onScroll }}>
      <textarea className="excel-daily-composer" data-editing={draft?.source === 'grid' || undefined}
        aria-label={sheet.name + ' ' + address + ' 单元格输入'} aria-controls={gridId} rows={1}
        style={composerStyle} wrap={gridWrap ? 'soft' : 'off'}
        ref={input} value={draft?.source === 'grid' ? draft.value : ''} readOnly={!canWrite(active, true) || editor.busy}
        {...inputEvents('grid')} onCopy={event => onClipboardWrite(event, false)}
        onCut={event => onClipboardWrite(event, true)} onPaste={onPaste}/>
    </ExcelDailyGrid>
    {currentQuickCell && <ExcelQuickTools
      key={contextRequest.current} id={gridId + '-quick-cell'} anchor={currentQuickCell.anchor} mode="cell" style={quickStyle(currentQuickCell.current)}
      point={() => {
        const rect = currentQuickCell.anchor.getBoundingClientRect();
        const grid = scroll.current?.getBoundingClientRect();
        if (!grid || rect.bottom <= grid.top || rect.top >= grid.bottom || rect.right <= grid.left || rect.left >= grid.right) return null;
        const y = rect.top + currentQuickCell.y;
        return { x: rect.left + currentQuickCell.x, top: y, bottom: y };
      }} themeColors={document.themeColors}
      disabled={!sheetWritable || editor.busy || composing.current} close={closeQuickTools} format={patch => void applyCellTool(patch)}
      commands={{
        mergeDisabled: rangeCellCount(range) < 2,
        merge: () => {
          if (editor.busy || composing.current || currentQuickCell.generation !== editor.currentGeneration() ||
            guardKnown(range) || guardHidden(range)) return;
          const request = contextRequest.current;
          void command('merge', currentQuickCell.sheetId, { range: currentQuickCell.range }).then(result => {
            if (result && contextRequest.current === request) closeQuickTools(true);
          });
        },
        copy: () => { closeQuickTools(true); void menuCopy(false); }, cut: () => { closeQuickTools(true); void menuCopy(true); },
        paste: () => { closeQuickTools(true); void menuPaste(); },
        pasteInternal: clip?.localOnly ? () => { closeQuickTools(true); void pasteSelection(clip); } : undefined,
        clear: () => { closeQuickTools(true); void clearSelection(); },
      }}/>}
    {sortDialog?.sheetId === sheet.id && <ExcelSortDialog owner={sortDialog.owner} range={sortDialog.range}
      initialColumn={sortDialog.activeColumn} initialHeader={sortDialog.header} headerLabel={column => sortDialog.labels.get(column)}
      onApply={submitSort} onCancel={() => setSortDialog(null)} restoreFocus={() => {
        const group = sortDialog.owner.getElementById(gridId + '-commands');
        const collapsed = group?.querySelector<HTMLButtonElement>('[data-ribbon-group="排序"][data-collapsed] .excel-ribbon-group-trigger');
        if (collapsed?.getClientRects().length) collapsed.focus({ preventScroll: true });
        else focusGrid();
      }}/>}
    {quickText?.sheetId === sheet.id && quickText.generation === editor.generation && draft?.source === 'grid' && !currentQuickCell &&
      <ExcelQuickTools id={gridId + '-quick-text'} anchor={quickText.field} mode="text" style={quickStyle(quickText.cell, quickText)}
        point={() => excelTextSelectionBox(quickText.field, quickText.anchorStart, quickText.anchorEnd, quickText.backwards)}
        themeColors={document.themeColors} disabled={editor.busy || composing.current} close={closeQuickTools} format={patch => void applyTextTool(patch)}/>}
    {openMenu?.kind === 'filter' && openFilterColumn && <ExcelFilterMenu key={sheet.id + ':' + openMenu.column}
      column={openFilterColumn} anchor={openMenu.anchor} disabled={!sheet.filter?.editable || openFilterColumn.complete === false || editor.busy}
      close={closeCellMenu} apply={applyFilter}/>}
    {openMenu?.kind === 'validation' && openMenu.address === address && validation && <ExcelValidationMenu key={sheet.id + ':' + address}
      address={address} rule={validation} anchor={openMenu.anchor} disabled={editor.busy} close={closeCellMenu} choose={chooseValidation}/>}
    <ExcelWorksheetStrip sheets={document.sheets} selected={sheet.id} editable={document.structureEditable === true}
      busy={ribbonBusy || composing.current} gridId={gridId} switchSheet={switchSheet} addSheet={addSheet} action={command} zoom={view.zoom} changeZoom={changeZoom}/>
  </>;
}
