import { app, BrowserWindow, dialog, session } from 'electron';
import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import '../desktop/main.mjs';

const output = process.env.HIVE_OFFICE_VERIFY_RESULT;
const input = process.env.HIVE_OFFICE_VERIFY_INPUT;
const preview = process.env.HIVE_OFFICE_VERIFY_PREVIEW === '1';
if (!output || !input) throw new Error('Missing isolated Office verification directories.');
const files = [];
const destinations = [];
let saveDialogs = 0;
const report = { mode: 'Hidden non-focusable Electron, real HIVE app and C# backend; edits through ONLYOFFICE SDK', checks: [], console: [], resources: [] };
const check = (condition, name) => { assert.ok(condition, name); report.checks.push(name); };
const hash = buffer => createHash('sha256').update(buffer).digest('hex');

// The production BrowserWindow starts hidden. Keep every window hidden for this
// run, including tool windows, while using the normal application and IPC.
BrowserWindow.prototype.show = function() {};
BrowserWindow.prototype.showInactive = function() {};
BrowserWindow.prototype.focus = function() {};
BrowserWindow.prototype.moveTop = function() {};
dialog.showOpenDialog = async () => {
  const file = files.shift();
  if (!file) throw new Error('Unexpected Office file picker');
  return { canceled: false, filePaths: [file] };
};
dialog.showSaveDialog = async () => {
  saveDialogs++;
  const filePath = destinations.shift();
  if (!filePath) throw new Error('Unexpected Save As picker');
  return { canceled: false, filePath };
};
dialog.showErrorBox = (title, content) => report.console.push({ level: 'error', message: title + ' ' + content });
let window;
let exitCode = 1;
let reportWritten = false;
app.on('browser-window-created', (_event, created) => {
  created.setFocusable(false);
  if (!window) window = created;
  created.webContents.setBackgroundThrottling(false);
  created.webContents.on('console-message', ({ level, sourceId, lineNumber, message }) => {
    if (level === 'error' || level === 'warning') report.console.push({ level, sourceId, lineNumber, message });
  });
});

async function until(operation, name, timeout = 15000) {
  const limit = Date.now() + timeout;
  let failure;
  while (Date.now() < limit) {
    try { const result = await operation(); if (result) return result; }
    catch (error) { failure = error; }
    await delay(80);
  }
  throw new Error(name + (failure ? ' · ' + failure.message : ''));
}

function evaluate(fn, ...params) {
  return window.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(params)})`);
}

function getVendor() {
  return window.webContents.mainFrame.framesInSubtree.find(frame =>
    /^hive-office:\/\/engine\/web-apps\/apps\/(documenteditor|spreadsheeteditor)\//.test(frame.url));
}

function vendorEvaluate(fn, ...params) {
  return getVendor().executeJavaScript(`(${fn})(...${JSON.stringify(params)})`);
}

function click(label, scope = '.app-header,.office-document-bar') {
  return evaluate((label, scope) => {
    const button = [...document.querySelectorAll(scope)].flatMap(panel => [...panel.querySelectorAll('button')])
      .find(button => !button.closest('[hidden]') && (button.textContent.trim() === label || button.getAttribute('aria-label') === label));
    if (!button || button.disabled) throw new Error('Disabled or missing Office control ' + label);
    button.click();
  }, label, scope);
}

async function open(file, repositoryRelative) {
  const previousFrame = getVendor()?.frameTreeNodeId;
  if (repositoryRelative) {
    await until(() => evaluate(value => {
      const row = [...document.querySelectorAll('[role="treeitem"]')].find(candidate => candidate.dataset.path === value);
      if (!row) return false;
      row.click();
      return true;
    }, repositoryRelative), 'Repository file was not listed');
  } else {
    files.push(file);
    await click('打开本地文件', '.app-header');
  }
  await until(async () => {
    const frame = getVendor();
    return frame && frame.frameTreeNodeId !== previousFrame && await evaluate(() =>
      [...document.querySelectorAll('.office-document-bar button')].some(button => button.textContent === '原视图' && !button.disabled));
  },
  'Office SDK never reached document-ready');
  const renderer = await until(() => vendorEvaluate(() => {
    const masks = [...document.querySelectorAll('#loading-mask, .loadmask')];
    const visibleMasks = masks.filter(view => view.getBoundingClientRect().height && getComputedStyle(view).visibility !== 'hidden' && getComputedStyle(view).opacity !== '0');
    const visibleCanvases = [...document.querySelectorAll('canvas')].filter(canvas => {
      const bounds = canvas.getBoundingClientRect();
      return bounds.width > 200 && bounds.height > 100 && getComputedStyle(canvas).visibility !== 'hidden';
    });
    return !visibleMasks.length && visibleCanvases.length ? { visibleCanvases: visibleCanvases.length } : null;
  }), 'Office toolbar and canvases never reached their painted layout');
  report.renderer = { ...report.renderer, [path.extname(file)]: renderer };
  await vendorEvaluate(() => {
    const control = [...document.querySelectorAll('button,a')].find(item => item.getClientRects().length && item.textContent.trim() === '知道了');
    control?.click();
  });
  const isolation = await vendorEvaluate(() => {
    let topIsolated = false;
    try { void top.document; }
    catch { topIsolated = true; }
    return {
      node: typeof process !== 'undefined' && !!process.versions?.node ||
        typeof require === 'function' && typeof require.resolve === 'function',
      hivePreload: !!window.hiveDesktop, topIsolated,
    };
  });
  report.isolation = isolation;
  check(!isolation.node && !isolation.hivePreload && isolation.topIsolated, 'Vendor frame is isolated from HIVE and Node.');
}

async function close() {
  await click('关闭', '.office-document-bar');
  await until(() => evaluate(() => !document.querySelector('.office-panel')), 'Office document did not close');
}

const saveEnabled = () => !!document.querySelector('.app-header [aria-label="保存 Office 文档"]:not(:disabled)');
const appearsSaved = () => document.querySelector('.office-document-status')?.textContent === '已保存';

async function save(native = false) {
  await until(() => evaluate(saveEnabled), 'SDK did not mark the HIVE session dirty');
  if (native) await nativeFileOperation(['fm-btn-save']);
  else await click('保存', '.office-document-bar');
  await until(() => evaluate(appearsSaved), 'Office save did not complete');
}

async function screenshot(filename) {
  const frame = () => new Promise((resolve, reject) => {
    function capture(_event, _rect, image) {
      clearTimeout(timer);
      resolve(image);
    }
    const timer = setTimeout(() => {
      window.webContents.removeListener('paint', capture);
      reject(new Error('Hidden renderer did not paint ' + filename));
    }, 3000);
    window.webContents.once('paint', capture);
    window.webContents.invalidate();
  });
  await frame();
  await delay(300);
  const image = await frame();
  check(!image.isEmpty(), 'Hidden renderer produced a screenshot for ' + filename);
  await writeFile(path.join(output, filename), image.toPNG());
}

async function setView(label) {
  await click(label, '.office-document-bar');
  await until(() => evaluate(text => [...document.querySelectorAll('.office-document-views button')]
    .some(button => button.textContent === text && button.getAttribute('aria-pressed') === 'true'), label),
  label + ' did not receive an editor appearance acknowledgement');
}

async function openMarkdownFromRepository() {
  await until(() => evaluate(() => {
    const item = document.querySelector('[role="treeitem"][data-path="layout-note.md"]');
    if (!item) return false;
    item.click();
    return true;
  }), 'Markdown file was not listed alongside Office files');
  await until(() => evaluate(() => document.querySelector('[data-panel-id="editor"] .cm-content')?.textContent.includes('Office 整合保留文稿')),
    'Ordinary opening did not load the existing Markdown');
}

function nativeTool(id, click = false) {
  return vendorEvaluate((id, click) => {
    const quickAccess = { 'id-toolbar-btn-undo': '#slot-btn-dt-undo', 'id-toolbar-btn-redo': '#slot-btn-dt-redo' }[id];
    const selector = '#toolbar #' + id + (quickAccess ? ',#app-title ' + quickAccess : '');
    const control = [...document.querySelectorAll(selector)].find(item => item.getClientRects().length);
    if (!control?.getClientRects().length) return null;
    const button = control.matches('button') ? control : control.querySelector('button');
    if (!button || button.disabled || control.closest('.disabled,[aria-disabled="true"]')) return null;
    if (click) button.click();
    return { pressed: button.classList.contains('active') || control.classList.contains('active'), label: button.getAttribute('aria-label') };
  }, id, click);
}

function nativeDiagnostics() {
  return vendorEvaluate(() => {
    const describe = node => ({ id: node.id, className: node.className, width: Math.round(node.getBoundingClientRect().width),
      height: Math.round(node.getBoundingClientRect().height), title: node.title, html: node.outerHTML.slice(0, 350) });
    return {
      toolbar: [...document.querySelectorAll('#toolbar,#toolbar .toolbar,#app-title')].map(describe),
      tabs: [...document.querySelectorAll('#toolbar [role="tab"]')].map(describe),
      controls: [...document.querySelectorAll('[id*="undo"],[id*="redo"],[id*="btn-bold"],[id*="align-center"],[id*="fm-btn-save"]')].map(describe),
    };
  });
}

async function nativeTab(tab) {
  await until(() => vendorEvaluate(tab => {
    const link = document.querySelector('#toolbar [role="tab"][data-tab="' + tab + '"]');
    if (!link?.getClientRects().length) return false;
    const strip = link.closest('ul[role="tablist"]');
    const bounds = strip.getBoundingClientRect();
    const target = link.getBoundingClientRect();
    const direction = target.left >= bounds.right - 12 ? 'right' : target.right <= bounds.left + 12 ? 'left' : null;
    const scroll = direction && strip.closest('.tabs').querySelector('.scroll.' + direction);
    if (scroll?.getClientRects().length) { scroll.click(); return false; }
    link.click();
    return true;
  }, tab), 'Native Office tab was unavailable: ' + tab);
  await until(() => vendorEvaluate(tab => {
    const panel = document.querySelector('#toolbar [role="tabpanel"][data-tab="' + tab + '"]');
    return !!panel?.getClientRects().length && panel.getBoundingClientRect().height > 10;
  }, tab), 'Native Office tool groups did not open: ' + tab);
}

async function nativeFileOperation(ids) {
  await until(() => vendorEvaluate(() => {
    const button = document.querySelector('#toolbar [role="tab"][data-tab="file"]');
    if (!button?.getClientRects().length) return false;
    button.click();
    return true;
  }), 'Native File tab was unavailable');
  const control = await until(() => vendorEvaluate(ids => {
    for (const id of ids) {
      const item = document.getElementById(id);
      const command = item?.querySelector('[role="menuitem"],button,a') ?? item;
      if (!command?.getClientRects().length || command.closest('.disabled,[aria-disabled="true"]')) continue;
      command.click();
      return id;
    }
    return false;
  }, ids), 'Native File action did not appear: ' + ids.join(', '));
  (report.nativeFileActions ??= []).push(control);
}

async function format(id, state) {
  await until(() => nativeTool(id, true), id + ' was not enabled in the native Office ribbon');
  if (state != null) await until(async () => (await nativeTool(id))?.pressed === state, id + ' was not reflected in the native Office control');
}

function findWordMarker() {
  return vendorEvaluate(() => {
    const options = new AscCommon.CSearchSettings();
    options.put_Text('HIVE020_WORD_EDITED');
    return Asc.editor.asc_findText(options, true);
  });
}

async function keepOfficeWhileUsingMarkdown() {
  const original = getVendor().frameTreeNodeId;
  const before = await vendorEvaluate(() => Asc.editor.asc_GetSelectedText(true));
  check(before.includes('HIVE020_WORD_EDITED'), 'The edited Word text is selected before switching tabs');
  await evaluate(() => document.querySelector('[data-panel-tab="editor"]').click());
  const note = await until(() => evaluate(() => {
    if (!document.querySelector('.office-ribbon') || document.querySelector('.office-document-bar')?.getClientRects().length) return null;
    const body = document.querySelector('[data-panel-id="editor"] .cm-content');
    return body?.getClientRects().length ? body.textContent : null;
  }), 'Markdown tab and ribbon did not return while Office remained editing');
  await evaluate(() => {
    const body = document.querySelector('[data-panel-id="editor"] .cm-content');
    body.focus();
    const range = document.createRange();
    range.selectNodeContents(body);
    range.collapse(false);
    const selected = getSelection();
    selected.removeAllRanges();
    selected.addRange(range);
    document.execCommand('insertText', false, '验');
  });
  await until(() => evaluate(() => document.querySelector('[data-panel-id="editor"] .cm-content').textContent.includes('验')),
    'Markdown real editor did not accept a change');
  await evaluate(() => {
    const editor = document.querySelector('[data-panel-id="editor"] .cm-content');
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }));
  });
  await until(() => evaluate(value => document.querySelector('[data-panel-id="editor"] .cm-content').textContent === value, note),
    'Markdown undo did not restore the original text');
  await evaluate(() => document.querySelector('[data-panel-tab="editor:office"]').click());
  await until(() => evaluate(() => !!document.querySelector('.office-document-bar[data-office-kind="word"]')?.getClientRects().length && !document.querySelector('.office-ribbon')),
    'Office tab did not restore its ribbon');
  check(getVendor().frameTreeNodeId === original && await evaluate(saveEnabled), 'Switching to Markdown and back retains the same dirty Office frame');
  const after = await vendorEvaluate(() => Asc.editor.asc_GetSelectedText(true));
  assert.equal(after, before);
  report.wordSelectionSwitch = { before, after, frameTreeNodeId: original };
  report.wordToolbarAfterMarkdown = await nativeDiagnostics();
}

async function formatWord() {
  await nativeTab('home');
  check(await findWordMarker() === 1, 'Word SDK selected the newly edited paragraph');
  await keepOfficeWhileUsingMarkdown();
  await keepOfficeWhileUsingScratch();
  await setView('原视图');
  await setView('风格化');
  check(await findWordMarker() === 1, 'Word selects the text after switching between both views');
  await format('id-toolbar-btn-bold', true);
  await format('id-toolbar-btn-undo', null);
  await until(() => nativeTool('id-toolbar-btn-redo'), 'Native Word redo was not enabled after undo');
  await format('id-toolbar-btn-redo', null);
  await until(async () => (await nativeTool('id-toolbar-btn-bold'))?.pressed === true, 'Native Word redo did not restore bold');
  await format('id-toolbar-btn-align-center', true);
  report.checks.push('The native Word ribbon applied bold, undo, redo and center after switching both views');
  await screenshot('word-native-styled-editing.png');
}

async function keepOfficeWhileUsingScratch() {
  const original = getVendor().frameTreeNodeId;
  const before = await vendorEvaluate(() => Asc.editor.asc_GetSelectedText(true));
  await click('面板', '.app-header');
  await click('草稿', '.panel-manager');
  const scratch = await until(async () => {
    for (const candidate of BrowserWindow.getAllWindows()) {
      if (await candidate.webContents.executeJavaScript("!!document.querySelector('[data-panel-id=\"scratch\"] .cm-content')?.getClientRects().length").catch(() => false)) return candidate;
    }
    return null;
  }, 'Scratch did not open in a workbench panel');
  const inScratch = fn => scratch.webContents.executeJavaScript(`(${fn})()`);
  report.scratchFocus = await inScratch(() => {
    const editor = document.querySelector('[data-panel-id="scratch"] .cm-content');
    editor.blur();
    editor.focus();
    editor.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    return { active: document.activeElement === editor, nativeFocus: document.hasFocus() };
  });
  await until(() => evaluate(() => !!document.querySelector('.app-header [aria-label="保存自由草稿"]') && !!document.querySelector('.office-ribbon')),
    'Scratch focus did not switch the toolbar and save target');
  await inScratch(() => document.execCommand('insertText', false, 'scratch-021'));
  await until(() => inScratch(() => document.querySelector('[data-panel-id="scratch"] .cm-content').textContent.includes('scratch-021')),
    'Scratch editor did not receive its test text');
  await click('开始', '.office-ribbon');
  await click('撤销', '.office-ribbon');
  await until(() => inScratch(() => !document.querySelector('[data-panel-id="scratch"] .cm-content').textContent.includes('scratch-021')),
    'The HIVE toolbar did not undo the Scratch edit');
  await vendorEvaluate(() => {
    const page = document.querySelector('#id_main canvas, #id_main');
    if (!page) throw new Error('The Word editing surface was unavailable');
    page.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  });
  await until(() => evaluate(() => !!document.querySelector('.app-header [aria-label="保存 Office 文档"]') && !document.querySelector('.office-ribbon')),
    'Returning to the active Office frame did not restore the Office toolbar');
  const after = await vendorEvaluate(() => Asc.editor.asc_GetSelectedText(true));
  assert.equal(after, before);
  report.wordScratchSwitch = { before, after, frameTreeNodeId: original };
  check(getVendor().frameTreeNodeId === original && await evaluate(saveEnabled), 'The Scratch toolbar edits Scratch and preserves the selected, dirty Office frame');
}

async function formatExcel() {
  await nativeTab('home');
  await vendorEvaluate(() => Asc.editor.GetSheet('Sheet1').GetRange('B2').Select());
  await format('id-toolbar-btn-bold', true);
  if (!(await nativeTool('id-toolbar-btn-align-center'))) await format('id-toolbar-btn-halign', null);
  await format('id-toolbar-btn-align-center', true);
  report.checks.push('The native Excel ribbon applied bold and center to B2');
  await screenshot('excel-native-styled-editing.png');
}

async function canvasPalette() {
  return vendorEvaluate(() => {
    const read = name => getComputedStyle(document.documentElement).getPropertyValue('--hive-office-' + name).trim();
    const paper = read('paper');
    const expected = [1, 3, 5].map(offset => parseInt(paper.slice(offset, offset + 2), 16));
    const canvases = [...document.querySelectorAll('canvas')].filter(item => item.width > 300 && item.height > 180);
    let paperHits = 0;
    let samples = 0;
    for (const canvas of canvases) {
      const context = canvas.getContext('2d');
      if (!context) continue;
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      for (let y = 17; y < canvas.height; y += 21) for (let x = 17; x < canvas.width; x += 21) {
        const offset = 4 * (y * canvas.width + x);
        if (data[offset + 3] < 240) continue;
        samples++;
        if (expected.every((part, index) => Math.abs(part - data[offset + index]) <= 1)) paperHits++;
      }
    }
    return { paper, paperHits, samples, ribbon: read('ribbon'), header: read('header') };
  });
}

async function themeFromSettings() {
  const appearance = async () => {
    for (const item of BrowserWindow.getAllWindows()) {
      try {
        if (await item.webContents.executeJavaScript(`(() => {
          if (document.querySelector('#theme-base')) return true;
          const item = [...document.querySelectorAll('[aria-label="设置分类"] button')].find(button => button.textContent === '外观');
          if (item?.getAttribute('aria-current') !== 'page') item?.click();
          return false;
        })()`)) return item;
      } catch { /* A secondary window may be closing. */ }
    }
    return null;
  };
  const before = await canvasPalette();
  await click('设置', '.app-header');
  const settings = await until(appearance, 'The Appearance settings did not load');
  const change = value => settings.webContents.executeJavaScript(`(() => {
    const select = document.querySelector('#theme-base');
    const previous = select.value;
    const choice = ${JSON.stringify(value)} || [...select.options].find(option => option.value === 'white' && option.value !== previous)?.value ||
      [...select.options].find(option => option.value !== previous && !option.disabled)?.value;
    if (!choice) throw new Error('No other HIVE theme');
    select.value = choice;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return previous;
  })()`);
  const original = await change(null);
  const next = await until(async () => {
    const palette = await canvasPalette();
    return palette.ribbon !== before.ribbon && palette.header !== before.header ? palette : null;
  }, 'The live Office chrome did not follow the HIVE theme');
  await change(original);
  await until(async () => (await canvasPalette()).ribbon === before.ribbon, 'The original HIVE theme was not restored');
  report.chromeTheme = { before: before.ribbon, switched: next.ribbon, restored: before.ribbon };
  await settings.webContents.executeJavaScript(`(() => {
    const close = document.querySelector('[aria-label="关闭设置"]');
    if (!close) throw new Error('Missing Settings close control');
    setTimeout(() => close.click(), 80);
  })()`);
  await until(async () => settings.isDestroyed() || !await settings.webContents.executeJavaScript("!!document.querySelector('#theme-base')"),
    'Settings did not close after restoring the HIVE theme');
  check(!(await evaluate(saveEnabled)), 'Changing the HIVE theme leaves the Office document clean');
}

async function screenshotModes(key) {
  const before = await canvasPalette();
  await screenshot(key + '-original.png');
  await setView('风格化');
  const moved = await until(async () => {
    const next = await canvasPalette();
    return next.paperHits > before.paperHits + 12 ? next : null;
  }, key + ' actual canvas did not use the HIVE reading color');
  await screenshot(key + '-styled.png');
  await setView('原视图');
  const restored = await until(async () => {
    const next = await canvasPalette();
    return next.paperHits <= before.paperHits + 12 ? next : null;
  }, key + ' actual canvas did not restore its original color');
  report[key + 'View'] = { original: before, styled: moved, restored };
  check(!(await evaluate(saveEnabled)), 'View changes leave ' + key + ' clean');
  if (key.startsWith('word')) await themeFromSettings();
}

async function verifyFullRibbon(kind) {
  const frame = getVendor().frameTreeNodeId;
  const layout = await vendorEvaluate(() => {
    const toolbar = document.querySelector('#toolbar');
    const rect = toolbar?.getBoundingClientRect();
    return {
      toolbarHeight: rect?.height ?? 0,
      toolbarTop: rect?.top ?? -1,
      firstGroup: [...(toolbar?.querySelectorAll('[role="tabpanel"][data-tab="home"] button') ?? [])].some(control => control.getClientRects().length),
      tabs: [...document.querySelectorAll('#toolbar [role="tab"]')].filter(tab => tab.getClientRects().length)
        .map(tab => ({ id: tab.dataset.tab, label: tab.textContent.trim() })),
    };
  });
  const primaryTabs = ['home', 'ins', 'layout', 'review', 'view'];
  const expected = kind === 'word' ? primaryTabs : [...primaryTabs, 'formula', 'data'];
  for (const tab of ['file', ...expected]) check(layout.tabs.some(item => item.id === tab), 'Native ' + kind + ' ribbon exposes ' + tab);
  check(layout.toolbarHeight > 55 && layout.toolbarTop >= 0 && layout.toolbarTop < 60 && layout.firstGroup,
    'Native ' + kind + ' ribbon starts expanded above the document');
  for (const tab of expected.filter(tab => tab !== 'home')) await nativeTab(tab);
  await screenshot(kind + '-native-view-tools.png');
  await nativeTab(kind === 'word' ? 'ins' : 'formula');
  const tool = kind === 'word' ? 'tlbtn-inserttable' : 'slot-btn-additional-formula';
  await until(() => nativeTool(tool, true), 'Native ' + kind + ' menu control was unavailable');
  const menu = await until(() => vendorEvaluate(() => {
    const popup = [...document.querySelectorAll('.dropdown-menu,.modal')].find(node => {
      const rect = node.getBoundingClientRect();
      return rect.width > 70 && rect.height > 30 && getComputedStyle(node).visibility !== 'hidden';
    });
    return popup ? { width: Math.round(popup.getBoundingClientRect().width), height: Math.round(popup.getBoundingClientRect().height) } : null;
  }), 'Native ' + kind + ' tool did not open its menu or dialog');
  await screenshot(kind + '-native-tool-menu.png');
  await vendorEvaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true })));
  await nativeTab('home');
  const [width, height] = window.getSize();
  try {
    window.setSize(900, 700);
    const narrow = await until(() => evaluate(() => {
      const panel = document.querySelector('[data-panel-id="editor:office"]');
      const body = panel?.getBoundingClientRect();
      if (!body || body.width > 690 || body.width < 200) return null;
      const controls = [...panel.querySelectorAll('.office-document-bar button')].map(button => {
        const position = button.getBoundingClientRect();
        return { label: button.textContent.trim(), reachable: position.left >= body.left && position.right <= body.right };
      });
      return { width: Math.round(body.width), controls };
    }), 'Narrow window did not expose the central editing pane');
    check(narrow.controls.length === 5 && narrow.controls.every(item => item.reachable), 'Narrow ' + kind + ' pane keeps all document controls visible');
    await nativeTab('view');
    await screenshot(kind + '-native-narrow.png');
    layout.narrow = narrow;
  } finally {
    window.setSize(width, height);
    await nativeTab('home');
  }
  report[kind + 'NativeRibbon'] = { ...layout, menu, frame };
  check(getVendor().frameTreeNodeId === frame && !(await evaluate(saveEnabled)), 'Native toolbar groups and viewport changes leave the current document clean');
}

async function exercise(name, edit, inspect, expected, formatDocument) {
  const pristine = path.join(input, name);
  const workFile = path.join(process.env.HIVE_DESKTOP_USER_DATA, 'documents', name);
  const destination = path.join(output, 'documents', name);
  report[name] = { original: pristine, saved: destination, beforeHash: hash(await readFile(workFile)) };
  await open(workFile, name);
  check(await evaluate(() => !!document.querySelector('[data-panel-id="files"] [role="treeitem"]') &&
    document.querySelector('.office-panel')?.closest('[data-panel-id]')?.dataset.panelId === 'editor:office'),
  'Office is hosted in the document area with the file list intact');
  if (name.endsWith('.docx')) {
    report[name].modelInitial = await vendorEvaluate(wordModel);
    const bytes = await evaluate(() => Array.from(new Uint8Array(window.qaEditorInput)));
    await writeFile(path.join(output, 'word-input.bin'), Buffer.from(bytes));
  }
  report[name].before = await vendorEvaluate(inspect);
  if (name.endsWith('.docx')) report[name].modelBefore = await vendorEvaluate(wordModel);
  await setView('风格化');
  await vendorEvaluate(edit);
  await formatDocument();
  if (name.endsWith('.docx')) report[name].modelEdited = await vendorEvaluate(wordModel);
  try {
    await save(name.endsWith('.docx'));
  } finally {
    if (name.endsWith('.docx')) {
      const bytes = await evaluate(() => Array.from(new Uint8Array(window.qaEditorOutput)));
      await writeFile(path.join(output, 'word-upload.bin'), Buffer.from(bytes));
    }
  }
  await close();
  report[name].afterHash = hash(await readFile(workFile));
  check(report[name].beforeHash !== report[name].afterHash, name + ' changed through the normal HIVE save path');
  report[name].savedWhileStyled = true;
  check(hash(await readFile(pristine)) === report[name].beforeHash, name + ' original sample was preserved');
  await copyFile(workFile, destination);
  await open(workFile, name);
  report[name].reopened = await vendorEvaluate(inspect);
  if (name.endsWith('.docx')) report[name].modelReopened = await vendorEvaluate(wordModel);
  assert.deepEqual(report[name].reopened, expected);
  report.checks.push(name + ' reopened in the OEM SDK and reread the edited values');
  await screenshotModes(name.replace(/\.[^.]+$/, '') + '-reopened');
  await verifyFullRibbon(name.endsWith('.docx') ? 'word' : 'cell');
  await close();
}

function wordModel() {
  const model = Asc.editor.GetDocument();
  return {
    paragraphs: model.GetAllParagraphs().slice(0, 3).map(paragraph => [paragraph.GetText(), paragraph.GetParaPr().GetStyle()?.GetName() || null]),
    images: model.GetAllImages().length,
  };
}

function workbookValue(cell) {
  return vendorEvaluate(address => Asc.editor.GetSheet('Sheet1').GetRange(address).GetValue(), cell);
}

function changeWorkbook(cell, value) {
  return vendorEvaluate((address, contents) => Asc.editor.GetSheet('Sheet1').GetRange(address).SetValue(contents), cell, value);
}

async function conversionFailure() {
  const bad = path.join(output, 'documents', 'damaged.docx');
  await writeFile(bad, Buffer.from('Invalid OOXML'));
  files.push(bad);
  await click('打开本地文件');
  const rejection = await until(() => evaluate(() => [...document.querySelectorAll('[role="alert"]')]
    .map(element => element.textContent).find(text => /Office|Word/.test(text))), 'Corrupt Office document had no visible rejection');
  check(!(await evaluate(() => !!document.querySelector('.office-panel'))), 'Conversion rejection leaves the workbench active');
  check(!rejection.includes('Error invoking remote method'), 'Office errors show the local explanation without the Electron transport prefix');
  report.conversionFailure = rejection;
}

async function concurrentSave() {
  const file = path.join(output, 'documents', 'race.xlsx');
  await copyFile(path.join(input, 'excel-fixture.xlsx'), file);
  await open(file);
  await changeWorkbook('B2', 51);
  await until(() => evaluate(saveEnabled), 'First edit did not mark workbook dirty');
  await evaluate(() => { window.qaHoldEditorUpload = true; });
  await click('保存 Office 文档', '.app-header');
  await until(() => evaluate(() => typeof window.qaReleaseEditorUpload === 'function'), 'Workbook upload did not reach the test gate');
  await changeWorkbook('B2', 52);
  await evaluate(() => window.qaReleaseEditorUpload());
  await until(() => evaluate(() => document.querySelector('.office-document-status')?.textContent === '未保存'),
    'Saving the first snapshot cleared a newer edit');
  check(Number(await workbookValue('B2')) === 52, 'First save acknowledgment retains the newer in-memory edit');
  const first = path.join(output, 'documents', 'race-first-snapshot.xlsx');
  await copyFile(file, first);
  await save();
  await close();
  await open(first);
  check(Number(await workbookValue('B2')) === 51, 'The first disk snapshot contains the captured edit');
  await close();
  await open(file);
  check(Number(await workbookValue('B2')) === 52, 'A second save persists the newer edit');

  await evaluate(() => { window.qaDropChanged = true; });
  await changeWorkbook('B2', 53);
  check(!(await evaluate(saveEnabled)),
    'The test is holding the vendor dirty notification from the parent');
  await close();
  await evaluate(() => { window.qaDropChanged = false; });
  await open(file);
  check(Number(await workbookValue('B2')) === 53, 'Close queries the real native generation and saves a change with a delayed notification');
  await close();
}

async function externalConflict() {
  const file = path.join(output, 'documents', 'external-conflict.xlsx');
  const savedCopy = path.join(output, 'documents', 'external-conflict-recovery.xlsx');
  const diskReplacement = path.join(output, 'documents', 'excel-fixture.xlsx');
  await copyFile(path.join(input, 'excel-fixture.xlsx'), file);
  await open(file);
  await changeWorkbook('B2', 77);
  await copyFile(diskReplacement, file);
  const external = hash(await readFile(file));
  await until(() => evaluate(saveEnabled), 'Conflict fixture was not marked dirty');
  await click('保存 Office 文档', '.app-header');
  const warning = await until(() => evaluate(() => document.querySelector('.office-error')?.textContent || ''), 'External Office change was not reported');
  check(/磁盘|外部/.test(warning), 'Office reports the external modified-file conflict');
  check(hash(await readFile(file)) === external, 'Office preserves the externally modified file on failed save');
  check(Number(await workbookValue('B2')) === 77, 'Office retains the unsaved editor contents after the conflict');
  destinations.push(savedCopy);
  await click('另存为', '.office-document-bar');
  await until(() => evaluate(appearsSaved), 'Conflict recovery Save As did not complete');
  await close();
  await open(savedCopy);
  check(Number(await workbookValue('B2')) === 77, 'Save As recovers the conflicted workbook through the private picker pipe');
  await close();
}

async function reopenSavedCopy() {
  const initial = path.join(output, 'documents', 'retarget-before.xlsx');
  const savedCopy = path.join(output, 'documents', 'retarget-after.xlsx');
  await copyFile(path.join(input, 'excel-fixture.xlsx'), initial);
  const original = hash(await readFile(initial));
  await open(initial);
  await changeWorkbook('B2', 61);
  await until(() => evaluate(saveEnabled), 'The unsaved workbook did not reflect its edit');
  const shownDialogs = saveDialogs;
  await vendorEvaluate(() => Asc.editor.asc_DownloadAs(new Asc.asc_CDownloadOptions(Asc.c_oAscFileType.PDF)));
  report.unsupportedFormat = await until(() => evaluate(() => document.querySelector('.office-error')?.textContent),
    'The native PDF request was not rejected as unsupported');
  check(/XLSX/.test(report.unsupportedFormat) && saveDialogs === shownDialogs && hash(await readFile(initial)) === original && await evaluate(saveEnabled),
    'A native PDF export request explains the supported format without opening a picker or writing the source');
  destinations.push(savedCopy);
  await nativeFileOperation(['fm-btn-save-desktop', 'fm-btn-save-copy']);
  await until(() => evaluate(appearsSaved), 'Save As did not retarget the workbook');
  check(hash(await readFile(initial)) === original, 'Native Save As did not write to the source workbook');
  await changeWorkbook('B2', 62);
  await until(() => evaluate(saveEnabled), 'The retargeted workbook did not become dirty');
  await open(savedCopy);
  await until(async () => Number(await workbookValue('B2')) === 62, 'Reopening a dirty Save As target loaded stale data');
  check(!(await evaluate(saveEnabled)), 'Ordinary reopen saves edits before taking the replacement disk snapshot');
  await close();
}

async function writeReport() {
  if (!reportWritten) {
    reportWritten = true;
    await writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n');
  }
}

async function main() {
  await mkdir(path.join(output, 'documents'), { recursive: true });
  const repository = path.join(process.env.HIVE_DESKTOP_USER_DATA, 'documents');
  await mkdir(repository, { recursive: true });
  await Promise.all([
    writeFile(path.join(repository, 'layout-note.md'), '# Office 整合保留文稿\n\nMarkdown 仍可编辑。\n'),
    copyFile(path.join(input, 'word-fixture.docx'), path.join(repository, 'word-fixture.docx')),
    copyFile(path.join(input, 'excel-fixture.xlsx'), path.join(repository, 'excel-fixture.xlsx')),
  ]);
  await app.whenReady();
  session.defaultSession.webRequest.onErrorOccurred({ urls: ['<all_urls>'] }, detail => {
    report.resources.push({ failure: detail.error, url: detail.url });
  });
  session.defaultSession.webRequest.onCompleted({ urls: ['<all_urls>'] }, detail => {
    if (detail.statusCode >= 400 || /\/fonts\/|\/media\//.test(detail.url) ||
        !/^(hive-office:|http:\/\/127\.0\.0\.1:|blob:|data:)/.test(detail.url)) {
      report.resources.push({ status: detail.statusCode, url: detail.url, type: detail.resourceType });
    }
  });
  await until(() => window && evaluate(() => [...document.querySelectorAll('button')].some(button => button.textContent === '打开本地文件')),
    'HIVE window did not load');
  if (!preview) window.setSize(1630, 850);
  report.backend = await evaluate(() => fetch('/api/health').then(response => response.json()));
  check(report.backend.backend === 'dotnet', 'Renderer is connected to the production C# backend');
  if (preview) {
    report.mode = 'Hidden screenshots of the integrated Office workbench';
    for (const [format, filename] of [['word', 'word-fixture.docx'], ['excel', 'excel-fixture.xlsx']]) {
      await open(path.join(input, filename));
      report[format + 'Toolbar'] = await nativeDiagnostics();
      await screenshot(format + '-original.png');
      await setView('风格化');
      await screenshot(format + '-styled.png');
      await close();
    }
    exitCode = 0;
    await writeReport();
    window.close();
    return;
  }
  await openMarkdownFromRepository();
  await evaluate(() => {
    window.addEventListener('message', event => {
      if (window.qaDropChanged && event.origin === 'hive-office://engine' && event.data?.type === 'changed') event.stopImmediatePropagation();
    }, true);
    const fetchReal = window.fetch;
    window.fetch = async function(url, options) {
      const officeEditor = typeof url === 'string' && /\/api\/office\/sessions\/[^/]+\/editor/.test(url);
      if (officeEditor && options?.method === 'PUT' && window.qaHoldEditorUpload) {
        window.qaHoldEditorUpload = false;
        await new Promise(resolve => { window.qaReleaseEditorUpload = resolve; });
        window.qaReleaseEditorUpload = null;
      }
      const response = await fetchReal.call(this, url, options);
      if (officeEditor) {
        if (options?.method === 'PUT') window.qaEditorOutput = options.body;
        else if (response.ok) window.qaEditorInput = await response.clone().arrayBuffer();
      }
      return response;
    };
  });

  await exercise('word-fixture.docx',
    () => {
      const api = Asc.editor;
      const options = new AscCommon.CSearchSettings();
      options.put_Text('HIVE020_WORD_ORIGINAL');
      api.asc_replaceText(options, 'HIVE020_WORD_EDITED', true);
    },
    () => {
      const api = Asc.editor;
      return Object.fromEntries(['HIVE020_WORD_EDITED', 'HIVE020_WORD_ORIGINAL'].map(text => {
        const options = new AscCommon.CSearchSettings();
        options.put_Text(text);
        const count = api.asc_findText(options, true);
        api.asc_endFindText();
        return [text, count];
      }));
    },
    { HIVE020_WORD_EDITED: 1, HIVE020_WORD_ORIGINAL: 0 }, formatWord);
  await exercise('excel-fixture.xlsx',
    () => {
      const first = Asc.editor.GetSheet('Sheet1');
      first.GetRange('A1').SetValue('EXCEL_EDITED');
      first.GetRange('B2').SetValue(15);
    },
    () => {
      const first = Asc.editor.GetSheet('Sheet1');
      return {
        sheets: Asc.editor.GetSheets().map(sheet => sheet.GetName()),
        marker: first.GetRange('A1').GetValue(), input: Number(first.GetRange('B2').GetValue()),
        sum: Number(first.GetRange('B4').GetValue()), remote: Number(Asc.editor.GetSheet('参考').GetRange('B2').GetValue()),
      };
    },
    { sheets: ['Sheet1', '参考'], marker: 'EXCEL_EDITED', input: 15, sum: 35, remote: 35 }, formatExcel);
  await conversionFailure();
  await concurrentSave();
  await externalConflict();
  await reopenSavedCopy();
  check(!BrowserWindow.getAllWindows().some(item => item.isVisible() || item.isFocusable()), 'All test windows remained hidden and non-focusable');
  exitCode = 0;
  await writeReport();
  window.close();
}

void main().catch(async error => {
  console.error(error.stack);
  report.error = error.message;
  if (window && !window.isDestroyed()) {
    report.appError = await evaluate(() => document.querySelector('.office-error')?.textContent || document.querySelector('.error-toast')?.textContent || '').catch(() => '');
  }
  await writeReport();
  if (window && !window.isDestroyed()) window.close();
  setTimeout(() => app.exit(exitCode), 3000).unref();
});
app.on('will-quit', () => { process.exitCode = exitCode; });
