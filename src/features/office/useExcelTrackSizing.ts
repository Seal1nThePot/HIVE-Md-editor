import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';
import type { ExcelAxis, ExcelAxisBlock } from './excelDailyTypes';
import type { excelAxisView } from './excelVirtualGeometry';

type AxisView = ReturnType<typeof excelAxisView>;
type GridPointer = PointerEvent<HTMLDivElement>;

export type ExcelTrackSizing = {
  disabled?: boolean;
  skipPointer?: () => boolean;
  notice?: (message: string) => void;
  before?: () => boolean | Promise<boolean>;
  commit: (axis: ExcelAxis, start: number, end: number, size: number, pixels: number) => unknown;
  fit: (axis: ExcelAxis, indices?: number[]) => unknown;
};

export const MAX_DRAG_RESIZE_TRACKS = 100_000;
const MAX_COLUMN_WIDTH = 255;
const MAX_ROW_HEIGHT = 409;
const COLUMN_DIGIT_PIXELS = 7;
const COLUMN_PADDING = 5;

export function trackDimensions(axis: ExcelAxis, requestedPixels: number) {
  if (axis === 'row') {
    const size = Math.max(9, Math.min(MAX_ROW_HEIGHT, Math.round(requestedPixels * 75) / 100));
    return { size, pixels: size * 4 / 3 };
  }
  const pixels = Math.max(18, Math.min(MAX_COLUMN_WIDTH * COLUMN_DIGIT_PIXELS + COLUMN_PADDING, Math.round(requestedPixels)));
  const size = Math.ceil((pixels - COLUMN_PADDING) * 100 / COLUMN_DIGIT_PIXELS) / 100;
  return { size, pixels };
}

export function resizeBlock(axis: ExcelAxis, index: number, selection?: ExcelAxisBlock): ExcelAxisBlock {
  return selection?.axis === axis && index >= selection.start && index < selection.start + selection.count
    ? selection : { axis, start: index, count: 1 };
}

type Gesture = {
  pointer: number;
  grid: HTMLDivElement;
  block: ExcelAxisBlock;
  scale: number;
  initialPixels: number;
  initialPointer: number;
  initialEdge: number;
  minimum: number;
  latestPointer: number;
  moved: boolean;
  frame: number | null;
  removeCancel: () => void;
};

function divider(target: EventTarget | null) {
  return (target as Element | null)?.closest?.<HTMLElement>('[data-excel-resize-axis][data-excel-resize-index]') ?? null;
}

function coordinate(axis: ExcelAxis, event: GridPointer) {
  return axis === 'row' ? event.clientY : event.clientX;
}

export function bindResizeCancel(owner: Pick<Window, 'addEventListener' | 'removeEventListener'> | null, cancel: () => void) {
  if (!owner) return () => {};
  const escape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    cancel();
  };
  owner.addEventListener('keydown', escape, true);
  owner.addEventListener('blur', cancel);
  return () => {
    owner.removeEventListener('keydown', escape, true);
    owner.removeEventListener('blur', cancel);
  };
}

export function useExcelTrackSizing(sheetId: string, vertical: AxisView, horizontal: AxisView, bounds: { width: number; height: number },
  selection?: ExcelAxisBlock, sizing?: ExcelTrackSizing) {
  const active = useRef<Gesture | null>(null);
  const scope = useRef(sheetId);
  scope.current = sheetId;
  const suppressFit = useRef(0);
  const line = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const enabled = sizing != null && !sizing.disabled;

  function clear() {
    const gesture = active.current;
    active.current = null;
    if (!gesture) return;
    gesture.removeCancel();
    if (gesture.frame !== null) cancelAnimationFrame(gesture.frame);
    delete gesture.grid.dataset.excelResizing;
    if (line.current) line.current.hidden = true;
    if (measure.current) measure.current.hidden = true;
    if (gesture.grid.hasPointerCapture(gesture.pointer)) gesture.grid.releasePointerCapture(gesture.pointer);
  }

  useEffect(() => clear, [sheetId, horizontal.scale, enabled]);

  function start(event: GridPointer) {
    const handle = divider(event.target);
    if (!enabled || event.button !== 0 || !event.isPrimary || sizing.skipPointer?.() || !handle) return false;
    const axis = handle.dataset.excelResizeAxis as ExcelAxis;
    const index = Number(handle.dataset.excelResizeIndex);
    const view = axis === 'row' ? vertical : horizontal;
    const track = view.tracks.find(item => item.index === index);
    if (!track) return false;
    const header = handle.parentElement!.getBoundingClientRect();
    const frame = event.currentTarget.getBoundingClientRect();
    clear();
    active.current = {
      pointer: event.pointerId, grid: event.currentTarget, block: resizeBlock(axis, index, selection),
      scale: view.scale, initialPixels: view.axis.size(index), initialPointer: coordinate(axis, event),
      initialEdge: axis === 'row' ? header.bottom - frame.top : header.right - frame.left,
      minimum: track.frozen ? view.header : view.bodyOrigin, latestPointer: coordinate(axis, event), moved: false, frame: null,
      removeCancel: bindResizeCancel(event.currentTarget.ownerDocument.defaultView, clear),
    };
    event.preventDefault();
    return true;
  }

  function dimensions(gesture: Gesture, pointer: number) {
    return trackDimensions(gesture.block.axis, gesture.initialPixels + (pointer - gesture.initialPointer) / gesture.scale);
  }

  function paint(gesture: Gesture) {
    gesture.frame = null;
    const guide = line.current;
    const label = measure.current;
    if (!guide || !label || active.current !== gesture) return;
    const axis = gesture.block.axis;
    const row = axis === 'row';
    const { size, pixels } = dimensions(gesture, gesture.latestPointer);
    const endpoint = gesture.initialEdge + (pixels - gesture.initialPixels) * gesture.scale;
    const edge = Math.max(gesture.minimum, Math.min((row ? bounds.height : bounds.width) - 1, endpoint));
    const top = row ? Math.max(vertical.header, Math.min(bounds.height - 25, edge - 27)) : vertical.header + 5;
    const left = row ? horizontal.header + 5 : Math.max(horizontal.header, Math.min(bounds.width - 145, edge + 6));
    const position = row ? 'translateY(' + edge + 'px)' : 'translateX(' + edge + 'px)';
    guide.style.transform = position;
    label.style.transform = 'translate(' + left + 'px, ' + top + 'px)';
    label.textContent = (row ? '行高 ' + size + ' 磅' : '列宽 ' + size + ' 字符') + ' · ' + Math.round(pixels) + ' px';
    if (guide.hidden) {
      gesture.grid.dataset.excelResizing = axis;
      guide.dataset.axis = axis;
      guide.hidden = false;
      label.hidden = false;
    }
  }

  function move(event: GridPointer) {
    const gesture = active.current;
    if (!gesture || gesture.pointer !== event.pointerId) return false;
    gesture.latestPointer = coordinate(gesture.block.axis, event);
    if (!gesture.moved) {
      if (Math.abs(gesture.latestPointer - gesture.initialPointer) < 3) return true;
      if (!gesture.grid.hasPointerCapture(gesture.pointer)) gesture.grid.setPointerCapture(gesture.pointer);
      gesture.moved = true;
    }
    if (gesture.frame === null) gesture.frame = requestAnimationFrame(() => paint(gesture));
    return true;
  }

  function end(event: GridPointer) {
    const gesture = active.current;
    if (!gesture || gesture.pointer !== event.pointerId) return false;
    clear();
    if (!gesture.moved || event.type !== 'pointerup' || !sizing) return true;
    suppressFit.current = Date.now() + 350;
    const { size, pixels } = dimensions(gesture, coordinate(gesture.block.axis, event));
    const { axis, start, count } = gesture.block;
    if (count > MAX_DRAG_RESIZE_TRACKS) {
      sizing.notice?.('每次最多可拖动调整 100,000 个行列。');
      return true;
    }
    if (Math.abs(pixels - gesture.initialPixels) < 0.05) return true;
    void (async () => {
      try {
        if (sizing.before && !await sizing.before()) return;
        if (scope.current === sheetId) await sizing.commit(axis, start, start + count - 1, size, pixels);
      } catch (error) {
        sizing.notice?.(error instanceof Error ? error.message : String(error));
      }
    })();
    return true;
  }

  function leave(event: GridPointer) {
    if (active.current?.pointer !== event.pointerId) return false;
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) clear();
    return true;
  }

  function fit(event: MouseEvent<HTMLDivElement>) {
    const handle = divider(event.target);
    if (!enabled || !handle) return false;
    event.preventDefault();
    if (Date.now() < suppressFit.current || sizing.skipPointer?.()) return true;
    const axis = handle.dataset.excelResizeAxis as ExcelAxis;
    const index = Number(handle.dataset.excelResizeIndex);
    const { start, count } = resizeBlock(axis, index, selection);
    // The explicit cap also avoids allocating the entire native row axis for a select-all.
    const limit = axis === 'row' ? 300 : 100;
    if (count > limit) {
      sizing.notice?.(`每次最多可自动适应 ${limit} ${axis === 'row' ? '行' : '列'}。`);
      return true;
    }
    void sizing.fit(axis, Array.from({ length: count }, (_, offset) => start + offset));
    return true;
  }

  return { enabled, line, measure, start, move, end, leave, fit };
}
