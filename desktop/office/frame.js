'use strict';

const parentOrigin = new URLSearchParams(location.search).get('parent');
if (!parentOrigin || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(parentOrigin)) throw new Error('Invalid editor host');

const parentMessage = (type, payload = {}, transfers = []) =>
  parent.postMessage({ channel: 'hive-office', type, ...payload }, parentOrigin, transfers);
let documentBridge;
let editor;

function editorError(message) {
  parentMessage('error', { message });
}

function openDocument({ name, kind, format, binary, media }) {
  if (documentBridge) return;
  const transfer = new Map(media.map(item => [item.name, URL.createObjectURL(new Blob([item.binary], { type: item.contentType }))]));
  documentBridge = Object.freeze({
    name, binary,
    changed(generation) { parentMessage('changed', { generation }); },
    composing(active) { parentMessage('composing', { active }); },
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
      fileType: format, permissions: { edit: true, download: false, print: false, chat: false },
    },
    editorConfig: {
      lang: 'zh', mode: 'edit', targetApp: 'desktop', user: { id: 'hive-local', name: '本机用户' },
      customization: { autosave: false, forcesave: false, help: false, feedback: false, plugins: false },
    },
    events: {
      onDocumentReady() { parentMessage('document-ready'); },
      onError(event) { editorError(`Office 编辑器错误 ${event.data?.errorCode ?? event.data?.errorId ?? ''}`.trim()); },
    },
  });
}

// Nested vendor frame and this document share the isolated scheme, outside HIVE's app origin.
Object.defineProperty(window, 'hiveOfficeDocument', { get: () => documentBridge });

addEventListener('message', event => {
  if (event.source !== parent || event.origin !== parentOrigin || event.data?.channel !== 'hive-office') return;
  const { type, requestId } = event.data;
  try {
    if (type === 'open') openDocument(event.data);
    if (type === 'serialize') {
      const vendor = document.querySelector('iframe')?.contentWindow;
      const result = vendor?.hiveOfficeSerialize(event.data.fromEditor === true);
      if (!result) throw new Error('Office 文档仍在加载。');
      parentMessage('serialized', { requestId, ...result }, [result.binary]);
    }
    if (type === 'save-result') document.querySelector('iframe')?.contentWindow?.hiveOfficeSaveFinished(event.data.ok === true);
    if (type === 'document-state') {
      const state = document.querySelector('iframe')?.contentWindow?.hiveOfficeState();
      if (state) parentMessage('document-state-result', { requestId, ...state });
    }
  } catch (error) {
    if (type === 'serialize') parentMessage('serialization-error', { requestId, message: error.message });
    else editorError(error.message);
  }
});

parentMessage('frame-ready');
