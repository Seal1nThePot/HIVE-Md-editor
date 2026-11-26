import path from 'node:path';

const extensions = ['docx', 'xlsx', 'doc', 'xls'];
const formats = [
  { name: 'Word 和 Excel', extensions: ['docx', 'xlsx', 'doc', 'xls'] },
  { name: 'Word', extensions: ['docx', 'doc'] },
  { name: 'Excel', extensions: ['xlsx', 'xls'] },
];

export function officeDialogs({ dialog, allowed, parent, service, runtime }) {
  let selecting = false;
  let selectedOffice;

  async function select(event, run, requiresOffice = true) {
    if (!allowed(event)) throw new Error('此窗口不能访问本地文件。');
    if (requiresOffice && !runtime) throw new Error('请使用 Office 实验启动脚本加载本机 ONLYOFFICE 运行时。');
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
        { name: '本地文档', extensions: runtime ? ['md', ...extensions] : ['md'] },
        { name: 'Markdown', extensions: ['md'] },
        ...(runtime ? formats : []),
      ];
      const selection = await dialog.showOpenDialog(owner, { title: '打开本地文件', properties: ['openFile'], filters });
      const target = selection.filePaths[0];
      if (selection.canceled || !target || !allowed(event)) return null;
      const suffix = path.extname(target).slice(1).toLowerCase();
      if (suffix === 'md') return target;
      if (!runtime || !extensions.includes(suffix)) throw new Error('此演示支持 Markdown、Word 和 Excel 文档。');
      selectedOffice = { path: target, frame: event.senderFrame, validUntil: Date.now() + 120000 };
      return target;
    }, false),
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
