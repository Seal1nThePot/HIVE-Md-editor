import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import type { ExcelAxis, ExcelAxisBlock } from './excelDailyTypes';
import type { excelAxisView } from './excelVirtualGeometry';

type AxisView = ReturnType<typeof excelAxisView>;
type GridPointer = PointerEvent<HTMLDivElement>;

export type ExcelTrackSizing = {
  disabled?: boolean;
  skipPointer?: () => boolean;
  notice?: (message: string) => void;
  before?: () => boolean | Promise<boolean>;
  commit: (axis: ExcelAxis, start: number, end: number, size: number) => unknown;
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
  pane: 'fixed' | 'body';
  scale: number;
  initialPixels: number;
  initialPointer: number;
  initialEdge: number;
  moved: boolean;
  removeCancel: () => void;
};
type Guide = { axis: ExcelAxis; edge: number; pixels: number; size: number; top: number; left: number };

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
  const [guide, setGuide] = useState<Guide | null>(null);
  const enabled = sizing != null && !sizing.disabled;

  function clear() {
    const gesture = active.current;
    active.current = null;
    if (!gesture) return;
    gesture.removeCancel();
    setGuide(null);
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
    clear();
    active.current = {
      pointer: event.pointerId, grid: event.currentTarget, block: resizeBlock(axis, index, selection), pane: track.frozen ? 'fixed' : 'body',
      scale: view.scale, initialPixels: view.axis.size(index), initialPointer: coordinate(axis, event),
      initialEdge: axis === 'row' ? header.bottom : header.right, moved: false,
      removeCancel: bindResizeCancel(event.currentTarget.ownerDocument.defaultView, clear),
    };
    event.preventDefault();
    return true;
  }

  function dimensions(gesture: Gesture, event: GridPointer) {
    return trackDimensions(gesture.block.axis, gesture.initialPixels +
      (coordinate(gesture.block.axis, event) - gesture.initialPointer) / gesture.scale);
  }

  function move(event: GridPointer) {
    const gesture = active.current;
    if (!gesture || gesture.pointer !== event.pointerId) return false;
    const axis = gesture.block.axis;
    if (!gesture.moved && Math.abs(coordinate(axis, event) - gesture.initialPointer) < 3) return true;
    if (!gesture.grid.hasPointerCapture(gesture.pointer)) gesture.grid.setPointerCapture(gesture.pointer);
    gesture.moved = true;
    const result = dimensions(gesture, event);
    const frame = gesture.grid.getBoundingClientRect();
    const view = axis === 'row' ? vertical : horizontal;
    const minimum = gesture.pane === 'fixed' ? view.header : view.bodyOrigin;
    const endpoint = gesture.initialEdge + (result.pixels - gesture.initialPixels) * gesture.scale - (axis === 'row' ? frame.top : frame.left);
    const edge = Math.max(minimum, Math.min((axis === 'row' ? bounds.height : bounds.width) - 1, endpoint));
    const top = axis === 'row' ? Math.max(vertical.header, Math.min(bounds.height - 25, edge - 27)) : vertical.header + 5;
    const left = axis === 'row' ? horizontal.header + 5 : Math.max(horizontal.header, Math.min(bounds.width - 145, edge + 6));
    setGuide({ axis, edge, ...result, top, left });
    return true;
  }

  function end(event: GridPointer) {
    const gesture = active.current;
    if (!gesture || gesture.pointer !== event.pointerId) return false;
    clear();
    if (!gesture.moved || event.type !== 'pointerup' || !sizing) return true;
    suppressFit.current = Date.now() + 350;
    const { size, pixels } = dimensions(gesture, event);
    const { axis, start, count } = gesture.block;
    if (count > MAX_DRAG_RESIZE_TRACKS) {
      sizing.notice?.('每次最多可拖动调整 100,000 个行列。');
      return true;
    }
    if (Math.abs(pixels - gesture.initialPixels) < 0.05) return true;
    void (async () => {
      try {
        if (sizing.before && !await sizing.before()) return;
        if (scope.current === sheetId) await sizing.commit(axis, start, start + count - 1, size);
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

  return { enabled, guide, start, move, end, leave, fit };
}
