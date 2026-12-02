export function plainTextMatches(text: string, query: string): Uint32Array {
  if (!query || query.length > text.length) return new Uint32Array();
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(literal, 'giu');
  const capacity = Math.floor(text.length / query.length);
  let offsets = new Uint32Array(Math.min(256, capacity));
  let count = 0;
  for (const match of text.matchAll(pattern)) {
    if (count === offsets.length) {
      const grown = new Uint32Array(Math.min(capacity, count * 2));
      grown.set(offsets);
      offsets = grown;
    }
    offsets[count++] = match.index;
  }
  return offsets.subarray(0, count);
}

type TextRect = { left: number; right: number; top: number; bottom: number };
type MatchGeometry = { rects: TextRect[]; visible: boolean };

// A no-wrap textarea has one box per logical line. Measure one line in the
// same document and font, so tab stops, bidi text and fallback glyphs agree
// with the native textarea without duplicating the whole draft in the DOM.
export function measurePlainTextMatch(body: HTMLTextAreaElement, start: number, end: number): TextRect[] {
  const view = body.ownerDocument.defaultView!;
  const style = view.getComputedStyle(body);
  const number = (value: string) => parseFloat(value) || 0;
  const measure = body.ownerDocument.createElement('div');
  measure.className = 'plain-text-find-measure';
  for (const property of ['font', 'font-kerning', 'font-feature-settings', 'font-variation-settings', 'letter-spacing',
    'word-spacing', 'tab-size', 'direction', 'text-align', 'text-indent', 'text-transform']) {
    measure.style.setProperty(property, style.getPropertyValue(property));
  }

  const text = body.value;
  let lineStart = 0;
  let line = 0;
  for (let newline = text.indexOf('\n'); newline >= 0 && newline < start; newline = text.indexOf('\n', lineStart)) {
    lineStart = newline + 1;
    line++;
  }
  const nextLine = text.indexOf('\n', end);
  const node = body.ownerDocument.createTextNode('0\n0');
  measure.append(node);
  body.after(measure);
  try {
    const range = body.ownerDocument.createRange();
    range.selectNodeContents(node);
    const rows = range.getClientRects();
    const lineHeight = rows[rows.length - 1].top - rows[0].top;
    node.data = text.slice(lineStart, nextLine === -1 ? text.length : nextLine);
    const origin = measure.getBoundingClientRect();
    range.setStart(node, start - lineStart);
    range.setEnd(node, end - lineStart);
    const top = number(style.paddingTop) + line * lineHeight;
    const left = number(style.paddingLeft);
    return Array.from(range.getClientRects(), rect => ({
      left: left + rect.left - origin.left, right: left + rect.right - origin.left, top, bottom: top + lineHeight,
    }));
  } finally {
    measure.remove();
  }
}

export function revealPlainTextMatch(body: HTMLTextAreaElement, rects: TextRect[]): MatchGeometry {
  const first = rects[0];
  if (!first || first.left >= body.scrollWidth || first.top >= body.scrollHeight) return { rects: [], visible: false };
  const { clientHeight, clientWidth } = body;
  if (first.top < body.scrollTop || first.bottom > body.scrollTop + clientHeight) {
    body.scrollTop = first.top - (clientHeight - (first.bottom - first.top)) / 2;
  }
  const left = Math.min(...rects.map(rect => rect.left));
  const right = Math.max(...rects.map(rect => rect.right));
  if (left < body.scrollLeft || right > body.scrollLeft + clientWidth) {
    body.scrollLeft = right - left < clientWidth - 16 ? right - clientWidth + 8 : first.left - 8;
    if (left < body.scrollLeft && right - left < clientWidth - 16) body.scrollLeft = left - 8;
  }
  const visible = rects.some(rect => rect.right > body.scrollLeft && rect.left < body.scrollLeft + clientWidth &&
    rect.bottom > body.scrollTop && rect.top < body.scrollTop + clientHeight);
  return { rects, visible };
}
