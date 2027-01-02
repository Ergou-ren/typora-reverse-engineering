# Third-Party Software Notices

本文档基于 Pica **v1.0.0**（基线提交 `6f0730a5`）锁定的依赖清单一一核对整理而成：
- 前端依赖来源：`app/package.json` 与 `app/package-lock.json`（非开发依赖共 **340** 个包，零开发期外链）
- 后端依赖来源：`app/src-tauri/Cargo.toml` 与 `app/src-tauri/Cargo.lock`（macOS Apple Silicon `aarch64-apple-darwin` 目标解析共 **367** 个 crate，另含 Windows 条件依赖 `windows-sys`）
- 面向发行包随附的完整传递依赖全清单与全文许可副本，同步维护于 [`app/THIRD_PARTY_NOTICES.txt`](app/THIRD_PARTY_NOTICES.txt)（由 [`app/scripts/gen-third-party-notices.mjs`](app/scripts/gen-third-party-notices.mjs) 基于锁文件离线生成）。

> **关于 Pica 项目自身代码的许可证声明**  
> 本文件仅声明 Pica 所使用的第三方开源软件及其许可信息。Pica 项目自身源码的开源许可证尚未确定，留待项目负责人通过 **ADR 0007**（见 [`docs/roadmap.md`](docs/roadmap.md) 第 5 节）正式决策；在 ADR 0007 定稿前，本文档不代表对 Pica 自身代码授予任何开源许可。

---

## 一、已批准许可证例外与源码获取说明

Pica 依赖治理遵循宽松许可证策略（MIT、Apache-2.0、BSD、ISC、CC0-1.0、Zlib、Unlicense / 公有领域，见 [`docs/development-guide.md`](docs/development-guide.md) 第 7 节与 [`AGENTS.md`](AGENTS.md)）。以下两项非纯宽松许可证依赖已获项目负责人专项批准，并按其许可条款履行透明声明与源码获取说明：

### 1. `elkjs`（EPL-2.0，经 `mermaid` 传递并按需懒加载）

- **组件与锁定版本**：`elkjs` `0.12.2`（经 `mermaid@12.4.0` 传递依赖；仅在渲染 ELK 布局的 Mermaid 图表时按需动态加载，主入口零打包）
- **版权声明**：Copyright (c) 2017 Kiel University and others.
- **选用许可证**：**Eclipse Public License 2.0 (`EPL-2.0`)**（上游双许可 `EPL-2.0 OR GPL-3.0-or-later`，Pica 明确选用 `EPL-2.0`）
- **批准依据**：项目负责人于 2026-12-05 批准（记录于 [`docs/development-guide.md`](docs/development-guide.md) 第 7 节与 [`AGENTS.md`](AGENTS.md)）
- **修改情况**：Pica 未对 `elkjs` 做任何源码修改。
- **源码获取方式**：
  - 上游仓库与标签：https://github.com/kieler/elkjs （标签 `0.12.2`）
  - 对应版本源码压缩包：https://github.com/kieler/elkjs/archive/refs/tags/0.12.2.tar.gz
  - Eclipse Layout Kernel 上游源码：https://github.com/eclipse/elk
  - npm 锁定分发包：https://registry.npmjs.org/elkjs/-/elkjs-0.12.2.tgz
  - 完整 EPL-2.0 协议文本随发行版附于 [`app/THIRD_PARTY_NOTICES.txt`](app/THIRD_PARTY_NOTICES.txt)

### 2. `git2` / `libgit2-sys` 与内嵌 `libgit2`（`GPL-2.0-only WITH GCC-exception-2.0` 链接例外）

- **组件与锁定版本**：
  - Rust 绑定：`git2` `0.22.0`（`MIT OR Apache-2.0`）
  - 系统绑定与内嵌源码：`libgit2-sys` `0.19.0+2.0.0`（绑定层 `MIT OR Apache-2.0`，通过 `vendored-libgit2` 静态链接内嵌 C 库 `libgit2` `2.0.0` 系列源码）
- **内嵌库许可证**：**`GPL-2.0-only WITH GCC-exception-2.0`**（`libgit2` 官方链接例外允许将其与任意许可证的应用程序链接而无强传染要求）
- **批准依据**：项目负责人经 [**ADR 0023：Git 版本控制集成**](docs/adr/0023-git-integration.md) 批准（同步记录于 [`AGENTS.md`](AGENTS.md)）
- **修改情况**：Pica 未对 `libgit2` 或 `git2-rs` 做任何源码修改。
- **源码获取方式**：
  - `libgit2` 上游源码仓库：https://github.com/libgit2/libgit2
  - `git2-rs` / `libgit2-sys` 上游源码仓库：https://github.com/rust-lang/git2-rs
  - crates.io 对应锁定版本源码：https://crates.io/crates/libgit2-sys/0.19.0+2.0.0 （以及 https://crates.io/crates/git2/0.22.0 ）

### 3. 弱 Copyleft / 双许可传递说明（透明备查）

- **`dompurify` `3.5.1`**（前端直接依赖）：上游采用 `(MPL-2.0 OR Apache-2.0)` 双许可，Pica 选用 **`Apache-2.0`**。
- **Tauri / Servo 传递依赖**（`cssparser@0.37.0`、`cssparser-macros@0.7.1`、`dtoa-short@0.3.5`、`selectors@0.38.0`、`option-ext@0.2.0`）：为 `tauri` 生态未修改的 `MPL-2.0` 文件级弱 Copyleft 传递 crate，上游源码均公开托管于 GitHub（`servo/rust-cssparser`、`servo/stylo`、`upsuper/dtoa-short`、`soc/option-ext`）。

---

## 二、前端直接依赖清单（npm · `app/package.json` / `app/package-lock.json`）

| 包名 | 锁定版本 | SPDX 许可证 | 用途 | 上游来源 |
|---|---|---|---|---|
| `@codemirror/autocomplete` | `6.20.4` | `MIT` | 编辑器自动补全（双链、代码块等） | https://code.haverbeke.berlin/codemirror/autocomplete |
| `@codemirror/commands` | `6.11.2` | `MIT` | 编辑器基础编辑与撤销命令 | https://code.haverbeke.berlin/codemirror/commands |
| `@codemirror/lang-markdown` | `6.5.2` | `MIT` | Markdown 语言支持 | https://code.haverbeke.berlin/codemirror/lang-markdown |
| `@codemirror/language` | `6.13.1` | `MIT` | 语法树与折叠基础设施 | https://code.haverbeke.berlin/codemirror/language |
| `@codemirror/language-data` | `6.5.2` | `MIT` | 代码块按需语言高亮定义 | https://github.com/codemirror/language-data |
| `@codemirror/search` | `6.7.3` | `MIT` | 文档内查找与替换引擎 | https://code.haverbeke.berlin/codemirror/search |
| `@codemirror/state` | `6.7.6` | `MIT` | 不可变文档与事务状态模型 | https://code.haverbeke.berlin/codemirror/state |
| `@codemirror/view` | `6.44.2` | `MIT` | 视口虚拟渲染与混合模式装饰 | https://code.haverbeke.berlin/codemirror/view |
| `@excalidraw/excalidraw` | `0.18.1` | `MIT` | 离线自由画图卡片（零 CDN 打包） | https://github.com/excalidraw/excalidraw |
| `@lezer/highlight` | `1.2.5` | `MIT` | 语法高亮样式标签映射 | https://code.haverbeke.berlin/lezer/highlight |
| `@lezer/markdown` | `1.8.2` | `MIT` | 增量 CommonMark / GFM 解析器 | https://code.haverbeke.berlin/lezer/markdown |
| `@tauri-apps/api` | `2.12.5` | `Apache-2.0 OR MIT` | 前端 ↔ Rust IPC 桥接（仅 `src/platform/` 调用） | https://github.com/tauri-apps/tauri |
| `@tauri-apps/plugin-dialog` | `2.8.4` | `MIT OR Apache-2.0` | 原生文件/目录选择对话框 | https://github.com/tauri-apps/plugins-workspace |
| `@xterm/addon-fit` | `0.11.0` | `MIT` | 终端尺寸自适应插件 | https://github.com/xtermjs/xterm.js |
| `@xterm/addon-unicode11` | `0.9.0` | `MIT` | 终端 Unicode 11 / CJK 宽字符对齐 | https://github.com/xtermjs/xterm.js |
| `@xterm/addon-web-links` | `0.12.0` | `MIT` | 终端 URL 链接识别 | https://github.com/xtermjs/xterm.js |
| `@xterm/xterm` | `6.0.0` | `MIT` | 嵌入式终端卡片渲染器（DOM 模式） | https://github.com/xtermjs/xterm.js |
| `dompurify` | `3.5.1` | `(MPL-2.0 OR Apache-2.0)`（选用 `Apache-2.0`） | 内联 HTML 与导出 HTML XSS 净化 | https://github.com/cure53/DOMPurify |
| `entities` | `9.0.0` | `BSD-2-Clause` | HTML 实体编解码 | https://github.com/fb55/entities |
| `gemoji` | `8.1.0` | `MIT` | GitHub 风格 `:emoji:` 短代码映射 | https://github.com/wooorm/gemoji |
| `katex` | `0.19.1` | `MIT` | 行内与块级数学公式排版 | https://github.com/KaTeX/KaTeX |
| `lucide-react` | `1.89.0` | `ISC` | 工作台统一线框图标库 | https://github.com/lucide-icons/lucide |
| `mermaid` | `12.4.0` | `MIT` | 图表渲染与可视化工作室底座 | https://github.com/mermaid-js/mermaid |
| `pdfjs-dist` | `6.5.438` | `Apache-2.0` | PDF 阅读器与文本层提取 | https://github.com/mozilla/pdf.js |
| `react` | `19.3.1` | `MIT` | 工作台外壳 UI 框架 | https://github.com/facebook/react |
| `react-dom` | `19.3.1` | `MIT` | React DOM 渲染器 | https://github.com/facebook/react |
| `turndown` | `7.2.5` | `MIT` | 富文本粘贴转清洁 Markdown | https://github.com/mixmark-io/turndown |
| `w3c-keyname` | `2.2.8` | `MIT` | 跨平台标准键名规范化 | https://github.com/marijnh/w3c-keyname |

**前端非开发依赖统计（`app/package-lock.json` 共 340 个包）**：MIT 265、ISC 39、Apache-2.0 17、BSD-3-Clause 7、MIT/Apache-2.0 双许可 2、无 `license` 字段但随包附 MIT 许可文件 2（`fuzzy@0.1.3`、`khroma@2.1.0`）、BSD-2-Clause 1、`(BSD-2-Clause AND MIT)` 1、`(MIT AND Zlib)` 1、`(MPL-2.0 OR Apache-2.0)` 1（`dompurify`）、`CC0-1.0` 1、`Unlicense` 1、`0BSD` 1、`EPL-2.0 OR GPL-3.0-or-later` 1（已批准例外 `elkjs@0.12.2`）。

---

## 三、后端直接与关键传递依赖清单（Rust / Cargo · `app/src-tauri/Cargo.toml` / `Cargo.lock`）

### 3.1 直接依赖

| Crate | 锁定版本 | SPDX 许可证 | 用途 | 上游来源 |
|---|---|---|---|---|
| `tauri` | `2.12.7` | `Apache-2.0 OR MIT` | 桌面应用窗口、菜单与安全 IPC 框架 | https://github.com/tauri-apps/tauri |
| `tauri-build` | `2.7.6` | `Apache-2.0 OR MIT` | Tauri 构建期宏与资源生成（build-dep） | https://github.com/tauri-apps/tauri |
| `tauri-plugin-dialog` | `2.8.4` | `Apache-2.0 OR MIT` | 原生系统打开/保存对话框 | https://github.com/tauri-apps/plugins-workspace |
| `tauri-plugin-process` | `2.4.0` | `Apache-2.0 OR MIT` | 应用退出与更新后重启 | https://github.com/tauri-apps/plugins-workspace |
| `tauri-plugin-updater` | `2.14.1` | `Apache-2.0 OR MIT` | 签名 OTA 自动更新（ADR 0014） | https://github.com/tauri-apps/plugins-workspace |
| `serde` | `1.0.229` | `MIT OR Apache-2.0` | 序列化与反序列化框架 | https://github.com/serde-rs/serde |
| `serde_json` | `1.0.154` | `MIT OR Apache-2.0` | JSON / JSON-RPC 2.0 编解码 | https://github.com/serde-rs/json |
| `sha2` | `0.10.9` | `MIT OR Apache-2.0` | 恢复快照与行内容 SHA-256 哈希校验 | https://github.com/RustCrypto/hashes |
| `getrandom` | `0.3.4` | `MIT OR Apache-2.0` | 安全随机标识生成 | https://github.com/rust-random/getrandom |
| `notify` | `8.2.0` | `CC0-1.0` | 工作区文件系统变更监听 | https://github.com/notify-rs/notify |
| `ignore` | `0.4.35` | `Unlicense OR MIT` | 遵循 `.gitignore` 的并行目录遍历 | https://github.com/BurntSushi/ripgrep |
| `grep-searcher` | `0.1.18` | `Unlicense OR MIT` | 工作区全文高速并行搜索（ripgrep 内核） | https://github.com/BurntSushi/ripgrep |
| `grep-regex` | `0.1.14` | `Unlicense OR MIT` | 搜索正则匹配器 | https://github.com/BurntSushi/ripgrep |
| `grep-matcher` | `0.1.10` | `Unlicense OR MIT` | 搜索匹配抽象接口 | https://github.com/BurntSushi/ripgrep |
| `rusqlite` | `0.43.0` | `MIT` | 本地 SQLite 元数据与 FTS5 索引（内嵌公有领域 SQLite） | https://github.com/rusqlite/rusqlite |
| `zip` | `9.9.0` | `MIT` | EPUB 容器安全只读解包（ADR 0016） | https://github.com/zip-rs/zip2 |
| `quick-xml` | `0.42.0` | `MIT` | EPUB OPF/NCX/XHTML 流式 XML 解析 | https://github.com/tafia/quick-xml |
| `portable-pty` | `0.9.0` | `MIT` | 跨平台伪终端（PTY）与子进程管理 | https://github.com/wezterm/wezterm |
| `csv` | `1.4.0` | `Unlicense OR MIT` | 大体积 CSV/TSV 流式分页读取与写入 | https://github.com/BurntSushi/rust-csv |
| `calamine` | `0.40.0` | `MIT` | Excel（`.xlsx`/`.xls`/`.ods`）解析与公式检测 | https://github.com/tafia/calamine |
| `rust_xlsxwriter` | `0.106.0` | `MIT OR Apache-2.0` | 纯数值 `.xlsx` 工作簿安全写出 | https://github.com/jmcnamara/rust_xlsxwriter |
| `git2` | `0.22.0` | `MIT OR Apache-2.0`（内嵌 `libgit2` 见例外 2） | 嵌入式 Git 集成与 Diff（ADR 0023） | https://github.com/rust-lang/git2-rs |
| `libc` | `0.2.191` | `MIT OR Apache-2.0` | Unix 系统调用（进程组清理等） | https://github.com/rust-lang/libc |
| `objc2` | `0.6.5` | `MIT` | macOS Objective-C 安全绑定 | https://github.com/madsmtm/objc2 |
| `objc2-foundation` | `0.3.2` | `MIT` | macOS Foundation 类型绑定 | https://github.com/madsmtm/objc2 |
| `objc2-core-foundation` | `0.3.2` | `Zlib OR Apache-2.0 OR MIT` | macOS CoreFoundation 绑定 | https://github.com/madsmtm/objc2 |
| `objc2-web-kit` | `0.3.2` | `Zlib OR Apache-2.0 OR MIT` | `WKWebView` 调度区原生截图（`takeSnapshot`） | https://github.com/madsmtm/objc2 |
| `objc2-app-kit` | `0.3.2` | `Zlib OR Apache-2.0 OR MIT` | macOS AppKit 剪贴板与窗口能力 | https://github.com/madsmtm/objc2 |
| `block2` | `0.6.2` | `MIT` | macOS Objective-C Block 回调封装 | https://github.com/madsmtm/objc2 |
| `windows-sys` | `0.61.2` | `MIT OR Apache-2.0` | Windows 平台条件编译系统 API（JobObject 等） | https://github.com/microsoft/windows-rs |

### 3.2 关键底层传递组件

| Crate / 底层库 | 锁定版本 | SPDX 许可证 | 说明与来源 |
|---|---|---|---|
| `libgit2-sys`（含内嵌 `libgit2`） | `0.19.0+2.0.0` | `MIT OR Apache-2.0` + `GPL-2.0-only WITH GCC-exception-2.0` | 见第一节例外 2，https://github.com/libgit2/libgit2 |
| `libssh2-sys`（含内嵌 `libssh2`） | `0.3.4` | `MIT OR Apache-2.0`（`libssh2` 为 `BSD-3-Clause`） | `git2` SSH 传输支持，https://github.com/libssh2/libssh2 |
| `openssl-src` / `openssl-sys` | `400.1.1+4.1.1` / `0.9.119` | `MIT OR Apache-2.0`（OpenSSL 为 `Apache-2.0`） | Unix `git2` HTTPS 静态 TLS，https://github.com/openssl/openssl |
| `libsqlite3-sys`（含内嵌 SQLite） | `0.40.0` | `MIT`（SQLite 为 Public Domain） | `rusqlite` 内嵌 SQLite3，https://www.sqlite.org/ |
| `wry` / `tao` | `0.57.4` / `0.37.3` | `Apache-2.0 OR MIT` / `Apache-2.0` | Tauri 跨平台 WebView 与原生窗口后端，https://github.com/tauri-apps/wry |

---

## 四、校验与更新说明

当依赖锁文件（`app/package-lock.json` 或 `app/src-tauri/Cargo.lock`）发生变更时：
1. 在 `app/` 目录运行 `node scripts/gen-third-party-notices.mjs` 重新生成发行包随附的完整清单 `app/THIRD_PARTY_NOTICES.txt`；
2. 同步核对并更新本文件（`THIRD_PARTY_NOTICES.md`）中的锁定版本、许可证分类与例外说明；
3. 新增任何非宽松许可证依赖前，须先提交 ADR 或经项目负责人书面确认。
