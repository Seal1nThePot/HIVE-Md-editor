# HIVE 0.2.0 Office 本地实验

本实验把 ONLYOFFICE Word 和 Excel 编辑器接入现有 HIVE 桌面宿主。桌面主进程负责文件选择和受限的编辑器资源协议。C# 后端用 Windows x64 的 `x2t.exe` 转换文件、管理编辑会话、核对磁盘基线并发布原格式文件。Markdown 仍通过现有文档和仓库接口工作。

## 启动与资料

在实验工作树运行 `npm run desktop:office`。命令准备本机运行时并构建后启动实验窗口。运行时放在仓库旁的 `.work/020-office-experiment`，Windows 本机字体、用户资料、构建结果、原稿快照和验收结果都留在版本树之外。启动脚本使用实验配置目录。

后端从 `HIVE_OFFICE_RUNTIME/converter/x2t.exe` 加载转换器，使用同一运行时下的 `converter-fonts`。桌面使用 `hive-office://engine` 读取准备后的同版本编辑资源，C# HTTP 不托管该资源。引擎的来源、版本和固定散列见 [scripts/office-runtime.json](../scripts/office-runtime.json) 和准备后的 `manifest.json`。运行时来源是官方 ONLYOFFICE Desktop Editors 9.1.0 Windows x64 ZIP。SDK、界面和转换器应共同保持固定来源。[Desktop Editors v9.1.0](https://github.com/ONLYOFFICE/DesktopEditors/releases/tag/v9.1.0)

## 文件授权与会话

打开和另存只能由桌面主窗口的主 frame 发起本机文件选择。Electron 将用户选定的本地路径通过 C# 私有管道传入 `office.open({path})` 或 `office.saveAs({sessionId,path,revision})`。公开的 Office HTTP 接口使用 192 位随机会话 ID，拒绝跨来源和跨站请求，始终使用 `no-store`。前端与隔离编辑器交换编辑数据和状态消息，编辑器 frame 无法使用 HIVE 原生 IPC。

成功打开、暂存、保存、另存和查询时返回 `{sessionId,name,kind,format,revision,dirty}`。文件名用于显示。会话仅关联该次已授权的一个目标，另存成功后目标切到新文件。会话在后端进程内存在，首次打开版本为 0，保存时使用原始文件的字节 SHA256 检查磁盘改动。

以下路径均相对于 `/api/office/sessions/{sessionId}`。

| 方法与路径 | 行为 |
| --- | --- |
| `GET /` | 查询当前会话状态和服务端版本。 |
| `GET /editor` | 流式返回当前编辑快照。 |
| `PUT /editor?revision=N` | 接收 `application/octet-stream` 编辑快照，核对版本和对应的 DOCY/XLSY v10 目录结构，原子替换暂存文件并把版本推进 1。此时会话为 dirty。 |
| `POST /save`，JSON `{revision:N}` | 按指定版本发布原格式文件。成功仍使用该版本并清除服务端 dirty。干净的现代格式会话保存时直接返回当前状态。 |
| `GET /media`、`GET /media/{name}` | 查询并读取会话内嵌入资源。 |
| `POST /media?filename=...` | 在会话内写入指定名字的栅格图片字节。声明的文件名须安全、唯一，媒体先暂存，文档版本由引用它的编辑快照推进。 |
| `DELETE /?revision=N` | 关闭该版本的会话。若服务端仍 dirty，明确放弃时另传 `discard=true`。 |

一个会话的操作串行处理。编辑器同时维护自身内容版本。序列化请求根据产出快照时的编辑器版本记录内容，保存回执只确认该快照。保存等待期间的新编辑继续保持未保存。对错过回执的客户端，`GET /` 可辨别后端是否已收到暂存。版本过期、磁盘变化和同名另存都会返回 409。转换器失败返回 422 或启动失败 503，超时为 504。

## 发布与本机快照

覆盖保存先由 `x2t` 生成独立产物，并检查目标 DOCX 或 XLSX 包。进入发布阶段后，把产物写完整并刷新到目标目录的临时文件，再从原文件流重新计算散列并检查文件身份。覆盖前先落盘一份完整原字节和 `snapshot.json`。清单记录原路径、原文件名、捕获时间、哈希和当时的文件身份。原稿的快照写入失败时中止覆盖。Windows 通过系统 ReplaceFile 把同目录临时文件替换到目标，若系统在中途失败，可使用同目录回退副本和持久快照恢复。外部程序在最终身份复查与系统替换之间仍可能抢先重命名路径。

默认快照根为 `HIVE_OFFICE_SESSIONS/recovery`。同一目标保留最近 2 份，整个恢复目录保留最近 24 份。恢复时可按 `snapshot.json` 找到匹配的 `original.docx` 或 `original.xlsx` 并复制到新路径打开。实验界面没有恢复管理入口。另存不覆盖同名文件，成功前保留原目标。进程正常关闭会清理活动转换和会话目录，持久快照保留。

受管转换最多并发 2 个，每次含排队等待的上限为 45 秒。请求取消和正常退出会终止运行中的转换子进程。会话上限 12 个，源文件上限 64 MiB，编辑快照 128 MiB，DOCX/XLSX 声明的解压总量 256 MiB，单次嵌入图片上传 12 MiB，单文档媒体总计 128 MiB。

## 兼容范围与检验

- 原路径覆盖面向 DOCX/XLSX。旧 DOC/XLS 的实验路径为打开并另存到现代格式，现有旧格式不执行原地保存。已接受的旧文档源是 OLE 封装。
- Office 包预检限制外部资源关系、越出包根的关系和异常 ZIP 路径，并拒绝缺少目标资源的 Word 正文嵌图。普通的 HTTP(S) 或邮件超链接可作为文档内容保留。转换禁用网络获取，编辑器资源协议限制可读取的本机目录。含链接图片、外部工作簿或其他外部对象的文档可能被拒绝。
- 加密文件、宏、外部数据连接、高级排版、图表和复杂公式的完整兼容性需要独立样本。Office 引擎资产及本机字体在本实验本机准备，发布许可和再分发范围另核对。
- `scripts/verify-office-backend.mjs` 用真实 C# 和 Windows `x2t` 检查权限、媒体隔离、原格式转换、故障保留和重开。后端样本通过再次提交编辑二进制验证接口，实际键盘或 SDK 修改应查看独立的 Electron 验收。
- `python scripts/make-office-fixtures.py <external-directory>` 生成 Word 和 Excel 样本。用 `python scripts/verify-office-fixtures.py before <docx> <xlsx>` 检查初始内容，完成内核编辑后用 `after` 检查保存文件。脚本读取 ZIP 和 XML 进行独立断言，不实施编辑。Word 核对中文、文字标记、段落样式、2×2 表格和嵌图。Excel 核对两张表、标记、数值、两项公式及缓存、合并区、数值格式和列宽。
