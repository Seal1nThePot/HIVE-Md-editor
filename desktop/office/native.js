'use strict';

// The official desktop SDK expects the CEF host methods during editor initialization.
// This bridge only handles one document which the parent has already loaded as bytes.
const owner = parent.hiveOfficeDocument;
if (!owner) throw new Error('Office document missing');
let api;
let opened = false;
let nativeSave = false;
let saved = true;
let generation = 0;
let serializedGeneration = -1;
let exportHeader;
let exportSize;
let composing = false;
const appearance = window.hiveOfficeCreateAppearance(owner);

window.RendererProcessVariable = {
  theme: { id: 'theme-white', type: 'light', system: 'light' }, localthemes: {}, rtl: false,
};

// Keep the converter's media names in the model/export. Blob URLs are local to
// this frame and are substituted only when an HTML image is drawn.
const virtualMedia = 'file:///hive-office/media/';
const imageSource = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
Object.defineProperty(HTMLImageElement.prototype, 'src', {
  ...imageSource,
  set(value) {
    const url = String(value);
    if (!url.startsWith(virtualMedia)) { imageSource.set.call(this, value); return; }
    const name = decodeURIComponent(url.slice(virtualMedia.length));
    const local = owner.image(name);
    if (local) imageSource.set.call(this, local);
    else queueMicrotask(() => this.dispatchEvent(new Event('error')));
  },
});

function changed() {
  if (opened) { saved = false; owner.changed(++generation); }
}
window.addEventListener('error', event => { if (event.error?.stack) console.error(event.error.stack); });
window.addEventListener('compositionstart', () => { composing = true; owner.composing(true); }, true);
window.addEventListener('compositionend', () => { composing = false; owner.composing(false); }, true);
window.addEventListener('pointerdown', () => { if (opened) owner.focus(); }, true);
window.addEventListener('focusin', () => { if (opened) owner.focus(); }, true);

window.AscDesktopEditor = {
  execCommand(command) {
    if (command === 'webapps:entry') {
      queueMicrotask(() => window.on_native_message?.('window:features', '{"singlewindow":false}'));
    }
    return '';
  },
  getAdditionalEditorConfigs() { return '{}'; },
  GetAdditionalEditorConfigs() { return '{}'; },
  GetInstallPlugins() { return '[{"url":"","pluginsData":[]},{"url":"","pluginsData":[]}]'; },
  IsLocalFile() { return true; },
  IsLocalFileExist() { return false; },
  isSupportPlugins() { return false; },
  isBlockchainSupport() { return false; },
  IsSupportMedia() { return false; },
  IsFilePrinting() { return false; },
  GetSupportedScaleValues() { return [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.5, 4]; },
  CheckNeedWheel() { return false; },
  CryptoMode() { return 0; },
  CreateEditorApi(editor) { api = editor; appearance.bind(editor); },
  CheckUserId() { return 'hive-local'; },
  SetDocumentName() {},
  LocalFileGetSourcePath() { return owner.name; },
  LocalFileRecents() { return '[]'; },
  GetFontsSprite() { return ''; },
  GetFontThumbnailHeight() { return 0; },
  GetSpellCheckLanguages() { return []; },
  SpellCheck(command) {
    // No desktop dictionaries are provisioned in the pinned local runtime.
    // Complete the vendor's queue-clear handshake after disabling spellcheck.
    if (command === 'clear' || command === '{"type":"clear"}')
      queueMicrotask(() => window.asc_nativeOnSpellCheck?.('clear'));
  },
  LocalFileGetOpenChangesCount() { return 0; },
  LocalFileGetSaved() { return saved; },
  LocalFileGetImageUrl(url) { return url; },
  LocalFileGetImageUrlCorrect(url) { return url; },
  GetOpenedFile() { return owner.binary; },
  LocalStartOpen() {
    if (opened) return;
    opened = true;
    queueMicrotask(() => {
      const afterOpen = window.DesktopAfterOpen;
      if (window.uitype === 'cell' && typeof afterOpen === 'function') {
        // On an embedded first load the built-in spellcheck panel is created by the
        // asynchronous post-load bundle, even if the base styles have loaded first.
        window.DesktopAfterOpen = editor => {
          const styles = window.styles_loaded;
          window.styles_loaded = false;
          try { return afterOpen(editor); }
          finally { window.styles_loaded = styles; }
        };
      }
      try { window.DesktopOfflineAppDocumentEndLoad('/hive-office', 'binary_content://Editor.bin', 0); }
      catch (error) { console.error(error.stack); owner.error(error.message); }
      finally { window.DesktopAfterOpen = afterOpen; }
    });
  },
  onDocumentModifiedChanged(modified) { if (modified === true) changed(); },
  LocalFileSaveChanges(_changes, _deleteIndex, count) { if (count > 0) changed(); },
  // The SDK emits this notification before LocalFileSave supplies the requested
  // format and save mode. Only LocalFileSave may initiate a disk write.
  OnSave() {},
  LocalFileSave(flags, password, _docInfo, fileType, extra) {
    if (nativeSave) return;
    // DesktopOfflineAppDocumentStartSave sends the destination type separately
    // from its 'saveas=true;' flag in both pinned Office editors.
    const modernType = owner.kind === 'word' ? window.Asc?.c_oAscFileType?.DOCX : window.Asc?.c_oAscFileType?.XLSX;
    let printing = false;
    try { printing = typeof extra === 'string' && !!extra && JSON.parse(extra)?.isPrint === true; }
    catch { printing = true; }
    if ((flags !== '' && flags !== 'saveas=true;') ||
      (fileType !== 0 && (flags !== 'saveas=true;' || fileType !== modernType)) || password || printing) {
      owner.error(owner.kind === 'word' ? '本地只支持保存 Word 或另存为 DOCX。' : '本地只支持保存 Excel 或另存为 XLSX。');
      queueMicrotask(() => window.DesktopOfflineAppDocumentEndSave?.(1));
      return;
    }
    nativeSave = true;
    owner.save(flags === 'saveas=true;');
  },
  GetDropFiles() { return '[]'; },
  SetLocalRestrictions() {},
  OpenFilenameDialog() {},
  SetAdvancedOptions() {},
};

window.hiveOfficeVendorReady = function(state) {
  const editor = api || window.Asc?.editor || window.editor;
  if (!editor) throw new Error('Office 编辑器仍在加载。');
  appearance.bind(editor);
  if (owner.kind === 'word') editor.asc_setSpellCheck?.(false);
  appearance.ready();
  if (state?.palette) appearance.apply(state);
};
window.hiveOfficeAppearance = appearance.apply;

window.hiveOfficeState = function() {
  if (opened && !composing) (api || window.Asc?.editor || window.editor)?.asc_closeCellEditor?.();
  return { generation, composing };
};

window.hiveOfficeSerialize = function(fromEditor) {
  const editor = api || window.Asc?.editor || window.editor;
  if (!opened || !editor?.asc_nativeGetFileData) throw new Error('Office 文档仍在加载。');
  if (!fromEditor && !nativeSave) editor.asc_closeCellEditor?.();
  exportHeader = undefined;
  exportSize = undefined;
  const previousNative = window.native;
  window.native = { ...previousNative, Save_End(header, size) { exportHeader = header; exportSize = size; } };
  let source;
  try { source = editor.asc_nativeGetFileData(); }
  finally { window.native = previousNative; }
  if (!source || !Number.isSafeInteger(exportSize) || exportSize <= 0 || exportSize > source.byteLength) {
    throw new Error('Office 编辑器没有返回完整的保存内容。');
  }
  const bytes = source instanceof ArrayBuffer ? new Uint8Array(source, 0, exportSize) :
    new Uint8Array(source.buffer, source.byteOffset, exportSize);
  const signature = String.fromCharCode(...bytes.subarray(0, 4));
  serializedGeneration = generation;
  if (signature === 'DOCY' || signature === 'XLSY') return { binary: bytes.slice().buffer, generation };
  if (!/^(DOCY|XLSY);v\d+;\d+;$/.test(exportHeader)) throw new Error('Office 编辑器返回了未知的保存格式。');
  const header = new TextEncoder().encode(exportHeader);
  const serialized = new Uint8Array(header.length + bytes.length);
  serialized.set(header);
  serialized.set(bytes, header.length);
  return { binary: serialized.buffer, generation };
};

window.hiveOfficeSaveFinished = function(success, fromEditor) {
  const unchanged = success && generation === serializedGeneration;
  if (unchanged) saved = true;
  if (fromEditor && nativeSave) {
    nativeSave = false;
    window.DesktopOfflineAppDocumentEndSave?.(unchanged ? 0 : 1);
  }
};
