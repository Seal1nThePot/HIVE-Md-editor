# 文档后端管线

## 自研预览与局部编辑

默认启动的 Office 路径见 [0.2.4 Office 局部编辑](../../docs/office-local-edit.md) 和 [0.2.3 Office 只读预览](../../docs/office-preview.md)。`Preview/` 负责 OOXML 包读取、预览和局部保存会话。Word 与 Excel 各自维护预览模型和 XML 修改规则。

## 可选运行时的编辑实验

| 格式 | 维护位置 | 负责的行为 |
| --- | --- | --- |
| Markdown `.md` | [`Markdown/`](Markdown/) | 仓库和仓库外的文本读写、BOM 和换行、2,000,000 字节上限、Markdown 历史、标注、参考和图片。 |
| Word `.docx`、`.doc` | [`Word/WordOfficeFormat.cs`](Word/WordOfficeFormat.cs) | 检查 Word 主文档和正文内嵌图片关系、验证 `DOCY` 编辑二进制、指定 DOCX 输出转换格式。 |
| Excel `.xlsx`、`.xls` | [`Excel/ExcelOfficeFormat.cs`](Excel/ExcelOfficeFormat.cs) | 检查 Excel 工作簿主体和工作表声明、验证 `XLSY` 编辑二进制、指定 XLSX 输出转换格式。 |

[`Common/`](Common/) 管理仓库目录树、文件身份与时间、索引缓存、路径范围和文件管理器。树可以列出三种文档。Markdown `/api/file`、Markdown 探针和历史仍只接收 `.md`。Office 的浏览条目可用于打开和定位文件。Markdown 的重命名、回收和历史规则仍只用于 Markdown。

[`Office/`](Office/) 维护有限的 Office 扩展名注册表、包关系和旧复合文件容器检查、转换器、会话、媒体、原稿校验、快照和原子保存。Office 文件在 Electron 的私有通道打开。仓库文件需要当前写作空间 ID 和受限的相对路径。HTTP 会话只通过随机会话 ID 访问暂存的编辑二进制和媒体。覆盖保存要求磁盘原稿仍符合会话基线，成功替换前先写入原文件快照。旧 `.doc` 和 `.xls` 通过另存生成 `.docx` 和 `.xlsx`。

Office 转换默认离线。链接图片、外部模板、外部工作簿及不支持的外部关系会在打开时给出包内来源提示。HTTP(S) 和 `mailto:` 普通超链接可以保留。原稿快照保存在运行数据的 `recovery` 目录，每个文件最多两份，全部最多二十四份。快照记录已准备覆盖的磁盘原稿。进程崩溃时尚未保存的 Office 编辑内容没有自动恢复。

`scripts/verify-csharp-storage.mjs` 验证 Markdown 和共享仓库行为，`scripts/verify-office-backend.mjs` 验证三格式路由、真实 x2t、私有仓库路径、会话版本、磁盘冲突及快照。
