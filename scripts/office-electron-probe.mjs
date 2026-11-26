import { app, BrowserWindow, dialog, session } from 'electron';
import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import '../desktop/main.mjs';

const output = process.env.HIVE_OFFICE_VERIFY_RESULT;
const input = process.env.HIVE_OFFICE_VERIFY_INPUT;
if (!output || !input) throw new Error('Missing isolated Office verification directories.');
const files = [];
const destinations = [];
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

function click(label) {
  return evaluate(label => {
    const button = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === label);
    if (!button || button.disabled) throw new Error('Disabled or missing Office control ' + label);
    button.click();
  }, label);
}

async function open(file) {
  files.push(file);
  await click('打开 Office');
  await until(() => evaluate(() =>
    [...document.querySelectorAll('.office-toolbar button')].some(button => button.textContent === '另存为' && !button.disabled)),
  'Office SDK never reached document-ready');
  const renderer = await until(() => vendorEvaluate(() => {
    const masks = [...document.querySelectorAll('#loading-mask, .loadmask')];
    const visibleMasks = masks.filter(view => view.getBoundingClientRect().height && getComputedStyle(view).visibility !== 'hidden' && getComputedStyle(view).opacity !== '0');
    const visibleCanvases = [...document.querySelectorAll('canvas')].filter(canvas => {
      const bounds = canvas.getBoundingClientRect();
      return bounds.width > 200 && bounds.height > 100 && getComputedStyle(canvas).visibility !== 'hidden';
    });
    const toolbarButtons = document.querySelectorAll('.toolbar button').length;
    return !visibleMasks.length && visibleCanvases.length && toolbarButtons ? { visibleCanvases: visibleCanvases.length, toolbarButtons } : null;
  }), 'Office toolbar and canvases never reached their painted layout');
  report.renderer = { ...report.renderer, [path.extname(file)]: renderer };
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
  await click('关闭 Office');
  await until(() => evaluate(() => !document.querySelector('.office-panel')), 'Office document did not close');
}

async function save() {
  await until(() => evaluate(() => [...document.querySelectorAll('.office-toolbar button')]
    .some(button => button.textContent === '保存 Office' && !button.disabled)), 'SDK did not mark the HIVE session dirty');
  await click('保存 Office');
  await until(() => evaluate(() => document.querySelector('.office-toolbar [role="status"]')?.textContent === '已保存'),
    'Office save did not complete');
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

async function exercise(name, edit, inspect, expected) {
  const pristine = path.join(input, name);
  const file = path.join(output, 'documents', name);
  await copyFile(pristine, file);
  report[name] = { original: pristine, saved: file, beforeHash: hash(await readFile(file)) };
  await open(file);
  if (name.endsWith('.docx')) {
    report[name].modelInitial = await vendorEvaluate(wordModel);
    const bytes = await evaluate(() => Array.from(new Uint8Array(window.qaEditorInput)));
    await writeFile(path.join(output, 'word-input.bin'), Buffer.from(bytes));
  }
  report[name].before = await vendorEvaluate(inspect);
  if (name.endsWith('.docx')) report[name].modelBefore = await vendorEvaluate(wordModel);
  await vendorEvaluate(edit);
  if (name.endsWith('.docx')) report[name].modelEdited = await vendorEvaluate(wordModel);
  try {
    await save();
  } finally {
    if (name.endsWith('.docx')) {
      const bytes = await evaluate(() => Array.from(new Uint8Array(window.qaEditorOutput)));
      await writeFile(path.join(output, 'word-upload.bin'), Buffer.from(bytes));
    }
  }
  await close();
  report[name].afterHash = hash(await readFile(file));
  check(report[name].beforeHash !== report[name].afterHash, name + ' changed through the normal HIVE save path');
  check(hash(await readFile(pristine)) === report[name].beforeHash, name + ' original sample was preserved');
  await open(file);
  report[name].reopened = await vendorEvaluate(inspect);
  if (name.endsWith('.docx')) report[name].modelReopened = await vendorEvaluate(wordModel);
  assert.deepEqual(report[name].reopened, expected);
  report.checks.push(name + ' reopened in the OEM SDK and reread the edited values');
  await screenshot(name.replace(/\.[^.]+$/, '') + '-reopened.png');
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
  await click('打开 Office');
  const rejection = await until(() => evaluate(() => [...document.querySelectorAll('[role="alert"]')]
    .map(element => element.textContent).find(text => /Office|Word/.test(text))), 'Corrupt Office document had no visible rejection');
  check(!(await evaluate(() => !!document.querySelector('.office-panel'))), 'Conversion rejection leaves the workbench active');
  report.conversionFailure = rejection;
}

async function concurrentSave() {
  const file = path.join(output, 'documents', 'race.xlsx');
  await copyFile(path.join(input, 'excel-fixture.xlsx'), file);
  await open(file);
  await changeWorkbook('B2', 51);
  await until(() => evaluate(() => ![...document.querySelectorAll('.office-toolbar button')][0].disabled), 'First edit did not mark workbook dirty');
  await evaluate(() => { window.qaHoldEditorUpload = true; });
  await click('保存 Office');
  await until(() => evaluate(() => typeof window.qaReleaseEditorUpload === 'function'), 'Workbook upload did not reach the test gate');
  await changeWorkbook('B2', 52);
  await evaluate(() => window.qaReleaseEditorUpload());
  await until(() => evaluate(() => document.querySelector('.office-toolbar [role="status"]')?.textContent === '文档有新的修改'),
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
  check(await evaluate(() => [...document.querySelectorAll('.office-toolbar button')][0].disabled),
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
  await click('保存 Office');
  const warning = await until(() => evaluate(() => document.querySelector('.office-error')?.textContent || ''), 'External Office change was not reported');
  check(/磁盘|外部/.test(warning), 'Office reports the external modified-file conflict');
  check(hash(await readFile(file)) === external, 'Office preserves the externally modified file on failed save');
  check(Number(await workbookValue('B2')) === 77, 'Office retains the unsaved editor contents after the conflict');
  destinations.push(savedCopy);
  await click('另存为');
  await until(() => evaluate(() => document.querySelector('.office-toolbar [role="status"]')?.textContent === '已保存'), 'Conflict recovery Save As did not complete');
  await close();
  await open(savedCopy);
  check(Number(await workbookValue('B2')) === 77, 'Save As recovers the conflicted workbook through the private picker pipe');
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
  await until(() => window && evaluate(() => [...document.querySelectorAll('button')].some(button => button.textContent === '打开 Office')),
    'HIVE window did not load');
  report.backend = await evaluate(() => fetch('/api/health').then(response => response.json()));
  check(report.backend.backend === 'dotnet', 'Renderer is connected to the production C# backend');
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
    { HIVE020_WORD_EDITED: 1, HIVE020_WORD_ORIGINAL: 0 });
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
    { sheets: ['Sheet1', '参考'], marker: 'EXCEL_EDITED', input: 15, sum: 35, remote: 35 });
  await conversionFailure();
  await concurrentSave();
  await externalConflict();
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
