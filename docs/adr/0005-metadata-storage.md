# ADR 0005：元数据存储

日期：2026-12-06  
状态：已接受  
相关：[ADR 0001](0001-desktop-stack-and-product-direction.md)（内容用普通文件，元数据用 SQLite）；[ADR 0004](0004-modules-and-cards.md)（`CardLocation`、休眠状态）；[ADR 0009](0009-pdf-reader.md)；[路线图](../roadmap.md) v0.4

## 1. 背景

从 v0.4 开始，应用要保存一类"不属于用户文件本身"的数据：

- PDF 的高亮和批注（不能改原始 PDF，UI 设计规格第 11.5 节）；
- 每个 PDF、EPUB 的阅读位置和缩放；
- 书签（指向文件，或文件里的某个标题、页码）；
- PDF 的文字，供全局搜索使用。

ADR 0001 已经定了方向：内容用普通文件，元数据用 SQLite。这份 ADR 定具体做法。

## 2. 决定

### 2.1 一个用户一个数据库，放在应用数据目录

- 文件：应用数据目录下的 `metadata.sqlite`（macOS 是 `~/Library/Application Support/dev.workbench.app/`）。
- **不写进用户的文件夹**，理由和 ADR 0003 一样：不污染用户目录和 git 仓库。
- **负责人已确认（2026-12-06）采用应用数据目录。** 取舍：批注不会跟着 git 仓库走，换一台电脑就看不到。另一种做法是在工作区里放 `.workbench/annotations/*.json` 这样的旁路文件，批注可以提交到 git，但会在用户目录里多出一个文件夹，多人协作时还可能产生合并冲突。我建议先用应用数据目录，另外提供"导出批注"和"导入批注"（JSON），需要时可以手动迁移；以后如果有需要，再加"把批注保存在工作区"的选项。

### 2.2 只有 Rust 访问数据库

- Rust 用 `rusqlite`（MIT，开启 `bundled` 特性，自带 SQLite 源码一起编译，不依赖系统里的 SQLite）。SQLite 本身属于公有领域，负责人已确认可以使用（公有领域已加入允许的许可证列表）。
- 一个写连接，开启 WAL 模式；所有读写都在后台线程完成，不阻塞界面。
- **前端不能传 SQL**，只能调用具体的 Rust 命令（比如 `annotations_list(documentId)`、`annotation_upsert(...)`）。每个命令自己校验参数。
- 表结构有版本号。升级表结构之前先把数据库复制一份备份；升级失败时恢复备份，应用照常启动，只是元数据功能暂时不可用。

### 2.3 文档的身份：内容哈希加路径

PDF 经常被移动、改名、复制到别的文件夹，所以不能只用路径来识别：

- 每个文档记录 **内容哈希**（SHA-256，`sha2` 已经在依赖里）和**最后一次见到的路径**。
- 打开文件时，先按内容哈希查找：找到了就沿用原来的批注，并更新路径（文件被移动或改名的情况）。
- 按哈希找不到、但路径相同（文件内容变了，比如重新下载了新版本），沿用原来的批注，但把这些批注标记为"可能对不上"，界面上给出提示。
- 大文件的哈希在后台计算，不拖慢打开速度；计算完成之前，暂时按路径查找。
- Markdown 文件的书签按路径识别，因为 Markdown 经常被修改，内容哈希每次都会变。

### 2.4 表结构（v1 初始，v2 扩展）

```sql
documents(id, content_hash, path, kind, size, mtime, last_opened_at)
annotations(id, document_id, kind, color, page_index, anchor_json, note, unlocated, created_at, updated_at)  -- unlocated 于 schema v2 新增（ADR 0011），默认 0
reading_state(document_id, state_json, updated_at)      -- 页码、缩放、滚动位置，即 ADR 0004 的 SuspendedState
bookmarks(id, document_id, location_json, title, created_at)
pdf_text(document_id, page_index, text)                 -- 配合 FTS5 全文索引
schema_version(version)
```

- `anchor_json` 的格式在 ADR 0009 里定义（页码、PDF 坐标里的矩形区域、引用的原文及前后文）。
- `annotations.unlocated`（schema v2，[ADR 0011](0011-pdf-annotation-relocation-state.md)）：`INTEGER NOT NULL DEFAULT 0`，记录针对当前内容哈希最近一次重新定位是否失败，避免重启后丢失“未能定位”状态。
- `location_json` 就是 ADR 0004 里的 `CardLocation`。

### 2.5 PDF 的全文搜索：这里需要建索引

v0.3 时你决定全局搜索先按需扫描、不建索引，并说明"做 PDF 搜索时再考虑索引"。PDF 正是这种情况：每次搜索都重新解析 PDF、提取文字，速度太慢。所以：

- 第一次打开一个 PDF 时，在后台提取每一页的文字，存进 `pdf_text` 表，并用 SQLite 自带的 FTS5 建全文索引。
- 全局搜索同时查两处：Markdown 仍然按需扫描（v0.3 的做法不变），PDF 查这个索引。
- 只索引打开过的 PDF。工作区里从没打开过的 PDF，以后可以加一个"为所有 PDF 建索引"的命令。

### 2.6 导出和清理

- "导出批注"：把一个文档或所有文档的批注导出成 JSON（带格式版本号），"导入批注"按内容哈希匹配到文档。
- 文件已经不存在、并且超过 90 天没打开过的文档记录，在偏好设置里提供"清理"按钮，不自动删除。

## 3. 放弃的方案

- **每个 PDF 旁边放一个旁路文件**：会污染用户目录，原因见 2.1。
- **把批注直接写进 PDF**：违反"不修改用户文件"的原则，也有损坏 PDF 的风险。以后可以考虑"导出为带批注的 PDF"，作为另存的新文件（UI 设计规格第 13 节第 12 条）。
- **用 JSON 文件代替 SQLite**：批注多了以后，查询和全文搜索都很慢，并发写入也不安全。
- **让前端直接执行 SQL**：网页视图里的代码一旦出问题，就能读写整个数据库。

## 4. 代价

- 批注默认不随 git 仓库走，需要手动导出和导入。
- 应用安装包会变大（SQLite 源码一起编译，约 1MB）。
- 内容哈希需要读取整个文件，大 PDF 第一次打开时有一次后台计算。
