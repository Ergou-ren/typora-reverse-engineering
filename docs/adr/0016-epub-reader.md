# ADR 0016：EPUB 阅读器、沙箱安全隔离与全文检索

日期：2026-12-20  
状态：已接受（负责人批准 `1A + 2A + 3A + 4B`）  
相关：[ADR 0001](0001-desktop-stack-and-product-direction.md)（第 6 节性能预算）；[ADR 0004](0004-modules-and-cards.md)（模块懒加载、阅读器卡片与休眠）；[ADR 0005](0005-metadata-storage.md)（元数据存储、文档身份与表结构迁移）；[ADR 0009](0009-pdf-reader.md)（PDF 阅读器、批注与摘录）；[ADR 0011](0011-pdf-annotation-relocation-state.md)（批注重定位状态 `unlocated`）；[远期模块概要](../future-modules.md) 第 5 节；[路线图](../roadmap.md) v0.6

## 1. 背景

v0.6 的目标是让 Pica 原生支持 **Reflowable EPUB 2/3** 电子书阅读、目录导航、主题融合、选区高亮与批注、摘录到 Markdown（支持 `⌘+点击` 精准回跳）以及全局全文搜索，并尽可能复用 v0.4 PDF 阅读器已验证的卡片壳、元数据侧车、文档身份、批注列表与全局检索架构。

与 PDF 不同，EPUB 本质上是 ZIP 封装的 XHTML + CSS + 字体/图片资源包，直接渲染用户本地不受信任的电子书存在明确攻击面：恶意 `<script>` / 事件处理器 XSS、越权触达宿主 `window.__TAURI__` IPC、外链跟踪像素或远程 `@import` 泄漏、ZIP 路径穿越（`../`）与解压炸弹（ZIP bomb）。因此，v0.6 必须在开始编码前锁定解析与渲染引擎、沙箱与 CSP 防线、批注锚点格式以及 FTS5 全文检索表结构四项核心决策。

## 2. 决定

负责人于 2026-12-20 确认采用 **`1A + 2A + 3A + 4B`** 组合方案：

### 2.1 解析与渲染引擎（决策 1A）：Rust 侧流式解析 + 前端受控沙箱渲染

- **Rust 侧解析**：在 `app/src-tauri/` 新增轻量 EPUB 解析模块，仅引入两个宽松许可证（MIT）且发布 ≥ 7 天的 Rust crate，并在 `Cargo.toml` / `Cargo.lock` 精确锁版本：
  - `zip`（MIT）：读取 ZIP 容器、按条目按需流式解压，强制执行路径规范化与单条目/累计解压字节上限（防 ZIP bomb）；
  - `quick-xml`（MIT）：解析 `META-INF/container.xml`、OPF 2/3（元数据、manifest、spine）、EPUB 2 NCX 与 EPUB 3 Nav 目录，并在后台线程提取章节纯文本。
- **前端受控渲染**：零新增 npm 依赖（完全满足 npm 12 禁用 git 依赖约束），复用仓库已有 `dompurify`（`3.5.1`）对章节 XHTML 做白名单消毒，配合 CSS 外链清洗与受控无脚本沙箱 `<iframe>` 渲染，使字号、行高、页宽、四套 Pica 主题、选区浮条与 `⌘F` 书内查找完全可控且行为在三平台一致。
- **平台抽象边界**：前端业务代码一律经 `app/src/platform/` 调用 EPUB 解析与元数据命令，绝不直接导入 `@tauri-apps/*`。
- **模块懒加载与内存边界**：新模块 `epub`（扩展名 `.epub`，阅读器类别）遵循 ADR 0004 §2.1 动态 `import()` 懒加载，不影响应用启动耗时与非 EPUB 场景内存；阅读器仅挂载当前章及前后各 1 邻章（±1），调度区休眠时保存阅读位置并释放全部章节 `<iframe>`。

### 2.2 沙箱 `<iframe>`、只读 `wbepub:` 协议与 CSP 安全隔离（决策 2A）

**安全硬底线**：绝不削弱主窗口既有 `script-src` 与 `default-src`（`AGENTS.md` 硬规约）。采用「内容消毒 + 无脚本沙箱 + 内嵌 CSP + 只读协议」四重防线：

1. **XHTML 与 CSS 预处理消毒**：
   - 每章 XHTML 进入 DOM 前经 `DOMPurify` 剥离全部 `<script>`、`<iframe>`、`<object>`、`<embed>`、`<base>`、`on*` 内联事件与 `javascript:` / `vbscript:` URI；
   - 书内 CSS（含 `<style>` 与经 `wbepub:` 加载的样式表）剥离所有远程 `http(s)://` / `//` `url(...)` 与 `@import` 外部请求，阻断外链追踪像素与远程字体/样式泄漏。
2. **受控沙箱 `<iframe>` + 强化内嵌 `<meta CSP>`（2026-12-21 负责人批准方案 A 修订）**：
   - 章节渲染容器使用 `<iframe sandbox="allow-same-origin allow-scripts">` —— **严禁**添加 `allow-top-navigation`、`allow-forms`、`allow-popups`、`allow-modals` 或 `allow-downloads`；
   - 同时在 iframe 文档 `<head>` 首位注入强化的严格元策略：
     ```html
     <meta http-equiv="Content-Security-Policy"
       content="default-src 'none'; script-src 'none'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; img-src wbepub: data:; style-src 'unsafe-inline' wbepub:; font-src wbepub: data:;" />
     ```
   - **修订实证依据（macOS `WKWebView` `JSEventListener` 行为）**：在 v0.6 Task 2 真机实测中发现，macOS `WKWebView` 在缺少 `allow-scripts` 的沙箱 iframe 内会因目标文档 `canExecuteScripts() == false` 而静默丢弃宿主前端通过 `iframe.contentDocument.addEventListener(...)` 注册的全部事件监听（`click` / `keydown` / `scroll` / `mouseup` / `selectionchange`），导致书内/外链点击、iframe 快捷键转发、滚动进度持久化与批注交互失效。独立 `WKWebView` 实测确认：在 `sandbox="allow-same-origin allow-scripts"` + 上述 `<meta CSP>`（`script-src 'none'`）组合下，书内内联 `<script>`、`on*` 事件属性与 `eval()` 均被 WebKit CSP 引擎层 100% 阻断（`pwn: false`, `evalBlocked: true`），同时宿主同源事件监听恢复正常（`clickFired: true`, `keyFired: true`）；叠加 DOMPurify 消毒与 `wbepub:` 只读 MIME 白名单（永不返回 JS/HTML）形成三重防线，主窗口 CSP 保持零放宽。
3. **只读自定义协议 `wbepub:`**：
   - 复刻 `wbfile:` / `wbimg:` 的安全模型：每次请求强制通过 `check_grant` 校验目标 `.epub` 文件已获用户授权；
   - 严格校验并规范化归档内资源路径，拒绝任何 `../`、绝对路径、空字节或符号链接逃逸；
   - 严格实施单资源解压字节上限（防 ZIP bomb）与只读 MIME 白名单（仅允许 `image/*`、`font/*`、`text/css`，**永不返回** `application/javascript`、`text/javascript`、`text/html` 或 `application/xhtml+xml`）；
   - 按需流式返回图片、字体与清洗后的样式表，避免将多图大书全部编码为 `blob:`/`data:` 常驻内存。
4. **主窗口 CSP 最小增量放行**：
   - 仅在 `app/src-tauri/tauri.conf.json` 主窗口 CSP 的 `img-src`、`style-src`、`font-src` 增量追加 `wbepub:` 白名单（注：现行 CSP 尚无显式 `font-src` 指令时新增 `font-src 'self' data: wbepub:`，保持与原先回退 `default-src 'self'` 等价并仅增加书内字体所需来源）；
   - `default-src 'self'`、`script-src 'self' 'wasm-unsafe-eval'`、`connect-src` 均**保持不变**。

### 2.3 批注锚点、阅读状态与复用 ADR 0005 / ADR 0011（决策 3A）

100% 复用 `metadata.sqlite` 既有的 `documents`、`reading_state`、`annotations` 表，**不修改用户 `.epub` 原文件**：

1. **文档身份与对账（`documents.kind = "epub"`）**：
   - `app/src-tauri/src/metadata/mod.rs` 已有 `needs_hash = kind != "markdown"`，EPUB 天然继承 ADR 0005 的「路径优先 + 后台 SHA-256 哈希对账」与文件改名/移动追踪能力。
2. **阅读位置持久化（`reading_state`）**：
   - 复用既有 `reading_state` 表保存 JSON 载荷：
     ```json
     { "v": 1, "spineIndex": 3, "cfi": "/6/8!/4/2/1:42", "scrollFraction": 0.35, "fontScale": 1.0 }
     ```
   - 供卡片休眠恢复与关闭重开回到上次阅读位置。
3. **EPUB 批注双锚点格式（`anchor_json` `v: 2`）与 `unlocated`**：
   - 复用 `annotations` 表：`page_index` 存 `0`-based `spineIndex`，`unlocated` 列直接沿用 ADR 0011 的失效重定位语义；
   - 扩展 Rust `metadata/mod.rs` 锚点校验器，在保持既有 PDF `v: 1` 校验规则完全兼容的基础上，新增 EPUB `v: 2` 锚点格式：
     ```json
     {
       "v": 2,
       "kind": "epub",
       "spineIndex": 3,
       "chapterTitle": "第 3 章 分布式共识",
       "cfi": "/6/8!/4/2/1:42,/4/2/1:96",
       "quote": {
         "exact": "选中的原文",
         "prefix": "前 32 个字符上下文",
         "suffix": "后 32 个字符上下文"
       }
     }
     ```
   - **定位与重定位策略**：正常打开按 `cfi`（EPUB Canonical Fragment Identifier）精准还原 Range；当同路径 `.epub` 文件哈希变化返回 `possiblyOutdated = true` 或 CFI 定位失败时，降级按 `quote`（`exact` + `prefix` + `suffix`）在原章节及前后相邻章节中重定位，成功则更新 `spineIndex`/`cfi` 并将 `unlocated` 复位为 `0`，失败则将 `unlocated` 持久化为 `1`（在侧边栏批注列表显示「未能定位」，不绘制错位高亮）。
4. **侧边栏与摘录回跳**：
   - 复用侧边栏「大纲」（`structure()` 展示书内章节树）与「批注」页签；
   - 摘录到 Markdown 经由外壳服务 `insertIntoLastMarkdownCard` 写入最近获得焦点的 Markdown 卡片：
     ```markdown
     > 选中的原文
     >
     > —— [书名.epub，第 3 章](相对路径/书名.epub#spine=3&cfi=...)
     ```
   - 扩展 Markdown 链接点击（`links.ts`）：`⌘+点击` 指向工作区内 `.epub#spine=N&cfi=...` 的链接时，打开对应 EPUB 卡片并精准跳转至目标章节与 CFI 位置（CFI 不可用时降级跳至 `spine` 章节顶部）。
5. **批注导入/导出边界**：
   - v0.6 首版保持既有 PDF 批注导出/导入格式契约不变（EPUB 批注在首版覆盖书内增删改、侧栏列表、全局搜索与 90 天清理），避免扩大迁移面；后续如需跨设备导出 EPUB 批注再增量扩展版本化导出格式。

### 2.4 FTS5 全文搜索与 `metadata.sqlite` Schema v4（决策 4B）

- **后台纯文本提取**：打开 EPUB 后由 Rust 后台线程复用 `zip` + `quick-xml` 异步遍历 spine 提取各章纯文本与章节标题（做与 PDF 一致的 Unicode 规范化），零阻塞首屏打开（满足 ADR 0001 §6 性能预算）。
- **Schema v4 迁移（`epub_text_v4`）**：经 ADR 0005 既有的在线备份（`metadata.sqlite.bak-v3`）与 `IMMEDIATE` 事务迁移机制升级至 schema v4，新增独立章节全文表及 FTS5 虚表（与 `pdf_text` / `pdf_text_fts` 保持对称与级联清理语义一致）：
  ```sql
  CREATE TABLE epub_text (
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      spine_index INTEGER NOT NULL,
      chapter_title TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      PRIMARY KEY (document_id, spine_index)
  );

  CREATE VIRTUAL TABLE epub_text_fts USING fts5(
      text,
      content='epub_text',
      content_rowid='rowid',
      tokenize='unicode61'
  );
  ```
  并配齐 `AFTER INSERT`、`AFTER DELETE`、`AFTER UPDATE` 同步触发器。
- **理由**：独立 `epub_text` 表直接保存 `chapter_title`，全局搜索结果（`⌘⇧F`）可直接展示可读章节名而非生硬页码，避免污染 `pdf_text` 语义，且删除文档时通过 `ON DELETE CASCADE` 自动清理。
- **分词已知边界**：沿用 ADR 0009 §2.6 的 FTS5 `unicode61` 分词特性（中文按子串匹配、英文按整词/词首匹配，批注正文与笔记按子串匹配）。

## 3. 放弃的方案

- **决策 1B：`foliate-js`（`1.0.1`）**：虽然协议为 MIT，但上游主推 git submodule 分发、npm `1.0.1` 仅为快照版且无 semver 与 TS 类型；更关键的是其渲染器基于 `blob:` iframe，官方安全说明明确提示 WebKit Bug 218086 与同源脚本风险，与 Pica「零放宽 `script-src`、彻底禁止书内脚本」的硬底线存在架构冲突。
- **决策 1C：`epubjs`（`0.3.93`）**：npm 主线长期停滞、历史 iframe XSS 隐患较多、依赖旧版 `jszip` 整本解入内存，在现代 WKWebView 连续滚动与选区场景问题较多。
- **决策 2B：全量 `blob:` / `data:` 内联进 `srcdoc`**：虽省去新增自定义协议，但多图/自定义字体电子书会导致整章图片常驻内存且需手动管理 `URL.revokeObjectURL` 生命周期，不利于满足 ADR 0001 §6 内存预算。
- **决策 4A：复用 `pdf_text` 表承载 EPUB 全文**：省去一次小迁移，但混淆 PDF 页码与 EPUB 章节语义，无法直接存储和展示可读 `chapter_title`。

## 4. 代价与风险

- **自研解析覆盖范围**：需自行维护 OPF 2/3、NCX/Nav 解析、CSS 外链清洗与 CFI 生成/定位逻辑；通过 Clean-room 测试样例（含中文排版、图文、嵌套目录与恶意 `<script>` / 外链样例）及 Rust/Vitest 单测覆盖边界条件。
- **Schema v3 → v4 迁移**：新增 1 张常规表与 1 张 FTS5 虚表，依赖 ADR 0005 已验证的自动在线备份、事务回滚与降级只读机制保证老用户升级安全。
- **新增 Rust 依赖**：引入 `zip`（MIT）与 `quick-xml`（MIT），按规约选用发布 ≥ 7 天版本并精确锁定在 `Cargo.lock` 中，仅小幅增加 Rust 编译体积，零前端包体积增长。

## 5. 非目标（v0.6 明确不做）

- Fixed-Layout（固定版式）EPUB（如漫画/重排版杂志）；
- DRM 加密电子书（ADEPT / FairPlay / LCP 等）；
- MOBI / AZW3 / FB2 等非 EPUB 电子书格式；
- 编辑或写回 `.epub` 原文件（严格只读原文件，批注与状态仅存 `metadata.sqlite` 侧车）；
- v0.6 首版不扩展既有 PDF 批注导入/导出文件格式；
- 语音朗读（TTS）与 EPUB Media Overlays（SMIL 音频同步）。

## 6. 实施拆解（挂父任务 `#44`）

1. **Task 1（M）**：Rust EPUB 解析引擎（`zip` + `quick-xml`）、`wbepub:` 只读协议、无脚本沙箱 `<iframe>` 基座与 `src/platform/` 抽象桥接（含 WKWebView 拦截脚本/外链真机验证）；
2. **Task 2（M，依赖 T1）**：EPUB 阅读器卡片、动态懒加载、目录大纲、四套主题融合、字号缩放、书内查找（`⌘F`）、休眠与 `reading_state` 持久化；
3. **Task 3（M，依赖 T1，可与 T2 并行）**：CFI + `quote` 双锚点定位/重定位、Rust `metadata/mod.rs` `v: 2` 锚点校验扩展、选区高亮批注与侧边栏「批注」页签集成；
4. **Task 4（S，依赖 T2 & T3）**：摘录到 Markdown 与 Markdown 内 `⌘+点击` `.epub#...` 精准回跳；
5. **Task 5（M，依赖 T1，可与 T2/T3 并行）**：`metadata.sqlite` schema v4（`epub_text` + `epub_text_fts`）、Rust 后台章节纯文本提取与全局搜索集成；
6. **Task 6（S，依赖 T2–T5）**：Clean-room EPUB 测试样例（含安全拦截样例）、`docs/manual-test-plan.md`、全链路真机验收登记 `#101` 与 Release 性能记录。
