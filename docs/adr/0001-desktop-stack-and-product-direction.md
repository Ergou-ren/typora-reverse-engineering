# ADR 0001：产品定位与桌面技术栈

日期：2026-12-05  
状态：已接受  
取代：`docs/typora-native-route-decisions-cn.md` 中的技术路线部分，以及"不使用 Web 技术、不使用 Qt、macOS 原生加 Rust 共享核心"这一方向下的全部设计文档（清单见第 7 节）。

## 1. 背景

之前的技术路线定为"Rust 共享核心 + 各平台原生界面"，并排除了 Web 技术和 Qt。这个方向是在没有充分评估产品范围的情况下定下的。按照这个方向投入了 200 多个阶段的验证，主线编辑器的迁移进度仍然是 0%。

重新评估时，产品范围是决定性因素：Markdown 混合编辑只是第一个模块，之后还有终端和 SSH、PDF 和 EPUB 阅读批注、画图、思维导图、CSV/Excel、日历、待办，而且要逐步支持 Windows 和 Linux。对一个长期维护的小团队来说，每个平台各写一套原生界面，再为每个模块自己实现文本引擎、PDF 渲染、终端和表格，成本无法承受。

## 2. 产品定位

- **定位**：写作优先的技术工作台。
- **目标用户**：技术写作者，包括开发者、研究者和写技术文档的人。他们的日常是写文档、开终端跑命令、SSH 到服务器、读论文并做批注，再把摘录整理成笔记。
- **核心理念：文件 + 卡片 + 链接。**
  - 内容都是磁盘上的普通文件，工作区就是一个文件夹。Markdown 用 `.md`，表格就是 `.csv` 或 `.xlsx`，思维导图用独立的开放格式文件。
  - 打开任何文件都会得到一张卡片，按扩展名决定用哪个模块打开，交互见 `docs/workbench-ui-design.md`。
  - 模块之间通过链接和派生数据联系，不各自建立私有的内容数据库。比如待办从 Markdown 里的任务项汇总而来，PDF 的高亮可以摘录成 Markdown 引用块。
- **"一体化"的价值来自模块之间的联动，而不是模块的数量。** 不能联动的模块排在后面做。
- **商业模式**：开源，或者低价一次性买断。以后可能提供类似 Notion 的发布功能，但目前不计划。

## 3. 技术栈

| 层 | 选择 |
|---|---|
| 桌面壳 | Tauri 2 |
| 后端 | Rust：文件读写和监听、全文索引、终端（pty）、SSH、表格解析、SQLite |
| 前端 | TypeScript + React + Vite |
| 编辑器内核 | CodeMirror 6 |
| 测试和检查 | Vitest、oxlint、`cargo clippy` |

### 3.1 为什么是 Tauri，而不是 Electron 或原生

- **原生（Swift、WinUI、GTK 各一套）**：每个平台写一套界面；PDF、EPUB、终端、画布、表格在各个原生平台上缺少成熟组件；富文本编辑和输入法要自己重新实现。不适合这个产品范围。
- **Electron**：各平台都用同一个 Chromium，行为最一致，生态最成熟。代价是内存和安装包体积。在性能优先的前提下，这个代价不划算。
- **Tauri 2**：使用系统自带的网页引擎，内存和安装包明显更小，冷启动更快。macOS 上的引擎是 WebKit，和 Typora 在 macOS 上用的引擎相同；Windows 上的 WebView2 基于 Chromium。Rust 后端适合承担索引、终端、SSH 这类长期的重活。
- **Flutter、Qt、Rust 原生 GUI 框架**：桌面端的富文本和输入法较弱，或者模块生态不足。

### 3.2 已知代价

- macOS、Windows、Linux 的网页引擎不同，可编辑区域、光标、输入法的细节差异要专门测试。Linux 上的 WebKitGTK 最弱，所以 Linux 的优先级最低。
- 内存达不到原生应用的水平，"原生感"（滚动、右键菜单、拖放、快捷键）要专门打磨。
- 桌面集成的生态比 Electron 小，部分能力需要自己用 Rust 实现。

## 4. 编辑器模型

- **文档里只有一份 Markdown 原文。** CodeMirror 的文档内容就是原文本身，不另外维护一份渲染后的文本或结构树。保存时，用户没有改动的地方逐字节不变。
- **混合模式**：通过 CodeMirror 的装饰实现。光标不在某个格式里时，隐藏它的语法符号并按格式渲染；光标进入时，只展开这一处。
- **源码模式**：同一份文档去掉混合模式的装饰。两种模式共用同一份撤销历史和选区。
- **展开规则（v0.1 的初始规则，以后按 R05 规格调整）**：
  - 选区和某个格式有交集，就展开它，格式的两端也算在内；
  - 嵌套时，光标所在位置外面的每一层格式都展开，同一行的其他格式保持隐藏；
  - 标题的 `#` 在光标位于该行时显示。
- **输入法保护**：输入法正在组字时，不重新计算装饰，等组字结束后再更新。
- **块级元素**：表格、图片、公式、代码块以后用 CodeMirror 的块级小部件实现。
- **渲染一致性**：编辑器用的 Markdown 解析器和导出用的解析器可能不同。两者用同一份规格样例（`spec/`、`fixtures/`）做测试，保证理解一致。

## 5. 架构原则

1. **平台抽象**：业务代码不直接调用 Tauri 的接口，统一通过 `src/platform/` 访问文件、对话框等系统能力。
2. **重活不放在界面线程**：解析、索引、搜索放到 Rust 或 Web Worker 里做。打字时不触发 React 重新渲染整个界面。
3. **模块按需加载**：启动时只加载编辑器。内置模块和以后的第三方插件使用同一套模块接口。
4. **卡片休眠**：画布、表格、阅读器这类重卡片收进调度区后，保存状态并卸载；会话类卡片（终端、SSH）不休眠。
5. **数据**：内容是普通文件。元数据（批注、书签、阅读位置、索引）放在 SQLite 里，不写进用户的文件。
6. **发布功能预留**：Markdown 转 HTML 的渲染流程独立出来，和导出共用。以后的发布功能就是上传导出的静态页面。
7. **命令与快捷键**：所有用户操作都注册成命令，菜单、快捷键、命令面板只触发命令。快捷键从一张可以由用户自定义的映射表读取，不在代码里写死。全局快捷键必须带修饰键，单字母快捷键只在卡片内部生效。具体设计见 ADR 0002。

## 6. 性能预算

以 Apple Silicon（M1 及以上）为基准。下面是目标值，从 v0.1 开始测量，测量自动化以后，性能变差就不允许合并。

| 指标 | 预算 |
|---|---|
| 冷启动到可以编辑 | ≤ 1 秒，目标 0.5 秒 |
| 打开 1MB 的 Markdown | ≤ 100 毫秒 |
| 打开 10MB 的 Markdown | ≤ 1 秒，打开后可以流畅编辑 |
| 按键到显示的延迟 | p95 ≤ 16 毫秒 |
| 空闲时 CPU | 接近 0（< 1%） |
| 空载内存（一个文档，包含 WebKit 进程） | ≤ 150MB，测量方法待定 |

## 7. 仓库现有资产的状态

| 资产 | 状态 |
|---|---|
| R03 到 R10 的行为规格、`spec/`、`fixtures/`、`evidence/` 中的 Typora 实测数据 | **保留**，作为新编辑器的验收标准 |
| `docs/workbench-ui-design.md`、`design/workbench-shell.html` | **保留**，作为交互设计；实现说明按本决定更新 |
| `prototype/`（Electron + React + Milkdown） | **冻结**，作为行为参考，可以从中挑选代码复用 |
| `app/` | **新应用**，按本决定实现 |
| `core/`（Rust Markdown 核心）、`platform/macos-spike/`（Swift 实验） | **归档**，停止投入。Rust 以后用在 Tauri 后端，但不再负责 Markdown 原文 |
| 原生路线的设计文档：`typora-native-route-decisions-cn.md`、`native-core-architecture.md`、`native-projection-architecture.md`、`macos-native-spike.md`、`macos-document-architecture.md`、`custom-text-surface-spike.md`、`rust-inline-tokenizer-decision.md`、`shared-core-macos-adapter-synthesis.md`、`production-migration-blueprint-v1.md`、`facade-first-native-adapter-architecture.md`、`facade-first-implementation-dependency-map.md`、`adapter-boundary-protocol-v1.md`、`adapter-undo-teardown-design.md`、`adapter-library-real-window-design.md`、`first-production-adjacent-vertical-slice.md`、`controlled-surface-integration-plan.md`、`explicit-shadow-activation-readiness.md`、`textkit-facade-interface-mapping.md`、`undo-manager-metadata-source-of-truth-audit.md`、`undo-transaction-schema-v2.md`，以及 `docs/reviews/` 中的对应审查 | **已被取代**，保留作为历史记录 |
| 基于 ProseMirror/Milkdown 的编辑器设计文档（源码保真、块身份、token 模型等） | **实现方案已被取代**；其中记录的 Typora 行为结论仍然有效 |

## 8. 迭代顺序

1. **v0.1**：单文档编辑器（混合模式、源码模式、切换），打开和保存文件，命令与快捷键系统，性能测量。
2. **v0.2**：技术写作的编辑完整度：表格、代码高亮、公式、Mermaid、图片资源、导出。
3. **v0.3**：工作台外壳（卡片、调度区、侧边栏、命令面板）、工作区、文件树、搜索。
4. **v0.4**：PDF 阅读和批注，可以摘录到 Markdown。
5. **v0.5**：写作体验与界面打磨（Markdown 语法和编辑体验补齐、界面统一、Release 性能）。
6. **v0.6**：EPUB 阅读。
7. **v0.7**：本地终端（内置 SSH 放到 1.0 之后）。
8. **v0.8**：链接与组织（文档链接、反向链接、待办和日历）。
9. **v0.9**：数据与画图（CSV/Excel、画图、思维导图）。
10. **v1.0**：发布准备。

v0.5 及以后的顺序由负责人 2026-12-09 确认。

每个里程碑的范围、退出标准和需要的 ADR 见 [路线图](../roadmap.md)。

## 9. 依赖与许可证

- 只使用宽松许可证（MIT、Apache 2.0、BSD、ISC）的依赖。不使用"源码公开但生产环境需要付费"的库，例如 tldraw、FullCalendar 的付费插件。
- 项目自身的许可证（MIT 还是 GPL）在接受外部贡献之前确定。
- 新依赖优先选发布超过 7 天的版本，锁定版本并提交锁文件。

## 10. 决策流程

影响架构、技术栈、数据格式或许可证的决定，都写成 `docs/adr/` 下的一页决策记录，由项目负责人确认后再执行。
