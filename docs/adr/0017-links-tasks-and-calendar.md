# ADR 0017：链接、待办与日历（Wikilink、派生索引、任务安全写回与每日笔记）

日期：2026-12-22  
状态：已接受（负责人批准 `1A + 2A + 3A + 4A`）  
相关：[ADR 0001](0001-desktop-stack-and-product-direction.md)（第 6 节性能与内存预算）；[ADR 0002](0002-commands-and-keybindings.md)（命令与快捷键）；[ADR 0004](0004-modules-and-cards.md)（模块懒加载、`category: 'tool'` 单例工具卡片与外壳服务）；[ADR 0005](0005-metadata-storage.md)（元数据存储、唯一真相源与表结构迁移）；[ADR 0006](0006-export-renderer.md)（导出与编辑器共用解析器）；[ADR 0012](0012-markdown-dialect-extensions.md)（Markdown 方言扩展）；[UI 设计规格](../workbench-ui-design.md) 第 6.2、13 节；[远期模块概要](../future-modules.md) 第 1 节；[路线图](../roadmap.md) v0.8（父任务 `#46`）

## 1. 背景

v0.8 的目标是将 Pica 工作区内的多份 Markdown 文档组织成轻量、可靠、零锁定的知识与行动网络：文档之间可通过 `[[ ]]` 双向链接与反向链接互相关联，分散在各篇 `.md` 文档中的任务列表自动汇总为待办与日历视图，并支持一键打开每日笔记。

v0.8 触及用户可见的文本语法（Wikilink 与任务日期写法）、SQLite 元数据库表结构（schema v5）、跨文档任务写回的数据完整性以及主页面板布局。为确保严守 ADR 0005「`.md` 源文件是唯一真相源」、ADR 0001 §6「零逐键全扫与内存/延迟预算」以及最小依赖面原则，本 ADR 在编码前锁定全部四项核心决策。

**零新增依赖与安全硬底线**：v0.8 全程**不引入任何新的前端或 Rust 第三方依赖**（直接复用已有 `@lezer/markdown`、`@codemirror/autocomplete`、`rusqlite`、`ignore`、`notify`、`lucide-react`），且**零放宽主窗口 CSP**（`app/src-tauri/tauri.conf.json` 保持不变）。

## 2. 决定

负责人于 2026-12-22 确认采用 **`1A + 2A + 3A + 4A`** 组合方案。

### 2.1 Wikilink `[[ ]]` 语法、解析、混合渲染、补全与导出（决策 1A）

1. **共享语法解析（ADR 0006 §2.1 & ADR 0012 §2.1）**：
   - 在编辑器与导出共用的 `app/src/modules/markdown/syntax/index.ts` 中新增 Wikilink 行内语法扩展，支持五种合法形式：
     - `[[目标]]`
     - `[[目标|别名]]`
     - `[[目标#标题]]`
     - `[[目标#标题|别名]]`
     - `[[#本文件标题]]`（以及 `[[#本文件标题|别名]]`）
   - 语法边界：不允许跨行，不允许目标与标题同时为空；在围栏代码块、缩进代码块、行内代码、数学公式与 HTML 块内不触发解析；首版**不支持** `![[...]]` 块嵌入。
2. **混合模式渲染与悬空目标样式**：
   - 离焦态隐藏定界符 `[[`、`]]` 以及 `目标|` 前缀，仅展示可见文本（有别名展示别名，否则展示目标或 `#标题`）；光标触及或选中该语法范围时展开完整源码；
   - 可解析目标渲染为可点击链接样式；悬空未解析目标渲染为柔和虚线下划线（纳入 `app/src/tokens.css` 暖纸浅/深、素白、曜黑四套主题变量与 `app/src/tokens.test.ts` 对比度自动化守卫）。
3. **目标解析、歧义消解、`#heading` 锚点跳转与缺失创建（决策 1A）**：
   - **路径与基名匹配**：
     - 目标含 `/`（或 `./` / `../` 前缀）时，优先按当前文档相对路径、次之按工作区根相对路径匹配（未写扩展名时自动补 `.md`，规范化后严禁逃逸出已授权工作区）；
     - 目标仅含文件名（不含 `/`）时，在工作区 `.md` 索引中按去 `.md` 基名匹配（大小写不敏感）；若存在多文件同名，消歧优先级依次为：**同目录 → 最短相对路径 → 字典序**；补全插入遇到同名文件时自动写入最短唯一工作区相对路径消歧。
   - **标题锚点跳转**：同步扩展 `app/src/modules/markdown/links.ts`，使 `⌘+点击`（Windows/Linux 为 `Ctrl+点击`）同时支持 Wikilink 与标准相对链接 `[text](rel.md#heading)` 的跨文件及同文件标题跳转（按原文大小写不敏感或 GitHub slug 匹配标题，滚动居中并呈现短暂高亮定位反馈）。
   - **缺失目标先确认再创建（决策 1A）**：`⌘+点击`指向工作区内不存在的本地 `.md` 目标时，先弹出应用内 `ConfirmDialog`（取消在左、「创建并打开」在右）确认；用户确认后在当前文档同目录（无当前文档目录则落至工作区根目录；目标含合法相对子目录时在工作区内逐级创建，严禁 `..` 越权）原子创建新文件（默认写入 `# <标题>\n\n`）并打开。未打开工作区且无法确定已授权父目录时弹出温和提示，绝不静默写盘。
4. **反链收录范围（决策 1A）**：
   - 反向链接索引**同时收录 `[[...]]` Wikilink 与指向工作区内本地 `.md` 的标准相对路径链接 `[text](rel.md)` / `[text](rel.md#heading)`**（过滤 `http(s):`、`mailto:` 等外部 URL），让存量标准 Markdown 文档无需改写即可获得完整反链能力。
5. **编辑器补全（复用 `@codemirror/autocomplete`）**：
   - 输入 `[[` 触发工作区 `.md` 文件补全（模糊/拼音友好排序，展示相对路径副标题，同名自动填最短唯一路径）；
   - 输入 `[[目标#` 或 `[[#` 触发目标文件标题补全（读取派生索引 `headings_json` 与当前打开文档内存标题缓存，绝不阻塞 UI 主线程）。
6. **导出渲染（HTML / PDF）**：
   - `app/src/modules/export/` 复用 `syntax/index.ts` AST：将 Wikilink 渲染为干净的语义链接（同文档 `#heading` 映射为页内锚点 `href="#slug"`，跨文档渲染为可读展示文本或相对链接），**绝不在导出结果中泄漏原始 `[[...]]` 标记**。

### 2.2 派生索引架构：SQLite Schema v5、增量更新与 500ms Live Overlay（决策 2A）

严格遵守 ADR 0005：**`.md` 源文件是唯一真相源**，SQLite 内新增的链接与任务表仅作为随时可清空重建的派生缓存，不影响用户原始文件。

1. **Schema v5 DDL 与在线迁移（`app/src-tauri/src/metadata/schema.rs`）**：
   - 沿用既有 `IMMEDIATE` 写事务串行化与迁移前 `0600` 权限自包含备份 `metadata.sqlite.bak-v4`；
   - 在 `MIGRATIONS` 追加第 5 项（`version: 5, name: "markdown_links_and_tasks_v5"`），与 `documents` / `annotations` / `pdf_text` / `epub_text` 零侵入解耦：

```sql
CREATE TABLE md_index_files (
    path TEXT PRIMARY KEY,
    workspace_root TEXT NOT NULL,
    mtime INTEGER NOT NULL DEFAULT 0,
    size INTEGER NOT NULL DEFAULT 0,
    title TEXT NOT NULL DEFAULT '',
    headings_json TEXT NOT NULL DEFAULT '[]',
    indexed_at INTEGER NOT NULL
);
CREATE INDEX idx_md_index_files_workspace ON md_index_files(workspace_root);

CREATE TABLE md_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_path TEXT NOT NULL REFERENCES md_index_files(path) ON DELETE CASCADE,
    line INTEGER NOT NULL,
    col INTEGER NOT NULL DEFAULT 0,
    target_raw TEXT NOT NULL,
    target_norm TEXT NOT NULL,
    heading TEXT,
    alias TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('wikilink', 'markdown')),
    context TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_md_links_source ON md_links(source_path);
CREATE INDEX idx_md_links_target_norm ON md_links(target_norm);

CREATE TABLE md_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_path TEXT NOT NULL REFERENCES md_index_files(path) ON DELETE CASCADE,
    line INTEGER NOT NULL,
    checked INTEGER NOT NULL CHECK (checked IN (0, 1)),
    text TEXT NOT NULL,
    due_date TEXT,
    raw_line_hash TEXT NOT NULL
);
CREATE INDEX idx_md_tasks_source ON md_tasks(source_path);
CREATE INDEX idx_md_tasks_due_date ON md_tasks(due_date) WHERE due_date IS NOT NULL;
CREATE INDEX idx_md_tasks_checked_due ON md_tasks(checked, due_date);
```

   - `target_norm` 存储规范化后的工作区相对路径（统一 `/`、小写、去 `.md` 后缀）或规范化基名，保证反链查询走 `idx_md_links_target_norm` 实现 O(log N) 毫秒级响应；
   - `ON DELETE CASCADE` 保证文件删除或单文件重建时自动级联清理旧的链接与任务行，不留脏记录。
2. **后台增量扫描与 `notify` 单文件刷新**：
   - 打开工作区时，Rust 在独立后台线程调用现有 `ignore::WalkBuilder`（遵循 `.gitignore`、跳过 `.git` 与符号链接循环、对单文件设置安全字节上限跳过异常巨型非笔记文件），仅对 `mtime` 或 `size` 发生变化的 `.md` 文件执行解析写入，并清理已删除文件的缓存行；完成后发出 `md-index-updated` 事件通知前端刷新；
   - 日常编辑与外部工具修改文件时，复用 `workspace.rs` 现有 `notify` 150ms 防抖事件，仅增量重算变动路径对应的单个 `.md` 文件（不重扫整个工作区）。
3. **已打开卡片的 500ms 空闲防抖 Live Overlay（严守 ADR 0001 §6）**：
   - 对工作台内已打开且存在未保存编辑的 Markdown 卡片，前端通过 **500ms 空闲防抖**更新该文件的内存链接、标题与任务快照（**严禁逐键 `doc.toString()` 全扫**）；
   - 前端索引聚合层在向「反链」「待办」「日历」与补全提供数据时，按 `source_path` 用未保存内存快照覆盖 SQLite 返回的对应文件条目；保存落盘后由 Rust 单文件刷新接管并移除脏覆盖。
4. **平台抽象边界**：所有 Rust 索引查询、扫描触发与任务写回命令一律经 `app/src/platform/` 暴露，业务代码绝不直接导入 `@tauri-apps/*`。

### 2.3 任务日期语法与双路径安全写回（决策 3A）

1. **任务与日期解析规则（决策 3A）**：
   - 仅解析标准 GFM 任务列表项（允许前导缩进，列表标记为 `-` / `*` / `+` 或有序 `1.`/`1)`，紧跟 `[ ]` / `[x]` / `[X]` 与至少一个空白字符）；严格跳过围栏代码块、缩进代码块、数学公式块与 HTML 块内的伪任务行；
   - **日期双写法识别（决策 3A）**：同时识别以下两种日期标记，并校验合法公历年月日（拒绝 `2026-02-30`、`2026-13-01` 等非法日期）：
     - **`📅 YYYY-MM-DD`**（兼容 Obsidian Tasks，允许 `📅` 附带可选变体选择符 U+FE0F 及 0–1 个空格）；
     - **`@YYYY-MM-DD`**（纯键盘免敲 emoji，要求 `@` 位于行首或空白字符之后，防止误伤邮箱/路径）；
   - 单行出现多个合法日期时取首个；界面快速添加/新建带日期任务默认写入 **`📅 YYYY-MM-DD`**；
   - 无日期任务进入待办列表「无日期」分组，带日期任务同步挂载至日历对应日期；
   - 编辑器混合模式下为合法任务日期提供柔和日期徽标装饰（光标进入时展开原文，遵循现有行内装饰规则）。
2. **双路径安全写回契约（零数据覆盖硬底线）**：
   - **路径 A — 目标 `.md` 已在工作台打开（舞台或调度区）**：由外壳服务定位对应 `MarkdownCard`，向 CodeMirror 6 派发精确单步事务仅修改目标行 `[ ]` ↔ `[x]`（保留未保存编辑且支持 `⌘Z` 单步完整撤销），**绝不绕过编辑器直接写盘**；
   - **路径 B — 目标 `.md` 未打开**：调用 Rust 授权命令 `toggle_markdown_task(path, line, expected_checked, expected_line_hash)`：
     1. 强制执行 `check_grant(&path)` 校验路径授权；
     2. 读取磁盘文件并定位 `1`-based `line` 行，计算该行去除行尾 `\r\n`/`\n` 后的 SHA-256 十六进制摘要 `raw_line_hash`；
     3. 严格校验 `actual_hash == expected_line_hash` 且当前复选状态与 `expected_checked` 一致；若文件在外部已修改导致行号偏移或内容变动，**立即拒绝盲写**并返回结构化冲突结果，前端触发单文件重新索引并弹出温和提示；
     4. 校验通过后仅原地替换该行任务复选框内的单字符（` ` ↔ `x`，完整保留其余正文、缩进与文件原始 `\r\n`/`\n` 换行符），经既有 `atomic_write` 原子落盘并立即刷新该文件索引。

### 2.4 每日笔记、侧边栏小组件与单例工具卡片落位（决策 4A）

1. **每日笔记配置与路径安全（`settings.json` 白名单新增 2 键）**：
   - `dailyNotes.folder`：默认 `"daily"`。Rust `settings.rs` 校验为安全相对路径（禁止前导 `/`、驱动器盘符、空字节、反斜杠路径穿越及任何 `..` 路径段，长度上限 128 字符；允许空字符串表示工作区根目录；非法值自动回退 `"daily"`）；
   - `dailyNotes.format`：默认 `"YYYY-MM-DD"`，白名单枚举：`["YYYY-MM-DD", "YYYY/MM/YYYY-MM-DD", "YYYY/YYYY-MM-DD"]`；
   - 在偏好设置「通用」页暴露上述两项配置；注册 ADR 0002 命令 `dailyNotes.openToday`（「打开今日笔记」，接入 `⌘K` 命令面板）；
   - 打开指定日期的每日笔记时，若目标 `.md` 不存在，在已授权工作区内自动创建对应子目录并原子写入 `# YYYY-MM-DD\n\n` 后打开；若未打开工作区则弹出温和提示引导先打开工作区。
2. **侧边栏主页面板布局（决策 4A，严格对齐 `workbench-ui-design.md` §6.2）**：
   - **上半部自适应页签**：焦点卡片为 Markdown 时显示 `文件 / 大纲 / 反链`；焦点卡片为 PDF/EPUB 时显示 `文件 / 大纲 / 批注`；其他卡片保持 `文件 / 大纲`，避免窄侧边栏标签挤压；
   - **下半部可拖拽常驻小组件区**：中间分隔线支持拖拽调整高度（默认 `min(450px, 56vh)`，拖动范围 `60px` 至 `侧边栏高度 - 160px`），两个小组件可各自独立折叠：
     - **小月历**：一周从周一开始，今日以强调色实心圆标识、选中日期以强调色描边、存在任务或每日笔记的日期下方显示小圆点，悬停提示当日概要，点击日期打开/聚焦日历卡片并定位到该日（提供一键打开当日每日笔记入口）；
     - **小待办**：最多展示 6 条未完成任务，支持直接勾选写回、底部快速添加输入框（默认写入当日每日笔记或当前设定目标文件）、显示已完成计数与「全部」链接打开全尺寸待办卡片。
3. **两张按需懒加载单例工具卡片（ADR 0004 `category: 'tool', singleton: true`）**：
   - `tasks` 卡片：通过动态 `import()` 按需注册加载，支持按「今天 / 即将到期 / 已逾期 / 无日期 / 已完成」视图与文件来源筛选、直接勾选安全写回、点击任务跳至源 `.md` 对应行、快速添加新任务；
   - `calendar` 卡片：通过动态 `import()` 按需注册加载，提供月视图网格 + 当日详情侧栏（展示当日任务与每日笔记预览/入口），支持直接勾选任务与一键打开/创建每日笔记；
   - 小组件与全尺寸卡片共用同一前端派生索引状态层，任一侧修改即时双向同步（严格遵循 `workbench-ui-design.md` §13 架构边界，不跨模块读写私有状态）。
4. **明确 v0.8 非目标**：
   - 不做 Graph View 关系图谱；
   - 不做周期重复任务（RRULE）、自定义查询 DSL（如 Dataview）；
   - 不做 CalDAV / iCloud / Google Calendar 等外部日历同步；
   - 不做 `![[...]]` 块嵌入（Transclusion）；
   - 不引入新第三方依赖，不放宽主窗口 CSP。

## 3. 放弃的方案

- **决策 1B（反链仅收录 `[[ ]]` 且点击缺失目标静默建文件）**：存量标准 `[text](note.md)` 文档无法享受反链，且误点悬空链接直接落盘制造垃圾空文件，体验与安全性均不如 1A。
- **决策 2B（无 SQLite 缓存、每次切卡/切月按需扫盘）**：虽省去 schema v5 迁移，但在数百至上千篇 `.md` 的工作区下，每次切换 Markdown 卡片查反链或切换日历月份都会触发全量磁盘 I/O，难以满足流畅响应与低空闲 CPU 目标。
- **决策 3B（仅支持单一日期写法）**：只支持 `📅 YYYY-MM-DD` 对纯键盘用户不友好，只支持 `@YYYY-MM-DD` 又与 Obsidian Tasks 存量笔记割裂；同时识别两种写法并统一默认写入 `📅 YYYY-MM-DD` 成本极低且兼顾兼容性与输入效率。
- **决策 4B（取消主页面板下半部常驻小组件、改在图标栏增设独立面板）**：虽然文件树纵向空间更长，但偏离既有 `workbench-ui-design.md` §6.2 规格；通过允许小组件单独折叠与分隔线拖拽（最低 60px），已可兼顾大文件树用户。

## 4. 代价与风险

- **解析一致性（Rust vs TypeScript）**：Rust 后台索引器与前端 500ms Live Overlay 都会解析 Markdown 中的 Wikilink、标准相对链接与 GFM 任务日期；必须在两侧共用同一套规格样例测试（跳过代码块/公式、非法日期拒收、转义与别名边界），确保未保存切换至保存落盘时零抖动。
- **跨平台路径规范化**：Windows 反斜杠、`\\?\` 路径前缀与大小写不敏感文件系统会影响 `target_norm` 与 `source_path` 对齐；必须复用既有 `normalizeWindowsVerbatimPath` 语义并通过三平台 CI（macOS / Linux / Windows）验证。
- **大工作区索引开销**：千文件级工作区首次扫描必须在后台线程完成且不阻塞主线程与打开文档路径；将在 Task 6 中纳入千文件级压测与 macOS Release 性能复测并记入 `docs/roadmap.md` §4。

## 5. 实施拆解（挂父任务 `#46`）

1. **Task 1（M）**：Rust 派生索引服务（`metadata.sqlite` schema v5 `md_index_files` / `md_links` / `md_tasks` 与 `bak-v4` 迁移、`ignore` 后台增量扫描、`notify` 单文件刷新、`toggle_markdown_task` 行哈希校验原子写回、`settings.rs` `dailyNotes.folder`/`format` 白名单与 `src/platform/` 桥接，含三平台 CI）；
2. **Task 2（M，可与 T1 并行）**：Wikilink `[[ ]]` 共享 Lezer 语法（`syntax/index.ts`）、混合渲染与悬空样式、`links.ts` `.md#heading` 跳转与缺失目标确认创建、`@codemirror/autocomplete` `[[` & `#` 补全及 HTML/PDF 导出渲染；
3. **Task 3（S，依赖 T1 & T2）**：打开卡片 500ms 空闲防抖 Live Overlay 合并层 + 侧边栏主页面板自适应页签与「反链」面板（展示 Wikilink 与标准 `.md` 相对链接来源，点击跳转闪烁）；
4. **Task 4（M，依赖 T1，可与 T3/T5 并行）**：任务日期解析与编辑器装饰（`📅 YYYY-MM-DD` & `@YYYY-MM-DD`）、打开/未打开双路径安全写回、侧边栏小待办组件（最多 6 条 + 快速添加 +「全部」）与懒加载单例 `tasks` 工具卡片；
5. **Task 5（M，依赖 T1，可与 T4 并行）**：每日笔记创建/打开服务（`daily/YYYY-MM-DD.md`、`# YYYY-MM-DD`、`⌘K`「打开今日笔记」）、偏好设置每日笔记配置、可拖拽/可折叠侧边栏小月历组件与懒加载单例 `calendar` 工具卡片（与待办状态联动）；
6. **Task 6（S，依赖 T3–T5）**：v0.8 综合验收（多文档互链、任务写回冲突保护、千文件级工作区索引压测）、`docs/manual-test-plan.md` 验收章、全链真机核验登记 `#101` 与 macOS Release 性能复测追加 `docs/roadmap.md` §4。
