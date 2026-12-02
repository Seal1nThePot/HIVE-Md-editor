import { useEffect, useRef, type RefObject } from 'react';
import type { DocumentTabPlacement } from '../editor/documentTabPlacement';
import type { EditorSession } from '../editor/editorSessionTypes';
import type { PanelWorkspaceApi } from '../workspace/PanelFrame';
import { PRIMARY_EDITOR } from '../workspace/workspacePolicy';
import { PlainTextDocument, type PlainTextReadMode } from './plainTextDocument';

type Options = {
  sessions: RefObject<Map<string, EditorSession>>;
  tabs: Pick<DocumentTabPlacement, 'capture' | 'activate' | 'clearTransient'>;
  workspace: Pick<PanelWorkspaceApi, 'capture' | 'open'>;
  activity: {
    appAlive: RefObject<boolean>;
    switching: RefObject<boolean>;
    viewApplying: RefObject<boolean>;
    structuring: RefObject<boolean>;
    closing: RefObject<boolean>;
  };
  workspaceId: () => string;
  isComposing: () => boolean;
  closeEditor: (id: string) => boolean;
  onOpened: (workspaceId: string, path: string) => void;
  redraw: () => void;
  setError: (message: string) => void;
  setConfirm: (request: { text: string; action: () => void }) => void;
};

function releaseLocalText(path: string) {
  void window.hiveDesktop?.releaseLocalText?.(path).catch(() => {});
}

export function usePlainTextDocumentTabs({
  sessions, tabs, workspace, activity, workspaceId, isComposing,
  closeEditor, onOpened, redraw, setError, setConfirm,
}: Options) {
  const { appAlive, switching, viewApplying, structuring, closing } = activity;
  const pendingReads = useRef(new Map<string, Promise<void>>());
  useEffect(() => () => {
    for (const session of sessions.current.values()) {
      if (session.plainText) releaseLocalText(session.plainText.path);
    }
  }, [sessions]);

  const editingBlocked = () => viewApplying.current || switching.current || closing.current;
  const isFull = () => workspace.capture().open.filter(id => sessions.current.has(id)).length >= 48;

  function releaseUnused(path: string) {
    if (!pendingReads.current.has(path) && ![...sessions.current.values()].some(session => session.plainText?.path === path))
      releaseLocalText(path);
  }

  function discard(id: string, path: string) {
    tabs.clearTransient(id);
    releaseUnused(path);
    redraw();
  }

  function close(id: string) {
    const text = sessions.current.get(id)?.plainText;
    if (!text) return;
    if (text.busy === 'save' || text.busy === 'copy') {
      setError('请等待 TXT 保存完成，再关闭标签页。');
      return;
    }
    const closeTab = () => {
      if (sessions.current.get(id)?.plainText === text && text.busy !== 'save' && text.busy !== 'copy' &&
        !isComposing() && (id === PRIMARY_EDITOR || closeEditor(id)))
        discard(id, text.path);
    };
    if (text.dirty) setConfirm({ text: '这个 TXT 有未保存的修改。可以取消后先保存。', action: closeTab });
    else closeTab();
  }

  function read(id: string, request: PlainTextReadMode) {
    const text = sessions.current.get(id)?.plainText;
    if (!text || text.busy || editingBlocked()) return;
    const resume = () => {
      if (sessions.current.get(id)?.plainText === text && !editingBlocked()) void text.read(request, true);
    };
    if (text.dirty) setConfirm({ text: '重新读取 TXT 会放弃这个标签页的未保存修改。', action: resume });
    else resume();
  }

  async function save(id: string, copy = false) {
    const text = sessions.current.get(id)?.plainText;
    if (!text || viewApplying.current) return false;
    if (isComposing()) {
      setError('请先完成输入法组词，再保存 TXT。');
      return false;
    }
    return text.save(copy);
  }

  async function open(path: string, owner: Document, repositoryPath?: string) {
    if (!window.hiveDesktop?.readLocalText) throw new Error('当前桌面版本无法读取 TXT。');
    if (editingBlocked() || structuring.current) throw new Error('请等待当前文件操作完成，再打开 TXT。');
    if (isComposing()) throw new Error('请先完成输入法组词，再打开 TXT。');
    const existing = [...sessions.current.values()].find(session => session.plainText?.path.toLowerCase() === path.toLowerCase());
    const remember = () => { if (repositoryPath) onOpened(workspaceId(), repositoryPath); };
    if (existing) {
      if (repositoryPath && existing.plainText) existing.plainText.repositoryPath = repositoryPath;
      workspace.open(existing.id);
      remember();
      redraw();
      return;
    }
    const pending = pendingReads.current.get(path);
    if (pending) return pending;
    const placement = tabs.capture(owner);
    if (!placement.landing && isFull()) throw new Error('打开的文档标签已达 48 个，请先关闭不再使用的标签页。');

    let id = placement.landing ?? 'editor:' + crypto.randomUUID();
    const text = new PlainTextDocument(path, () => {
      const session = sessions.current.get(id);
      if (session?.plainText !== text) return;
      session.dirty = text.dirty;
      redraw();
    });
    text.repositoryPath = repositoryPath;
    const load = async () => {
      if (placement.landing) {
        await text.read('auto');
        if (!appAlive.current || editingBlocked()) return;
        // Keep the blank available and give recoverable encoding errors their own tab.
        if (!text.content) {
          if (isFull()) throw new Error(text.error || '无法读取 TXT。');
          id = 'editor:' + crypto.randomUUID();
        }
      }
      if (!tabs.activate({ id, disk: null, state: null, view: null, dirty: false, plainText: text }, placement))
        throw new Error('无法打开 TXT，请完成当前输入或窗口操作后重试。');
      remember();
      redraw();
      if (!placement.landing) await text.read('auto');
    };
    const operation = load().finally(() => {
      pendingReads.current.delete(path);
      releaseUnused(path);
    });
    pendingReads.current.set(path, operation);
    await operation;
  }

  async function openPicked(path: string, owner: Document, repositoryPath?: string) {
    try {
      if (appAlive.current) await open(path, owner, repositoryPath);
    } finally {
      releaseUnused(path);
    }
  }

  async function openFromRepository(relative: string, owner: Document) {
    const desktop = window.hiveDesktop;
    if (!desktop?.openRepositoryText) throw new Error('请在 HIVE 桌面应用中打开仓库 TXT。');
    const id = workspaceId();
    const alreadyOpen = [...sessions.current.values()].find(session => session.plainText?.repositoryPath === relative)?.plainText;
    if (alreadyOpen) {
      await open(alreadyOpen.path, owner, relative);
      return;
    }
    const path = await desktop.openRepositoryText(relative, id);
    if (!path) return;
    try {
      if (appAlive.current && !switching.current && workspaceId() === id) await open(path, owner, relative);
    } finally {
      releaseUnused(path);
    }
  }

  return { openPicked, openFromRepository, read, save, close, discard };
}
