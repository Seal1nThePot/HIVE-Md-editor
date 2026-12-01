import type { WordDocument } from './previewTypes';
import type { WordDraft } from './wordEditorTypes';

export type WordAction = 'edit' | 'undo' | 'redo' | 'save' | 'discard';
export type WordChange = { address: string; value: string; start?: number; end?: number };
export type WordRequest = { generation: number; actionId: string; kind: WordAction; args?: WordChange };
export type WordResult = {
  content: WordDocument;
  generation: number;
  revision: number;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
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

export async function sendWordRequest(url: string, action: WordRequest): Promise<WordResult> {
  const request = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action) };
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetch(url, request).catch(() => null);
    if (!response || response.status >= 500) continue;
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new WordActionError(body?.error || `Word 请求失败（${response.status}）。`, body?.code);
    if (isWordResult(body) && body.generation >= action.generation) return body;
  }
  throw new WordActionError('无法确认 Word 操作是否成功。请重试上一次操作。', undefined, true);
}
