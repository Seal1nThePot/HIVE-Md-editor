import path from 'node:path';

export function officeDialogs({ dialog, allowed, parent, service, runtime }) {
  const word = runtime ? ['docx', 'doc'] : ['docx'];
  const excel = runtime ? ['xlsx', 'xls'] : ['xlsx'];
  const supported = [...word, ...excel];
  const formats = [
    { name: 'Word 和 Excel', extensions: supported },
    { name: 'Word', extensions: word },
    { name: 'Excel', extensions: excel },
  ];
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
        { name: '本地文档', extensions: ['md', ...supported] },
        { name: 'Markdown', extensions: ['md'] },
        ...formats,
        { name: '所有文件', extensions: ['*'] },
      ];
      const selection = await dialog.showOpenDialog(owner, { title: '打开本地文件', properties: ['openFile'], filters });
      const target = selection.filePaths[0];
      if (selection.canceled || !target || !allowed(event)) return null;
      const suffix = path.extname(target).slice(1).toLowerCase();
      if (suffix === 'md') return target;
      if (!runtime && (suffix === 'doc' || suffix === 'xls')) {
        throw new Error('只读预览支持 .docx 和 .xlsx。旧格式请先转换。');
      }
      if (!supported.includes(suffix)) throw new Error('支持 Markdown（.md）、Word（.docx）和 Excel（.xlsx）文档。');
      selectedOffice = { path: target, frame: event.senderFrame, validUntil: Date.now() + 120000 };
      return target;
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
    saveAs: (event, input) => select(event, async owner => {
      if (!runtime) throw new Error('当前 Office 文档为只读预览。');
      const { sessionId, revision, name, kind } = input;
      if (typeof sessionId !== 'string' || !Number.isInteger(revision) || typeof name !== 'string' ||
          !['word', 'cell'].includes(kind)) throw new Error('文档会话参数无效。');
      const extension = kind === 'word' ? 'docx' : 'xlsx';
      const defaultPath = name.replace(/[^\\/]*[\\/]/g, '').replace(/\.[^.]+$/, '') + '.' + extension;
      const selection = await dialog.showSaveDialog(owner, {
        title: '另存 Office 文档', defaultPath, filters: [{ name: kind === 'word' ? 'Word' : 'Excel', extensions: [extension] }],
      });
      if (selection.canceled || !selection.filePath || !allowed(event)) return null;
      return service().request('office.saveAs', { sessionId, revision, path: selection.filePath });
    }),
  };
}
