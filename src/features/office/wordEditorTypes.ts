export type WordSelection = { start: number; end: number };

export type WordDraft = {
  address: string;
  original: string;
  value: string;
  selection?: WordSelection;
  replacementRange?: WordSelection;
};

export type WordEditorModel = {
  editable: boolean;
  busy: boolean;
  composing: boolean;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  draft?: WordDraft;
  status: string;
  error: string;
  begin: (address: string, text: string, selection?: WordSelection) => void;
  change: (value: string, range?: WordSelection) => void;
  compose: (composing: boolean, value?: string, range?: WordSelection) => void;
  cancel: () => void;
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
