import { useCallback, useRef, useState } from 'react';
import { localDocumentError } from '../files/writeDocument';
import { officePreviewPath, requireOfficeResponse, type OfficeSession } from './officeSession';
import { OfficePreview } from './OfficePreview';
import { isExcelDailyDocument, type ExcelActionKind, type ExcelDraftState, type ExcelEditorModel, type ExcelEditorResult,
  type ExcelFitSource, type ExcelFitSourceRequest, type ExcelViewport, type ExcelViewportRequest } from './excelDailyTypes';
import type { BeginOfficeEdit, OfficeEditDraft, PreviewContent } from './previewTypes';
import './office.css';

const message = (error: unknown) => error instanceof Error ? localDocumentError(error) : String(error);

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
type ActiveOffice = {
  session: OfficeSession;
  preview: PreviewContent;
  excel?: ExcelOfficeState;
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

  function requireCleanPreview(owner: ActiveOffice) {
    if (owner.composing) throw new Error('请先完成当前 Office 输入。');
    if (owner.excel?.pending) throw new Error('请先重试上一次 Excel 操作，确认它是否已应用。');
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
  const excel: ExcelEditorModel | undefined = document?.excel ? {
    busy, generation: document.excel.generation, revision: document.session.revision,
    dirty: document.dirty, canUndo: document.excel.canUndo, canRedo: document.excel.canRedo,
    currentGeneration: () => active.current?.excel?.generation ?? -1,
    action: excelAction, viewport: excelViewport, fitSource: excelFitSource, setDraftState: setExcelDraftState,
    registerDraftCommit: registerExcelDraftCommit,
  } : undefined;
  const surface = document && <section className="office-panel" aria-label={excel ? 'Excel 编辑' : editable ? 'Office 局部编辑' : 'Office 只读预览'}
    onFocusCapture={onFocus}>
    {error && <p className="office-error" role="alert">{error}</p>}
    <OfficePreview key={document.session.sessionId} content={document.preview} excel={excel} editing={editable && !excel ? {
      draft: document.draft, busy, composing: document.composing, begin: beginPreviewEdit,
      change: updatePreviewEdit, compose: composePreviewEdit, cancel: cancelPreviewEdit,
    } : undefined}/>
  </section>;

  return {
    open, save, close, surface, prepareExit,
    active: !!document, session: document?.session ?? null, ready: !!document, dirty: !!document?.dirty, status,
    canSave: !!document?.dirty && !busy && !document.composing,
    busy, editable, composing: !!document?.composing, openError: !document ? error : '',
  };
}
