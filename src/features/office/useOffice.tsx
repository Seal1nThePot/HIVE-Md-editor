import { useEffect, useRef, useState } from 'react';
import {
  officeChannel, officeOrigin, officeSessionPath, requireOfficeResponse, requiresModernFormat, type OfficeSession,
} from './officeSession';
import './office.css';

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

type Snapshot = { binary: ArrayBuffer; generation: number };
type State = { generation: number; composing: boolean };
type Pending<T> = {
  id: string;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
};
type ActiveOffice = {
  session: OfficeSession;
  generation: number;
  dirty: boolean;
  ready: boolean;
  composing: boolean;
  loading: AbortController;
};

export function useOffice() {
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
  const post = (type: string, data: object = {}, transfers: Transferable[] = []) =>
    frame.current?.contentWindow?.postMessage({ channel: officeChannel, type, ...data }, officeOrigin, transfers);

  async function open() {
    if (active.current || operation.current || !window.hiveDesktop?.openOffice) return;
    await run(async () => {
      const session = await window.hiveDesktop!.openOffice!();
      if (!session) return false;
      active.current = { session, generation: 0, dirty: false, ready: false, composing: false, loading: new AbortController() };
      setStatus('正在载入编辑器…');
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
    post('open', { name, kind, format, binary, media }, [binary, ...media.map(file => file.binary)]);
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
    if (!owner.ready) return;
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
      saved = owner.generation === generation;
      if (saved) owner.dirty = false;
      setStatus(saved ? '已保存' : '文档有新的修改');
      publish();
      return saved;
    } finally {
      post('save-result', { ok: saved });
    }
  }

  function save(saveAs = false, fromEditor = false) {
    const owner = active.current;
    return owner ? run(() => write(owner, saveAs, fromEditor)) : Promise.resolve(true);
  }

  function close() {
    const owner = active.current;
    if (!owner || operation.current) return;
    void run(async () => {
      const element = frame.current;
      if (owner.composing) throw new Error('请先完成当前输入，再关闭 Office 文档。');
      if (element) element.inert = true;
      try {
        await refreshState(owner);
        if (owner.composing) throw new Error('请先完成当前输入，再关闭 Office 文档。');
        if (owner.dirty && !await write(owner)) return false;
        await requireOfficeResponse(await fetch(officeSessionPath(owner.session) + '?revision=' + owner.session.revision, { method: 'DELETE' }));
        owner.loading.abort();
        active.current = null;
        setStatus('');
        publish();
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

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const owner = active.current;
      const data = event.data;
      if (!owner || event.origin !== officeOrigin || event.source !== frame.current?.contentWindow || data?.channel !== officeChannel) return;
      if (data.type === 'frame-ready') void load(owner).catch(failure => {
        if (active.current === owner && !owner.loading.signal.aborted) setError(message(failure));
      });
      if (data.type === 'document-ready') { owner.ready = true; setStatus(''); publish(); }
      if (data.type === 'changed' && Number.isSafeInteger(data.generation)) markChanged(owner, data.generation);
      if (data.type === 'document-state-result' && Number.isSafeInteger(data.generation) && stateRequest.current?.id === data.requestId) {
        const pending = stateRequest.current;
        stateRequest.current = null;
        pending?.resolve({ generation: data.generation, composing: data.composing === true });
      }
      if (data.type === 'composing') owner.composing = data.active === true;
      if (data.type === 'save-requested' && owner.ready) void save(data.saveAs === true, true);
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

  const panel = document && <section className="office-panel" aria-label="Office 编辑器">
    <div className="office-toolbar">
      <strong title={document.session.name}>{document.session.name}{document.dirty ? ' •' : ''}</strong>
      <span role="status">{busy ? '正在处理…' : status}</span>
      <button type="button" onClick={() => void save()} disabled={busy || !document.ready || !document.dirty || requiresModernFormat(document.session)}>保存 Office</button>
      <button type="button" onClick={() => void save(true)} disabled={busy || !document.ready}>另存为</button>
      <button type="button" onClick={close} disabled={busy}>关闭 Office</button>
    </div>
    {error && <p className="office-error" role="alert">{error}</p>}
    <iframe key={document.session.sessionId} ref={frame} title="ONLYOFFICE" sandbox="allow-scripts allow-same-origin"
      src={officeOrigin + '/app/frame.html?parent=' + encodeURIComponent(window.location.origin)} />
  </section>;

  return { open, save, panel, prepareExit, active: !!document, dirty: !!document?.dirty,
    canSave: !!document?.ready && !!document.dirty && !busy, busy, openError: !document ? error : '' };
}
