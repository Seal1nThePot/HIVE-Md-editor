import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = path.resolve(process.env.HIVE_BUILD_WORK_DIR || path.join(project, '..', '.work', '021-office-ribbon-theme'));
const runtime = path.resolve(process.env.HIVE_OFFICE_RUNTIME || path.join(work, 'third-party', 'onlyoffice-9.1.0-runtime'));
const executable = path.resolve(process.env.HIVE_VERIFY_BACKEND || path.join(work, 'dotnet', 'bin', 'Hive.Backend', 'debug', 'Hive.Backend.exe'));
const converter = path.join(runtime, 'converter', 'x2t.exe');
const templates = path.join(runtime, 'converter', 'empty', 'en-US');
const inputs = {
  word: process.env.HIVE_VERIFY_OFFICE_WORD || path.join(templates, 'new.docx'),
  cell: process.env.HIVE_VERIFY_OFFICE_CELL || path.join(templates, 'new.xlsx'),
};
const evidenceRoot = path.join(work, 'evidence', 'office-backend');
await mkdir(evidenceRoot, { recursive: true });
const run = await mkdtemp(path.join(evidenceRoot, 'run-'));
const scratch = path.join(run, 'office-session-profile-for-conversion');
const documents = path.join(run, 'documents');
await mkdir(documents);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fileHash = async file => hash(await readFile(file));
const result = {
  executable, runtime, converter, converterSha256: await fileHash(converter),
  backendAssemblySha256: await fileHash(path.join(path.dirname(executable), 'Hive.Backend.dll')),
  converterManifest: await readFile(path.join(runtime, 'manifest.json'), 'utf8').then(JSON.parse),
  inputs: Object.fromEntries(await Promise.all(Object.entries(inputs).map(async ([kind, file]) => [kind, { file, sha256: await fileHash(file) }]))),
  cases: [],
};
const backend = spawn(executable, [], {
  cwd: project, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  env: {
    ...process.env, HIVE_API_KEY: '', HIVE_PROJECT: project, HIVE_PORT: '0', HIVE_PIPE: '1',
    HIVE_DESKTOP_SHELL: '1', HIVE_STATE_DIR: path.join(run, 'state'), HIVE_APP_DATA_DIR: run,
    HIVE_DOCUMENTS: documents, HIVE_OFFICE_RUNTIME: runtime, HIVE_OFFICE_SESSIONS: scratch,
  },
});
const closed = once(backend, 'exit');
const pending = new Map();
const stdout = [];
const stderr = [];
let base;
let ready;
const starting = new Promise(resolve => { ready = resolve; });
backend.stderr.on('data', bytes => stderr.push(bytes.toString()));
readline.createInterface({ input: backend.stdout }).on('line', line => {
  stdout.push(line);
  if (!line.startsWith('{')) return;
  const reply = JSON.parse(line);
  if (reply.type === 'hive-ready') ready(reply);
  if (reply.type === 'hive-native-result') pending.get(reply.id)?.(reply);
});
function bounded(promise, ms = 55_000) {
  let timer;
  const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Verification timed out')), ms); });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}
async function rpc(method, body, ok = true) {
  const id = randomUUID();
  const waiting = new Promise(resolve => pending.set(id, resolve));
  backend.stdin.write(JSON.stringify({ type: 'hive-native-request', id, method, body }) + '\n');
  try {
    const reply = await bounded(waiting);
    assert.equal(reply.ok, ok, reply.message);
    return ok ? reply.result : reply.message;
  } finally {
    pending.delete(id);
  }
}
function endpoint(session = null, rest = '') {
  return '/api/office/sessions' + (session ? '/' + session.sessionId : '') + rest;
}
async function request(url, options = {}, status = 200, code = null) {
  const response = await fetch(base + url, { signal: AbortSignal.timeout(55_000), ...options });
  if (status !== response.status || code != null) {
    const error = await response.clone().json();
    assert.equal(response.status, status, JSON.stringify(error));
    if (code) assert.equal(error.code, code, JSON.stringify(error));
  }
  return response;
}
const get = async session => (await request(endpoint(session))).json();
const open = file => rpc('office.open', { path: file });
const json = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const editor = async session => Buffer.from(await (await request(endpoint(session, '/editor'))).arrayBuffer());
const upload = bytes => ({ headers: { 'content-type': 'application/octet-stream' }, body: bytes });
const stage = async (session, bytes, revision = session.revision, status = 200, code = null) =>
  (await request(endpoint(session, '/editor?revision=' + revision), { method: 'PUT', ...upload(bytes) }, status, code)).json();
const save = async (session, revision = session.revision, status = 200, code = null) =>
  (await request(endpoint(session, '/save'), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ revision }),
  }, status, code)).json();
const close = (session, discard = false, status = 200, code = null) =>
  request(endpoint(session, '?revision=' + session.revision + '&discard=' + discard), { method: 'DELETE' }, status, code);
const reset = async (kind, leaf) => {
  const target = path.join(documents, leaf || (kind === 'word' ? '测试 & Word.docx' : '测试 & Excel.xlsx'));
  await copyFile(inputs[kind], target);
  return target;
};
const recovery = path.join(scratch, 'recovery');
const execute = promisify(execFile);
async function processSessionDirectory(session) {
  const sandbox = (await readdir(scratch)).find(name => name.startsWith('office-'));
  return path.join(scratch, sandbox, session.sessionId.slice(0, 12));
}
async function withRealFileLock(file, action) {
  const lock = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $source = [IO.File]::Open($env:HIVE_VERIFY_OFFICE_LOCK_FILE, 'Open', 'Read', 'None')
    try { [Console]::WriteLine('locked'); [Console]::ReadLine() | Out-Null } finally { $source.Dispose() }
  `], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, HIVE_VERIFY_OFFICE_LOCK_FILE: file },
  });
  const stopped = once(lock, 'exit');
  const lines = readline.createInterface({ input: lock.stdout });
  try {
    const [marker] = await bounded(Promise.race([once(lines, 'line'), stopped]), 5000);
    assert.equal(marker, 'locked');
    return await action();
  } finally {
    lock.stdin.end('\n');
    await bounded(stopped, 5000);
    lines.close();
  }
}
async function addRelationship(file, target, mode, type = 'image') {
  await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::Open($env:HIVE_VERIFY_RELATIONSHIP_FILE, [IO.Compression.ZipArchiveMode]::Update)
    try {
      $badImage = $env:HIVE_VERIFY_RELATIONSHIP_MODE -eq 'MissingImage'
      $entry = $archive.GetEntry($(if ($badImage) { 'word/document.xml' } else { '_rels/.rels' }))
      $reader = [IO.StreamReader]::new($entry.Open())
      try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
      if ($badImage) {
        $relationship = $xml.CreateElement('a', 'blip', 'http://schemas.openxmlformats.org/drawingml/2006/main')
        $relationship.SetAttribute('embed', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'rIdHiveMissingImage')
      } else {
        $relationship = $xml.CreateElement('Relationship', $xml.DocumentElement.NamespaceURI)
        $relationship.SetAttribute('Id', 'rIdHiveOfficeVerification')
        $relationship.SetAttribute('Type', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/' + $env:HIVE_VERIFY_RELATIONSHIP_TYPE)
        $relationship.SetAttribute('Target', $env:HIVE_VERIFY_RELATIONSHIP_TARGET)
        $relationship.SetAttribute('TargetMode', $env:HIVE_VERIFY_RELATIONSHIP_MODE)
      }
      $xml.DocumentElement.AppendChild($relationship) | Out-Null
      $output = $entry.Open()
      try { $output.SetLength(0); $xml.Save($output) } finally { $output.Dispose() }
    } finally { $archive.Dispose() }
  `], {
    windowsHide: true,
    env: { ...process.env, HIVE_VERIFY_RELATIONSHIP_FILE: file, HIVE_VERIFY_RELATIONSHIP_TARGET: target,
      HIVE_VERIFY_RELATIONSHIP_MODE: mode, HIVE_VERIFY_RELATIONSHIP_TYPE: type },
  });
}
async function snapshots(target) {
  const folders = (await readdir(recovery)).filter(name => name.endsWith('.snapshot')).sort();
  const matches = [];
  for (const folder of folders) {
    const directory = path.join(recovery, folder);
    const snapshot = JSON.parse(await readFile(path.join(directory, 'snapshot.json'), 'utf8'));
    if (snapshot.target !== target) continue;
    assert.equal(await fileHash(path.join(directory, snapshot.original)), snapshot.sha256);
    assert.ok(snapshot.identity.index);
    matches.push(snapshot.sha256);
  }
  return matches;
}
async function verify(name, check) {
  const start = performance.now();
  try {
    const details = await check();
    result.cases.push({ name, passed: true, ms: Math.round(performance.now() - start), details });
    console.log('OK', name);
  } catch (failure) {
    result.cases.push({ name, passed: false, failure: failure.message });
    throw failure;
  }
}

try {
  const service = await bounded(Promise.race([starting, closed.then(([code]) => { throw new Error('Backend exited ' + code); })]), 10_000);
  result.backendPid = service.pid;
  base = 'http://127.0.0.1:' + service.port;
  await verify('真实 C# 进程与 Office 路径授权', async () => {
    const health = await (await request('/api/health')).json();
    assert.equal(health.backend, 'dotnet');
    assert.equal(health.pid, backend.pid);
    assert.equal(service.pid, backend.pid);
    await request(endpoint(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: inputs.word }) }, 404);
    assert.match(await rpc('office.open', { path: 'relative.docx' }, false), /Office/);
  });
  const wordPath = await reset('word');
  const cellPath = await reset('cell');
  await verify('仓库索引可见三种格式，Markdown /file 仍只处理文本', async () => {
    const note = 'note.md';
    const text = '正文 Markdown\n';
    const mdFile = path.join(documents, note);
    await writeFile(mdFile, text, 'utf8');
    const legacyWord = await reset('word', 'legacy.DOC');
    const legacyCell = await reset('cell', 'legacy.XLS');
    const ignored = await reset('word', 'ignored.docm');
    const tree = await (await request('/api/tree?refresh=1')).json();
    const names = new Set(tree.entries.map(entry => entry.path));
    for (const file of [mdFile, wordPath, cellPath, legacyWord, legacyCell]) assert.ok(names.has(path.basename(file)));
    assert.equal(names.has(path.basename(ignored)), false);
    assert.equal((await (await request('/api/file?path=' + note)).json()).text, text);
    for (const file of [wordPath, cellPath, legacyWord, legacyCell]) {
      const name = path.basename(file);
      const before = await fileHash(file);
      const read = await (await request('/api/file?path=' + encodeURIComponent(name), {}, 400)).json();
      const write = await (await request('/api/file', json('POST', { path: name, text }), 400)).json();
      assert.match(read.error, /只处理 \.md/);
      assert.match(write.error, /只处理 \.md/);
      assert.equal(await fileHash(file), before);
    }
    return { indexed: [...names] };
  });
  await verify('私有 Office 仓库打开拒绝逃逸、联接和过期写作空间', async () => {
    let workspace = await (await request('/api/workspace')).json();
    const startingWorkspace = workspace;
    const wordName = path.basename(wordPath);
    const fromRepository = (name, id = workspace.id, ok = true) =>
      rpc('office.open-repository', { path: name, workspaceId: id }, ok);
    assert.equal(workspace.root, documents);
    for (const [file, signature] of [[wordPath, 'DOCY'], [cellPath, 'XLSY']]) {
      const session = await fromRepository(path.basename(file));
      assert.equal((await editor(session)).subarray(0, 4).toString(), signature);
      await close(session);
    }
    assert.match(await fromRepository('note.md', workspace.id, false), /请选择/);
    assert.match(await fromRepository(wordName, '', false), /缺少写作空间/);
    const outside = path.join(run, 'outside-repository');
    await mkdir(outside);
    const outsideFile = path.join(outside, wordName);
    await copyFile(wordPath, outsideFile);
    for (const invalid of [outsideFile, '../outside-repository/' + wordName])
      assert.match(await fromRepository(invalid, workspace.id, false), /文件名称无效/);
    const junction = path.join(documents, 'linked-folder');
    await symlink(outside, junction, 'junction');
    try { assert.match(await fromRepository('linked-folder/' + wordName, workspace.id, false), /不跟随符号链接或目录联接/); }
    finally { await unlink(junction); }
    workspace = await (await request('/api/workspace/repositories', json('POST', {
      action: 'add', root: outside, revision: workspace.revision,
    }))).json();
    workspace = await (await request('/api/workspace', json('POST', {
      root: outside, autoSave: workspace.autoSave, revision: workspace.revision,
    }))).json();
    assert.notEqual(workspace.id, startingWorkspace.id);
    assert.match(await fromRepository(wordName, startingWorkspace.id, false), /写作空间已在其他窗口切换/);
    await close(await fromRepository(wordName));
    workspace = await (await request('/api/workspace', json('POST', {
      root: startingWorkspace.root, autoSave: startingWorkspace.autoSave, revision: workspace.revision,
    }))).json();
    assert.equal(workspace.id, startingWorkspace.id);
    return { restoredWorkspace: workspace.id, original: await fileHash(wordPath), outside: await fileHash(outsideFile) };
  });
  let word, cell, wordBinary, cellBinary;
  await verify('Windows x2t 打开 DOCX/XLSX 与二进制流', async () => {
    word = await open(wordPath);
    cell = await open(cellPath);
    assert.deepEqual([word.kind, word.format, word.revision, word.dirty], ['word', 'docx', 0, false]);
    assert.deepEqual([cell.kind, cell.format, cell.revision, cell.dirty], ['cell', 'xlsx', 0, false]);
    assert.equal(word.name, path.basename(wordPath));
    assert.match(word.sessionId, /^[a-f0-9]{48}$/);
    assert.equal(Object.hasOwn(word, 'path'), false);
    [wordBinary, cellBinary] = await Promise.all([editor(word), editor(cell)]);
    assert.match(wordBinary.subarray(0, 16).toString(), /^DOCY/);
    assert.match(cellBinary.subarray(0, 16).toString(), /^XLSY/);
    const head = await request(endpoint(word, '/editor'), { method: 'HEAD' });
    assert.equal(Number(head.headers.get('content-length')), wordBinary.length);
    return {
      word: { bytes: wordBinary.length, header: wordBinary.subarray(0, 20).toString('latin1').split(';').slice(0, 3) },
      cell: { bytes: cellBinary.length, header: cellBinary.subarray(0, 20).toString('latin1').split(';').slice(0, 3) },
    };
  });
  await verify('Word 和 Excel 拒绝另一格式的文件及编辑器二进制', async () => {
    for (const [kind, name] of [['word', 'word-misnamed.xlsx'], ['cell', 'excel-misnamed.docx']]) {
      const file = await reset(kind, name);
      assert.match(await rpc('office.open', { path: file }, false), /文件内容无效/);
      assert.equal(await fileHash(file), result.inputs[kind].sha256);
    }
    await stage(word, cellBinary, word.revision, 422, 'OFFICE_INVALID_EDITOR');
    await stage(cell, wordBinary, cell.revision, 422, 'OFFICE_INVALID_EDITOR');
    assert.deepEqual(await get(word), word);
    assert.deepEqual(await get(cell), cell);
  });
  await verify('来源、会话和媒体隔离', async () => {
    await request(endpoint(word), { headers: { origin: 'https://example.invalid' } }, 403);
    await request(endpoint(word), { headers: { origin: base.replace('127.0.0.1', 'localhost') } }, 403);
    await request(endpoint(word), { headers: { 'sec-fetch-site': 'cross-site' } }, 403);
    await request(endpoint({ sessionId: '1'.repeat(48) }), {}, 404, 'OFFICE_SESSION_NOT_FOUND');
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/egGxi8AAAAASUVORK5CYII=', 'base64');
    const media = await (await request(endpoint(word, '/media?filename=proof.png'), { method: 'POST', ...upload(image) })).json();
    assert.equal(media.path, endpoint(word, '/media/proof.png'));
    assert.deepEqual(Buffer.from(await (await request(media.path)).arrayBuffer()), image);
    await request(endpoint(cell, '/media/proof.png'), {}, 404);
    await request(endpoint(word, '/media?filename=..%2Fproof.png'), { method: 'POST', ...upload(image) }, 415);
    await request(endpoint(word, '/media?filename=proof.png'), { method: 'POST', ...upload(image) }, 409, 'OFFICE_TARGET_EXISTS');
  });
  if (path.basename(inputs.word) === 'word-fixture.docx') {
    await verify('较长 Windows 会话根仍完整转换 Word 样式和图片', async () => {
      const header = wordBinary.subarray(0, 32).toString('ascii').match(/^DOCY;v10;\d+;/)?.[0];
      assert.ok(header);
      const end = header.length;
      const tableTypes = Array.from({ length: wordBinary[end] }, (_, index) => wordBinary[end + 1 + index * 5]);
      assert.ok(tableTypes.includes(5), 'pinned Word binary must have the Style table');
      assert.ok(wordBinary.includes(Buffer.from('Heading1', 'utf16le')));
      const media = await (await request(endpoint(word, '/media'))).json();
      const picture = Buffer.from(await (await request(media['image1.png'])).arrayBuffer());
      assert.equal(hash(picture), '28b3009477e254b7a0f744dd27148e9b6462d53bda52d5c5d021eb0deca02def');
      return { scratch, tableTypes, imageSha256: hash(picture), editorSha256: hash(wordBinary) };
    });
  }
  await verify('版本过期和 dirty 关闭保护', async () => {
    const original = await fileHash(wordPath);
    assert.deepEqual(await save(word), word);
    assert.equal(await fileHash(wordPath), original);
    word = await stage(word, wordBinary);
    assert.deepEqual([word.revision, word.dirty], [1, true]);
    await stage(word, wordBinary, 0, 409, 'OFFICE_STALE_REVISION');
    await save(word, 0, 409, 'OFFICE_STALE_REVISION');
    await close(word, false, 409, 'OFFICE_UNSAVED_CHANGES');
    assert.deepEqual(await get(word), word);
  });
  await verify('拒绝外部资源和逃出 Office 包根的引用', async () => {
    for (const [kind, name, type, target, mode, diagnostic] of [
      ['word', 'external.docx', 'image', 'https://example.invalid/image.png', 'External', /链接图片/],
      ['word', 'external-template.docx', 'attachedTemplate', 'file:///C:/hive-private-template.dotx', 'External', /外部模板/],
      ['cell', 'external-workbook.xlsx', 'externalLinkPath', 'file:///C:/hive-private-workbook.xlsx', 'External', /外部工作簿/],
      ['word', 'outside-package.docx', 'image', '%2E%2E/needle-image.png', 'Internal', /越出文件包的关系/],
      ['word', 'nested-outside-package.docx', 'image', '%252e%252e/needle-image.png', 'Internal', /越出文件包的关系/],
    ]) {
      const invalid = await reset(kind, name);
      await addRelationship(invalid, target, mode, type);
      const disk = await fileHash(invalid);
      const error = await rpc('office.open', { path: invalid }, false);
      assert.match(error, diagnostic);
      assert.match(error, /包内来源 _rels\/\.rels/);
      assert.doesNotMatch(error, /hive-private|example\.invalid|needle-image/);
      assert.equal(await fileHash(invalid), disk);
    }
    const hyperlinks = await reset('word', 'ordinary-hyperlinks.docx');
    for (const target of ['https://example.invalid/report', 'http://example.invalid/path', 'mailto:author@example.invalid']) {
      const linked = await reset('word', path.basename(hyperlinks));
      await addRelationship(linked, target, 'External', 'hyperlink');
      await close(await open(linked));
    }
  });
  await verify('拒绝包内关系缺失的嵌入图片', async () => {
    const invalid = await reset('word', 'missing-image.docx');
    await addRelationship(invalid, 'unused', 'MissingImage');
    const disk = await fileHash(invalid);
    assert.match(await rpc('office.open', { path: invalid }, false), /嵌入图片引用不完整/);
    assert.equal(await fileHash(invalid), disk);
  });
  await verify('DOCX 原格式保存、重开和两份原字节恢复快照', async () => {
    const expected = [];
    for (let edition = 1; edition <= 3; edition++) {
      expected.push(await fileHash(wordPath));
      word = await save(word);
      assert.deepEqual([word.dirty, word.revision], [false, edition]);
      if (edition < 3) word = await stage(word, wordBinary);
    }
    assert.deepEqual(await snapshots(wordPath), expected.slice(1));
    await close(word);
    await request(endpoint(word), {}, 404, 'OFFICE_SESSION_NOT_FOUND');
    word = await open(wordPath);
    assert.equal(word.revision, 0);
    assert.match((await editor(word)).subarray(0, 5).toString(), /^DOCY/);
    return { expectedRetainedHashes: expected.slice(1), currentHash: await fileHash(wordPath) };
  });
  await verify('XLSX 原格式保存与重开', async () => {
    const before = await fileHash(cellPath);
    cell = await stage(cell, cellBinary);
    cell = await save(cell);
    assert.equal(cell.dirty, false);
    assert.deepEqual(await snapshots(cellPath), [before]);
    await close(cell);
    cell = await open(cellPath);
    assert.match((await editor(cell)).subarray(0, 5).toString(), /^XLSY/);
    return { before, after: await fileHash(cellPath) };
  });
  await verify('损坏编辑数据保留原稿和会话版本', async () => {
    const before = await fileHash(wordPath);
    const beforeBackups = await snapshots(wordPath);
    await stage(word, cellBinary, word.revision, 422, 'OFFICE_INVALID_EDITOR');
    assert.deepEqual(await get(word), word);
    await stage(word, Buffer.concat([Buffer.from('DOCY;v10;0;'), Buffer.alloc(8)]), word.revision, 422, 'OFFICE_INVALID_EDITOR');
    assert.equal(await fileHash(wordPath), before);
    assert.deepEqual(await snapshots(wordPath), beforeBackups);
    assert.deepEqual(await get(word), word);
    word = await stage(word, wordBinary);
  });
  await verify('x2t 读文件失败保留原稿，可在解除占用后重试', async () => {
    const target = await reset('word', 'Converter assurance.docx');
    const before = await fileHash(target);
    let session = await stage(await open(target), wordBinary);
    const file = path.join(await processSessionDirectory(session), 'Editor.bin');
    await withRealFileLock(file, async () => {
      await save(session, session.revision, 422, 'OFFICE_CONVERSION_FAILED');
      assert.equal(await fileHash(target), before);
      assert.deepEqual(await get(session), session);
    });
    session = await save(session);
    assert.equal(session.dirty, false);
    assert.deepEqual(await snapshots(target), [before]);
    await close(session);
  });
  await verify('磁盘改写冲突、另存用新基线且不覆盖同名', async () => {
    await copyFile(inputs.word, wordPath);
    const external = await fileHash(wordPath);
    await save(word, word.revision, 409, 'OFFICE_DISK_CONFLICT');
    assert.equal(await fileHash(wordPath), external);
    const occupied = await reset('word', 'Occupied.docx');
    assert.match(await rpc('office.saveAs', { sessionId: word.sessionId, path: occupied, revision: word.revision }, false), /同名/);
    assert.equal(await fileHash(occupied), result.inputs.word.sha256);
    const newWord = path.join(documents, '另存 Word.docx');
    word = await rpc('office.saveAs', { sessionId: word.sessionId, path: newWord, revision: word.revision });
    assert.equal(word.name, path.basename(newWord));
    assert.equal(word.dirty, false);
    assert.equal(await fileHash(wordPath), external);
    const reopened = await open(newWord);
    assert.match((await editor(reopened)).subarray(0, 5).toString(), /^DOCY/);
    await close(reopened);
  });
  await verify('快照写入失败时禁止替换', async () => {
    const current = path.join(documents, word.name);
    const before = await fileHash(current);
    word = await stage(word, wordBinary);
    await rename(recovery, recovery + '-retained');
    await writeFile(recovery, 'A file blocks creating the directory');
    try {
      await save(word, word.revision, 409, 'OFFICE_SNAPSHOT_FAILED');
      assert.equal(await fileHash(current), before);
      assert.deepEqual(await get(word), word);
    } finally {
      await rm(recovery);
      await rename(recovery + '-retained', recovery);
    }
    word = await save(word);
    assert.equal(word.dirty, false);
  });
  await verify('保存期间下一份编辑仍保持 dirty', async () => {
    word = await stage(word, wordBinary);
    const revision = word.revision;
    const published = save(word);
    const directory = path.dirname(await processSessionDirectory(word));
    const until = performance.now() + 1000;
    let sawConversion = false;
    while (performance.now() < until) {
      if ((await readdir(directory)).some(name => name.startsWith('convert-'))) {
        sawConversion = true;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.ok(sawConversion, 'x2t must start before B is staged');
    const later = stage(word, wordBinary);
    const [receipt, staged] = await Promise.all([published, later]);
    assert.deepEqual([receipt.revision, receipt.dirty], [revision, false]);
    assert.deepEqual([staged.revision, staged.dirty], [revision + 1, true]);
    assert.deepEqual(await get(staged), staged);
    await save(staged, revision, 409, 'OFFICE_STALE_REVISION');
    word = await save(staged);
  });
  for (const input of [
    process.env.HIVE_VERIFY_OFFICE_LEGACY_WORD,
    process.env.HIVE_VERIFY_OFFICE_LEGACY_CELL,
  ].filter(Boolean)) {
    await verify('旧版打开及另存 ' + path.extname(input), async () => {
      const source = path.join(documents, path.basename(input));
      const before = await fileHash(input);
      await copyFile(input, source);
      let session = await open(source);
      assert.equal(session.format, path.extname(input).slice(1));
      const bytes = await editor(session);
      const extension = session.kind === 'word' ? '.docx' : '.xlsx';
      const signature = session.kind === 'word' ? 'DOCY' : 'XLSY';
      assert.ok(bytes.subarray(0, 5).toString().startsWith(signature));
      session = await stage(session, bytes);
      await save(session, session.revision, 409, 'OFFICE_SAVE_AS_REQUIRED');
      const destination = source.slice(0, -4) + extension;
      session = await rpc('office.saveAs', { sessionId: session.sessionId, path: destination, revision: session.revision });
      assert.equal(session.format, extension.slice(1));
      assert.equal(await fileHash(source), before);
      await close(session);
      session = await open(destination);
      assert.ok((await editor(session)).subarray(0, 5).toString().startsWith(signature));
      await close(session);
      return { input, sourceHash: before, outputHash: await fileHash(destination), editorBytes: bytes.length };
    });
  }
  await close(word);
  await close(cell);
  result.passed = true;
} finally {
  backend.stdin.end(JSON.stringify({ type: 'hive-shutdown' }) + '\n');
  try { await bounded(closed, 10_000); }
  catch { backend.kill(); await bounded(closed, 5_000); }
  result.remainingProcessDirectories = (await readdir(scratch).catch(() => [])).filter(name => name.startsWith('office-'));
  await writeFile(path.join(run, 'backend.log'), stdout.join('\n') + '\n' + stderr.join(''));
  await writeFile(path.join(run, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(run);
}
assert.deepEqual(result.remainingProcessDirectories, []);
