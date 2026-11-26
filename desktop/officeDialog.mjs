const formats = [
  { name: 'Word 和 Excel', extensions: ['docx', 'xlsx', 'doc', 'xls'] },
  { name: 'Word', extensions: ['docx', 'doc'] },
  { name: 'Excel', extensions: ['xlsx', 'xls'] },
];

export function officeDialogs({ dialog, allowed, parent, service, runtime }) {
  let selecting = false;

  async function select(event, run) {
    if (!allowed(event)) throw new Error('此窗口不能访问本地 Office 文件。');
    if (!runtime) throw new Error('请使用 Office 实验启动脚本加载本机 ONLYOFFICE 运行时。');
    const owner = parent();
    if (selecting || !owner || owner.isDestroyed()) return null;
    selecting = true;
    try { return await run(owner); }
    finally { selecting = false; }
  }

  return {
    open: event => select(event, async owner => {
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
