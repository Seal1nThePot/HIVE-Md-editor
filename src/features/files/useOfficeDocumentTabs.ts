import { useEffect, useRef, useState, type RefObject } from 'react';
import type { DocumentTabPlacement } from '../editor/documentTabPlacement';
import type { EditorSession } from '../editor/editorSessionTypes';
import type { OfficeCloseChoice } from '../office/OfficeCloseDialog';
import type { useOffice } from '../office/useOffice';
import type { PanelWorkspaceApi } from '../workspace/PanelFrame';
import { OFFICE_EDITOR, PRIMARY_EDITOR } from '../workspace/workspacePolicy';

type OpenDocument = { path: string; workspaceId?: string; tabId: string };
type CloseRequest = {
  id: string;
  sessionId: string;
  name: string;
  owner: Document;
  busy?: boolean;
  promise: Promise<boolean>;
  resolve: (closed: boolean) => void;
};

type Options = {
  office: Pick<ReturnType<typeof useOffice>, 'inspect' | 'open' | 'close' | 'save' | 'editable' | 'operationError'>;
  tabs: Pick<DocumentTabPlacement, 'ids' | 'capture' | 'activate' | 'clearTransient'>;
  workspace: Pick<PanelWorkspaceApi, 'open' | 'panel'>;
  sessions: RefObject<Map<string, EditorSession>>;
  openBlocked: () => boolean;
  isAlive: () => boolean;
  isComposing: () => boolean;
  closeEditor: (id: string) => boolean;
  onOpened: (workspaceId: string, path: string) => void;
  redraw: () => void;
  setError: (message: string) => void;
};

export function useOfficeDocumentTabs({
  office, tabs, workspace, sessions, openBlocked, isAlive, isComposing,
  closeEditor, onOpened, redraw, setError,
}: Options) {
  const location = useRef<OpenDocument | null>(null);
  const pendingClose = useRef<CloseRequest | null>(null);
  const opening = useRef(false);
  const [dialog, setDialog] = useState<{ request: CloseRequest; busy: boolean; error: string } | null>(null);
  useEffect(() => () => { pendingClose.current?.resolve(false); }, []);

  function retire(id: string) {
    if (id !== PRIMARY_EDITOR && sessions.current.has(id) && !closeEditor(id)) {
      // The Office session has already been released, so keep the slot blank
      // when the panel cannot currently return from its native host.
      const session = sessions.current.get(id)!;
      session.office = undefined;
      session.landing = true;
    } else {
      tabs.clearTransient(id);
    }
    redraw();
  }

  async function finishClose(id: string, sessionId: string, discard = false) {
    if (location.current?.tabId !== id || office.inspect()?.session.sessionId !== sessionId ||
      !await office.close(sessionId, discard)) return false;
    location.current = null;
    retire(id);
    return true;
  }

  async function close(owner?: Document) {
    const active = office.inspect();
    const current = location.current;
    if (!active || !current) return true;
    if (isComposing() || active.composing) {
      setError('请先完成输入法组词，再关闭 Office 文档。');
      return false;
    }
    if (pendingClose.current) return pendingClose.current.promise;
    if (active.busy || opening.current) {
      setError('请等待 Office 操作完成，再关闭文档。');
      return false;
    }
    const { sessionId, name } = active.session;
    if (!active.dirty) {
      const closed = await finishClose(current.tabId, sessionId);
      if (!closed) setError(office.operationError() || '无法关闭 Office 文档，请完成当前操作后重试。');
      return closed;
    }
    let resolve!: (closed: boolean) => void;
    const promise = new Promise<boolean>(done => { resolve = done; });
    const request = {
      id: current.tabId, sessionId, name, promise, resolve,
      owner: owner ?? workspace.panel(current.tabId).ref.current?.ownerDocument ?? document,
    };
    pendingClose.current = request;
    setDialog({ request, busy: false, error: '' });
    return promise;
  }

  async function chooseClose(request: CloseRequest, choice: OfficeCloseChoice) {
    if (pendingClose.current !== request || request.busy) return;
    const finish = (closed: boolean) => {
      pendingClose.current = null;
      setDialog(null);
      request.resolve(closed);
    };
    if (choice === 'cancel' || office.inspect()?.session.sessionId !== request.sessionId) {
      finish(false);
      return;
    }
    request.busy = true;
    setDialog({ request, busy: true, error: '' });
    const saved = choice !== 'save' || await office.save();
    if (saved && await finishClose(request.id, request.sessionId, choice === 'discard')) {
      finish(true);
      return;
    }
    request.busy = false;
    setDialog({ request, busy: false, error: office.operationError() ||
      (choice === 'save' ? '文档未能保存，请检查当前修改后重试。' : '无法放弃修改，请完成当前 Office 操作后重试。') });
  }

  async function open(path: string, owner: Document, workspaceId?: string, target?: ReturnType<DocumentTabPlacement['capture']>) {
    if (!window.hiveDesktop?.openOffice) throw new Error('请在 HIVE 桌面应用中打开 Word 或 Excel 文档。');
    if (isComposing()) throw new Error('请先完成输入法组词，再打开 Office 文档。');
    if (opening.current || pendingClose.current || openBlocked())
      throw new Error('请等待当前打开、保存或切换操作完成。');
    const current = location.current;
    const leaf = path.split(/[\\/]/).at(-1);
    if (current && current.workspaceId === workspaceId && current.path.toLowerCase() === path.toLowerCase() &&
      office.inspect()?.session.name?.toLowerCase() === leaf?.toLowerCase() && sessions.current.has(current.tabId)) {
      workspace.open(current.tabId);
      return;
    }
    const placement = target ?? tabs.capture(owner);
    if (target && !target.valid()) throw new Error('这个新标签页已变化，请从文件列表打开文档。');
    const priorTab = current?.tabId;
    const reusePrior = !!priorTab && !placement.landing && tabs.ids(owner).includes(priorTab);
    const id = placement.landing ?? (reusePrior ? priorTab : priorTab === OFFICE_EDITOR ? 'editor:' + crypto.randomUUID() : OFFICE_EDITOR);
    opening.current = true;
    try {
      if (!await office.open(path, workspaceId, () => isAlive() && !isComposing() &&
        (!placement.landing || placement.valid()) && !owner.defaultView?.closed)) return;
      location.current = { path, workspaceId, tabId: id };
      if (reusePrior) workspace.open(id);
      else if (!tabs.activate({ id, disk: null, state: null, view: null, dirty: false, office: true }, placement)) {
        if (current && sessions.current.has(current.tabId)) {
          location.current = { path, workspaceId, tabId: current.tabId };
          workspace.open(current.tabId);
          redraw();
          return;
        }
        await office.close();
        location.current = null;
        throw new Error('正文区正在切换，请完成窗口操作后重试。');
      }
      if (priorTab && priorTab !== id) retire(priorTab);
      workspace.open(id);
      if (workspaceId) onOpened(workspaceId, path);
      redraw();
    } finally {
      opening.current = false;
    }
  }

  async function save() {
    if (!pendingClose.current && office.editable) await office.save();
  }

  const confirmation = dialog && {
    owner: dialog.request.owner.defaultView?.closed ? document : dialog.request.owner,
    name: dialog.request.name,
    busy: dialog.busy,
    error: dialog.error,
    choose: (choice: OfficeCloseChoice) => { void chooseClose(dialog.request, choice); },
  };

  return {
    open, close, save, confirmation,
    tabId: () => location.current?.tabId,
    isOpening: () => opening.current,
    repositoryPath: (workspaceId: string) => location.current?.workspaceId === workspaceId ? location.current.path : '',
  };
}
