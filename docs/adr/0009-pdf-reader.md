# ADR 0009：PDF 阅读器与批注

日期：2026-12-06  
状态：已接受  
相关：[ADR 0004](0004-modules-and-cards.md)（卡片接口、阅读器类别、休眠）；[ADR 0005](0005-metadata-storage.md)（批注和阅读位置的存储）；[UI 设计规格](../workbench-ui-design.md) 第 11.1、11.5 节；[路线图](../roadmap.md) v0.4

## 1. 背景

v0.4 的目标是：在工作台里阅读 PDF，做高亮和批注，并把摘录插入 Markdown 文档，带上能跳回原页面的链接。这是"技术写作工作台"和普通编辑器拉开差距的第一个模块。

## 2. 决定

### 2.1 渲染引擎：pdf.js

- 使用 `pdfjs-dist`（Apache-2.0，当前 6.x），在 Web Worker 里解析，主线程只负责绘制。
- **放弃的选择**：macOS 的 PDFKit 渲染快、内存省，但只有 macOS 有，Windows 和 Linux 要再写一套；用 Rust 调用 pdfium 需要随应用分发 pdfium 的二进制文件，还要自己做文字选择层。pdf.js 在三个平台上行为一致，并且自带文字层，选中文字、高亮、搜索都基于它。
- **限时验证结论（2026-12-06，Issue #1，macOS 26.4 / Apple M5 / Tauri 2.12.7 Debug 构建 / WKWebView / `pdfjs-dist@6.5.438`，测试文件见 `app/fixtures/pdf/`）**：
  1. **Worker 打包与 `script-src 'self'`**：用 Vite 静态资源导入 `pdfjs-dist/build/pdf.worker.min.mjs?url` 会生成同源独立文件（`tauri://localhost/assets/pdf.worker.min-*.mjs`），在现有 `script-src 'self'`（未设 `worker-src`，回退到 `default-src 'self'`）下能正常启动真实的 module Web Worker（非 fake worker），无需修改 `script-src`。
  2. **完全不需要 `'unsafe-eval'`**：`pdfjs-dist` 6.5.438 已移除 `isEvalSupported` 选项及全部 `eval` / `new Function` 调用；PDF Type 4 PostScript 函数改为先尝试编译为 WebAssembly，失败或 `useWasm: false` 时回退到纯 JS 解释器。普通 PDF（内嵌中英文字体、矢量图形、渐变）和 Type 4 PostScript 渐变均在不放开 `'unsafe-eval'` 的前提下正常渲染。
  3. **JPX / JBIG2 图像解码与 CSP**：
     - 必须将 `pdfjs-dist/wasm/` 随前端打包并提供同源绝对 `wasmUrl`（末尾带 `/`）；未提供 `wasmUrl` 时 JPX 与 JBIG2 图像区域完全空白。
     - `pdfjs-dist` 6.5.438 为 JPX（OpenJPEG）和 JBIG2 内置了纯 JS 降级文件（`openjpeg_nowasm_fallback.js`、`jbig2_nowasm_fallback.js`，所有内置解码器许可证均为 Apache-2.0 / BSD / MIT）。在现有 CSP 下，主线程 `fetch()` 会被 `connect-src ipc: http://ipc.localhost`（缺少 `'self'`）拦截导致 `.wasm` 读取失败，随后 Worker 通过同源动态 `import()` 自动降级到纯 JS 解码并正常显示图像；显式传入 `useWasm: false` 时零警告、零 CSP 报错。
     - 在主线程中，不加 `'wasm-unsafe-eval'` 时 WKWebView 严格拦截 `WebAssembly.Module` / `WebAssembly.instantiate`（`CompileError`）；当前 Tauri 2.12.7 未给 `tauri://` 的 `.js`/`.mjs` Worker 响应附带 CSP 头，因此在仅补齐 `connect-src 'self'` 时 Worker 内 WASM 已能运行，但不能把这一未保证的 Tauri/WebView 细节作为长期假设（未来版本、Windows WebView2 / Linux WebKitGTK 或 fake worker 场景下仍可能对 Worker 生效）。
     - 实测性能差异：256×256 JPX 渲染 WASM 54–65 ms vs JS 降级 190–197 ms（约 3 倍）；1024×1024 JPX 渲染 WASM 181–185 ms vs JS 降级 806–941 ms（约 4.5–5 倍）；JBIG2 两者均约 44–45 ms。
  4. **中文文字层**：WKWebView 下 `TextLayer` + `pdf_viewer.css` 选区高亮与画布字形对齐准确，坐标命中（`caretRangeFromPoint`）与原生 `copy:`（⌘C / 菜单复制）可将中英混排和全角标点逐字复制到剪贴板（替换为 SIL OFL 1.1 字体 `LXGW WenKai` 与 `JetBrains Mono` 重新生成后复测结果一致）。注意 macOS CoreGraphics 生成的 PDF 可能含康熙部首码位（如 `⽤` `U+2F64`、`⽇` `U+2F47`），后续查找、摘录和 FTS5 索引应做 Unicode 规范化。
  5. **300+ 页大文档首页耗时**：打开 320 页测试文档（`large-320p.pdf`，416 KB，全量读入内存、含新建 Worker 与首页 TextLayer）到首屏绘制完成约 **83–87 ms**（更换字体前 942 KB 版本在三组 CSP 下为 95–169 ms；其中新建 Worker 约 21–72 ms、解析约 3–14 ms、首页渲染约 17–53 ms）。更大体积（数十到数百 MB）的 PDF 仍按 2.2 节通过 `wbfile:` Range 分段加载。
- **CSP 调整（负责人已确认，2026-12-06；本验证 PR 未修改 `tauri.conf.json`，由对应实现任务落地）**：
  - `connect-src 'self' ipc: http://ipc.localhost wbfile:`（由 #4 实施）：用于加载同源 `cmaps/`、`standard_fonts/`、`wasm/` 静态资源以及 `wbfile:` Range 分段读取。
  - `script-src 'self' 'wasm-unsafe-eval'`（由 #5 实施；pdf.js 使用 WebAssembly 路径，同源提供 `wasmUrl`，不分发 `*_nowasm_fallback.js`）：
    - **理由**：启用 OpenJPEG / JBIG2 / QCMS 的 WebAssembly 路径，避免大分辨率 JPX 图像 4–5 倍性能退化，同时保证跨平台（macOS / Windows WebView2 / Linux）及未来 Tauri 版本下行为一致。
    - **影响范围**：仅允许页面和 Worker 编译与实例化 WebAssembly 模块；实测**不会**放开 JS `eval` / `new Function`（仍被 `EvalError` 拦截），也不会放开外域脚本（仍严格受限于 `'self'`）。
    - **放弃的备选**：不放宽 `script-src` 而固定传入 `useWasm: false` 并分发 `*_nowasm_fallback.js`（约 470 KB），会带来高分辨率 JPX 解码变慢约 4–5 倍、且放弃 `qcms_bg.wasm` ICC 色彩转换的代价。

### 2.2 文件读取：只读的自定义协议，支持分段加载

- 新增 `wbfile:` 协议，**只允许读取已授权路径下的 `.pdf` 文件**（复用 `check_grant`），支持 HTTP Range 请求。
- pdf.js 用分段加载打开大 PDF：先读需要的部分，翻到哪一页再读哪一页，几百 MB 的 PDF 也能很快打开。
- 不通过 IPC 一次性传整个文件。

### 2.3 PDF 卡片

- 新模块 `pdf`，卡片类别是"阅读器"（ADR 0004），扩展名 `.pdf`。打开 PDF 时按扩展名创建这种卡片；文件树会显示 `.pdf` 文件。
- **只渲染看得见的页面**：连续滚动，只渲染可见页面和前后各一页，其他页面只保留占位尺寸；离开视口的页面释放画布。
- 缩放（适合宽度、适合页面、百分比）、目录（PDF 自带的书签树，显示在侧边栏"当前卡片的结构"里，即 `structure()`）、页码跳转、文档内查找（⌘F 在 PDF 卡片里查找 PDF 文字）。
- **休眠**：在调度区放久了会休眠（ADR 0004 第 2.4 节），保存页码、缩放和滚动位置，然后释放 pdf.js 文档对象；换回舞台时恢复。阅读位置同时写进 `reading_state`，关闭后再打开也能回到上次的位置。
- 快照：直接用当前可见页面的画布生成（`snapshot()`），不需要 Rust 截图。

### 2.4 高亮和批注

- 选中文字后弹出小工具条：几种高亮颜色、"添加批注"、"摘录到 Markdown"。
- **锚点格式**（存进 `anchor_json`，格式带版本号）：
  ```json
  { "v": 1, "page": 11, "rects": [[x1, y1, x2, y2], ...],
    "quote": { "exact": "选中的原文", "prefix": "前 32 个字", "suffix": "后 32 个字" } }
  ```
  - `rects` 用 PDF 页面坐标，与缩放无关；
  - `quote` 用来在文件内容变化后重新定位（ADR 0005 第 2.3 节"可能对不上"的情况），按原文和前后文在同一页及相邻页里查找。
- 高亮画在页面上方单独的一层，不修改 PDF。
- 批注列表：侧边栏增加"批注"页签，按页码列出当前 PDF 的所有高亮和批注；点击跳到对应位置。

### 2.5 摘录到 Markdown

- "摘录到 Markdown"把选中的文字插入**最近获得过焦点的那张 Markdown 卡片**的光标处（通过外壳提供的服务完成，卡片之间不直接互相访问，见 ADR 0004 第 2.3 节）。没有打开的 Markdown 卡片时，提示先打开一个。
- 插入的格式：
  ```markdown
  > 选中的原文
  >
  > —— [论文名.pdf，第 12 页](相对路径/论文名.pdf#page=12)
  ```
  链接用相对于 Markdown 文件的路径，和图片的规则一致（R10），保证文档和 PDF 一起搬走后链接仍然有效。
- **在编辑器里点击链接**：v0.2 时推迟了"⌘ 加点击打开链接"，这里补上。⌘ 加点击一个链接时：
  - 指向工作区内的 `.pdf#page=N`：打开 PDF 卡片并跳到第 N 页；
  - 指向 `.md` 文件：打开 Markdown 卡片；
  - `https:` 链接：用系统浏览器打开。

  普通点击仍然只是放置光标。

### 2.6 全局搜索

全局搜索同时搜索打开过的 PDF 的文字（ADR 0005 第 2.5 节的全文索引）和批注内容。搜索结果按文件分组，PDF 的结果显示页码，点击后打开 PDF 卡片并跳到对应页，高亮匹配的文字。

**匹配范围的已知差异（负责人已确认）**：PDF 正文用 FTS5 `unicode61` 分词器建索引，英文等有空格分词的文字只能按整词或词首匹配。例如搜 `former`，能找到 Markdown 里的 `Transformer`，找不到 PDF 里的。中文等不分词的文字按子串匹配，与 Markdown 一致。批注的原文和笔记按子串匹配。要支持英文词中间的子串匹配，需要改用 trigram 分词器，这会改变表结构，届时另写 ADR。

## 3. 放弃的方案

- PDFKit、pdfium：见 2.1。
- **把整个 PDF 一次性读进内存再交给 pdf.js**：大文件打开慢，内存占用高。
- **用 PDF 自身的批注格式（写进 PDF 文件）**：违反"不修改用户文件"的原则（ADR 0005 第 3 节）。

## 4. 代价

- pdf.js 的 Worker 和解码器会让安装包增加几 MB，但只在第一次打开 PDF 时才加载，不影响启动。
- 放宽 CSP（`script-src` 加入 `'wasm-unsafe-eval'`，`connect-src` 加入 `'self'` 与 `wbfile:`），负责人已于 2026-12-06 确认（见 2.1 节）。
- 扫描版 PDF（只有图片、没有文字层）无法选中文字、高亮和搜索。OCR 不在 v0.4 范围内。
