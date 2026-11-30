import { useEffect, useRef, useState } from 'react';
import { localDocumentError } from '../files/writeDocument';
import {
  officeChannel, officeOrigin, officePreviewPath, officeSessionPath, requireOfficeResponse, requiresModernFormat, type OfficeSession,
} from './officeSession';
import { readOfficeTheme, type OfficeTheme, type OfficeViewMode } from './officeTheme';
import { OfficePreview } from './OfficePreview';
import type { PreviewContent } from './previewTypes';
import './office.css';

const message = (error: unknown) => error instanceof Error ? localDocumentError(error) : String(error);

type Snapshot = { binary: ArrayBuffer; generation: number };
type State = { generation: number; composing: boolean };
type Pending<T> = {
  id: string;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
};
type Appearance = { mode: OfficeViewMode; palette: OfficeTheme };
type ActiveOffice = {
  session: OfficeSession;
  preview?: PreviewContent;
  bridgeId: string;
  generation: number;
  dirty: boolean;
  ready: boolean;
  composing: boolean;
  loading: AbortController;
  appearance: Appearance | null;
  pendingAppearance: (Appearance & { id: string; revision: number; timer: number }) | null;
  appearanceRevision: number;
};

export function useOffice(onFocus?: () => void, onSavedAs?: () => void) {
  const active = useRef<ActiveOffice | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const operation = useRef<Promise<boolean> | null>(null);
  const serialization = useRef<Pending<Snapshot> | null>(null);
  const stateRequest = useRef<Pending<State> | null>(null);
  const [document, setDocument] = useState<ActiveOffice | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const publish = () => setDocument(active.current && { ...active.current });
  const post = (type: string, data: object = {}, transfers: Transferable[] = []) => {
    if (!active.current) return;
    frame.current?.contentWindow?.postMessage({ channel: officeChannel, session: active.current.bridgeId, type, ...data }, officeOrigin, transfers);
  };

  async function open(path?: string, workspaceId?: string) {
    if (operation.current || !window.hiveDesktop?.openOffice) return false;
    return run(async () => {
      const prior = active.current;
      const element = frame.current;
      if (prior?.composing) throw new Error('请先完成当前输入，再打开另一份 Office 文档。');
      if (element) element.inert = true;
      try {
        // A second selection can refer to the same target (including after
        // Save As). Publish the prior edits before converting the candidate.
        if (prior && !await prepareOwner(prior)) return false;
        const session = await window.hiveDesktop!.openOffice!(path, workspaceId);
        if (!session) return false;
        const source = session.preview ? officePreviewPath(session) : officeSessionPath(session) + '?revision=0';
        let content: PreviewContent | undefined;
        try {
          if (session.preview) {
            const response = await requireOfficeResponse(await fetch(source));
            content = await response.json() as PreviewContent;
          }
          if (prior) await releaseOwner(prior);
        } catch (failure) {
          await fetch(source, { method: 'DELETE' }).catch(() => {});
          throw failure;
        }
        active.current = {
          session, preview: content, bridgeId: crypto.randomUUID(), generation: 0, dirty: false, ready: !!content, composing: false,
          loading: new AbortController(), appearance: null, pendingAppearance: null, appearanceRevision: 0,
        };
        setStatus(content ? '' : '正在载入编辑器…');
        publish();
        return true;
      } finally {
        if (element) element.inert = false;
      }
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

  async function load(owner: ActiveOffice) {
    const source = officeSessionPath(owner.session);
    const fetchOffice = async (url: string) => requireOfficeResponse(await fetch(url, { signal: owner.loading.signal }));
    const [binary, index] = await Promise.all([
      fetchOffice(source + '/editor').then(response => response.arrayBuffer()),
      fetchOffice(source + '/media').then(response => response.json() as Promise<Record<string, string>>),
    ]);
    const media = await Promise.all(Object.entries(index).map(async ([name, url]) => {
      if (url !== source + '/media/' + encodeURIComponent(name)) throw new Error('Office 媒体路径无效。');
      const response = await fetchOffice(url);
      return { name, binary: await response.arrayBuffer(), contentType: response.headers.get('Content-Type') || '' };
    }));
    if (active.current !== owner) return;
    const { name, kind, format } = owner.session;
    const palette = readOfficeTheme(window.document.documentElement);
    if (palette) owner.appearance = { mode: 'original', palette };
    post('open', { name, kind, format, binary, media, palette }, [binary, ...media.map(file => file.binary)]);
  }

  async function serialize(fromEditor: boolean) {
    const requestId = crypto.randomUUID();
    return new Promise<Snapshot>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        if (serialization.current?.id === requestId) serialization.current = null;
        reject(new Error('Office 编辑器没有返回保存内容。'));
      }, 6000);
      serialization.current = {
        id: requestId,
        resolve: value => { window.clearTimeout(timer); resolve(value); },
        reject: failure => { window.clearTimeout(timer); reject(failure); },
      };
      post('serialize', { requestId, fromEditor });
    });
  }

  async function refreshState(owner: ActiveOffice) {
    if (!owner.ready || owner.preview) return;
    const requestId = crypto.randomUUID();
    const current = await new Promise<State>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        stateRequest.current = null;
        reject(new Error('无法核对 Office 修改状态。'));
      }, 3000);
      stateRequest.current = {
        id: requestId,
        resolve: value => { window.clearTimeout(timer); resolve(value); },
        reject: failure => { window.clearTimeout(timer); reject(failure); },
      };
      post('document-state', { requestId });
    });
    owner.composing = current.composing;
    markChanged(owner, current.generation);
  }

  function markChanged(owner: ActiveOffice, generation: number) {
    if (generation <= owner.generation) return;
    owner.generation = generation;
    owner.dirty = true;
    setStatus('');
    publish();
  }

  async function write(owner: ActiveOffice, saveAs = false, fromEditor = false) {
    const usePicker = saveAs || requiresModernFormat(owner.session);
    if (!owner.dirty && !usePicker && !fromEditor) return true;
    if (!owner.ready || owner.composing) throw new Error('请等 Office 文档载入或当前输入完成。');
    let saved = false;
    try {
      let generation = owner.generation;
      if (owner.dirty || fromEditor) {
        const snapshot = await serialize(fromEditor);
        generation = snapshot.generation;
        const endpoint = officeSessionPath(owner.session);
        try {
          const response = await requireOfficeResponse(await fetch(
            endpoint + '/editor?revision=' + owner.session.revision,
            { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: snapshot.binary },
          ));
          owner.session = await response.json() as OfficeSession;
        } catch (failure) {
          // The backend may have staged the bytes before the response was lost.
          // Retain local edits and recover its current revision for the next save.
          const current = await fetch(endpoint).then(requireOfficeResponse)
            .then(response => response.json() as Promise<OfficeSession>).catch(() => null);
          if (current) owner.session = current;
          throw failure;
        }
      }
      const result = usePicker ? await window.hiveDesktop!.saveOfficeAs!(owner.session) :
        await requireOfficeResponse(await fetch(officeSessionPath(owner.session) + '/save', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ revision: owner.session.revision }),
        })).then(response => response.json() as Promise<OfficeSession>);
      if (!result) return false;
      owner.session = result;
      if (usePicker) onSavedAs?.();
      saved = owner.generation === generation;
      if (saved) owner.dirty = false;
      setStatus(saved ? '已保存' : '文档有新的修改');
      publish();
      return saved;
    } finally {
      post('save-result', { ok: saved, fromEditor });
    }
  }

  function save(saveAs = false, fromEditor = false) {
    const owner = active.current;
    return owner?.preview ? Promise.resolve(false) : owner ? run(() => write(owner, saveAs, fromEditor)) : Promise.resolve(true);
  }

  async function prepareOwner(owner: ActiveOffice) {
    await refreshState(owner);
    if (owner.composing) throw new Error('请先完成当前 Office 输入。');
    return !owner.dirty || await write(owner);
  }

  async function releaseOwner(owner: ActiveOffice) {
    if (owner.dirty) throw new Error('当前 Office 文档仍有未保存的修改。');
    if (!owner.preview) await requireOfficeResponse(await fetch(officeSessionPath(owner.session) + '?revision=' + owner.session.revision, { method: 'DELETE' }));
    owner.loading.abort();
    if (owner.pendingAppearance) window.clearTimeout(owner.pendingAppearance.timer);
    active.current = null;
    setStatus('');
    publish();
  }

  function close() {
    const owner = active.current;
    if (!owner) return Promise.resolve(true);
    if (operation.current) return Promise.resolve(false);
    return run(async () => {
      const element = frame.current;
      if (owner.composing) throw new Error('请先完成当前输入，再关闭 Office 文档。');
      if (element) element.inert = true;
      try {
        if (!await prepareOwner(owner)) return false;
        await releaseOwner(owner);
        return true;
      } finally {
        if (element) element.inert = false;
      }
    });
  }

  async function prepareExit() {
    if (operation.current && !await operation.current) return false;
    const owner = active.current;
    if (!owner || owner.composing) return !owner;
    // App has already made the body inert before requesting Office persistence.
    await refreshState(owner);
    return !owner.composing && (!owner.dirty || await save());
  }

  function applyAppearance(owner: ActiveOffice, mode?: OfficeViewMode) {
    if (!owner.ready || owner.preview) return;
    const prior = owner.pendingAppearance ?? owner.appearance;
    const palette = readOfficeTheme(window.document.documentElement);
    if (!palette) return;
    const appearance = { mode: mode ?? prior?.mode ?? 'original', palette };
    if (prior && appearance.mode === prior.mode && JSON.stringify(palette) === JSON.stringify(prior.palette)) return;
    if (owner.pendingAppearance) window.clearTimeout(owner.pendingAppearance.timer);
    const revision = ++owner.appearanceRevision;
    const requestId = crypto.randomUUID();
    const timer = window.setTimeout(() => {
      if (active.current === owner && owner.pendingAppearance?.id === requestId) {
        owner.pendingAppearance = null;
        setError('Office 没有确认显示设置。');
      }
    }, 4000);
    owner.pendingAppearance = { ...appearance, id: requestId, revision, timer };
    post('appearance', { requestId, revision, appearance });
  }

  function setViewMode(mode: OfficeViewMode) {
    const owner = active.current;
    if (owner?.ready && !owner.composing && !operation.current &&
      (mode === 'original' || mode === 'styled')) applyAppearance(owner, mode);
  }

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const owner = active.current;
      const data = event.data;
      if (!owner || event.origin !== officeOrigin || event.source !== frame.current?.contentWindow ||
        data?.channel !== officeChannel || data.session !== owner.bridgeId) return;
      if (data.type === 'frame-ready') void load(owner).catch(failure => {
        if (active.current === owner && !owner.loading.signal.aborted) setError(message(failure));
      });
      if (data.type === 'document-ready') { owner.ready = true; setStatus(''); applyAppearance(owner); publish(); }
      if (data.type === 'focus' && owner.ready) onFocus?.();
      if (data.type === 'changed' && Number.isSafeInteger(data.generation)) markChanged(owner, data.generation);
      if (data.type === 'appearance-result') {
        const pending = owner.pendingAppearance;
        if (!pending || pending.id !== data.requestId) return;
        window.clearTimeout(pending.timer);
        owner.pendingAppearance = null;
        if (data.ok === true && data.revision === pending.revision && data.mode === pending.mode) {
          owner.appearance = { mode: pending.mode, palette: pending.palette };
          publish();
        } else setError(typeof data.message === 'string' ? data.message : 'Office 未能应用显示设置。');
      }
      if (data.type === 'document-state-result' && Number.isSafeInteger(data.generation) && stateRequest.current?.id === data.requestId) {
        const pending = stateRequest.current;
        stateRequest.current = null;
        pending?.resolve({ generation: data.generation, composing: data.composing === true });
      }
      if (data.type === 'composing') { owner.composing = data.active === true; publish(); }
      if (data.type === 'save-requested') {
        if (!owner.ready || owner.composing || operation.current) {
          post('save-result', { ok: false, fromEditor: true });
        } else void save(data.saveAs === true, true);
      }
      if (data.type === 'error' && typeof data.message === 'string') setError(data.message);
      if ((data.type === 'serialized' || data.type === 'serialization-error') && serialization.current?.id === data.requestId) {
        const pending = serialization.current;
        serialization.current = null;
        if (!pending) return;
        if (data.type === 'serialized' && data.binary instanceof ArrayBuffer && Number.isSafeInteger(data.generation)) {
          pending.resolve({ binary: data.binary, generation: data.generation });
        }
        else pending.reject(new Error(typeof data.message === 'string' ? data.message : 'Office 编辑器返回了无效内容。'));
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  });

  useEffect(() => {
    const root = window.document.documentElement;
    const observer = new MutationObserver(() => {
      const owner = active.current;
      if (owner) applyAppearance(owner);
    });
    observer.observe(root, { attributes: true, attributeFilter: ['style', 'class'] });
    return () => observer.disconnect();
  }, []);

  const surface = document && <section className="office-panel" aria-label={document.preview ? "Office 只读预览" : "Office 编辑器"} onFocusCapture={document.preview ? () => onFocus?.() : undefined}>
    {!document.ready && !error && <span className="office-loading" role="status">{status}</span>}
    {error && <p className="office-error" role="alert">{error}</p>}
    {document.preview ? <OfficePreview key={document.session.sessionId} content={document.preview}/> : <iframe key={document.session.sessionId} ref={frame} title="ONLYOFFICE" sandbox="allow-scripts allow-same-origin"
      src={officeOrigin + '/app/frame.html?' + new URLSearchParams({ parent: window.location.origin, session: document.bridgeId })} />}
  </section>;

  return {
    open, save, saveAs: () => save(true), close, surface, prepareExit,
    setViewMode, viewMode: document?.appearance?.mode ?? 'original',
    active: !!document, session: document?.session ?? null, ready: !!document?.ready, dirty: !!document?.dirty, status,
    canSave: !!document?.ready && !!document.dirty && !busy && !document.composing,
    busy, composing: !!document?.composing, openError: !document ? error : '',
  };
}
