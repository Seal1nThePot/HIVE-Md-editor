'use strict';

const query = new URLSearchParams(location.search);
const parentOrigin = query.get('parent');
const session = query.get('session');
const requestPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;
if (!parentOrigin || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(parentOrigin)) throw new Error('Invalid editor host');
if (!session || !requestPattern.test(session)) throw new Error('Invalid editor session');

const parentMessage = (type, payload = {}, transfers = []) =>
  parent.postMessage({ channel: 'hive-office', session, type, ...payload }, parentOrigin, transfers);
let documentBridge;
let editor;
let appearance = { mode: 'original', palette: null };
let appearanceRevision = 0;
const vendorFrame = () => document.querySelector('iframe#editor-host, #editor-host iframe, body > iframe')?.contentWindow;

function editorError(message) {
  parentMessage('error', { message });
}

function openDocument({ name, kind, format, binary, media, palette }) {
  if (documentBridge) return;
  appearance = { ...appearance, palette };
  if (palette?.workspace && /^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(palette.workspace))
    document.documentElement.style.backgroundColor = palette.workspace;
  const transfer = new Map(media.map(item => [item.name, URL.createObjectURL(new Blob([item.binary], { type: item.contentType }))]));
  documentBridge = Object.freeze({
    name, kind, binary, palette,
    changed(generation) { parentMessage('changed', { generation }); },
    composing(active) { parentMessage('composing', { active }); },
    focus() { parentMessage('focus'); },
    save(saveAs) { parentMessage('save-requested', { saveAs }); },
    error: editorError,
    image(name) { return transfer.get(name); },
  });
  // DocsAPI uses this marker to initialize the bundled UI in the desktop/offline configuration.
  window.AscDesktopEditor = { execCommand() {} };
  editor = new DocsAPI.DocEditor('editor-host', {
    type: 'desktop', width: '100%', height: '100%', documentType: kind,
    document: {
      key: crypto.randomUUID(), url: '_offline_', title: name.replace(/[<>&]/g, '_'),
      // The offline vendor menu gates its native Save As action on download.
      // LocalFileSave still checks the exact output type and uses HIVE's picker.
      fileType: format, permissions: { edit: true, download: true, print: false, chat: false },
    },
    editorConfig: {
      lang: 'zh', mode: 'edit', targetApp: 'desktop', user: { id: 'hive-local', name: '本机用户' },
      customization: { autosave: false, forcesave: false, help: false, feedback: false, plugins: false },
    },
    events: {
      onDocumentReady() {
        const vendor = vendorFrame();
        if (!vendor?.hiveOfficeVendorReady) { editorError('Office 编辑器未完成初始化。'); return; }
        try { vendor.hiveOfficeVendorReady(appearance); }
        catch (error) { editorError(error.message); }
        parentMessage('document-ready');
      },
      onDownloadAs() { editorError('本地 Office 仅支持通过保存或另存为写入文档。'); },
      onError(event) { editorError(`Office 编辑器错误 ${event.data?.errorCode ?? event.data?.errorId ?? ''}`.trim()); },
    },
  });
}

// Nested vendor frame and this document share the isolated scheme, outside HIVE's app origin.
Object.defineProperty(window, 'hiveOfficeDocument', { get: () => documentBridge });

addEventListener('message', event => {
  const data = event.data;
  if (event.source !== parent || event.origin !== parentOrigin || data?.channel !== 'hive-office' || data.session !== session) return;
  const { type, requestId } = data;
  if (['serialize', 'document-state', 'appearance'].includes(type) && !requestPattern.test(requestId ?? '')) return;
  try {
    if (type === 'open') openDocument(data);
    if (type === 'serialize') {
      const result = vendorFrame()?.hiveOfficeSerialize(data.fromEditor === true);
      if (!result) throw new Error('Office 文档仍在加载。');
      parentMessage('serialized', { requestId, ...result }, [result.binary]);
    }
    if (type === 'save-result') vendorFrame()?.hiveOfficeSaveFinished(data.ok === true, data.fromEditor === true);
    if (type === 'document-state') {
      const state = vendorFrame()?.hiveOfficeState();
      if (state) parentMessage('document-state-result', { requestId, ...state });
    }
    if (type === 'appearance') {
      if (!Number.isSafeInteger(data.revision) || data.revision <= appearanceRevision) return;
      const result = vendorFrame()?.hiveOfficeAppearance?.(data.appearance);
      if (!result?.applied) throw new Error('Office 版面尚未准备好。');
      appearance = data.appearance;
      appearanceRevision = data.revision;
      document.documentElement.style.backgroundColor = appearance.palette.workspace;
      parentMessage('appearance-result', { requestId, revision: data.revision, ok: true, ...result });
    }
  } catch (error) {
    if (type === 'serialize') parentMessage('serialization-error', { requestId, message: error.message });
    else if (type === 'appearance') parentMessage('appearance-result', { requestId, ok: false, message: error.message });
    else editorError(error.message);
  }
});

parentMessage('frame-ready');
