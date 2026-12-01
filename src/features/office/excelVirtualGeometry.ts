export const EXCEL_ROWS = 1_048_576;
export const EXCEL_COLUMNS = 16_384;
export const EXCEL_PREVIEW_ROWS = 300;
export const EXCEL_PREVIEW_COLUMNS = 60;
export const ROW_HEADER_WIDTH = 64;
export const COLUMN_HEADER_HEIGHT = 25;
const MAX_SCROLL_EXTENT = 10_000_000;

export type ExcelTrack = { index: number; start: number; size: number; cut: number; frozen: boolean };

export function excelAxis(limit: number, defaultSize: number, sizes: Record<number, number>, hidden: number[]) {
  const overrides = new Map<number, number>();
  for (const [index, size] of Object.entries(sizes)) {
    const track = Number(index);
    if (track >= 1 && track <= limit && Number.isFinite(size) && size > 0 && size !== defaultSize) overrides.set(track, size);
  }
  for (const index of hidden) if (index >= 1 && index <= limit) overrides.set(index, 0);
  const indices = [...overrides.keys()].sort((a, b) => a - b);
  const deltas = [0];
  for (const index of indices) deltas.push(deltas.at(-1)! + overrides.get(index)! - defaultSize);
  function offset(index: number) {
    const track = Math.max(1, Math.min(limit + 1, index));
    let low = 0;
    let high = indices.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (indices[middle] < track) low = middle + 1;
      else high = middle;
    }
    return (track - 1) * defaultSize + deltas[low];
  }
  const total = offset(limit + 1);
  function at(pixel: number) {
    const target = Math.max(0, Math.min(total - 1e-5, pixel));
    let low = 1;
    let high = limit;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (offset(middle + 1) <= target) low = middle + 1;
      else high = middle;
    }
    return low;
  }
  const size = (index: number) => overrides.get(index) ?? defaultSize;
  const step = (index: number, delta: -1 | 1) => delta > 0 ? at(offset(index + 1)) : at(offset(index) - 1e-5);
  return { limit, offset, total, size, at, step };
}

export type ExcelVirtualAxis = ReturnType<typeof excelAxis>;

export function excelAxisView(axis: ExcelVirtualAxis, pixels: number, cssHeader: number, freeze: number, zoom: number, scroll: number) {
  const scale = zoom / 100;
  const header = Math.round(cssHeader * scale);
  const available = Math.max(1, pixels - header);
  const frozenLimit = Math.max(0, available - Math.min(48, available / 3));
  const frozenIndex = axis.offset(freeze + 1) * scale <= frozenLimit ? freeze : Math.max(0, axis.at(frozenLimit / scale) - 1);
  const frozen = axis.offset(frozenIndex + 1);
  const frozenPixels = frozen * scale;
  const bodyOrigin = header + frozenPixels;
  const span = Math.max(0, (pixels - bodyOrigin) / scale);
  const logicalMax = Math.max(0, axis.total - frozen - span);
  const extent = Math.max(pixels, Math.min(MAX_SCROLL_EXTENT, Math.ceil(bodyOrigin + (axis.total - frozen) * scale)));
  const scrollMax = extent - pixels;
  const toScroll = (logical: number) => logicalMax ? Math.max(0, Math.min(1, logical / logicalMax)) * scrollMax : 0;
  const toLogical = (physical: number) => scrollMax ? Math.max(0, Math.min(1, physical / scrollMax)) * logicalMax : 0;
  const logical = toLogical(scroll);
  const tracks: ExcelTrack[] = [];

  function append(start: number, end: number, pane: number, last: number, frozenPane: boolean) {
    if (end <= start || !axis.total) return;
    for (let index = axis.at(start); index <= last && axis.offset(index) < end;) {
      const size = axis.size(index) * scale;
      const position = pane + (axis.offset(index) - start) * scale;
      if (size > 0) tracks.push({ index, start: position, size, cut: Math.max(0, pane - position), frozen: frozenPane });
      const next = axis.step(index, 1);
      if (next <= index) break;
      index = next;
    }
  }
  append(0, frozen, header, frozenIndex, true);
  append(frozen + logical, frozen + logical + span, bodyOrigin, axis.limit, false);

  function reveal(index: number, center = false) {
    if (index <= frozenIndex) return scroll;
    const start = axis.offset(index) - frozen;
    const end = start + axis.size(index);
    if (center && (start < logical || end > logical + span)) return toScroll(start - Math.max(0, span - (end - start)) / 2);
    if (start < logical || end - start > span) return toScroll(start);
    if (end > logical + span) return toScroll(end - span);
    return scroll;
  }

  function align(next: { scale: number; bodyOrigin: number; frozen: number; toScroll: (logical: number) => number }, pixel: number) {
    if (pixel < bodyOrigin && pixel < next.bodyOrigin) return next.toScroll(logical);
    const anchor = frozen + logical + Math.max(0, pixel - bodyOrigin) / scale;
    return next.toScroll(anchor - next.frozen - Math.max(0, pixel - next.bodyOrigin) / next.scale);
  }

  return { axis, scale, header, frozen, frozenIndex, bodyOrigin, span, extent, scrollMax, logical, toLogical, toScroll, tracks, reveal, align };
}
