import type { WordDocument } from './previewTypes';
import type { WordDraft } from './wordEditorTypes';

export type WordChange = { address: string; value: string; start?: number; end?: number };
export type WordParagraphSide = 'before' | 'after';
export type WordParagraphInsert = { address: string; side: WordParagraphSide };
export type WordParagraphSplit = { address: string; offset: number };
export type WordHistoryAction = 'undo' | 'redo' | 'save' | 'discard';
export type WordOperation = { kind: 'edit'; args: WordChange } | { kind: 'insertParagraph'; args: WordParagraphInsert } |
  { kind: 'splitParagraph'; args: WordParagraphSplit } |
  { kind: WordHistoryAction; args?: undefined };
export type WordRequest = WordOperation & { generation: number; actionId: string };
export type WordResult = {
  content: WordDocument;
  generation: number;
  revision: number;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
};
export type WordParagraphTransition = {
  actionId: string; fromGeneration: number; toGeneration: number; previousFocusAddress: string;
  focusAddress: string; insertedIndex: number; delta: 1 | -1;
  previousCaret?: number; caret?: number;
};

export class WordActionError extends Error {
  constructor(message: string, readonly code?: string, readonly requestUncertain = false) { super(message); }
}

export function wordChange(draft: WordDraft): WordChange {
  const { address, original, value, replacementRange } = draft;
  if (replacementRange) {
    const { start, end } = replacementRange;
    const prefix = original.slice(0, start);
    const suffix = original.slice(end);
    if (start >= 0 && start <= end && end <= original.length && value.length >= prefix.length + suffix.length &&
      value.startsWith(prefix) && value.endsWith(suffix)) {
      return { address, start, end, value: value.slice(start, value.length - suffix.length) };
    }
  }
  return { address, value };
}

function isWordResult(value: unknown): value is WordResult {
  if (!value || typeof value !== 'object') return false;
  const result = value as Partial<WordResult>;
  return result.content?.kind === 'word' && Array.isArray(result.content.sections) && Array.isArray(result.content.warnings) &&
    Number.isSafeInteger(result.generation) && Number.isSafeInteger(result.revision) && typeof result.dirty === 'boolean' &&
    typeof result.canUndo === 'boolean' && typeof result.canRedo === 'boolean';
}

const transitionHeader = 'X-Hive-Word-Paragraph-Transition';
function bodyIndex(address: string | undefined) {
  return address && /^p\/(0|[1-9]\d{0,3})$/.test(address) ? Number(address.slice(2)) : -1;
}

export function parseWordTransition(raw: string | null, request: WordRequest, generation: number): WordParagraphTransition | undefined {
  if (!raw || raw.length > 512 || !['insertParagraph', 'splitParagraph', 'undo', 'redo'].includes(request.kind)) return;
  let value: Partial<WordParagraphTransition> | null;
  try { value = JSON.parse(raw); } catch { return; }
  if (!value || value.actionId !== request.actionId || value.fromGeneration !== request.generation ||
    value.toGeneration !== generation || generation !== request.generation + 1 || typeof value.insertedIndex !== 'number' ||
    !Number.isInteger(value.insertedIndex) || value.insertedIndex < 0 || value.insertedIndex >= 3000 ||
    typeof value.previousFocusAddress !== 'string' || typeof value.focusAddress !== 'string' ||
    value.delta !== (request.kind === 'undo' ? -1 : 1)) return;
  const previous = bodyIndex(value.previousFocusAddress), next = bodyIndex(value.focusAddress), inserted = value.insertedIndex;
  const anchor = value.delta === -1 ? next : previous;
  const blank = value.delta === -1 ? previous : next;
  if (blank !== inserted || anchor < 0 || (anchor !== inserted && anchor !== inserted - 1)) return;
  const hasCaret = value.previousCaret !== undefined || value.caret !== undefined;
  if (hasCaret && (anchor !== inserted - 1 || typeof value.previousCaret !== 'number' || typeof value.caret !== 'number' ||
    !Number.isSafeInteger(value.previousCaret) || !Number.isSafeInteger(value.caret) ||
    (value.delta === -1 ? value.previousCaret !== 0 || value.caret <= 0 : value.previousCaret <= 0 || value.caret !== 0))) return;
  if (request.kind === 'insertParagraph' && (hasCaret || value.previousFocusAddress !== request.args.address ||
    inserted !== anchor + (request.args.side === 'after' ? 1 : 0))) return;
  if (request.kind === 'splitParagraph' && (!hasCaret || value.previousFocusAddress !== request.args.address ||
    value.previousCaret !== request.args.offset)) return;
  return value as WordParagraphTransition;
}

export async function readWordState(url: string): Promise<WordResult> {
  const response = await fetch(url, { cache: 'no-store' });
  const body = await response.json().catch(() => null);
  if (!response.ok || !isWordResult(body)) throw new Error(body?.error || '无法读取当前 Word 编辑状态。');
  return body;
}

export async function sendWordRequest(url: string, action: WordRequest) {
  const request = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action) };
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetch(url, request).catch(() => null);
    if (!response || response.status >= 500) continue;
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new WordActionError(body?.error || `Word 请求失败（${response.status}）。`, body?.code);
    if (isWordResult(body) && body.generation === action.generation + 1) {
      const raw = response.headers.get(transitionHeader);
      const transition = parseWordTransition(raw, action, body.generation);
      return { state: body, transition, unsafeTransition: !transition && (raw !== null ||
        action.kind === 'insertParagraph' || action.kind === 'splitParagraph') };
    }
  }
  throw new WordActionError('无法确认 Word 操作是否成功。请重试上一次操作。', undefined, true);
}
