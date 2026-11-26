import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { workspaceBuildPaths } from '../desktop/backendProcess.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const work = workspaceBuildPaths(root).work;
const manifest = JSON.parse(await readFile(new URL('./office-runtime.json', import.meta.url), 'utf8'));
if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Office 实验运行包要求 Windows x64。');
const thirdParty = path.join(work, 'third-party');
const archive = path.join(thirdParty, manifest.archive);
const runtime = path.join(thirdParty, 'onlyoffice-9.1.0-runtime');
const adapterVersion = 2;
const requiredAssets = [
  'converter/x2t.exe', 'web/sdkjs/common/AllFonts.js',
  'web/sdkjs/word/sdk-all.js', 'web/sdkjs/cell/sdk-all.js',
  'web/web-apps/apps/documenteditor/main/index.html', 'web/web-apps/apps/spreadsheeteditor/main/index.html',
];

function command(file, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${file} 退出码 ${code}`)));
  });
}

async function fingerprint(file) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}

async function freshArchive() {
  const temporary = archive + '.' + randomUUID() + '.download';
  await command('curl.exe', ['--fail', '--location', '--retry', '2', '--output', temporary, manifest.url]);
  await verifyArchive(temporary);
  await rename(temporary, archive);
}

async function verifyArchive(file) {
  if ((await stat(file)).size !== manifest.size || await fingerprint(file) !== manifest.sha256) {
    throw new Error(`ONLYOFFICE ZIP 校验失败：${file}`);
  }
}

function int32(value) {
  const output = Buffer.alloc(4);
  output.writeUInt32LE(value >>> 0);
  return output;
}

function fontString(value) {
  const text = Buffer.from(value, 'utf8');
  return Buffer.concat([int32(text.length), text]);
}

function fontTable(bytes, tag) {
  const firstFace = bytes.toString('ascii', 0, 4) === 'ttcf' ? bytes.readUInt32BE(12) : 0;
  const entries = bytes.readUInt16BE(firstFace + 4);
  for (let index = 0; index < entries; index++) {
    const entry = firstFace + 12 + index * 16;
    if (bytes.toString('ascii', entry, entry + 4) === tag) {
      const data = bytes.readUInt32BE(entry + 8);
      return bytes.subarray(data, data + bytes.readUInt32BE(entry + 12));
    }
  }
  return Buffer.alloc(0);
}

function fontSelection(family, file, face, bytes) {
  const metrics = fontTable(bytes, 'OS/2');
  const post = fontTable(bytes, 'post');
  const short = offset => metrics.length >= offset + 2 ? metrics.readUInt16BE(offset) : 0;
  const flags = [0, face === 1 || face === 3, face === 2 || face === 3, post.length >= 16 && post.readUInt32BE(12) !== 0];
  const signature = [42, 46, 50, 54, 78, 82].map(offset =>
    int32(metrics.length >= offset + 4 ? metrics.readUInt32BE(offset) : 0));
  const panose = metrics.length >= 42 ? metrics.subarray(32, 42) : Buffer.alloc(10);
  const properties = [short(4), short(6), short(30), 1, short(2), short(68), short(70), short(72), short(86), short(88), 0];
  const values = Buffer.alloc(properties.length * 2);
  properties.forEach((property, index) => values.writeUInt16LE(property, index * 2));
  // Version 2 record layout consumed by CFontSelect.fromStream in the pinned SDK.
  const record = Buffer.concat([
    fontString(family), int32(0), fontString(file), ...flags.map(int32),
    int32(panose.length), panose, ...signature, values,
  ]);
  return Buffer.concat([int32(record.length + 4), record]);
}

async function installFonts(staging) {
  const nativeFonts = path.join(staging, 'converter-fonts');
  const webFonts = path.join(staging, 'web', 'fonts');
  await Promise.all([mkdir(webFonts), mkdir(nativeFonts)]);
  const windows = path.join(process.env.SystemRoot || 'C:\\Windows', 'Fonts');
  // Face order matches ONLYOFFICE's regular / italic / bold / bold-italic slots.
  const fonts = [
    ['Arial', ['arial.ttf', 'ariali.ttf', 'arialbd.ttf', 'arialbi.ttf']],
    ['Calibri', ['calibri.ttf', 'calibrii.ttf', 'calibrib.ttf', 'calibriz.ttf']],
    ['Cambria', ['cambria.ttc', 'cambriai.ttf', 'cambriab.ttf', 'cambriaz.ttf']],
    ['Courier New', ['cour.ttf', 'couri.ttf', 'courbd.ttf', 'courbi.ttf']],
    ['Times New Roman', ['times.ttf', 'timesi.ttf', 'timesbd.ttf', 'timesbi.ttf']],
    ['Microsoft YaHei', ['msyh.ttc', null, 'msyhbd.ttc']],
    ['SimSun', ['simsun.ttc']],
    ['Open Sans', ['OpenSans-Regular.ttf', null, 'OpenSans-Bold.ttf'], true],
    ['ASCW3', ['ASC.ttf'], true],
  ];
  const files = [];
  const families = [];
  const selection = [];
  for (const [family, faces, vendor] of fonts) {
    const slots = [];
    for (let index = 0; index < 4; index++) {
      const face = faces[index];
      if (!face) { slots.push(-1, -1); continue; }
      const from = path.join(vendor ? path.join(staging, 'fonts') : windows, face);
      try {
        await copyFile(from, path.join(webFonts, face));
        await copyFile(from, path.join(nativeFonts, face));
        selection.push(fontSelection(family, face, index, await readFile(from)));
        slots.push(files.length, 0);
        files.push(face);
      } catch (error) {
        if (error.code !== 'ENOENT' || vendor) throw error;
        slots.push(-1, -1);
      }
    }
    if (slots[0] !== -1) families.push([family, ...slots]);
  }
  const western = families.findIndex(entry => entry[0] === 'Arial');
  const cjk = families.findIndex(entry => entry[0] === 'Microsoft YaHei');
  const ranges = western >= 0 && cjk >= 0 ? [0, 11903, western, 11904, 65519, cjk] : [];
  const index = {
    __all_fonts_js_version__: 2, __fonts_files: files, __fonts_infos: families, __fonts_ranges: ranges,
    g_fonts_selection_bin: Buffer.concat([int32(selection.length), ...selection]).toString('base64'),
  };
  await writeFile(path.join(staging, 'web', 'sdkjs', 'common', 'AllFonts.js'),
    Object.entries(index).map(([key, value]) => `window[${JSON.stringify(key)}] = ${JSON.stringify(value)};\n`).join(''));
}

async function prepare() {
  await mkdir(thirdParty, { recursive: true });
  await verifyArchive(archive).catch(error => {
    if (error.code === 'ENOENT') return freshArchive();
    throw error;
  });
  const installed = await readFile(path.join(runtime, 'manifest.json'), 'utf8').then(JSON.parse,
    error => error.code === 'ENOENT' ? null : Promise.reject(error));
  if (installed?.adapterVersion === adapterVersion) {
    for (const asset of requiredAssets) if (!(await stat(path.join(runtime, asset))).isFile()) throw new Error(`缺少 Office 资产：${asset}`);
    return;
  }
  const staging = path.join(thirdParty, 'office-stage-' + randomUUID());
  await mkdir(staging);
  const components = [
    'converter', 'fonts', 'editors/sdkjs/common', 'editors/sdkjs/word', 'editors/sdkjs/cell',
    'editors/web-apps/apps/common', 'editors/web-apps/apps/documenteditor',
    'editors/web-apps/apps/spreadsheeteditor', 'editors/web-apps/apps/api', 'editors/web-apps/vendor',
  ];
  await command('tar.exe', ['-xf', archive, '-C', staging, ...components]);
  await rename(path.join(staging, 'editors'), path.join(staging, 'web'));
  await installFonts(staging);

  // The desktop SDK normally receives fonts through its CEF-only scheme.
  // Keep the matched SDK logic and route that asset request to HIVE's isolated protocol.
  const fontClients = [
    'word/sdk-all.js', 'word/sdk-all-min.js', 'cell/sdk-all.js', 'cell/sdk-all-min.js',
    'common/libfont/engine/fonts.js', 'common/libfont/engine/fonts_ie.js',
  ];
  for (const asset of fontClients) {
    const filename = path.join(staging, 'web', 'sdkjs', asset);
    const source = await readFile(filename, 'utf8');
    const patched = source.replaceAll('ascdesktop://fonts/', 'hive-office://engine/fonts/');
    if (patched !== source) await writeFile(filename, patched);
  }
  const hashes = {};
  for (const asset of requiredAssets) hashes[asset] = await fingerprint(path.join(staging, asset));
  const notice = {
    ...manifest, adapterVersion, hashes, extractedWeb: await readdir(path.join(staging, 'web')),
    localFonts: 'Subset from this Windows installation, with supplemental fonts from the official ZIP. For local testing only.',
    redistribution: 'Separate download and license review required. This experiment does not include these assets in a HIVE package.',
  };
  await writeFile(path.join(staging, 'manifest.json'), JSON.stringify(notice, null, 2) + '\n');
  const previous = installed && runtime + '-prior-' + randomUUID();
  if (previous) await rename(runtime, previous);
  try { await rename(staging, runtime); }
  catch (error) {
    if (previous) await rename(previous, runtime);
    throw error;
  }
}

await prepare();
console.log(runtime);
