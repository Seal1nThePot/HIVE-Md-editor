import type { WordParagraphInsert, WordParagraphSplit } from './wordSession';

export type WordSelection = { start: number; end: number };
export type WordFocusUpdate = { sessionId: string; generation: number; address?: string; caret?: number };

export type WordDraft = {
  address: string;
  original: string;
  value: string;
  selection?: WordSelection;
  replacementRange?: WordSelection;
};

export type WordEditorModel = {
  sessionId: string;
  generation: number;
  focusUpdate?: WordFocusUpdate;
  needsResync: boolean;
  editable: boolean;
  busy: boolean;
  composing: boolean;
  canUndo: boolean;
  canRedo: boolean;
  draft?: WordDraft;
  status: string;
  error: string;
  begin: (address: string, text: string, selection?: WordSelection) => void;
  change: (value: string, range?: WordSelection) => void;
  compose: (composing: boolean, value?: string, range?: WordSelection) => void;
  cancel: () => void;
  insertParagraph: (target: WordParagraphInsert & {sessionId: string; generation: number}) => Promise<boolean>;
  splitParagraph: (target: WordParagraphSplit & {sessionId: string; generation: number}) => Promise<boolean>;
  resync: () => Promise<boolean>;
  apply: () => Promise<boolean>;
  save: () => Promise<boolean>;
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
  discard: () => Promise<boolean>;
  canDiscard: boolean;
  canSave: boolean;
  retryPending: boolean;
  retry: () => Promise<boolean>;
};
