import { constants, promises as fs } from 'node:fs';
import path from 'node:path';

export const MAX_LOCAL_TEXT_BYTES = 5 * 1024 * 1024;

const selectText = '请通过「打开本地文件」选择这个 TXT 文件。';
const changedText = 'TXT 文件已变化，请重新选择后预览。';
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
    return bytes.subarray(0, length);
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

export function createLocalTextPreview(allowed) {
  const selectionsByFrame = new WeakMap();

  return {
    async select(event, target) {
      const frame = event.senderFrame;
      if (!allowed(event) || !path.isAbsolute(target) || target.includes('\0')) throw new Error(selectText);
      const stat = await fs.stat(target, { bigint: true }).catch(fileError);
      if (!stat.isFile()) throw new Error('请选择一个 TXT 文件。');
      if (!allowed(event) || event.senderFrame !== frame) return null;
      let selections = selectionsByFrame.get(frame);
      if (!selections) {
        selections = new Map();
        selectionsByFrame.set(frame, selections);
      }
      const selected = selections.get(target);
      if (!selected || selected.dev !== stat.dev || selected.ino !== stat.ino) {
        selections.set(target, { dev: stat.dev, ino: stat.ino });
      }
      return target;
    },
    async read(event, target, requestedEncoding = 'auto') {
      if (!allowed(event)) throw new Error(selectText);
      const frame = event.senderFrame;
      const selections = selectionsByFrame.get(frame);
      const selected = selections?.get(target);
      if (!selected) throw new Error(selectText);
      if (!['auto', 'utf-8', 'gb18030'].includes(requestedEncoding)) throw new Error('此 TXT 预览编码不可用。');

      const bytes = await readBytes(target, selected);
      if (!allowed(event) || event.senderFrame !== frame || selections.get(target) !== selected) throw new Error(selectText);
      const encoding = requestedEncoding === 'auto' ? detectEncoding(bytes) : requestedEncoding;
      return { name: path.basename(target), text: decodeText(bytes, encoding), encoding };
    },
    release(event, target) {
      if (!allowed(event)) throw new Error(selectText);
      selectionsByFrame.get(event.senderFrame)?.delete(target);
    },
  };
}
