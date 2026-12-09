# ADR 0013：HTML 的显示与粘贴

日期：2026-12-09  
状态：已接受（负责人 2026-12-09 确认）  
相关：[ADR 0006](0006-export-renderer.md) 第 2.3 节（导出时的 HTML 过滤）；[ADR 0008](0008-block-widgets.md)（块层）；[ADR 0012](0012-markdown-dialect-extensions.md)；`app/src/modules/export/sanitize.ts`；Issue #50

## 1. 背景

现在混合模式下，Markdown 里的 HTML 只显示原文；导出 HTML 时按 ADR 0006 第 2.3 节过滤后输出。v0.5 要做三件和 HTML 有关的事：在编辑器里渲染常用的 HTML、把网页和 Word 里复制的富文本粘贴成 Markdown、用 HTML 表示缩放后的图片。

编辑器的页面有调用 Rust 命令的权限，任何进入这个页面的 HTML 都必须先过滤。内容安全策略（CSP）已经禁止内联脚本，过滤是第二道防线（`sanitize.ts` 开头的说明）。

## 2. 决定

### 2.1 编辑器里渲染哪些 HTML

只渲染下面白名单里的标签和属性，其余一律**显示原文**（和现在一样），不执行、不渲染：

| 类别 | 标签 |
|---|---|
| 行内 | `br` `kbd` `sub` `sup` `mark` `span` `b` `strong` `i` `em` `u` `s` `del` `ins` `small` `abbr` `code` `q` `cite` `var` `samp` `wbr` `a` `img` |
| 块级 | `details` `summary` `div` `p` `center` `figure` `figcaption` `blockquote` `pre` `hr` `ul` `ol` `li` `dl` `dt` `dd` `table` `thead` `tbody` `tfoot` `tr` `th` `td` `caption` `h1`–`h6` `img` |

- **属性**：`href`、`src`、`alt`、`title`、`width`、`height`、`align`、`colspan`、`rowspan`、`open`、`style`。不允许 `id`、`class`、`on*` 事件、`data-*`。
- **`style`**：只保留 `color`、`background-color`、`font-weight`、`font-style`、`text-decoration`、`text-align`、`vertical-align`、`width`、`height`、`max-width`；其余属性（特别是 `position`、`z-index`、`transform`、`url(...)` 之类）全部去掉，防止内容盖住应用的界面。
- **链接**：`<a href>` 和 Markdown 链接走同一套规则（`links.ts`）：单击不跳转，⌘点击（Windows/Linux 为 Ctrl 点击）才打开，`javascript:`、`file:`、`data:` 等协议不打开。
- **图片**：`<img src>` 的地址按 Markdown 图片的规则解析（`images.ts`），本地图片只能显示用户授权过的路径；远程只允许 `https:`（CSP 已限制）。
- **注释** `<!-- … -->`：变淡显示原文，不隐藏。
- **行内 HTML**：同一段落里成对的开始和结束标签，光标不在这段范围内时整体渲染，光标进入时显示原文；标签中间的 Markdown（例如 `<sup>**粗**</sup>`）先按 Markdown 渲染再过滤，做法和表格单元格相同（`cellRender.ts`）。没有配对的标签只显示原文。
- **块级 HTML**：通过块层（ADR 0008）渲染，交互和公式块一致：点击或用方向键进入时展开原文。过滤后内容为空时显示原文。

### 2.2 过滤的实现

- 在 `sanitize.ts` 里新增 `sanitizeForEditorHtml`：用 DOMPurify 的白名单模式（`ALLOWED_TAGS` / `ALLOWED_ATTR`，而不是在默认配置上禁止一部分），再用钩子过滤 `style` 和链接、图片地址。
- 编辑器的白名单比导出窄：导出时保留的 `<video>`、`<audio>` 等，在编辑器里显示原文。导出规则（ADR 0006 第 2.3 节）不变。
- 过滤规则必须有恶意输入的测试：`<script>`、`<img onerror>`、`javascript:` 和大小写、空白、实体编码的变形、`<svg>`、`<style>`、`style="position:fixed"`。

### 2.3 富文本粘贴

- **触发**：剪贴板里有 `text/html`，并且光标不在代码块、行内代码、公式、表格单元格里时，转换成 Markdown 插入；否则插入纯文本。新增命令"粘贴为纯文本"，默认快捷键 ⌥⇧⌘V，写在快捷键表里。
- **顺序**：先用 DOMPurify 去掉脚本、样式、注释和 Office 的私有标记，再转换成 Markdown。转换结果作为普通文本插入编辑器，不会以 HTML 形式进入页面。
- **转换库**：`turndown` 7.2.5（MIT），第一次粘贴时按需加载。表格、删除线、任务列表的转换规则我们自己写（`turndown-plugin-gfm` 自 2022 年起没有更新）。输出风格：ATX 标题（`#`）、`-` 列表、``` 围栏代码块、`**` 加粗、`*` 斜体。
- **图片**：`https:` 图片保留为远程链接；`data:image/*` 图片走现有的图片导入，存进 `assets/`；其他地址（例如 Word 的本地临时文件）不粘贴，粘贴完成后提示"有 N 张图片未能粘贴"。
- **大小**：HTML 超过 2MB 时改为粘贴纯文本，并给出提示，避免长时间卡住界面。
- 一次粘贴是一个撤销步骤。

### 2.4 缩放后的图片

- 拖动缩放后，把 `![alt](src "title")` 改写成 `<img src="src" alt="alt" title="title" width="N">`（`N` 是像素），选 25%、50% 这类比例时写成 `width="50%"`。
- 选"原始大小"时，改回 Markdown 写法 `![alt](src "title")`。
- 只写 `width`，不写 `height`，保持图片比例。

## 3. 放弃的方案

- **在编辑器里沿用 `sanitizeForAppDom`**：它是在默认配置上禁止一部分标签，允许的范围比需要的大，而且不过滤 `style`，内容可以用 `position:fixed` 盖住应用界面。
- **富文本粘贴用 unified/rehype 系列（`hast-util-to-mdast` 等）**：转换质量好，但依赖多、体积大；`turndown` 只有一个依赖，规则容易扩展。
- **图片缩放用 Typora 的 `style="zoom:50%"`**：`zoom` 不是标准属性，在其他工具和浏览器里显示不一致；`width` 是标准属性，GitHub 也支持。
- **把缩放比例写进 Markdown 图片的扩展语法（例如 `![alt](src =200x)`）**：其他工具都不认识。

## 4. 代价

- 新增依赖 `turndown`（MIT）及其依赖 `@mixmark-io/domino`（BSD-2-Clause 和 MIT；turndown 的 `browser` 字段把它排除在浏览器构建之外，只在 Node 测试环境使用）。
- 缩放过的图片在原文里变成 HTML，可读性比 Markdown 写法差。
- 编辑器白名单以外的 HTML 仍然显示原文，和导出结果可能不同，需要在用户文档里说明。
