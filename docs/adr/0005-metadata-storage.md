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

### 2.3 文档的身份：已知路径优先，内容哈希辅助判断

PDF 经常被移动、改名、复制到别的文件夹，所以不能只用路径来识别；但相同内容也可能同时存在多份副本，不能只按内容哈希识别。规则如下：

- 每个文档记录 **内容哈希**（SHA-256，`sha2` 已经在依赖里）和**最后一次见到的路径**。
- 打开文件时先按路径找到记录，内容哈希仍在后台计算；计算完成以后：
  - 如果这个路径以前已经记录过哈希，它仍然是同一个文档，不再按哈希去找别的文档。哈希没变时只刷新文件大小、修改时间和打开时间；哈希变了（例如被另一个 PDF 覆盖）时更新哈希，保留原来的批注，但按 ADR 0011 的流程重新定位，找不到原文的批注标成“未能定位”，同时清空旧的 `pdf_text`，让阅读器重新提取文字。
  - 如果这个路径第一次见（占位记录还没有哈希），按内容哈希和文件类型找出所有候选文档。候选记录按最近打开时间从新到旧排序，再逐个判断数据库里记录过的路径现在处于哪种状态：
    - `Missing`：路径已经不存在，说明候选文件被移动或改名；
    - `SameEntry`：路径仍然存在，并且解析后仍然指向这次打开的同一个目录项。macOS 或 Windows 上常见的“只改变大小写”的改名属于这种情况；
    - `OtherFile`：路径仍然存在但不是同一个目录项，或者无法确认它是否缺失。普通副本、硬链接和权限不足都属于这种情况。
    选择候选时先看有没有 `SameEntry`，有就取最近打开的 `SameEntry`，即使另一个 `Missing` 候选更新也优先选它；没有 `SameEntry` 时取最近打开的 `Missing`。选中的候选沿用原身份并把路径更新成这次打开时的拼写，占位记录里的阅读位置、批注和 `pdf_text` 迁移过去。全是 `OtherFile` 或没有候选时，占位记录保存成独立的新文档，不继承批注和阅读位置；如果存在内容相同的候选，可以复制候选文档的 `pdf_text` 来省去重新提取。
- 判断候选路径状态时，只访问数据库里已经记录过的路径（这些路径以前都经过用户授权），不读文件内容。路径不存在、路径中间某个组成部分不是目录，或 Windows 的 `ERROR_PATH_NOT_FOUND` 视为 `Missing`；权限不足等其他错误视为 `OtherFile`。Windows 的 UNC 网络路径（`\\server\...`、`\\?\UNC\...`、`\\.\UNC\...`，前缀不区分大小写）不访问，直接当作 `OtherFile`；这样不会触发网络认证，结果按副本处理，不继承批注，偏保守。解析成功的路径使用和写入 `documents.path` 完全一致的规范化规则再比较。
- Linux 通常是大小写敏感的文件系统；如果某个 Linux 目录挂载成大小写不敏感，系统不一定能把旧拼写解析成真实的新拼写，这时“只改变大小写”的改名可能无法识别为 `SameEntry`，会按副本处理。这是当前接受的限制。
- 大文件的哈希在后台计算，不拖慢打开速度；计算完成之前，暂时按路径查找。
- Markdown 文件的书签按路径识别，因为 Markdown 经常被修改，内容哈希每次都会变。

负责人已确认（替代原来的“先按内容哈希查找”规则）。

### 2.4 表结构（v1 初始，v2/v3 扩展）

```sql
documents(id, content_hash, path, kind, size, mtime, last_opened_at)
annotations(id, document_id, kind, color, page_index, anchor_json, note, unlocated, created_at, updated_at)  -- unlocated 于 schema v2 新增（ADR 0011），默认 0
reading_state(document_id, state_json, updated_at)      -- 页码、缩放、滚动位置，即 ADR 0004 的 SuspendedState
bookmarks(id, document_id, location_json, title, created_at)
pdf_text(document_id, page_index, text)                 -- 配合 FTS5 全文索引
pending_annotation_documents(content_hash, file_name, annotations_json, imported_at)  -- schema v3 新增
schema_version(version)
```

- `anchor_json` 的格式在 ADR 0009 里定义（页码、PDF 坐标里的矩形区域、引用的原文及前后文）。
- `annotations.unlocated`（schema v2，[ADR 0011](0011-pdf-annotation-relocation-state.md)）：`INTEGER NOT NULL DEFAULT 0`，记录针对当前内容哈希最近一次重新定位是否失败，避免重启后丢失“未能定位”状态。
- `pending_annotation_documents`（schema v3）：`content_hash` 是主键，一行只保存一个内容版本的待匹配批注；`file_name` 保留最近一次导入文件里的文件名，用于重新导出和人读，不参与匹配；`annotations_json` 是《PDF 批注导出格式 v1》中 `annotations` 数组的 JSON 序列化结果，元素包含批注 `id`、类型、颜色、页码、锚点、备注、是否未能定位、创建和更新时间；`imported_at` 是最近一次写入该待匹配记录的 Unix 毫秒时间。它不属于某个 `documents` 记录，所以没有外键，也不参与文档删除的级联清理。
- `location_json` 就是 ADR 0004 里的 `CardLocation`。

### 2.5 PDF 的全文搜索：这里需要建索引

v0.3 时你决定全局搜索先按需扫描、不建索引，并说明"做 PDF 搜索时再考虑索引"。PDF 正是这种情况：每次搜索都重新解析 PDF、提取文字，速度太慢。所以：

- 第一次打开一个 PDF 时，在后台提取每一页的文字，存进 `pdf_text` 表，并用 SQLite 自带的 FTS5 建全文索引。
- 全局搜索同时查两处：Markdown 仍然按需扫描（v0.3 的做法不变），PDF 查这个索引。
- 只索引打开过的 PDF。工作区里从没打开过的 PDF，以后可以加一个"为所有 PDF 建索引"的命令。

### 2.6 导出和清理

- "导出批注"：把一个文档或所有文档的批注导出成 JSON（带格式版本号），"导入批注"按内容哈希匹配到文档。用户可见的格式、匹配和兼容性规则见[《PDF 批注导出格式 v1》](../annotation-export-format.md)。
- "导出全部 PDF 批注"同时包含 `pending_annotation_documents` 里的待匹配批注，避免“导入后还没打开对应 PDF”的数据在备份里丢失。待匹配记录按 `contentHash` 和已有文档条目合并；只在待匹配区出现的 hash 也生成导出条目。批注 `id` 在导出文件里必须唯一；同一 `id` 出现在多个内容版本时，保留 `updatedAt`（并列时再比较 `createdAt`）最新的那一份；时间完全相同时，已关联到文档的批注优先于待匹配副本。
- 导入时，如果某个 `contentHash` 找不到已打开过的 PDF 文档，就把这一组批注写入 `pending_annotation_documents`；再次导入同一个 hash 时按批注 `id` 合并去重。这批数据只是暂存，不要求当前存在对应文件。
- 之后打开 PDF、后台内容哈希计算完成，并使某个 `documents` 记录得到相同的 `content_hash` 时，自动尝试关联对应待匹配记录：逐条插入批注，已经存在的 `id` 跳过；处理完后删除这条待匹配记录。
- 文件已经不存在、并且超过 90 天没打开过的文档记录，在偏好设置里提供"清理"按钮，不自动删除。清理只删除符合条件的 `documents` 记录及其级联的批注、阅读位置、书签和搜索索引；它不删除 `pending_annotation_documents`，因为待匹配批注还没有归属到任何文档，之后对应文件出现时仍应自动关联。

## 3. 放弃的方案

- **每个 PDF 旁边放一个旁路文件**：会污染用户目录，原因见 2.1。
- **把批注直接写进 PDF**：违反"不修改用户文件"的原则，也有损坏 PDF 的风险。以后可以考虑"导出为带批注的 PDF"，作为另存的新文件（UI 设计规格第 13 节第 12 条）。
- **用 JSON 文件代替 SQLite**：批注多了以后，查询和全文搜索都很慢，并发写入也不安全。
- **让前端直接执行 SQL**：网页视图里的代码一旦出问题，就能读写整个数据库。

## 4. 代价

- 批注默认不随 git 仓库走，需要手动导出和导入。
- 应用安装包会变大（SQLite 源码一起编译，约 1MB）。
- 内容哈希需要读取整个文件，大 PDF 第一次打开时有一次后台计算。
