# ADR 0015：分屏模式双视图双向编辑与同步语义

日期：2026-12-15  
状态：已接受（项目负责人于 2026-12-15 18:11 CST 确认批准，留档见 Issue #106 `#issuecomment-7731291985`）  
相关：[ADR 0001](0001-desktop-stack-and-product-direction.md) 第 4 节（单一文本模型）与第 6 节（性能预算）；[ADR 0002](0002-commands-and-keybindings.md)（命令与快捷键）；[ADR 0003](0003-unsaved-content-recovery.md)（未保存内容恢复）；[ADR 0004](0004-modules-and-cards.md)（卡片接口）；[ADR 0008](0008-block-widgets.md)（块级小部件）；[路线图](../roadmap.md)；Issue #105、Issue #106

## 1. 背景

在分屏模式一期（Issue #105）中，单张 `MarkdownCard` 内部左侧为源码模式 `EditorView`，右侧为只读纯预览 `EditorView`，撤销栈、中文输入法（IME）和文档生命周期均天然唯一。

为满足高优先级写作需求，分屏模式二期（Issue #106）将右栏升级为完整可编辑的混合模式视图，使左源码与右混合双栏均可直接编辑并实时同步。同一张卡片内同时存在两个可编辑 CodeMirror 6 `EditorView` 后，若缺少明确的同步与状态契约，会出现四类核心问题：

1. 左右交替编辑后按 `⌘Z` / `⇧⌘Z`，独立撤销栈会分裂、乱序或互相覆盖；
2. 中文/日文/韩文 IME 组字（`view.composing === true`）期间，来自对侧的同步事务会打断或跳动候选框；
3. 表格网格单元格（`contenteditable`）、任务复选框和代码块语言选择等小部件改动需要走增量同步且可单步撤销；
4. 快捷键、格式命令、粘贴处理与卡内查找（`⌘F`）需要准确命中当前聚焦栏。

## 2. 决定

### 2.1 单一文本权威与 O(log N) 双向增量同步

- **单一文本模型（守住 ADR 0001 §4）**：左右两个 `EditorView`（左栏 `view` / 源码，右栏 `previewView` / 混合）都是同一份 Markdown 原文的 CM6 视图投影，不引入第二份 AST 或外部 CRDT，也不允许在同步路径调用 `doc.toString()`。
- **增量 `ChangeSet` 与防回环注解**：复用 `app/src/modules/markdown/splitSync.ts` 与 `splitSyncOrigin`（`'source' | 'preview'`）注解双向转发 `ChangeSet`（O(log N)）。任一侧收到带对侧起源注解的事务时绝不回传，杜绝同步回环。
- **唯一生命周期权威**：文件保存（`save()`）、精确脏状态（`dirtyExact()`）、自动恢复调度（ADR 0003）、字数增量统计（`updateWordCount`）与大纲（`structure()`）仍以左栏主视图（`this.view`）为唯一数据权威；右栏产生的任何编辑经增量同步写入主视图后，由主视图统一驱动脏状态、字数与恢复快照。

### 2.2 统一单一撤销 / 重做栈

- **唯一 `history()` 实例**：右栏混合视图不挂载独立 `history()`，由左栏主视图持有整张卡片唯一的 `historyCompartment` 撤销/重做栈。
- **右栏编辑入栈与分组语义**：右栏本地编辑产生 `changes` 时，将其增量 `ChangeSet` 转发至左栏主视图，并**允许记入主视图撤销栈**且透传原始 `userEvent`（如 `input.type`、`input.paste`、`input.toggle`、`delete.backward` 等），复用 CM6 原生 `history` 的 `newGroupDelay` 合并规则，确保在右栏连续快速打字按词/组撤销，而非逐字符碎步撤销。
- **跨栏统一撤销 / 重做与焦点保持**：无论当前焦点在左栏还是右栏，执行 `editor.undo`（`⌘Z`）与 `editor.redo`（`⇧⌘Z`）均统一路由到当前 `MarkdownCard` 的统一撤销/重做入口：
  1. 在左栏主视图上执行 CM6 `undo(mainView)` / `redo(mainView)`；
  2. 主视图产生的逆向 `ChangeSet` 通过 `splitSyncOrigin.of('source')` 增量同步回右栏；
  3. 若触发撤销/重做时焦点位于右栏，保持右栏焦点不丢失，并将右栏选区合理映射到撤销变更位置（同时支持从表格单元格聚焦态按 `⌘Z` 撤销并保持一致性）。

### 2.3 IME 组字期间的隔离与延迟原子冲刷

- **组字期间互不打断**：任一栏处于 `view.composing === true` 时，本地保留既有的 `hybridView` 与 `blockField` 组字保护；严禁在某一栏 `composing === true` 时向该栏派发来自对侧的同步事务。
- **延迟累积与 `compositionend` 原子冲刷**：当活动栏处于 `composing === true` 时，将其组字期间产生的增量 `ChangeSet` 暂存在 `splitSync.ts` 的待冲刷队列中（经 `ChangeSet.compose` 合并，保留原始 `userEvent`），待 `compositionend`（组字结束且 `composing === false`）时一次性原子同步至对侧；同理，若对侧恰好正在组字，待对侧 `compositionend` 后再冲刷入站队列，彻底杜绝中文拼音候选框跳动或吞字。

### 2.4 焦点感知命令路由与右栏混合小部件交互

- **`activeView` 焦点追踪**：`MarkdownCard` 监听左右两栏的 `focusin`（同步维护 `activeView: EditorView` 并对外暴露 `activeEditor()`），离开分屏模式时自动重置为 `this.view`；`registerCardView` 同时注册左右两栏视图以便 CM6 生成键位表正确解析所属卡片。
- **命令与查找命中当前聚焦栏**：`App.tsx` 的命令上下文 `ctx.editor` 返回焦点卡片的 `activeEditor()`；格式命令（高亮/上下标/缩进/行移动）、粘贴（纯文本粘贴、`#58` 富文本粘贴、`#59` URL 自动成链、图片粘贴）、表格结构命令与卡内查找（`⌘F` / `⌥⌘F` / `⌘G` / `⇧⌘G`）均自动作用于当前聚焦栏；`editor.undo` / `editor.redo` 走 2.2 节统一撤销栈。
- **右栏完整混合编辑**：右栏移除一期只读限制（`EditorState.readOnly`、`EditorView.editable(false)`、`previewOnlyFacet`），挂载完整混合模式编辑能力（`markdownEnterExtension`、`closeBrackets`、`generatedKeymapExtension`、`standardKeymap`、`search`、`imageImportExtension`、`pasteUrlExtension`、`richPasteExtension`、`blockArrowKeys`、`hybridModeView`、`blockLayerExtension`、`footnoteNumberingPlugin`）。表格网格单元格修改（`cellEdit`）、任务复选框切换、代码块语言切换与数学/Mermaid/块级 HTML 编辑均以最小 `ChangeSet` 增量同步至左栏源码并可单步撤销。
- **单击右栏直接编辑与滚动跟随**：移除一期“单击右栏把焦点抢回左栏”的逻辑；用户在右栏点击即直接进入混合编辑。滚动同步继续沿用一期基于源码行号锚点的双向 rAF 防抖与方向锁机制，并在左或右任一栏输入导致视口滚动时同步跟随对侧。

### 2.5 性能预算与安全红线

- **10MB 性能预算（ADR 0001 §6）**：10MB 文档在分屏双向模式下，左栏与右栏连续打字均需满足 `p95 ≤ 16 ms` 且每次按键触发 `0` 次舞台 React 重渲染。
- **零冷启动退化与零新增依赖**：非分屏模式不创建右栏 `EditorView`，冷启动与 10MB 打开零额外开销；不新增任何第三方依赖；不放宽 CSP、路径授权或 HTML/CSS 消毒边界。

## 3. 放弃的方案

- **左右各维护独立 `history()`**：在左栏改 A、右栏改 B 后按 `⌘Z` 会导致撤销顺序错乱、内容冲突或丢失历史。
- **每次变更用 `doc.toString()` 重建对侧文档或引入外部 CRDT**：前者严重突破 10MB 16ms 打字预算并打断选区与 IME，后者引入不必要的复杂度与依赖。
- **分屏仅保持永久只读预览**：无法满足在所见即所得表格/复选框/混合视图中直接修改并与源码即时对照的核心写作诉求。

## 4. 代价

- `MarkdownCard`、`splitSync.ts` 与 `commands.ts` 增加一层薄的焦点视图路由、IME 延迟冲刷队列与统一撤销桥接。
- 当用户在右栏切换历史分组边界或进行表格结构变更时，需要专门的跨栏撤销、IME 组字与表格同步自动化回归测试保障不退化。
