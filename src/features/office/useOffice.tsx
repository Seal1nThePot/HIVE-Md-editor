import { useCallback, useRef, useState } from 'react';
import { localDocumentError } from '../files/writeDocument';
import { officePreviewPath, requireOfficeResponse, type OfficeSession } from './officeSession';
import { OfficePreview } from './OfficePreview';
import { isExcelDailyDocument, type ExcelActionKind, type ExcelDraftState, type ExcelEditorModel, type ExcelEditorResult,
  type ExcelFitSource, type ExcelFitSourceRequest, type ExcelViewport, type ExcelViewportRequest } from './excelDailyTypes';
import type { BeginOfficeEdit, OfficeEditDraft, PreviewContent } from './previewTypes';
import type { WordDraft, WordEditorModel, WordSelection } from './wordEditorTypes';
import { sendWordRequest, wordChange, WordActionError, type WordAction, type WordChange, type WordRequest } from './wordSession';
import './office.css';

const message = (error: unknown) => error instanceof Error ? localDocumentError(error) : String(error);
const wordConflictMessage = '磁盘上的文件已更改。当前标签页保留了本地修改。可复制需要保留的内容，再放弃修改并重新打开文件。';

type PreviewSave = { revision: number; content: PreviewContent };
type ExcelOfficeState = {
  generation: number;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  draftDirty: boolean;
  commitDraft?: () => Promise<boolean>;
  pending?: { payload: string; id: string };
};
type WordOfficeState = {
  generation: number;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  conflict: boolean;
  draft?: WordDraft;
  pending?: WordRequest;
};
type ActiveOffice = {
  session: OfficeSession;
  preview: PreviewContent;
  excel?: ExcelOfficeState;
  word?: WordOfficeState;
  draft?: OfficeEditDraft;
  editElement?: HTMLElement;
  dirty: boolean;
  composing: boolean;
};

export function useOffice(onFocus?: () => void) {
  const active = useRef<ActiveOffice | null>(null);
  const operation = useRef<Promise<boolean> | null>(null);
  const [document, setDocument] = useState<ActiveOffice | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const publish = useCallback(() => setDocument(active.current && { ...active.current }), []);

  async function open(path?: string, workspaceId?: string) {
    if (operation.current || !window.hiveDesktop?.openOffice) return false;
    return run(async () => {
      const prior = active.current;
      if (prior) requireCleanPreview(prior);
      const session = await window.hiveDesktop!.openOffice!(path, workspaceId);
      if (!session) return false;
      const source = officePreviewPath(session);
      let content: PreviewContent;
      try {
        const response = await requireOfficeResponse(await fetch(source));
        content = await response.json() as PreviewContent;
        if (prior) await releaseOwner(prior);
      } catch (failure) {
        await fetch(source, { method: 'DELETE' }).catch(() => {});
        throw failure;
      }
      active.current = {
        session, preview: content, dirty: false, composing: false,
        excel: session.format === 'xlsx' && isExcelDailyDocument(content)
          ? { generation: 0, dirty: false, draftDirty: false, canUndo: false, canRedo: false }
          : undefined,
        word: content.kind === 'word'
          ? { generation: 0, dirty: false, canUndo: false, canRedo: false, conflict: false }
          : undefined,
      };
      setStatus('');
      publish();
      return true;
    });
  }

  function run(task: () => Promise<boolean>) {
    if (operation.current) return operation.current;
    setBusy(true);
    setError('');
    const result = Promise.resolve().then(task).catch(failure => {
      setError(message(failure));
      return false;
    }).finally(() => {
      operation.current = null;
      setBusy(false);
    });
    operation.current = result;
    return result;
  }

  const beginPreviewEdit = useCallback<BeginOfficeEdit>((target, value, element) => {
    const owner = active.current;
    if (!owner || !owner.session.editable || owner.composing || operation.current) return;
    if (owner.editElement === element) return;
    if (owner.dirty) {
      setError('请先保存或放弃当前修改，再编辑另一处。');
      return;
    }
    owner.draft = { target, original: value, value };
    owner.editElement = element;
    setStatus('');
    setError('');
    publish();
  }, [publish]);

  function updatePreviewEdit(value: string) {
    const owner = active.current;
    if (!owner?.draft || operation.current) return;
    owner.dirty = value !== owner.draft.original;
    owner.draft = { ...owner.draft, value };
    setStatus('');
    publish();
  }

  function composePreviewEdit(composing: boolean) {
    const owner = active.current;
    if (!owner?.draft) return;
    owner.composing = composing;
    publish();
  }

  function finishPreviewEdit(owner: ActiveOffice) {
    const element = owner.editElement;
    owner.draft = undefined;
    owner.editElement = undefined;
    owner.dirty = false;
    publish();
    if (element) requestAnimationFrame(() => {
      if (active.current === owner && !owner.draft && element.isConnected) element.focus({ preventScroll: true });
    });
  }

  function cancelPreviewEdit() {
    const owner = active.current;
    if (!owner?.draft || owner.composing || operation.current) return;
    setError('');
    finishPreviewEdit(owner);
  }

  async function savePreview(owner: ActiveOffice) {
    const draft = owner.draft;
    if (!draft || !owner.dirty) return true;
    if (owner.composing) throw new Error('请先完成当前输入，再保存 Office 文档。');
    const { target, value } = draft;
    const position = 'paragraph' in target ? target : { sheet: target.sheet, address: target.address };
    const source = officePreviewPath(owner.session);
    const request = {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: owner.session.revision, ...position, value }),
    };
    async function attempt(): Promise<PreviewSave | null> {
      const response = await fetch(source, request).catch(() => null);
      if (!response) return null;
      await requireOfficeResponse(response);
      return response.json().catch(() => null);
    }
    // The local backend can replay an identical edit when its first response is lost.
    const result = await attempt() ?? await attempt();
    if (!result) throw new Error('无法确认 Office 是否已保存。请用同一内容重试，或复制当前输入后重新打开文件核对。');
    owner.session = { ...owner.session, revision: result.revision };
    owner.preview = result.content;
    setStatus('已保存');
    finishPreviewEdit(owner);
    return true;
  }

  function publishWord(owner: ActiveOffice, word: WordOfficeState) {
    owner.dirty = word.dirty || !!word.draft && word.draft.original !== word.draft.value;
    publish();
  }

  function beginWordEdit(address: string, value: string, selection?: WordSelection) {
    const owner = active.current;
    const word = owner?.word;
    if (!owner?.session.editable || !word || word.draft || word.pending || owner.composing || operation.current) return;
    word.draft = { address, original: value, value, selection };
    setError('');
    publishWord(owner, word);
  }

  function changeWordEdit(value: string, range?: WordSelection) {
    const owner = active.current;
    const word = owner?.word;
    const draft = word?.draft;
    if (!owner || !word || !draft || draft.value === value || word.pending || operation.current) return;
    const replacementRange = value === draft.original ? undefined :
      draft.value === draft.original ? range : draft.replacementRange;
    word.draft = { ...draft, value, replacementRange };
    if (owner.dirty !== (word.dirty || value !== draft.original)) {
      setStatus('');
      publishWord(owner, word);
    }
  }

  function composeWordEdit(composing: boolean, value?: string, range?: WordSelection) {
    const owner = active.current;
    if (!owner?.word?.draft) return;
    owner.composing = composing;
    if (value !== undefined) changeWordEdit(value, range);
    publish();
  }

  function cancelWordEdit() {
    const owner = active.current;
    const word = owner?.word;
    if (!owner || !word || word.pending || owner.composing || operation.current) return;
    word.draft = undefined;
    setError('');
    publishWord(owner, word);
  }

  async function performWordAction(owner: ActiveOffice, word: WordOfficeState, kind: WordAction, args?: WordChange) {
    const request = word.pending ?? { generation: word.generation, actionId: crypto.randomUUID(), kind, args };
    word.pending = request;
    try {
      const result = await sendWordRequest(officePreviewPath(owner.session) + '/word', request);
      word.pending = undefined;
      word.generation = result.generation;
      word.dirty = result.dirty;
      word.canUndo = result.canUndo;
      word.canRedo = result.canRedo;
      if (request.kind === 'edit' || request.kind === 'discard') word.draft = undefined;
      if (request.kind === 'save' || request.kind === 'discard') word.conflict = false;
      owner.session = { ...owner.session, revision: result.revision, dirty: result.dirty };
      owner.preview = result.content;
      setStatus(request.kind === 'save' ? '已保存' : request.kind === 'discard' ? '已放弃未保存修改' : '');
      publishWord(owner, word);
    } catch (failure) {
      if (!(failure instanceof WordActionError && failure.requestUncertain)) word.pending = undefined;
      if (failure instanceof WordActionError && failure.code === 'OFFICE_DISK_CONFLICT') word.conflict = true;
      publishWord(owner, word);
      if (failure instanceof WordActionError && failure.code === 'OFFICE_DISK_CONFLICT') throw new Error(wordConflictMessage);
      throw failure;
    }
  }

  async function applyWordDraft(owner: ActiveOffice, word: WordOfficeState) {
    if (!word.draft) return;
    if (word.draft.original !== word.draft.value) {
      await performWordAction(owner, word, 'edit', wordChange(word.draft));
    } else {
      word.draft = undefined;
      publishWord(owner, word);
    }
  }

  function wordCommand(kind: 'apply' | 'retry' | Exclude<WordAction, 'edit'>) {
    const owner = active.current;
    const word = owner?.word;
    if (!owner?.session.editable || !word || owner.composing || operation.current) return Promise.resolve(false);
    if (word.pending ? kind !== 'retry' : kind === 'retry') return Promise.resolve(false);
    return run(async () => {
      if (kind === 'apply' || kind === 'save') {
        await applyWordDraft(owner, word);
        if (kind === 'save' && word.dirty) await performWordAction(owner, word, 'save');
      } else if (kind === 'retry') {
        await performWordAction(owner, word, word.pending!.kind);
      } else {
        if ((kind === 'undo' || kind === 'redo') && word.draft) return false;
        await performWordAction(owner, word, kind);
      }
      return true;
    });
  }

  function requireCleanPreview(owner: ActiveOffice) {
    if (owner.composing) throw new Error('请先完成当前 Office 输入。');
    if (owner.excel?.pending) throw new Error('请先重试上一次 Excel 操作，确认它是否已应用。');
    if (owner.word?.pending) throw new Error('请先重试上一次 Word 操作，确认它是否已应用。');
    if (owner.dirty) throw new Error('Office 文档有未保存的修改。请保存或放弃修改后重试。');
    return true;
  }

  async function releaseOwner(owner: ActiveOffice) {
    await requireOfficeResponse(await fetch(officePreviewPath(owner.session), { method: 'DELETE' }));
    active.current = null;
    setStatus('');
    publish();
  }

  const setExcelDraftState = useCallback((draft: ExcelDraftState) => {
    const owner = active.current;
    const excel = owner?.excel;
    if (!owner || !excel || excel.draftDirty === draft.dirty && owner.composing === draft.composing) return;
    excel.draftDirty = draft.dirty;
    owner.dirty = excel.dirty || draft.dirty;
    owner.composing = draft.composing;
    if (draft.dirty) setStatus('');
    publish();
  }, [publish]);

  const registerExcelDraftCommit = useCallback((commit: () => Promise<boolean>) => {
    const excel = active.current?.excel;
    if (excel) excel.commitDraft = commit;
    return () => { if (excel?.commitDraft === commit) excel.commitDraft = undefined; };
  }, []);

  const excelViewport = useCallback(async (request: ExcelViewportRequest, signal?: AbortSignal) => {
    const owner = active.current;
    if (!owner?.excel) return null;
    try {
      const response = await requireOfficeResponse(await fetch(officePreviewPath(owner.session) + '/excel/viewport', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal,
      }));
      const result = await response.json() as ExcelViewport;
      if (active.current !== owner || result.sheetId !== request.sheetId || result.generation !== owner.excel.generation ||
        result.revision !== owner.session.revision || result.top !== request.top || result.left !== request.left ||
        result.bottom !== request.bottom || result.right !== request.right) return null;
      return result;
    } catch (failure) {
      if (signal?.aborted) return null;
      throw failure;
    }
  }, []);

  const excelFitSource = useCallback(async (request: ExcelFitSourceRequest, signal?: AbortSignal) => {
    const owner = active.current;
    if (!owner?.excel) return null;
    const generation = owner.excel.generation;
    try {
      const response = await requireOfficeResponse(await fetch(officePreviewPath(owner.session) + '/excel/fit-source', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal,
      }));
      const result = await response.json() as ExcelFitSource;
      return active.current === owner && result.sheetId === request.sheetId && result.axis === request.axis &&
        result.generation === generation && result.generation === owner.excel.generation && result.revision === owner.session.revision
        ? result : null;
    } catch (failure) {
      if (signal?.aborted) return null;
      throw failure;
    }
  }, []);

  async function excelAction(kind: ExcelActionKind, sheetId?: string, args?: object) {
    const owner = active.current;
    const excel = owner?.excel;
    if (!owner || !owner.session.editable || !excel || owner.composing || operation.current) return null;
    let result: ExcelEditorResult | null = null;
    await run(async () => {
      const payload = JSON.stringify({ generation: excel.generation, kind, sheetId, args });
      if (excel.pending && excel.pending.payload !== payload)
        throw new Error('上一次 Excel 操作的结果仍待确认，请重试该操作。');
      const pending = excel.pending ?? { payload, id: crypto.randomUUID() };
      excel.pending = pending;
      const request = {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...JSON.parse(payload), actionId: pending.id }),
      };
      async function attempt(): Promise<ExcelEditorResult | null> {
        const response = await fetch(officePreviewPath(owner!.session) + '/excel', request).catch(() => null);
        if (!response || response.status >= 500) return null;
        if (!response.ok) excel!.pending = undefined;
        await requireOfficeResponse(response);
        const responseBody = await response.json().catch(() => null) as ExcelEditorResult | null;
        return responseBody && Number.isSafeInteger(responseBody.generation) && isExcelDailyDocument(responseBody.content)
          ? responseBody : null;
      }
      result = await attempt() ?? await attempt();
      if (!result) throw new Error('无法确认 Excel 操作结果，请用相同内容重试。');
      excel.pending = undefined;
      excel.generation = result.generation;
      excel.dirty = result.dirty;
      excel.canUndo = result.canUndo;
      excel.canRedo = result.canRedo;
      owner.session = { ...owner.session, revision: result.revision, dirty: result.dirty };
      owner.preview = result.content;
      owner.dirty = result.dirty || excel.draftDirty;
      setStatus(kind === 'save' ? '已保存' : '');
      publish();
      return true;
    });
    return result;
  }

  async function saveExcel(owner: ActiveOffice) {
    const excel = owner.excel!;
    if (owner.composing || operation.current) return false;
    if (excel.commitDraft && !await excel.commitDraft()) return false;
    if (active.current !== owner || owner.composing || operation.current) return false;
    if (!excel.dirty && !excel.pending) return true;
    return !!await excelAction('save');
  }

  function save() {
    const owner = active.current;
    if (!owner) return Promise.resolve(true);
    if (owner.excel) return saveExcel(owner);
    if (owner.word) return wordCommand('save');
    return owner.session.editable ? run(() => savePreview(owner)) : Promise.resolve(false);
  }

  function close() {
    const owner = active.current;
    if (!owner) return Promise.resolve(true);
    if (operation.current) return Promise.resolve(false);
    return run(async () => {
      requireCleanPreview(owner);
      await releaseOwner(owner);
      return true;
    });
  }

  async function prepareExit() {
    if (operation.current && !await operation.current) return false;
    return active.current ? requireCleanPreview(active.current) : true;
  }

  const editable = !!document?.session.editable;
  const wordState = document?.word;
  const word: WordEditorModel | undefined = wordState ? {
    editable, busy, composing: document.composing, dirty: document.dirty, draft: wordState.draft,
    canUndo: wordState.canUndo, canRedo: wordState.canRedo,
    canSave: document.dirty && !wordState.pending, canDiscard: wordState.dirty,
    status: wordState.pending ? '操作待确认' : busy ? '处理中…' : !editable ? '只读预览' :
      wordState.conflict ? '磁盘文件有外部修改' : document.dirty ? '有未保存的修改' : status || '可编辑',
    error: error || (wordState.conflict ? wordConflictMessage : ''),
    begin: beginWordEdit, change: changeWordEdit, compose: composeWordEdit, cancel: cancelWordEdit,
    apply: () => wordCommand('apply'), save: () => wordCommand('save'),
    undo: () => wordCommand('undo'), redo: () => wordCommand('redo'), discard: () => wordCommand('discard'),
    retryPending: !!wordState.pending && !busy, retry: () => wordCommand('retry'),
  } : undefined;
  const excel: ExcelEditorModel | undefined = document?.excel ? {
    busy, generation: document.excel.generation, revision: document.session.revision,
    dirty: document.dirty, canUndo: document.excel.canUndo, canRedo: document.excel.canRedo,
    currentGeneration: () => active.current?.excel?.generation ?? -1,
    action: excelAction, viewport: excelViewport, fitSource: excelFitSource, setDraftState: setExcelDraftState,
    registerDraftCommit: registerExcelDraftCommit,
  } : undefined;
  const surface = document && <section className="office-panel" aria-label={word ? 'Word 文档' : excel ? 'Excel 编辑' : editable ? 'Office 局部编辑' : 'Office 只读预览'}
    onFocusCapture={onFocus}>
    {!word && error && <p className="office-error" role="alert">{error}</p>}
    <OfficePreview key={document.session.sessionId} content={document.preview} excel={excel} word={word} editing={editable && !excel && !word ? {
      draft: document.draft, busy, composing: document.composing, begin: beginPreviewEdit,
      change: updatePreviewEdit, compose: composePreviewEdit, cancel: cancelPreviewEdit,
    } : undefined}/>
  </section>;

  return {
    open, save, close, surface, prepareExit,
    active: !!document, session: document?.session ?? null, ready: !!document, dirty: !!document?.dirty, status,
    canSave: !!document?.dirty && !busy && !document.composing && !wordState?.pending,
    busy, editable, composing: !!document?.composing, openError: !document ? error : '',
  };
}
