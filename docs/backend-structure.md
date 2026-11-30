# HIVE Context 0.2.5 后端结构

本次评审以 Excel 日常编辑检查点 `7404ff2` 为起点。0.2.4 的原稿保留了当时的目录清单和迁移设想。 [0.2.4 原稿](../../0.2.4/docs/backend-structure.md)

## 实施结果

| 位置 | 职责 |
| --- | --- |
| `backend/Program.cs` | 装配服务、启动本机 HTTP、绑定桌面私有通道及处理进程退出。 |
| `backend/Host/` | `BackendHttp` 校验本机来源并分发请求，`WorkspaceRoutes` 集中声明方法、路径、解析方式和写入串行化策略，`RequestBodies` 与 `HttpResponses` 统一读取、输出和错误响应。 |
| `backend/Core/Core.cs` | 共用 JSON 访问、原子落盘、路径校验和 API 错误。保留现有 `Hive.J` 调用约定。 |
| `backend/Platform/` | 文件身份与原生文件系统、桌面进程管道、随桌面环境定位资源。 |
| `backend/Workspaces/` | 选择和切换仓库、持久化仓库清单、管理仓库上下文。 |
| `backend/Documents/` | 仓库文件树、Markdown 内容与状态、Office 暂存和原稿快照、OOXML 预览、Excel 与 Word 的格式实现。 |
| `backend/Ai/` | 模型配置、生成、工具和 Hive-agent 连接。 |
| `backend/Catalog/` | 模板、颜色、图标和插件。 |
| `backend/Desktop/`、`backend/Updates/` | 桌面偏好、原生文稿访问、更新检查、安装包、更新执行和构建信息。 |

`Repository` 构造时就拥有文件树、回收站、元数据、历史、媒体和引用服务。每个仓库复用自己的媒体和引用服务。两者持有仓库上下文，单次请求的临时数据由方法处理。后端退出时由各仓库统一释放文件监听和并发控制资源。

Office 的当前实现是 `Documents/Preview/`、`Documents/Office/`、`Documents/Excel/` 和 `Documents/Word/` 下的 OOXML 流程。Excel 的工作副本和公式重算属于表格编辑路径，仍通过同一原稿快照和磁盘基线提交。旧实验的接口和记录可在对应历史版本查阅。 [Office 路线](office-engine-roadmap.md)

## 审查取舍

保留原稿的功能分区、路由集中和仓库生命周期三个方向。原稿中的 x2t 与 OOXML 并线方案随旧实验归档。全项目命名空间迁移、`J` 拆分、统一调整 `partial`、新增路由框架和拆分工程已从实施清单移除。行数、目录深度和正则脚本的债务计数可供审阅时参考，交付以编译和实际契约回归为准。

## 后续修改

- 路由的匹配、请求体类型和会话归属随接口一起维护。变更时对照方法、路径、参数、返回值、来源校验、磁盘冲突和取消行为。 [后端接口契约](backend-contract.md)
- 跨功能复用的基础方法放在 Core。文档格式、工作区快照和更新规则由各自的功能目录管理。已有类型按职责拆分时，保持磁盘格式和调用约定。
- 目录命名和依赖方向可按编译、调用链与接口回归审查。拆分 `J`、改造模型和更新服务的组合方式，或把状态存储搬出文档模块，均应以可验证的维护问题为依据。

## 验证

- 独立编译无警告和错误。真实 C# Catalog HTTP 与 JavaScript 对照通过 13 项，覆盖模板、颜色、图标、插件和路径边界。目录联接拒绝已验证，创建文件符号链接的用例受 Windows 权限限制。 [Catalog 结果](../../.work/025-excel-recalculation/evidence/backend-core-catalog/result.json)
- Markdown 和仓库存储通过 12 项，覆盖 BOM/换行、并发保存、创建时间、标注、历史、引用、导入、回收站、仓库切换和错误处理。 [存储结果](../../.work/025-excel-recalculation/backend-core-check/evidence/storage-contract/2026-11-30T13-37-47-865Z-36528/result.json)
- 仓库树及文件监听通过 7 项，包含外部改动、切换竞态和创建时间旧数据。 [仓库树结果](../../.work/025-excel-recalculation/evidence/backend-core-workspaces/workspace-tree-HzzI06/result.json)
- HTTP 宿主对照 `7404ff2` 通过 70 个场景和 222 个断言，覆盖路由匹配、请求体限制、来源校验、图片读取和 Excel 工作副本提交。 [HTTP 对照结果](../../.work/025-excel-recalculation/evidence/backend-host/parity-ayYP9g/result.json)
