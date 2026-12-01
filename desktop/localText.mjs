import { constants, promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import iconv from 'iconv-lite';

export const MAX_LOCAL_TEXT_BYTES = 5 * 1024 * 1024;

const selectText = '请通过「打开本地文件」选择这个 TXT 文件。';
const changedText = 'TXT 文件已变化，请重新读取或另存副本。';
const largeText = 'TXT 文件超过 5 MiB（5,242,880 字节）的预览上限。';

function fileError(error) {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
    throw new Error('找不到 TXT 文件，请确认文件位置后重试。');
  }
  throw new Error('无法读取 TXT 文件，请检查文件状态和访问权限后重试。');
}

async function readBytes(target, selected) {
  const file = await fs.open(target, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)).catch(fileError);
  try {
    const stat = await file.stat({ bigint: true }).catch(fileError);
    if (!stat.isFile() || stat.dev !== selected.dev || stat.ino !== selected.ino) throw new Error(changedText);
    if (stat.size > MAX_LOCAL_TEXT_BYTES) throw new Error(largeText);

    const size = Number(stat.size);
    // One extra byte detects growth without reading past the preview limit plus one.
    const bytes = Buffer.allocUnsafe(size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length).catch(fileError);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > MAX_LOCAL_TEXT_BYTES) throw new Error(largeText);
    if (length !== size) throw new Error(changedText);
    const after = await file.stat({ bigint: true }).catch(fileError);
    if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs || after.ctimeNs !== stat.ctimeNs)
      throw new Error(changedText);
    return { bytes: bytes.subarray(0, length), stat };
  } finally {
    await file.close().catch(fileError);
  }
}

function detectEncoding(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return 'utf-8';
}

function decodeText(bytes, encoding) {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    const label = encoding.toUpperCase();
    throw new Error(`此 TXT 文件无法按 ${label} 解码。请尝试切换编码。`);
  }
}

const markers = {
  'utf-8': Buffer.from([0xef, 0xbb, 0xbf]),
  'utf-16le': Buffer.from([0xff, 0xfe]),
  'utf-16be': Buffer.from([0xfe, 0xff]),
};
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function encodeText(text, { encoding, bom }) {
  if (typeof text !== 'string' || text.length > MAX_LOCAL_TEXT_BYTES) throw new Error(largeText);
  if (!text.isWellFormed()) throw new Error('正文含有不完整的 Unicode 字符，请修改后再保存。');
  if (!bom && encoding === 'utf-8' && text.startsWith('\uFEFF'))
    throw new Error('无 BOM 的 UTF-8 文件无法保留开头的 U+FEFF 字符。请删除该字符后再保存。');
  let body;
  if (encoding === 'gb18030') body = iconv.encode(text, encoding);
  else if (encoding === 'utf-8') body = Buffer.from(text, 'utf8');
  else {
    body = Buffer.from(text, 'utf16le');
    if (encoding === 'utf-16be') body.swap16();
  }
  if (new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(body) !== text)
    throw new Error(`部分文字无法用 ${encoding.toUpperCase()} 保存。`);
  const bytes = bom ? Buffer.concat([markers[encoding], body]) : body;
  if (bytes.length > MAX_LOCAL_TEXT_BYTES) throw new Error(largeText);
  return bytes;
}

async function commitText(target, bytes, beforeCommit, mode) {
  const temporary = path.join(path.dirname(target), `.hive-txt-${randomUUID()}.tmp`);
  let created = false;
  try {
    const file = await fs.open(temporary, 'wx', mode);
    created = true;
    let next;
    try {
      await file.writeFile(bytes);
      await file.sync();
      next = await file.stat({ bigint: true });
    } finally { await file.close(); }
    await beforeCommit();
    if (mode === undefined) {
      try { await fs.link(temporary, target); }
      catch (error) {
        if (!['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM'].includes(error.code)) throw error;
        await fs.copyFile(temporary, target, constants.COPYFILE_EXCL);
      }
    }
    else await fs.rename(temporary, target);
    return { dev: next.dev, ino: next.ino };
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('所选副本已存在，请选择新的文件名。');
    if (!error.code) throw error;
    throw new Error('无法保存 TXT 文件，请检查文件状态和访问权限。');
  } finally { if (created) await fs.unlink(temporary).catch(() => {}); }
}

export function createLocalTextPreview(allowed) {
  const selectionsByFrame = new WeakMap();
  const writing = new Set();
  const locationKey = file => process.platform === 'win32' ? file.toLowerCase() : file;

  function selection(event, target) {
    if (!allowed(event)) throw new Error(selectText);
    const frame = event.senderFrame;
    const selections = selectionsByFrame.get(frame);
    const selected = selections?.get(target);
    if (!selected) throw new Error(selectText);
    const check = () => {
      if (!allowed(event) || event.senderFrame !== frame || selections.get(target) !== selected) throw new Error(selectText);
    };
    return { selected, check };
  }

  async function stillPointsTo(target, expected) {
    if (await fs.realpath(target).catch(fileError) !== expected) throw new Error(changedText);
  }

  async function write(event, target, update, copyTarget) {
    const { selected, check } = selection(event, target);
    const { baseline, encoding, text } = update ?? {};
    const format = selected.formats.get(encoding);
    if (!format || format.baseline !== baseline) throw new Error(changedText);
    const bytes = encodeText(text, format);

    if (copyTarget !== undefined) {
      if (!path.isAbsolute(copyTarget) || path.extname(copyTarget).toLowerCase() !== '.txt' || copyTarget.includes('\0'))
        throw new Error('请选择一个新的 .txt 文件名。');
      await commitText(copyTarget, bytes, check);
      return { name: path.basename(copyTarget) };
    }

    const location = selected.location;
    const key = locationKey(location);
    if (writing.has(key)) throw new Error('这个 TXT 文件正在保存，请稍后重试。');
    writing.add(key);
    try {
      const verify = async () => {
        await stillPointsTo(target, location);
        const current = await readBytes(location, selected);
        if (hash(current.bytes) !== baseline) throw new Error(changedText);
        check();
        return current.stat;
      };
      const stat = await verify();
      const identity = await commitText(location, bytes, verify, Number(stat.mode) & 0o777);
      Object.assign(selected, identity);
      const nextBaseline = hash(bytes);
      format.baseline = nextBaseline;
      return { baseline: nextBaseline };
    } finally { writing.delete(key); }
  }

  return {
    async select(event, target, repositoryFile = false) {
      const frame = event.senderFrame;
      if (!allowed(event) || !path.isAbsolute(target) || path.extname(target).toLowerCase() !== '.txt' || target.includes('\0')) throw new Error(selectText);
      const location = await fs.realpath(target).catch(fileError);
      if (repositoryFile && locationKey(location) !== locationKey(path.resolve(target))) throw new Error(changedText);
      const stat = await fs.stat(location, { bigint: true }).catch(fileError);
      if (!stat.isFile()) throw new Error('请选择一个 TXT 文件。');
      if (!allowed(event) || event.senderFrame !== frame) return null;
      let selections = selectionsByFrame.get(frame);
      if (!selections) {
        selections = new Map();
        selectionsByFrame.set(frame, selections);
      }
      const selected = selections.get(target);
      if (selected?.location === location && writing.has(locationKey(location))) return target;
      if (!selected || selected.location !== location || selected.dev !== stat.dev || selected.ino !== stat.ino) {
        selections.set(target, { location, dev: stat.dev, ino: stat.ino, formats: new Map() });
      }
      return target;
    },
    async read(event, target, requestedEncoding = 'auto', refresh = false) {
      const { selected, check } = selection(event, target);
      if (!['auto', 'utf-8', 'gb18030'].includes(requestedEncoding)) throw new Error('此 TXT 预览编码不可用。');
      if (writing.has(locationKey(selected.location))) throw new Error('这个 TXT 文件正在保存，请稍后重试。');

      await stillPointsTo(target, selected.location);
      const expected = refresh === true ? await fs.stat(selected.location, { bigint: true }).catch(fileError) : selected;
      const { bytes, stat } = await readBytes(selected.location, expected);
      await stillPointsTo(target, selected.location);
      check();
      const encoding = requestedEncoding === 'auto' ? detectEncoding(bytes) : requestedEncoding;
      const text = decodeText(bytes, encoding);
      const baseline = hash(bytes);
      const marker = markers[encoding];
      if (refresh === true) Object.assign(selected, { dev: stat.dev, ino: stat.ino });
      selected.formats.set(encoding, { encoding, baseline, bom: !!marker && bytes.subarray(0, marker.length).equals(marker) });
      return { name: path.basename(target), text, encoding, baseline };
    },
    write,
    release(event, target) {
      if (!allowed(event)) throw new Error(selectText);
      selectionsByFrame.get(event.senderFrame)?.delete(target);
    },
  };
}
