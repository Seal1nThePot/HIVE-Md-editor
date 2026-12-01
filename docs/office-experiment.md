# HIVE 0.2.1 Office 本地实验

在 Windows x64 的实验工作树中双击 `Start HIVE Office.cmd`，也可以从 PowerShell 启动。

```powershell
Set-Location -LiteralPath 'D:\HIVE context\0.2.1'
npm run desktop:office
```

首次检出源码时，先从该目录运行 `npm ci` 安装依赖。

启动脚本使用 `D:\HIVE context\.work\021-office-ribbon-theme` 中的独立用户资料、转换缓存和构建目录。首次准备会下载并校验固定的 ONLYOFFICE ZIP。校验过的资源可以离线复用。这个启动入口会打开可见窗口，并使用专用实验配置。

- 使用左侧文档列表或顶部「打开本地文件」打开 `.md`、`.docx` 或 `.xlsx`。HIVE 按文件类型选用编辑器。Word 和 Excel 进入原有的中央文档标签，Markdown 标签、左侧文件列表和其他面板仍可使用。
- Word 和 Excel 在原位置各自显示完整的原生功能区，并随 HIVE 主题切换。标签下面的文件操作提供「保存」「另存为」「关闭」。回到 Markdown 或为自由草稿输入时，顶栏使用原有的 Markdown 工具。
- 「原视图」使用内核默认的纸张或网格外观，「风格化」用 HIVE 主题调整默认纸张、网格和工作区。显式字体颜色、填充、图片及保存内容沿用文档原值。两个视图都可以编辑，切换视图也不需要保存。
- 文件在磁盘上被另一个应用改动时，保存会显示冲突，并保留当前编辑内容及磁盘原文件。可以用「另存为」保存副本。

`.doc` 和 `.xls` 兼容读取，修改后可分别另存为 `.docx` 和 `.xlsx`。同一时刻可以编辑一个 Office 会话。仓库内 Office 文件可打开、复制路径、定位磁盘，文件名变更和归档走系统文件管理器。宏、外部工作簿、外部图片、数据连接及其他依赖外部资源的操作受本地运行约束。启用当前磁盘格式的保存或另存，其他导出格式没有接入本地保存。真实鼠标与 IME、跨窗口迁移、Office/WPS 交叉校验仍待独立验收。

## 运行边界

- Electron 沿用 HIVE 窗口和系统文件对话框。ONLYOFFICE 在独立的 `hive-office://engine` 来源加载，并且只能通过限定消息接收当前文档的字节、媒体和保存状态。
- C# 在本地用 x2t 转换，通过会话版本控制、外部变更检查、临时转换、校验和原子提交保存 DOCX/XLSX。网页端仍不具备任意磁盘路径的打开和写回能力。
- 现有 Markdown 会话仍由 CodeMirror 持有。Office 内核持有自己的编辑事务、撤销栈和未保存代次。Office 的关闭会重新读取内核代次，再决定是否保存。
- 后端分别在 `backend/Documents/Markdown`、`Word` 和 `Excel` 维护格式管线。Word 和 Excel 共享文件转换、会话递增及原子保存。 [后端目录及规则](../backend/Documents/README.md)

## 固定的第三方资源

转换器、SDK 和 Word/Excel 界面取自同一 [ONLYOFFICE Desktop Editors v9.1.0 Windows x64 ZIP](https://github.com/ONLYOFFICE/DesktopEditors/releases/tag/v9.1.0)。固定 SHA-256、SDK/core/desktop 提交与实际文件摘要见 `scripts/office-runtime.json` 和外置运行时的 `manifest.json`。准备脚本只解出相关组件并保留厂商界面。适配将厂商桌面专用的字体请求指向隔离来源，从本机字体生成相匹配的元数据，将文档媒体的短文件名保留在编辑模型中。

[oo-editors 1.0.40](https://github.com/openinterpreter/oo-editors/tree/36865b82b1a569a03e414d5da79bdaa21c6a91b1) 提供离线接口参考。其 `package.json` 标为 ISC，而 README 和 LICENSE 标为 AGPL。Desktop Editors 的固定源码标记引用 `web-apps-pro` 子模块。本次运行资产通过官方 ZIP 单独取得，本机 Windows 字体也只供本地使用。公开分发前需要单独核对这套资源、署名和许可义务。

## 隐藏验证

```powershell
node scripts/prepare-office-runtime.mjs
python -X utf8 scripts/make-office-fixtures.py '..\.work\021-office-ribbon-theme\fixtures\ribbon'
npm run build
node scripts/verify-office-electron.mjs
```

样本生成器需要 Python 3。如已生成同目录的样本，保留并复用即可。

验证覆盖 HIVE 应用、私有 IPC、C# 后端、官方 Word/Excel 内核和磁盘文件。测试程序为 Windows 对话框提供选择结果，在隐藏且不可聚焦的 Electron 帧中调用 SDK 输入样本并点击原生工具，保存后重开验证。每次结果写入 `.work\021-office-ribbon-theme\evidence\office-electron`，包括文档回读、画布测量、截图及请求记录。`scripts/verify-office-fixtures.py` 独立检查保存产物的 ZIP/XML、公式值与样本原色。
