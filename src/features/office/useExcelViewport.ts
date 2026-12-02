import { useCallback, useMemo, useRef, useState } from 'react';
import type { ExcelDailySheet, ExcelEditorModel, ExcelViewport } from './excelDailyTypes';
import type { ExcelPosition, ExcelRange } from './excelSelection';
import { EXCEL_COLUMNS, EXCEL_PREVIEW_COLUMNS, EXCEL_PREVIEW_ROWS, EXCEL_ROWS, type ExcelTrack } from './excelVirtualGeometry';

const TILE_ROWS = 96;
const TILE_COLUMNS = 32;
const MAX_CACHED_WINDOWS = 32;
const origin = '1,1';
const start = (index: number, size: number) => Math.floor((index - 1) / size) * size + 1;
const base = (range: ExcelRange) => range.bottom <= EXCEL_PREVIEW_ROWS && range.right <= EXCEL_PREVIEW_COLUMNS;

function requestRange(key: string): ExcelRange {
  const [top, left] = key.split(',').map(Number);
  return { top, left, bottom: Math.min(EXCEL_ROWS, top + TILE_ROWS - 1), right: Math.min(EXCEL_COLUMNS, left + TILE_COLUMNS - 1) };
}

function groupedRequests(keys: string[]) {
  const pending = new Set(keys);
  const groups: { keys: string[]; range: ExcelRange }[] = [];
  for (const key of keys) {
    if (!pending.delete(key)) continue;
    const range = requestRange(key);
    const group = [key];
    const right = range.top + ',' + (range.left + TILE_COLUMNS);
    if (pending.delete(right)) group.push(right);
    const below = group.map(item => {
      const tile = requestRange(item);
      return (tile.top + TILE_ROWS) + ',' + tile.left;
    });
    if (below.every(item => pending.has(item))) {
      for (const item of below) { pending.delete(item); group.push(item); }
    }
    const last = requestRange(group.at(-1)!);
    groups.push({ keys: group, range: { ...range, bottom: last.bottom, right: last.right } });
  }
  return groups;
}

export function excelViewportKey(rows: ExcelTrack[], columns: ExcelTrack[], ...pinned: ExcelPosition[]) {
  const result = new Set([origin]);
  const rowBands = new Set(rows.map(row => start(row.index, TILE_ROWS)));
  const columnBands = new Set(columns.map(column => start(column.index, TILE_COLUMNS)));
  for (const row of rowBands) for (const column of columnBands) {
    const key = row + ',' + column;
    if (!base(requestRange(key))) result.add(key);
  }
  for (const { row, column } of pinned) {
    if (row > EXCEL_PREVIEW_ROWS || column > EXCEL_PREVIEW_COLUMNS) result.add(start(row, TILE_ROWS) + ',' + start(column, TILE_COLUMNS));
  }
  return [...result].join('|');
}

type Cache = Map<string, ExcelViewport>;
type Geometry = Pick<ExcelViewport, 'widths' | 'heights' | 'defaultWidth' | 'defaultHeight' | 'freeze'> & {
  hiddenRows: Set<number>; hiddenColumns: Set<number>; manualRows: Set<number>;
};

function rememberGeometry(previous: Geometry | undefined, windows: ExcelViewport[]): Geometry {
  const source = windows[0];
  const heights = { ...previous?.heights };
  const widths = { ...previous?.widths };
  const hiddenRows = new Set(previous?.hiddenRows);
  const hiddenColumns = new Set(previous?.hiddenColumns);
  const manualRows = new Set(previous?.manualRows);
  for (const window of windows) {
    Object.assign(heights, window.heights);
    Object.assign(widths, window.widths);
    for (const index of window.hiddenRows) hiddenRows.add(index);
    for (const index of window.hiddenColumns) hiddenColumns.add(index);
    for (const index of window.manualRows ?? []) manualRows.add(index);
  }
  return { heights, widths, hiddenRows, hiddenColumns, manualRows, defaultHeight: source?.defaultHeight ?? previous?.defaultHeight,
    defaultWidth: source?.defaultWidth ?? previous?.defaultWidth, freeze: source?.freeze ?? previous?.freeze };
}

export function useExcelViewport(sheet: ExcelDailySheet, editor: ExcelEditorModel, previousGeneration?: number) {
  const [cache, setCache] = useState<Cache>(() => new Map());
  const [failure, setFailure] = useState<{ scope: string; requests: string }>();
  const [retry, setRetry] = useState(0);
  const cacheRef = useRef(cache);
  const geometry = useRef(new Map<string, Geometry>());
  const scope = `${sheet.id}/${editor.generation}/${editor.revision}/`;
  const request = editor.viewport;
  const previousScope = previousGeneration === undefined || previousGeneration === editor.generation
    ? undefined : sheet.id + '/' + previousGeneration + '/' + editor.revision + '/';
  const windows = useMemo(() => {
    const result = new Map<string, ExcelViewport>();
    for (const [key, window] of cache) if (key.startsWith(scope)) result.set(key.slice(scope.length), window);
    return result;
  }, [cache, scope]);

  const earlierWindows = useMemo(() => {
    const result = new Map<string, ExcelViewport>();
    if (previousScope) {
      for (const [key, window] of cache) {
        if (key.startsWith(previousScope)) result.set(key.slice(previousScope.length), window);
      }
    }
    return result;
  }, [cache, previousScope, scope]);

  const load = useCallback((requests: string) => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const keys = requests.split('|').filter(key => !cacheRef.current.has(scope + key));
      if (!keys.length) { setFailure(previous => previous?.scope === scope ? undefined : previous); return; }
      const responses = await Promise.allSettled(groupedRequests(keys).map(async group =>
        [group.keys, await request({ sheetId: sheet.id, ...group.range }, controller.signal)] as const));
      if (controller.signal.aborted) return;
      const next = new Map(cacheRef.current);
      for (const wanted of requests.split('|')) {
        const key = scope + wanted;
        const current = next.get(key);
        if (current) { next.delete(key); next.set(key, current); }
      }
      const loaded: ExcelViewport[] = [];
      for (const response of responses) {
        if (response.status !== 'fulfilled' || !response.value[1]) continue;
        const [ids, page] = response.value;
        loaded.push(page);
        for (const id of ids) next.set(scope + id, page!);
      }
      if (loaded.length) {
        const former = geometry.current.get(scope) ?? (previousScope ? geometry.current.get(previousScope) : undefined);
        for (const key of geometry.current.keys()) {
          if (key.startsWith(sheet.id + '/') && key !== scope && key !== previousScope) geometry.current.delete(key);
        }
        geometry.current.delete(scope);
        geometry.current.set(scope, rememberGeometry(former, loaded));
        while (geometry.current.size > 8) geometry.current.delete(geometry.current.keys().next().value!);
      }
      const currentTiles = new Set(requests.split('|').map(key => scope + key));
      for (const key of next.keys()) {
        if (next.size <= MAX_CACHED_WINDOWS) break;
        if (!currentTiles.has(key)) next.delete(key);
      }
      cacheRef.current = next;
      setCache(next);
      setFailure(responses.some(result => result.status === 'rejected') ? { scope, requests } : undefined);
    }, retry ? 10 : 30);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [request, sheet.id, scope, previousScope, retry]);

  const data = useMemo(() => {
    const source = geometry.current.get(scope);
    const prior = [...geometry.current.entries()].find(([key]) => key.startsWith(sheet.id + '/'))?.[1];
    const defaultWidth = source?.defaultWidth ?? prior?.defaultWidth ?? 84;
    const defaultHeight = source?.defaultHeight ?? prior?.defaultHeight ?? 23;
    const merged = new Map(sheet.merges.map(merge => [merge.row + ',' + merge.column, merge]));
    const cells = new Map(sheet.cells.map(cell => [cell.row + ':' + cell.column, cell]));
    const previous = previousScope ? geometry.current.get(previousScope) : undefined;
    const widths = { ...previous?.widths, ...sheet.widths, ...source?.widths };
    const heights = { ...previous?.heights, ...sheet.heights, ...source?.heights };
    const manualRows = new Set([...(sheet.manualRows ?? []), ...(previous?.manualRows ?? []), ...(source?.manualRows ?? [])]);
    const hiddenRows = new Set([...sheet.hiddenRows, ...(previous?.hiddenRows ?? []), ...(source?.hiddenRows ?? [])]);
    const hiddenColumns = new Set([...sheet.hiddenColumns, ...(previous?.hiddenColumns ?? []), ...(source?.hiddenColumns ?? [])]);
    const blocked: ExcelViewport['merges'] = [];
    const retained = new Set([...earlierWindows].filter(([key]) => !windows.has(key)).map(([, page]) => page));
    for (const window of retained) {
      for (const merge of window.merges) {
        const address = merge.row + ',' + merge.column;
        if (!merged.has(address)) merged.set(address, merge);
      }
      for (const cell of window.cells) {
        if (cell.row > EXCEL_PREVIEW_ROWS || cell.column > EXCEL_PREVIEW_COLUMNS) cells.set(cell.row + ':' + cell.column, cell);
      }
      if (window.blocked) blocked.push(...window.blocked);
    }
    for (const window of new Set(windows.values())) {
      for (const merge of window.merges) merged.set(merge.row + ',' + merge.column, merge);
      for (const cell of window.cells) cells.set(cell.row + ':' + cell.column, cell);
      if (window.blocked) blocked.push(...window.blocked);
    }
    return { sheet: { ...sheet, cells: [...cells.values()], merges: [...merged.values()], widths, heights, manualRows: [...manualRows], hiddenRows: [...hiddenRows],
      hiddenColumns: [...hiddenColumns], freeze: source?.freeze ?? previous?.freeze ?? sheet.freeze, defaultWidth, defaultHeight }, defaultWidth, defaultHeight, blocked, cells };
  }, [sheet, windows, earlierWindows, scope, previousScope]);

  function known(range: ExcelRange) {
    if (base(range)) return true;
    for (let row = start(range.top, TILE_ROWS); row <= range.bottom; row += TILE_ROWS) {
      for (let column = start(range.left, TILE_COLUMNS); column <= range.right; column += TILE_COLUMNS) {
        if ((Math.min(range.bottom, row + TILE_ROWS - 1) > EXCEL_PREVIEW_ROWS ||
          Math.min(range.right, column + TILE_COLUMNS - 1) > EXCEL_PREVIEW_COLUMNS) && !windows.has(row + ',' + column)) return false;
      }
    }
    return true;
  }

  const knowsCell = useCallback((position: ExcelPosition) => position.row <= EXCEL_PREVIEW_ROWS && position.column <= EXCEL_PREVIEW_COLUMNS ||
    windows.has(start(position.row, TILE_ROWS) + ',' + start(position.column, TILE_COLUMNS)), [windows]);

  const displaysCell = useCallback((position: ExcelPosition) => knowsCell(position) ||
    earlierWindows.has(start(position.row, TILE_ROWS) + ',' + start(position.column, TILE_COLUMNS)), [earlierWindows, knowsCell]);
  return { ...data, known, knowsCell, displaysCell, load, loaded: (keys: string) => keys.split('|').every(key => windows.has(key)), failed: (key: string) => failure?.scope === scope && failure.requests === key,
    retry: () => setRetry(count => count + 1) };
}
