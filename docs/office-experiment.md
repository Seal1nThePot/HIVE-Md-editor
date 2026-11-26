# HIVE 0.2.0 Office 本地实验

在 Windows x64 的实验工作树中双击 `Start HIVE Office.cmd`，也可以从 PowerShell 启动。

```powershell
Set-Location -LiteralPath 'D:\HIVE context\0.2.0'
npm run desktop:office
```

启动脚本使用 `D:\HIVE context\.work\020-office-experiment` 中的独立用户资料、转换缓存和构建目录。首轮准备会下载并校验固定的 ONLYOFFICE ZIP。已有校验通过的文件可离线复用。该命令会启动可见窗口，固定的 HIVE stable 入口仍由原交付目录管理。

点击主窗口顶部的「打开 Office」，从 Windows 文件选择器选取一个本地 `.docx` 或 `.xlsx`。在内核内编辑，点「保存 Office」写回原文件。关闭文档后可以从相同路径重新打开。磁盘文件被别的软件修改时，HIVE 会保留内存中的编辑和磁盘现状。使用「另存为」可保存修改后的副本。

`.doc` 和 `.xls` 单列验证，只允许另存到 `.docx` 和 `.xlsx`。实验界面一次承载一个 Office 会话。现有嵌图随文档读取与保存。实验范围涵盖样本中的文字、样式、表格、单元格、公式和基础格式。跨窗口迁移、插入本地附件、物理鼠标与 IME、Word/Excel/WPS 交叉校验仍需要各自验收。

## 运行边界

- Electron 沿用 HIVE 窗口和系统文件对话框。ONLYOFFICE 在独立的 `hive-office://engine` 来源加载，并且只能通过限定消息接收当前文档的字节、媒体和保存状态。
- C# 在本地用 x2t 转换，通过会话版本控制、外部变更检查、临时转换、校验和原子提交保存 DOCX/XLSX。网页端仍不具备任意磁盘路径的打开和写回能力。
- 现有 Markdown 会话仍由 CodeMirror 持有。Office 内核持有自己的编辑事务、撤销栈和未保存代次。Office 的关闭会重新读取内核代次，再决定是否保存。

## 固定的第三方资源

转换器、SDK 和 Word/Excel 界面取自同一 [ONLYOFFICE Desktop Editors v9.1.0 Windows x64 ZIP](https://github.com/ONLYOFFICE/DesktopEditors/releases/tag/v9.1.0)。固定 SHA-256、SDK/core/desktop 提交与实际文件摘要见 `scripts/office-runtime.json` 和外置运行时的 `manifest.json`。准备脚本只解出相关组件并保留厂商界面。适配将厂商桌面专用的字体请求指向隔离来源，从本机字体生成相匹配的元数据，将文档媒体的短文件名保留在编辑模型中。

[oo-editors 1.0.40](https://github.com/openinterpreter/oo-editors/tree/36865b82b1a569a03e414d5da79bdaa21c6a91b1) 提供离线接口参考。其 `package.json` 标为 ISC，而 README 和 LICENSE 标为 AGPL。Desktop Editors 的固定源码标记引用 `web-apps-pro` 子模块。本次运行资产通过官方 ZIP 单独取得，本机 Windows 字体也只供本地使用。公开分发前需要单独核对这套资源、署名和许可义务。

## 隐藏验证

```powershell
npm run build
node scripts/verify-office-electron.mjs
```

验证依次检查真实 HIVE 应用、私有 IPC、C# 后端、官方 Word/Excel 内核和磁盘文件。Windows 对话框的选择结果由脚本提供，文档修改通过 SDK 程序接口进行。视觉证据来自隐藏、不可聚焦的 Electron 帧。每次结果在 `.work\020-office-experiment\evidence\office-electron` 的独立目录中，包含单据回读、截图和资源请求记录。可用 `scripts/verify-office-fixtures.py` 独立检查原格式产物的 ZIP/XML、公式值及样本结构。
