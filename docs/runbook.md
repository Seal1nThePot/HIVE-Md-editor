# HIVE 文档与 Office 试用运行手册

窗口归属见 [窗口契约](panel-lifecycle.md)。运行包结构与退出协议见 [桌面封装](packaging.md)。

0.2.6 的本地配对入口是 [Start HIVE 0.2.6.cmd](../Start%20HIVE%200.2.6.cmd)。Excel 编辑范围见 [Office 开发路线](office-engine-roadmap.md)。

Excel 实时编辑试用入口为 `D:\HIVE context\.work\027-excel-live\integration\Start HIVE Excel Live Trial.cmd`。它直接启动 HIVE，使用入口旁的专用试用资料目录。可用顶部「打开本地文件」打开 `.xlsx`，也可打开试用仓库中的 `.xlsx`。试用工作树为 `0.2.7-excel-live`，当前应用包版本仍显示 `0.2.6`。

工作表布局试用入口为 `D:\HIVE context\.work\027-excel-layout\integration\Start HIVE Excel Worksheet Trial.cmd`，使用独立资料目录。试用工作树为 `0.2.7-excel-layout`，应用包版本沿用 `0.2.6`。

Excel 功能区试用入口为 `D:\HIVE context\.work\027-excel-ribbon\integration\Start HIVE Excel Ribbon Trial.cmd`，使用独立资料目录。试用工作树为 `0.2.7-excel-ribbon`，应用包版本沿用 `0.2.6`。

文档标签试用入口为 `D:\HIVE context\.work\027-document-tabs\integration\Start HIVE Document Tabs Trial.cmd`，使用独立资料目录。试用工作树为 `0.2.7-document-tabs`，应用包版本沿用 `0.2.6`。

Word、Excel、Markdown 和 TXT 合并试用入口为 `D:\HIVE context\.work\027-office-preview\integration\Start HIVE Office Preview Trial.cmd`。试用工作树为 `0.2.7-office-preview`，使用独立资料目录。应用包版本沿用 `0.2.6`。

更新的本地 Office 试用入口为 `D:\HIVE context\.work\027-office-local-next\Start HIVE Office Local Next Trial.cmd`，使用同级 `office-local-next-trial-profile`。这份试用包含 Word 软换行，以及读取草稿和保存时的预览复用。应用包版本沿用 `0.2.6`。

本地段落插入试用入口为 `D:\HIVE context\.work\027-office-paragraph-trial\Start HIVE Office Paragraph Trial.cmd`，使用同级 `office-paragraph-trial-profile`。这份试用包含 Word 正文空段落插入、已有软换行和工作副本读写改进，以及 Markdown 标签浮层修复。应用包版本沿用 `0.2.6`。

Word 页眉页脚试用入口为 `D:\HIVE context\.work\027-word-stories\ui\Start HIVE Word Stories Trial.cmd`，使用同级 `word-stories-trial-profile`，应用包版本沿用 `0.2.6`。

Office 日常合并试用入口为 `D:\HIVE context\.work\027-office-daily-trial\Start HIVE Office Daily Trial.cmd`。此入口运行本地源码分支 `codex/0.2.7-office-daily-trial`，使用同级 `office-daily-trial-profile`。应用包版本仍为 `0.2.6`。此前公开的源码为较早的 Office 预览快照 `79103da`。

### Hive-agent 配对

- 启动器从 `K:\Hive-Core\Hive-agent` 构建 UI 和后端。产物写入 0.2.6 的外置构建目录。可通过 `HIVE_CONTEXT_AGENT_SOURCE` 指定其他源目录。首次使用先在两份源码各运行一次 `npm ci`。
- HIVE 顶栏的「打开 Hive-agent」打开全局聊天。「设置 → 模型」打开同一套 Hive-agent 的模型管理。HIVE 移除了右侧对话栏与本地模型配置页，选区标注仍在顶栏和编辑器中使用。
- Hive-agent 默认使用 `%APPDATA%\hive-agent` 中的已有资料。模型服务、密钥和对话在 Hive-agent 管理。本机桥接通过当前 Windows 用户的具名管道定位 Agent，`HIVE_CONTEXT_AGENT_PROFILE` 可覆盖该资料目录。
- 文档生成的后端接口保留供后续功能接入。此版从外部打开 Agent 时只传页面标识。

## 1. 环境

- 源码构建用 Node 24 和 .NET 11 SDK。Windows x64 目录包包含自带的 .NET 运行时。
- 开发依赖按照锁文件安装，使用 `npm ci`。

## 2. 启动和发布

```powershell
npm run dev             # Vite 和 C#，默认 4324
npm run build           # 生成生产前端并编译 C# 开发可执行程序
npm start               # 由 C# 托管上一步生成的前端
npm run desktop:dev     # Electron、Vite、C#
npm run desktop:folder  # Windows x64 目录包
npm run verify:package  # 校验 ASAR、C# 运行时和资源文件
```

输出默认在仓库同级的 `.work/026-excel-layout-order`。可用 `HIVE_BUILD_WORK_DIR` 指定外置构建目录。目录包入口是输出目录下 `release/win-unpacked/HIVE markdown editor.exe`。命令行前台服务用 Ctrl+C 停止。

### Excel 输入与布局

- 选中单元格后直接键入，或按 F2 编辑原有内容。Alt+Enter 在单元格内换行，Ctrl+Enter 把当前输入一次写入所选单元格。批量公式会按目标位置调整相对引用。
- 拖动列标右缘或行号下缘的分隔线可调整列宽或行高，预览尺显示将写入的尺寸，按 Esc 取消。双击分隔线可按实际内容自动适应当前行、列或已选的连续整行整列。在「开始 → 行列」中也可设尺寸或执行自动行高、自动列宽。显式自动适应按 100% 比例测量工作表中的相关内容，覆盖当前视口以外的数据，每次最多处理 300 行或 100 列。
- 日常合并试用的列宽可设至 Excel 的 255 字符宽。对选区应用换行时，自动行高可读取当前视口外的同一工作副本，继续尊重固定行高和隐藏轨道。超出测量限额时应用换行并提示行高未自动调整。网格显示和自动适应使用单元格的有效字体与字号。
- 拖动行号或列标中部可以移动整行或整列。Shift+点击可选连续多行或多列，Alt+拖动可互换等大小且互不重叠的两块区域。「行列」中也可输入目标位置，或在选区旁插入行列并继续输入。
- 「冻结首行」会切换标题行冻结。选中边界清楚的数据区域或包含整条记录的连续范围，用「对齐」右侧的升序、降序或自定义排序。升降序使用活动列。首行是否为标题不明确时，用自定义排序确认。
- 批量输入、换行与行高的联动、行列移动和排序各自作为一步撤销。点击「保存」后，内容和布局写入原文件。

### Excel 筛选、下拉列表与条件格式

- 选中含标题的表格范围，在「数据」中检查范围并点击「启用筛选」。通过表格首行内的箭头搜索并勾选本列值，每列条件同时生效。搜索只缩小显示的候选值，保留未显示值的勾选状态。使用「清除本列筛选」恢复这一列，或在「数据」中关闭工作表筛选。使用键盘时，在标题格按 Alt+↓ 打开筛选。
- 在「数据 → 下拉列表」输入目标范围和选项，每行一项，也可引用当前工作表的选项范围。可在选中的校验格点击箭头或按 Alt+↓，并用方向键和 Enter 选择。若同一格同时有筛选和下拉列表，Alt+↓ 打开筛选，单独的列表箭头可以打开校验选项。校验失败时可继续修改输入，含非法项的批量粘贴会整体保留修改前的内容。
- 在「格式 → 条件格式」选择范围和条件。当前支持数值大于、小于、等于，以及文本等于、包含。可设置填充色或文字色，编辑后按当前值和已重算的公式结果刷新显示。
- 复制、剪切或粘贴时，请选连续可见范围。操作跨过隐藏行或列时会提示并保持原数据。单元格提交后立即刷新网格及受支持的公式结果。点击「保存」或按 Ctrl+S 才写回原 `.xlsx`，检测到磁盘版本已变化时会保留当前会话并显示冲突。

### 工作表导航和缩放

- 顶部使用「开始」「插入」「公式」「数据」「视图」切换命令。名称框和公式栏固定在网格上方。可输入从 `A1` 到 `XFD1048576` 的地址，例如 `BF301`，按 Enter 跳转。
- 滚动条、中键拖动或按住 Space 后左键拖动可以移动视口，活动格地址与公式保留。用 Ctrl+滚轮围绕指针缩放，或用右下角的减号、滑块、加号和 100% 按钮调整网格。每张工作表在当前打开的文档会话内保留自己的活动格、视口和 25% 至 200% 缩放。
- 底部左侧可切换工作表、用左右按钮查看溢出的标签，或用加号新增工作表。拖动标签可更改顺序。双击标签可改名，右键或 Shift+F10 可打开重命名、左移、右移和删除命令。使用左右方向键或 Home、End 可在标签之间切换。
- 网格按需读取附近的数据。涉及隐藏行列或尚未完整载入的复制、剪切和粘贴会提示。缩小选区或查看涉及的区域后可以重试。

### Excel「开始」和「插入」功能区

- 「开始」集中提供格式刷、字体、对齐、排序、数字格式及工作表结构。字体框可手动输入，旁边的下拉按钮可搜索与预览本机字体。剪切、复制、粘贴继续使用键盘或单元格右键菜单。窄面板可展开折叠工具组。
- 「插入」提供在选区上方或下方插入行、在左侧或右侧插入列、以及新增工作表。行插入旁的下拉可直接在下方添加一行。删除行或列使用「开始 → 行列」。

### 文档入口与标签工具栏

- 左侧文档区的「打开本地文件」可打开 Markdown、TXT 和受支持的 Office 文件。「导入文件」将文件复制进仓库。Ctrl+O 与新标签的「打开文件」会定位左侧文档区。
- Markdown 标签到自己的编辑栏执行保存、撤销、格式、插入、查找和替换。草稿本有自己的编辑栏。外部 Markdown 先以只读打开，点击「切换到编辑」后可修改，并通过「保存到原文件」写回。
- TXT 标签内显示保存、另存副本、编码和状态。编码默认自动识别，也可手动选用 GB18030。若磁盘存在新的内容，编辑栏会显示冲突，并提供保留草稿时另存副本或重读的操作。
- 在 TXT 标签按已配置的查找快捷键（默认 Ctrl+F）或点击「查找」，可以搜索当前正文，包含未保存的修改。按 Enter、Shift+Enter 或点击箭头循环定位，按 Esc 关闭。查找按原样匹配文字和标点，忽略大小写。
- 顶部「工作区视图」用于管理面板和已保存的工作区布置。Excel 保留工作簿标签内的功能区和保存操作。

### Word 局部编辑

- 从左侧打开 `.docx` 后，双击可编辑段落或聚焦后按 Enter。可在同一段内替换正文或普通表格单元格的文字。按 Enter 或点「应用段落」更新工作副本并重排页面，按 Esc 或点「取消段落编辑」可放弃当前段的输入。
- 在本地 Office 试用中，编辑时用 Shift+Enter 在当前段内换行。粘贴的 CRLF 和 CR 会转换成段内软换行。带显式分页或分节标记的段落沿用单行写入方式。
- 本地段落插入试用中，选中支持的普通正文段落后，点击「前插空段」或「后插空段」即可在工作副本加入默认样式的空段。插入后落到空段，可撤销或重做。表格、编号和分节段落暂不提供这一命令。Ctrl+S 或文档栏保存才写回原件。
- Word 页眉页脚试用把普通文字、格式和受支持的内嵌图片显示在页边距内，随页面缩放。首页、普通页和偶数页按已验证的分页和分节设置显示。无法确认的变体会留空并提示。高度超出边距的内容在边距处裁切，字段值、复杂对象和外部图片继续按原数据保留在 DOCX 内。页眉和页脚为只读预览。
- Word 文内查找试用在本标签用「查找」或当前文档查找快捷键（默认 Ctrl+F）打开。输入文字后显示匹配序号，可用 Enter、Shift+Enter 或上下按钮循环浏览。查找只读取当前预览里已应用的正文和普通表格文字，区分大小写，可跨相邻格式片段，同一段的多处匹配分别计数。高亮整段或表格中的一个段落。查找范围为当前预览，输入最多 256 个 UTF-16 单位，可浏览前 10,000 个匹配。页眉页脚、图片文字、未应用草稿和跨段内容不参加查找。
- Word 拆分段落试用提供「拆分段落」按钮。进入受支持的普通正文段落，在尚未改动文本时把光标放在段内有效位置，再点击该按钮。段首、段尾、选区、输入合成中和未应用文字时按钮停用。确认拆分后聚焦右段开头，结构撤销恢复原断点，重做回右段开头。再次按 Enter 可从该光标位置进入段内编辑。拆分后照常用 Ctrl+S 写回原件。
- 使用文档内「撤销」「重做」或 Ctrl+Z、Ctrl+Y 恢复已应用的修改。点击「保存文档」或按 Ctrl+S 写回原文件。保存冲突时，外部文件和当前草稿都会保留。确认放弃草稿后，关闭再重开可读取磁盘上的版本。
- 支持 50% 至 200% 的页面缩放。受保护文档以及包含字段、链接、修订或其他不支持结构的段落以只读预览显示。跨段编辑和页面结构编辑留待后续版本。

## 3. 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `HIVE_PORT` | `4324` | 监听端口，仅绑定 127.0.0.1 |
| `HIVE_DOCUMENTS` | 命令行 `runtime/documents` | 文档根目录（写作空间的默认根） |
| `HIVE_STATE_DIR` | 命令行 `runtime/state` | 状态目录 |
| `HIVE_DESKTOP_USER_DATA` | `%APPDATA%\HIVE` | 桌面资料目录。隔离测试可指定新目录 |
| `HIVE_API_KEY` | 无 | 仅当 state 目录尚无 `keys.json` 时，启动给选中/首个服务注入；服务密钥本身明文持久化在 `state/keys.json`（见 backend-contract §9） |

## 4. 测试与构建基线

```powershell
npm test
npm run build
node scripts/verify-csharp-storage.mjs
node scripts/verify-csharp-desktop.mjs
```

常用的前端和旧协议对照测试入口如下。真实包验证脚本另外检查运行时进程和私有 IPC。

| 文件 | 项 | 文件 | 项 |
| --- | --- | --- | --- |
| `workspace/usePanelWorkspace.test.tsx` | 51 | `files/fileLifecycle.test.ts` | 34 |
| `shared/core.test.ts` | 28 | `settings/panelIconDragPreferences.test.ts` | 28 |
| `server/integration.test.mjs` | 24 | `workspace/autoHide.test.ts` | 24 |
| `workspace/workspacePolicy.test.ts` | 24 | `workspace/viewPresets.test.ts` | 23 |
| `workspace/nativeHostRuntime.test.ts` | 21 | `editor/formatting.test.ts` | 19 |
| `editor/noteProperties.test.ts` | 19 | `editor/tableWidget.test.ts` | 19 |
| `server/workspace.test.mjs` | 18 | `workspace/dockInteraction.test.ts` | 18 |
| `annotations/annotations.test.ts` | 16 | `workspace/workspaceState.test.ts` | 16 |
| `server/templates.test.mjs` | 15 | `typography/typography.test.ts` | 15 |

## 5. 隔离的界面验证

不要和日常实例抢端口与文档：

```powershell
$fixture = 'D:\HIVE context\.work\019-csharp-backend\ui-check'
$env:HIVE_PORT = '4327'
$env:HIVE_DOCUMENTS = Join-Path $fixture 'documents'
$env:HIVE_STATE_DIR = Join-Path $fixture 'state'
npm start
```

将验收记录放到外置工作目录的 `evidence` 中，验证结束后关闭隔离进程。

## 6. 常见坑

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 403 `只允许本机访问。` | Host 头不是 `127.0.0.1:<port>`/`localhost:<port>` | 用 localhost 访问，别用局域网 IP 或反代域名 |
| 409 `写作空间已在其他窗口切换。` | 同一浏览器多窗口共用 `x-hive-workspace` | 关掉旧窗口，或刷新后重试 |
| 409 `磁盘文件已变化，已阻止覆盖。` | baseline sha256 不符 | 界面里选择"采纳磁盘"或另存 |
| 409 `图片所属写作空间已变化。` | 图片 URL 里的 workspace 与当前不符 | 重开文档，重新插入图片 |
| 图片打不开 | 预览只允许 `documents` 内相对路径 | 确认文件在 `<文档名>pic/` 下，别用绝对路径 |
| 回收站看不到文件 | 回收站是 `documents/.hive-trash/`，以点开头 | 用界面里的回收站入口，别用资源管理器找 |
| 改名后标注/大纲丢失 | 元数据没跟着搬 | 只能用 `/api/explorer` 的 rename/move，别手动改文件名 |
| 端口占用 | 另一个实例还在跑 | 为独立验证指定其他 `HIVE_PORT` |
| 想清掉已保存的密钥 | 密钥明文持久化在 `state/keys.json`（跨重启有效） | 在设置里「清除密钥」或更换接口地址即丢；`HIVE_API_KEY` 只在尚无 `keys.json` 时注入 |
| `npm start` 白屏 | 没 build 或 dist 过期 | `npm run build` 后重启 |
| 开发模式改了 `backend/*.cs` 不生效 | 后端需要重新编译 | 重启开发命令 |
| 参考资料被截断 | 上限 32 项 / 合计 6 万字符 | 看 `warnings`，减少来源或改用文件引用 |
| 回收站清理报 token 无效 | 清理是两步：`preview` 出清单与 token，`purge` 必须带同一 token | 重新预览后再确认 |
| 409 `所选推理档位已不可用` | `reasoningEffort` 不在所选模型的有效档位（七档 `off/minimal/low/medium/high/xhigh/max` ∪ 手动声明档） | 重新选择档位或切回 `default` |
| 文件创建时间变了 | 原子替换后 `dev/ino/birthtimeMs` 变了 | 正常行为：`file-times` 不冒充旧创建时间 |

## 7. 改完自查

1. `npm test` 全绿，且新增行为有对应用例。
2. `npm run build` 无 TS 错误。
3. 隔离端口起一遍，手动走：打开文档 → 编辑 → 等 2s 看是否被磁盘同步回滚 → 生成建议（可换推理强度）→ 采纳/撤销 → 新建/改名/回收站/还原 → 回收站清理两步确认 → 插入图片 → 加参考资料看 `basis` 面板。
4. 架构、契约、主流程有变化时同步更新 `docs/` 下对应文件。
