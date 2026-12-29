# ADR 0022：Mermaid 可视化编辑器（路线 A · 方案 3 点阵双栏工作室）

日期：2026-12-29  
状态：已接受（负责人批准路线 A 方案 3，按 PR 1 → PR 2 两期交付；**前后端零新增依赖、零放宽主窗口 CSP**）  
相关：[ADR 0001](0001-desktop-stack-and-product-direction.md)（单文本模型与性能预算）；[ADR 0002](0002-commands-and-keybindings.md)（命令与快捷键隔离）；[ADR 0008](0008-block-widgets.md)（块级小部件渲染与事务写回）；[Issue #311](https://github.com/Ergou-ren/typora-reverse-engineering/issues/311)

## 1. 背景

在技术文档写作中，作者频繁通过 ` ```mermaid ` 围栏代码块绘制架构流程图（`flowchart` / `graph`）与交互时序图（`sequenceDiagram`）。现有块级小部件（ADR 0008）仅支持点击展开原始文本编辑与底部延迟预览：节点增删、调整连线标签、切换图形形状或方向均需手写 DSL，认知负担较高；同时，Mermaid 图表包含多种语法方言与高级指令（`subgraph`、`classDef`、`style`、`stateDiagram-v2`、`erDiagram` 等），绝不允许可视化工具破坏或丢失用户手写的原始源码。

因此，需要在不引入第二份文本模型、不增加启动体积与第三方依赖的前提下，为 Markdown 中的 Mermaid 块提供克制、安静且安全可逆的可视化编辑工作室。

## 2. 决定

采用 **路线 A（方案 3 · 点阵双栏工作室浮层）**，分两期交付：

- **PR 1（Issue #311）**：正文悬停入口、`flowchart` / `graph` 双向可视化编辑、通用安全降级分栏工作室与本 ADR；
- **PR 2（后续独立 Issue）**：在同一工作室内扩展 `sequenceDiagram` 双向可视化编辑（参与者、消息箭线、实线/虚线/异步线型与 Note）。

### 2.1 单一文本模型与最小事务写回（守住 ADR 0001 / ADR 0008）

- CodeMirror 6 文档始终是唯一真相来源，绝不引入外部 sidecar 文件或第二份持久化状态。
- 打开工作室仅读取目标 `FencedCode` 块内 `CodeText` 区间源码至工作区内存副本；编辑期间所有可视化操作与右侧源码编辑仅在工作室内部撤销栈中演进，**点击「取消」或按 `Escape` 零文档改动**。
- 点击「应用并关闭」时，先按块区间与源码快照重新定位当前文档中的对应 `CodeText` 区间，校验合法后**仅向 CM6 派发单次最小 `changes` 替换事务**，完整保留编辑器原生 `⌘Z` / `⇧⌘Z` 撤销栈语义；只读模式下隐藏「可视化编辑」入口并禁止写回。

### 2.2 零新增依赖与按需动态懒加载

- 前后端零新增 npm / Cargo 依赖，零修改主窗口 CSP，零 Rust 后端改动。
- 工作室 UI（`MermaidVisualStudio.tsx`、`mermaidFlowchart.ts` 与专属样式）全部通过 `dynamic import()` 按需懒加载，仅在用户首次点击「可视化编辑」时加载对应 chunk；正文静止态与未含 Mermaid 文档保持零加载开销。
- 所有系统能力（如导出 SVG 文件对话框与写盘）严格经 `src/platform/` 调用，不直接导入 `@tauri-apps/*`。
- 工作室弹窗遵循 `role="dialog"` + `aria-modal="true"`，仅在对话框元素级 `onKeyDown` 处理 `Escape`，严禁挂载全局 `window` `keydown` 监听（守住 ADR 0002 与 `commands/guard.test.ts`）。

### 2.3 双向 AST 语法范围（PR 1 与 PR 2 边界）

- **PR 1（`flowchart` / `graph`）**：
  - 声明头：`flowchart` / `graph` + 方向 `LR | TD | TB | RL | BT`；
  - 节点与内联边声明：4 种形状（方框 `[]`、圆角 `()`、菱形 `{}`、胶囊 `([])`）与安全引号转义（兼容中英文、空格与标点）；
  - 3 种连线类型：实线箭头 `-->`、虚线箭头 `-.->`、加粗箭头 `==>`，支持可选 `|label|` 标签；
  - 序列化器输出规范缩进的 Mermaid 源码，并返回每个节点/边对应的 1-based 源码行号映射，驱动右侧实时源码联动高亮。
- **PR 2（`sequenceDiagram`，后续扩展）**：
  - 复用同一工作室外壳与双栏架构，增加 `sequenceDiagram` 参与者、消息箭线与 Note 双向解析/序列化。

### 2.4 高级语法与其他图种的安全降级

- 当解析器遇到非支持图种（如 PR 1 阶段的 `sequenceDiagram`、`stateDiagram-v2`、`erDiagram`、`gantt` 等）或检测到 `flowchart` 中包含暂不纳入双向 AST 的高级指令（`subgraph`、`end`、`classDef`、`class `、`style `、`linkStyle`、`click `、`:::`、多段未识别语句或语法错误）时，解析器必须返回 `{ supported: false, reason, diagramKind }`。
- 工作室自动进入**安全降级模式（左实时 SVG 渲染 + 右实时源码分栏）**：
  - 在同款 18px 点阵缩放/平移画布中调用既有 `renderMermaid()` 实时渲染 SVG，并展示轻量状态提示；
  - 源码编辑出现语法错误时保留上一帧可用 SVG 不闪烁，绝不自动改写、覆盖或破坏用户的原始高级语法。

## 3. 后果

- **正面**：零新增依赖与零主包膨胀；写作静止态零视觉噪音；常用流程图实现所见即所得双向编辑，同时复杂图表通过安全降级无缝获得放大/平移画布 + 实时源码分栏体验；单次 CM6 事务写回天然兼容撤销、外部变更检测与自动恢复。
- **权衡**：PR 1 仅对 `flowchart` / `graph` 子集提供结构化画布操作，其余语法通过安全降级保持无损编辑；后续 PR 2 在同一架构下增量接入 `sequenceDiagram`，无需改动 ADR 0022 核心边界。
