# Typora 1.14.16（macOS）功能与 UI 逆向规格（clean-room 初版）

日期：2026-12-01  
目标副本：`/Users/devin/Applications/Typora.app`  
目的：复刻 Typora 的功能、交互和文件格式兼容性，为后续增加自定义功能做准备。  
边界：本文只记录行为、界面结构、互操作性和架构事实；不复制 Typora 的专有实现、主题、图标、文案或资源；不分析、绕过或削弱授权/激活机制。

## 1. 执行结论

1. Typora macOS 版是**原生 Cocoa/AppKit + WebKit 混合应用**，不是 Electron。可执行文件是 x86_64/arm64 通用 Mach-O，链接 WebKit、Cocoa、PDFKit、QuickLookUI 和 Sparkle。
2. 编辑器主体运行在 Web 内容层：资源目录中有大型 JavaScript bundle、CodeMirror、MathJax、Mermaid、主题 CSS 和本地化资源；原生层通过 WebView/JavaScript bridge 与编辑器通信。
3. 核心 UX 是“**同一文档位置内的即时渲染编辑**”：普通模式下 Markdown 源码被渲染为富文本块，源码标记在光标/编辑上下文中局部显现；“源码模式”则切为带行号的等宽纯文本 Markdown 编辑。
4. 主要 UI 非常克制：左侧文件/大纲面板 + 居中收窄编辑区 + 原生菜单；默认没有传统格式化工具栏。格式能力主要依赖 Markdown 输入、菜单、快捷键、上下文命令和即时渲染。
5. 功能面很广：文件库/文件树/大纲、全文搜索、表格编辑、图片管理、数学公式、图表、代码高亮、主题、导出/导入、Pandoc 集成、复制为多种格式、拼写检查、专注/打字机模式、自动更新。复刻不应一次性全做，应先完成最小编辑闭环。

## 2. 证据台账

| ID | 证据 | 覆盖 | 限制 |
|---|---|---|---|
| E01 | 官方 DMG `Typora-1.14.16.dmg`，SHA-256 `05b7dfb071323351c968c205edb26f100fc22a69a109a2aaf027ea686e8334db`；安装后 bundle `abnerworks.Typora` 1.14.16 build 7791；Developer ID 签名且已 notarized | 目标版本和来源 | 只验证 macOS 1.14.16 |
| E02 | `/Users/devin/.local/typora-analysis/typora-static-inventory.json` | Info.plist、文档类型、TypeMark 资源规模、SHA-256、ObjC 类摘要 | 静态事实；不代表运行时执行 |
| E03 | `/Users/devin/.local/typora-analysis/typora-objc.txt` | Objective-C 类/方法元数据，约 235 个类引用、85 个方法分组 | ObjC 选择器存在不代表每条路径都会执行 |
| E04 | REA bounded evidence：`/Users/devin/.local/typora-analysis/typemark-preferences-evidence.json`；parent evidence `ev_ea802ea89ce835b85af71ea60cab47c7616c1b83743c1a23886bc2aced8f187c` | `index.html`、React 入口和 Preferences bundle 的结构级静态分析 | 仅选择 3 个源；185 个清单文件未分析；structure-only，无语义 IR |
| E05 | `/Users/devin/.local/typora-analysis/Menu.strings.json`、`Panel.strings.json`、`Front.strings.json`、`Welcome.strings.json` | 菜单、偏好设置、面板和欢迎/试用界面的功能命名 | 字符串是能力清单，不证明交互细节 |
| E06 | 运行时截图 `/Users/devin/screenshots/ss_f103a7ef.png` | 文件夹打开后的 Articles 侧栏、渲染态编辑器、未注册徽标 | 单一窗口尺寸/主题/状态 |
| E07 | 运行时截图 `/Users/devin/screenshots/ss_cc8012bd.png` | Preferences 窗口的 Files 页 | 只截到首屏，未遍历全部设置 |
| E08 | 运行时截图 `/Users/devin/screenshots/ss_852fdbc2.png` | Focus Mode 首次开启提示和视觉降亮状态 | Focus Mode 的精确“活动块”规则未完全测量 |
| E09 | TypeMark 自带 Docs 标题清单 | Markdown 语法、表格、图片、图表、Pandoc 的功能范围 | 文档是厂商随包材料；本文只抽象事实，不复制正文 |
| E10 | 失败的完整 TypeMark REA 扫描日志/输出路径 `/Users/devin/.local/typora-analysis/` | 性能边界：完整目录和两个约 1.7 MB bundle 会导致 REA worker 高 CPU/高内存 | 完整静态语义分析未完成；本文不作未经验证的内部算法断言 |

## 3. 架构规格

### 3.1 二进制和进程架构（观察）

- Mach-O universal：`x86_64` + `arm64`。
- 主 executable SHA-256：`472cd7a74ce07d91ac8899027f459eefd82ee964f2bc904da7f1c8667efd8305`。
- 动态依赖包括：`WebKit.framework`、`Cocoa.framework`、`AppKit.framework`、`PDFKit.framework`、`QuickLookUI.framework`、`Sparkle.framework`。
- `NSPrincipalClass` 是 `TyApplication`；AppleScript enabled。
- Sparkle feed：`https://typora.io/releases/macos.xml`。

### 3.2 Web 内容层（观察）

`Contents/Resources/TypeMark` 主要内容：

| 目录/文件 | 规模/内容 | 说明 |
|---|---:|---|
| `appsrc` | 约 3.48 MB | 主编辑/窗口 bundle、finder worker、emoji 搜索数据 |
| `lib` | 约 20.97 MB | MathJax4、Mermaid、CodeMirror modes、aws-sdk 等第三方库 |
| `locales` | 约 2.70 MB | 多语言资源 |
| `style` | 约 2.00 MB | 内置主题：github、gothic、newsprint、night、pixyll、whitey 等 |
| `Docs` | 约 1.71 MB | 内置帮助文档和图片 |
| `page-dist` | 约 1.28 MB | Preferences/Welcome/License 等现代打包 UI |
| `assets` | 约 1.48 MB | UI/编辑资源 |

`appsrc/main.js` SHA-256：`d05c49ac412feb47327155a5d0df6c7cc40c11dad83739badc962ac0bb726d17`。  
`appsrc/window/frame.js` SHA-256：`1c5baf9b95fa8533d27e12e5b2ecd96aede56280ef58ed0feee1244d0c23c6f2`。

### 3.3 原生/JS 边界（观察 + 推断）

观察：`index.html` 中暴露 `window.bridge` / `window.WebViewJavascriptBridge`，并通过 `webkit.messageHandlers["_bridge"].postMessage(...)` 或 `_bridge.postMessage(...)` 通信。ObjC 元数据中存在 `WebViewJavascriptBridge`、`WKWebViewJavascriptBridge`、`DocWebView`、`DocWebViewURLHandler`、`CommandBridge` 等类型。

推断的边界：

```text
macOS 原生层（AppKit/Objective-C）
  - 窗口、菜单、文档生命周期、文件监听/移动/复制
  - 导出、打印/PDF、Finder/QuickLook/Touch Bar/AppleScript 集成
  - Sparkle 更新、许可窗口
        ↑ WebViewJavascriptBridge / WK message handler
Web 内容层（TypeMark JavaScript/CSS）
  - Markdown 解析与即时渲染
  - contenteditable 编辑、CodeMirror 源码模式
  - 表格/数学/图表/图片/搜索/侧栏交互
  - Preferences/Welcome/License 的打包 Web UI
```

这是架构推断，不是对私有实现的复制；下一步实现时应重新设计自己的边界。

### 3.4 原生类/子系统线索（观察）

ObjC 元数据中出现的高信号类型：

- 应用/文档：`TyApplication`、`TyApplicationDelegate`、`Document`、`DocumentController`、`DocumentFileWatcher`、`DocumentSnap`、`TextBundleDocument`
- 窗口/命令：`TyWindowController`、`MenuCommands`、`WindowCommands`、`PathCommands`、`ControllerCommands`、`ContextMenuCommands`
- Web 桥接：`DocWebView`、`WebViewDelegate`、`WebViewProxy`、`WebViewProxyURLProtocol`、`WebViewJavascriptBridge`
- 文件库/快速打开：`QuickOpenCommands`、`TyFilesOp`、`DocumentPath`
- 导出/打印：`TyExport`、`TyPDFEngine`、`PandocBridge`
- 图片：`ImageCommands`、`iPicUploader`、`iPicPasteboardHelper`
- 其他：`TyTouchBar`、`WordCountPopover`、`LicenseWindowController`、`WelcomeWindowController`

## 4. 文件与格式兼容性

### 4.1 打开/编辑文件类型（观察）

Info.plist 声明：

- Markdown：`md markdown mmd mdown mkd mdwn mdtxt mdtext rmarkdown rmd apib qmd mdx`，角色 Editor；UTI 包括 `io.typora.markdown`、`net.daringfireball.markdown`
- Plain Text：`txt text`，角色 Editor；UTI 包括 `public.plain-text`
- Folder：角色 Viewer；UTI `public.folder`

### 4.2 Markdown 语法范围（观察：随包文档标题）

块级：

- 段落和换行
- 标题
- 引用
- 有序/无序/任务列表
- fenced code blocks
- math blocks
- 表格
- 脚注
- 水平线
- YAML Front Matter
- TOC
- diagrams
- GitHub style alerts/callouts

行内：

- 链接和自动 URL
- 图片
- emphasis/strong/code/strikethrough/underline
- emoji
- inline math
- subscript/superscript/highlight
- HTML embed/video/部分 HTML

### 4.3 代码、数学和图表（观察）

- CodeMirror 资源存在，支持多语言代码块；有默认代码语言、代码块缩进等设置。
- MathJax4 资源存在；行内公式默认未启用，块公式/代码块数学可在 Markdown 设置中开启。
- Mermaid、sequence、flowchart 资源存在；设置中 “Diagrams (Sequence, Flowchart and Mermaid)” 默认勾选；随包文档列出 sequence、flowchart、gantt 和更多 Mermaid 图。

### 4.4 图片行为（观察：文档/菜单/偏好设置）

- 插入方式：Markdown 语法、拖拽、选择本地文件、剪贴板粘贴。
- 路径策略：相对当前文件/文件夹、指定 root path、插入时复制图片到目标文件夹。
- 上传：菜单和设置中存在 iPic/PicList/custom command 等图片上传路径。
- 操作：复制图片内容/文件、移动/复制全部图片、重命名或移动、删除文件、在浏览器打开、缩放图片、重新加载全部图片。

### 4.5 导出/导入（观察）

- 菜单存在 Export、Export with Previous、Export and Overwrite with Previous、Export Setting、Import。
- 明确观察到 HTML、HTML without Styles、PDF、Image、Word/docx 相关能力。
- JS/字符串中还出现 Pandoc target：`latex/ltx/tex/wiki/dokuwiki/docx/rst/rest/org/textile/opml/epub/odt` 等。
- Pandoc 缺失时会提示安装/更新 Pandoc；部分导入/导出依赖 Pandoc。
- PDF 导出有原生 `TyPDFEngine` 与打印路径；深色主题打印/PDF存在背景色限制提示。

## 5. 核心编辑行为规格

### 5.1 Hybrid/WYSIWYG 模式（观察）

- Markdown 文档直接以渲染结果呈现：标题、段落、粗体/斜体、列表、链接、引用、代码、表格、图片在同一编辑区域内显示。
- 不是双栏预览；没有独立的 preview pane。
- 链接在渲染态显示为蓝色可点击文本；列表 marker 保留；图片就地渲染。
- 编辑区域是 Web accessibility tree 中的 `textarea`/文本块集合；块可以作为内容单元承载文本、链接和图片。
- 默认设置 “Display source for simple blocks on focus” 为关闭，说明普通模式下简单块焦点处不必显示全部源码标记；开启后标题等简单块聚焦时可显示源码。

推断：Typora 的关键体验是“语法输入 → 立即结构化和渲染 → 光标进入时局部回到可编辑源码/语义状态”。复刻时这是最难、也最核心的部分。

### 5.2 Source Code Mode（观察）

- 可从 View 菜单切换，也可点击窗口右上角浮动的 “Source Mode ×” 控件退出。
- 源码模式显示完整 Markdown 源文本，包含 `#`、`**`、列表标记、表格管道、代码 fence、数学定界符。
- 使用等宽代码编辑体验，并有行号 gutter。
- 未注册徽标仍显示在窗口右下角。

### 5.3 Focus Mode（观察）

- 菜单项：`View → Focus Mode`。
- 首次开启时，在窗口顶部出现应用内提示条：说明 Focus Mode 已开启、可从 View 菜单关闭，并提供 “Do not show this again” 复选框和 “Dismiss” 按钮。
- 开启后非当前关注块视觉降亮/变灰；截图中正文和侧栏内容明显弱化。

未验证：光标所在块、相邻块和标题层级是否影响高亮范围。

### 5.4 Typewriter Mode（静态观察 + 未运行时验证）

- 菜单项存在：`View → Typewriter Mode`。
- Editor 偏好设置存在 “Always keep caret in middle of screen when typewriter mode is enabled”，默认勾选。
- 预期行为是输入/移动光标时滚动文档，使光标尽量保持屏幕中线附近；具体缓动和边界行为尚未运行验证。

### 5.5 复制行为（观察）

菜单中存在：

- Copy as Markdown
- Copy as HTML Code
- Copy as Plain Text
- Copy as MathML
- Copy as TeX
- Copy as Image
- Copy to MS Word
- Copy Table / Copy Image Content / Copy Image File to Folder 等对象级复制

Editor 偏好设置中默认开启 “Copy Markdown source as plain text”。这说明默认 ⌘C 与显式富格式复制是两个层级。

## 6. 侧栏、文件库和导航

### 6.1 打开文件夹后的 Articles 视图（观察）

截图 E06 中的结构：

- 窗口顶部为原生文档标题栏，主文档显示文件名，例如 `README.md`。
- 左侧栏约占窗口宽度三分之一，右侧为编辑区。
- 侧栏顶部左侧有菜单/侧栏图标，中间标题 `ARTICLES`，右侧搜索图标。
- 每个 article row 包含：
  - 小号灰色相对目录，例如 `docs`
  - 加粗文件名，例如 `guide.md`
  - 一到两行内容摘要，例如标题和正文开头
  - 右侧时间，例如 `just now`
- 底部左侧有 `+` 新建入口，底部中间/右侧显示当前文件夹名 `typora-ui-demo` 和视图切换图标。
- 当前打开文件在列表中以普通列表项呈现，没有重型项目管理 UI。

### 6.2 侧栏模式（观察：菜单/字符串）

- Articles / File List
- File Tree / Tree View
- Outline
- Toggle Sidebar
- Reveal in Sidebar / Reveal in Library
- 全局搜索、按文件名搜索、替换、大小写/全词匹配
- 排序：名称、修改日期、创建日期、自然排序

### 6.3 Outline（静态观察）

- 菜单和设置中存在 Outline、可折叠大纲、章节层级设置。
- 空态字符串为 “Outline is Empty.”。
- 精确 UI 尚未运行验证。

## 7. Preferences 规格

### 7.1 窗口结构（观察）

Preferences 是独立小窗口，不是主窗口内嵌页：

- 顶部有搜索框。
- 左侧纵向导航，图标 + 文本：`Files`、`Editor`、`Image`、`Markdown`、`Export`、`Appearance`、`General`。
- 右侧为滚动设置面板。
- 设置控件以 section heading、checkbox、popup/select、按钮、圆形帮助链接组成。
- 某些设置标注重启后生效。

### 7.2 Files 页首屏观察

- On Launch：默认 `Open new file`
- Outline：`Collapsible Outline on Left Panel`，默认未勾选
- Default File Type / Extension：`Markdown (.md)`
- Save & Recover：`Save without asking when switch files on side panel`，当前显示勾选但禁用，受系统关闭窗口行为影响
- Recent Locations：记录最近文件/文件夹；可清空
- 拖入文件/文件夹行为：文件夹、Markdown 文件、可导入文件分别有策略
- File Tree / Library：可显示隐藏文件；File Tree 和 File Library 都可限制显示 Supported Files (Markdown & Plain Text)

### 7.3 Editor 页观察

- Indent Size on Save：默认 `2`
- Auto Pair：
  - brackets and quotes 默认开
  - common Markdown syntax 默认关
- Auto Complete：emoji autocomplete 默认开
- Live Rendering：display source for simple blocks on focus 默认关
- Default Copy Behavior：copy Markdown source as plain text 默认开；无选择时复制/剪切整行默认关
- Typewriter Mode：保持光标居中默认开

### 7.4 Markdown 页观察

- Strict Mode 默认开
- Heading style：`atx (#)`
- Unordered list：`-`
- Ordered list：`1. 2. 3. ...`
- Auto Links 默认开
- Inline Math、Subscript、Superscript、Highlight 默认关
- GitHub Style Alert 默认开
- Diagrams 默认开，并有 Diagram Options
- 后续还有 Smart Punctuation、Code Fences、Math、Whitespace / Line Break 等 section

## 8. 主题和外观

- 内置主题资源：github、gothic、newsprint、night、pixyll、whitey。
- 菜单有 Themes；欢迎页字符串提示可探索主题、自定义写作体验。
- 文档中有 Custom Themes、Custom Font。
- PDF/打印在深色主题下有背景色不支持提示。

推断：主题本质是 CSS 包 + 字体/编辑区变量；复刻时应把主题设计成可替换 CSS token 系统，而不是硬编码样式。

## 9. 菜单功能地图（静态观察）

主要菜单：Typora、File、Edit、Paragraph、Format、View、Themes、Window、Help。

高价值命令类别：

- File：打开、保存/全部保存、关闭、重开关闭文件、移动/复制/删除、导入/导出、打印/Page Setup
- Edit：撤销/重做、剪切/复制/粘贴、复制为多种格式、删除范围、查找/替换、拼写/语法
- Paragraph：标题 1–6、段落、列表、任务列表、引用、代码块、表格、水平线、脚注、YAML、TOC
- Format：粗体、斜体、下划线、代码、删除线、高亮、上标/下标、清除格式、链接、图片、数学、HTML/comment/note/alert 等块
- View：Source Code Mode、Focus Mode、Typewriter Mode、File Tree、Articles、Outline、侧栏、搜索、缩放、全屏
- Themes：内置主题与主题文件夹
- Window/Help：窗口管理、文档、更新、反馈、隐私/许可等

## 10. clean-room 复刻建议

### 10.1 技术路线建议

优先考虑：

1. **Tauri/Electron + Web 编辑器内核**：如果目标是跨平台且快速复刻交互，Web 技术栈最接近 Typora 的模型。Tauri 更轻，Electron 生态更成熟。
2. 编辑器内核不要从零写：评估 CodeMirror 6、ProseMirror/TipTap、Milkdown、Lexical + Markdown 插件。核心要求是“结构化 Markdown 文档模型 + 可编辑渲染态 + 源码模式”。
3. Markdown 管道用 unified/remark/gfm + rehype，数学用 KaTeX/MathJax，图表用 Mermaid，代码高亮用 Shiki/CodeMirror modes。
4. 原生集成后置：先 Web 端闭环，再加文件监听、菜单、导出、QuickLook/Finder、自动更新。

### 10.2 P0 最小闭环

必须先做：

- 打开/新建/保存 `.md`
- 文件夹文件列表（文件名 + 摘要 + 修改时间）
- hybrid 编辑：标题、段落、粗体/斜体、列表、链接、引用、代码块、图片
- Markdown 输入即时结构化
- Source Code Mode 双向切换且不丢光标/撤销栈
- Undo/Redo
- 基础主题 CSS
- 未保存状态与关闭确认

P0 验收测试：

1. 输入 `# 标题` 后立刻渲染为 H1，光标仍可继续编辑。
2. 输入 `**bold**` 后显示粗体；源码模式下仍能看到原始 `**bold**`。
3. 从 hybrid 切到 source 再切回，文本内容逐字节不变。
4. 打开含图片和相对链接的 Markdown 文件夹，图片就地显示，链接可打开。
5. 编辑后不保存切换文件，有明确的保存/放弃/取消流程。

### 10.3 P1

- 表格可视化编辑：插入、增删行列、对齐、移动行列
- 数学 inline/block
- 代码块语言选择与高亮
- Outline 和文档内 TOC
- 查找/替换
- HTML/PDF 导出
- 主题切换和自定义 CSS
- 图片拖拽/粘贴/复制到 assets

### 10.4 P2

- Mermaid/sequence/flowchart
- Pandoc 导入导出
- 全局搜索和 Quick Open
- Focus/Typewriter Mode
- 图片上传器/自定义命令
- TextBundle、AppleScript/命令行、Touch Bar/平台集成
- 自动更新、偏好设置同步、插件系统

## 11. 不建议复刻/需要避开的内容

- 不复制 Typora 的源码、bundle、主题 CSS、图标、插画、文案、翻译文件。
- 不实现或绕过授权、激活、试用限制；如果做竞品/复刻，应有自己的许可策略或完全免费开源。
- 不把逆向出的私有类名、内部 API、bridge 消息协议当作自己的设计；它们只能作为“边界存在”的证据。
- 不要一开始复刻全部格式导出；Pandoc 集成可显著降低成本。

## 12. 未解决问题/下一步

已回答：

- Typora macOS 的大架构是什么？答：原生 Cocoa/WebKit hybrid。
- 核心 UI 形态是什么？答：单窗口、侧栏、居中编辑区、就地渲染，非双栏预览。
- 功能范围是什么？答：见第 4–9 节。
- 复刻优先级是什么？答：先做 P0 hybrid 编辑闭环。

部分回答：

- Focus/Typewriter 精确滚动和高亮规则：只验证了入口、提示和初步视觉效果。
- 导出格式全集：静态证据确认多种 Pandoc target，但未逐个导出验证。
- 图片上传/移动/复制策略：确认了菜单和设置，未逐项执行。

未解决：

- `main.js` / `frame.js` 的完整内部语义模型；REA 全量分析资源成本过高，未在当前轮完成。
- Windows/Linux 版本差异。
- 光标映射、撤销栈、增量解析、DOM 同步等核心算法的具体实现。复刻时也不应照抄，而应用公开编辑器框架重新设计。

## 13. 最重要的设计抽象

如果只保留一句话：**Typora 的核心不是“Markdown 编辑器 + 预览”，而是“一个以 Markdown 序列化为持久格式的结构化富文本编辑器”。**

因此复刻成败取决于三点：

1. Markdown AST ↔ 可编辑文档模型 ↔ DOM 渲染三者的一致映射。
2. 光标/选区在源码态和渲染态之间的可靠转换。
3. 用户输入 Markdown 语法时的即时结构化与局部源码显现规则。

这三点比文件树、主题和导出更值得优先投入。
