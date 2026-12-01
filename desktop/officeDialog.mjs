import path from 'node:path';
import { createLocalTextPreview } from './localText.mjs';

export function officeDialogs({ dialog, allowed, parent, service }) {
  const word = ['docx'];
  const excel = ['xlsx'];
  const supported = [...word, ...excel];
  const formats = [
    { name: 'Word 和 Excel', extensions: supported },
    { name: 'Word', extensions: word },
    { name: 'Excel', extensions: excel },
  ];
  const text = createLocalTextPreview(allowed);
  let selecting = false;
  let selectedOffice;

  async function select(event, run) {
    if (!allowed(event)) throw new Error('此窗口不能访问本地文件。');
    const owner = parent();
    if (selecting || !owner || owner.isDestroyed()) return null;
    selecting = true;
    try { return await run(owner); }
    finally { selecting = false; }
  }

  return {
    pick: event => select(event, async owner => {
      selectedOffice = undefined;
      const filters = [
        { name: '本地文档', extensions: ['md', 'txt', ...supported] },
        { name: 'Markdown', extensions: ['md'] },
        { name: '纯文本', extensions: ['txt'] },
        ...formats,
        { name: '所有文件', extensions: ['*'] },
      ];
      const selection = await dialog.showOpenDialog(owner, { title: '打开本地文件', properties: ['openFile'], filters });
      const target = selection.filePaths[0];
      if (selection.canceled || !target || !allowed(event)) return null;
      const suffix = path.extname(target).slice(1).toLowerCase();
      if (suffix === 'md') return target;
      if (suffix === 'txt') return text.select(event, target);
      if (suffix === 'doc' || suffix === 'xls') {
        throw new Error('Office 支持 .docx 和 .xlsx。旧格式请先转换。');
      }
      if (!supported.includes(suffix)) throw new Error('支持 Markdown（.md）、纯文本（.txt）、Word（.docx）和 Excel（.xlsx）文档。');
      selectedOffice = { path: target, frame: event.senderFrame, validUntil: Date.now() + 120000 };
      return target;
    }),
    async openRepositoryText(event, relative, workspaceId) {
      if (!allowed(event)) throw new Error('此窗口不能访问本地文件。');
      const frame = event.senderFrame;
      const result = await service().request('text.open-repository', { path: relative, workspaceId });
      if (!allowed(event) || event.senderFrame !== frame) return null;
      return text.select(event, result.path, true);
    },
    readText: text.read,
    releaseText: text.release,
    saveText: (event, target, update) => text.write(event, target, update),
    saveTextCopy: (event, target, update) => select(event, async owner => {
      const picked = await dialog.showSaveDialog(owner, {
        title: '另存 TXT 副本', defaultPath: path.join(path.dirname(target), `${path.basename(target, path.extname(target))}-副本.txt`),
        filters: [{ name: '纯文本', extensions: ['txt'] }],
      });
      return picked.canceled || !picked.filePath ? null : text.write(event, target, update, picked.filePath);
    }),
    open: (event, requestedPath, workspaceId) => select(event, async owner => {
      const approved = selectedOffice;
      selectedOffice = undefined;
      if (typeof requestedPath === 'string' && requestedPath.length > 0) {
        if (typeof workspaceId === 'string' && workspaceId.length > 0) {
          return service().request('office.open-repository', { workspaceId, path: requestedPath });
        }
        if (!approved || requestedPath !== approved.path || event.senderFrame !== approved.frame || Date.now() > approved.validUntil) {
          throw new Error('请通过「打开本地文件」选择这个 Office 文档。');
        }
        return service().request('office.open', { path: requestedPath });
      }
      const selection = await dialog.showOpenDialog(owner, { title: '打开 Office 文档', properties: ['openFile'], filters: formats });
      if (selection.canceled || !selection.filePaths[0] || !allowed(event)) return null;
      return service().request('office.open', { path: selection.filePaths[0] });
    }),
  };
}
