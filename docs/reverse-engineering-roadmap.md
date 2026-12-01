# Typora 逆向工程全局路线图（REA 主导）

日期：2026-12-01  
状态：初版规划  
前置成果：`typora-clean-room-spec.md` 已完成第一轮功能/UI 侦察。  
边界：只做行为、互操作性、架构和 clean-room 复刻分析；不复制专有代码/资源，不分析或绕过授权机制。

## 0. 为什么需要全局规划

逆向 Typora 不应该从“分析所有文件”开始，而应该从**复刻所需的关键决策**开始：

- 编辑器核心应该用什么文档模型？
- hybrid 渲染态和 Markdown 源码如何同步？
- 文件系统、导出、图片、表格等子系统如何拆分？
- 哪些行为必须 1:1 复刻，哪些可以重新设计？

因此本路线图把项目拆成：基础设施 → 架构边界 → 核心编辑 → 周边子系统 → 复刻验证。

## 1. REA 主导的执行原则

每个逆向任务必须遵守：

1. **问题驱动**：先写清楚要回答的问题，不泛扫。
2. **目标路由**：Apple bundle、Mach-O、JavaScript、运行时 UI 分别使用不同工具链。
3. **summary-first**：先清单和小样本，再定向深入。
4. **证据边界**：每条结论标注观察 / 推断 / 未知。
5. **静态和运行时分离**：静态看到字符串/函数不等于运行时执行。
6. **最小覆盖**：只分析与当前问题相关的文件和行为。
7. **复刻隔离**：最终输出行为规格和验收测试，不输出可复制的专有实现。

## 2. 模块划分

### M00：逆向项目管理与证据台账

目标：建立统一证据、未知项、结论和复刻决策管理。

产物：

- `evidence-ledger.md`：证据 ID、来源、覆盖范围、限制
- `unknowns.md`：未解决问题及需要的环境/权限/样本
- `decision-log.md`：复刻时采用/放弃/重设计的决策

状态：部分完成，需要正式整理。

### M01：应用包、版本和架构清单

问题：Typora 是什么架构？有哪些层、依赖、资源和入口？

已回答：

- macOS Cocoa/AppKit + WebKit hybrid
- universal x86_64/arm64
- TypeMark Web 资源层
- Sparkle 更新、PDFKit、QuickLook 等平台依赖

剩余任务：

- 更系统地整理 native class/module 分组
- 识别主要窗口控制器、文档控制器、桥接层的职责边界

优先级：P0，但大部分已完成。

### M02：UI Shell、菜单、窗口和导航

问题：主窗口、菜单、标题栏、侧栏、Preferences、Welcome 等界面如何组织？

任务：

- 菜单项完整矩阵：名称、快捷键、启用状态、副作用
- 主窗口布局随状态变化的矩阵：有/无侧栏、源码模式、专注模式、打字机模式
- Preferences 七个页面的设置项完整清单
- 空态、错误态、首次提示、未保存状态的 UI 规则

产物：`ui-shell-behavior-matrix.md`

优先级：P1。

### M03：文档生命周期和文件系统

问题：打开、新建、保存、切换、关闭、恢复、重命名、移动文件时行为如何？

任务：

- 支持文件类型和 UTI 的最终矩阵
- 打开文件/文件夹流程
- 自动保存、切换文件保存、恢复机制
- 文件监听：外部修改、删除、移动时如何响应
- TextBundle 行为
- 文件夹 Library 的索引/摘要/排序数据来源

产物：`document-lifecycle-spec.md`

优先级：P0/P1。

### M04：hybrid 编辑核心（最高优先级）

问题：Typora 的核心竞争力——源码输入、即时结构化、渲染态编辑、局部源码显现——到底怎么表现？

任务：

- Markdown 输入触发结构化的规则矩阵：`#`、`*`、`**`、列表、引用、代码 fence、表格、链接、图片、公式
- 光标进入/离开块时源码标记何时显现/隐藏
- 块级元素的编辑边界：标题、列表、表格、代码块、引用
- 行内元素的编辑边界：粗体、斜体、链接、code、数学
- Enter/Backspace/Delete/Tab/Shift+Tab 在不同块中的行为
- 粘贴、拖拽、撤销/重做在 hybrid 模式下的行为

产物：`hybrid-editing-behavior-spec.md` + 交互用例表

优先级：P0，必须先于编辑器实现。

### M05：源码模式和源码/渲染态同步

问题：Source Code Mode 如何与 hybrid 模式共享文档、光标、撤销和未保存状态？

任务：

- 双向切换内容一致性矩阵
- 光标/选区映射规则
- 撤销栈是否跨模式保留
- 语法错误/不完整 Markdown 的处理
- 大文件降级策略
- 行号、软换行、缩进、代码高亮规则

产物：`source-mode-sync-spec.md`

优先级：P0。

### M06：Markdown 语法和解析语义

问题：Typora 支持哪些 CommonMark/GFM 扩展，默认开关是什么？

任务：

- 支持语法完整矩阵
- Strict Mode 开关影响
- smart punctuation、whitespace/line break 规则
- inline math、subscript、superscript、highlight 等默认关闭项
- YAML Front Matter、TOC、GitHub alert、footnote、任务列表行为

产物：`markdown-dialect-matrix.md`

优先级：P0/P1。

### M07：图片与资源管理

问题：图片插入、路径、复制、移动、上传和显示策略是什么？

任务：

- 插入方式：语法、拖拽、粘贴、文件选择
- 相对路径/root path/复制到目标文件夹
- 图片缩放、对齐、浏览器打开、复制/移动/删除
- 上传器接口的用户可见行为，不逆向私有服务
- 断链、缺失文件、网络图片的错误态

产物：`image-resource-spec.md`

优先级：P1。

### M08：表格编辑

问题：表格如何从文本表格变成可视化编辑对象？

任务：

- 创建表格、行列增删、移动、对齐、调整宽度
- 表格内光标导航、Enter/Tab 行为
- 表格复制为 Markdown/HTML/图像的行为
- 不规则表格/合并单元格是否支持或不支持

产物：`table-editing-spec.md`

优先级：P1。

### M09：数学、代码块和图表

问题：数学、代码、高亮、Mermaid/sequence/flowchart 的用户可见行为是什么？

任务：

- inline/block math 输入、编辑、复制格式
- 代码块语言选择、高亮、缩进、复制
- diagram 编辑和渲染错误态
- 大公式/大代码块性能策略

产物：`rich-block-spec.md`

优先级：P1/P2。

### M10：侧栏、搜索、Outline、Quick Open

问题：知识库式导航如何组织？

任务：

- Articles/File Tree/File Library 的区别
- 文件摘要如何生成
- 修改时间、排序、过滤规则
- 全局搜索范围、替换规则、性能降级
- Outline 章节层级、折叠、跳转
- Quick Open 输入和结果排序

产物：`navigation-and-search-spec.md`

优先级：P1。

### M11：剪贴板和互操作

问题：复制/粘贴如何让 Markdown 与其他应用互操作？

任务：

- Copy as Markdown/HTML/Plain Text/MathML/TeX/Image/MS Word 的输出差异
- 从浏览器、Word、图片、文件管理器粘贴时的转换规则
- 链接、图片、表格、公式的对象级复制
- pasteboard 类型和降级顺序（只做格式兼容，不复制实现）

产物：`clipboard-interop-matrix.md`

优先级：P1/P2。

### M12：导入/导出和打印

问题：导出格式、选项、错误处理和外部工具依赖是什么？

任务：

- HTML/HTML without styles/PDF/Image/Word 的实际输出结构
- Pandoc 依赖的格式矩阵
- export with previous / overwrite 的语义
- 打印和 PDF 分页、主题、背景色限制
- 导入非 Markdown 格式时的转换行为

产物：`import-export-matrix.md`

优先级：P2。

### M13：偏好设置、主题和可定制性

问题：设置项如何影响编辑行为，主题如何加载？

任务：

- Preferences 全量矩阵：默认值、生效时机、存储位置、迁移
- 主题选择、暗黑模式、字体、自定义 CSS 的用户行为
- 快捷键自定义
- 配置导入/导出

产物：`settings-and-theme-matrix.md`

优先级：P1/P2。

### M14：平台集成

问题：macOS 平台能力和外部接口有哪些？

任务：

- AppleScript/命令行打开
- Finder、Quick Look、Spotlight、Touch Bar
- 拼写检查、系统词典、自动替换
- 文件监听、版本浏览、系统外观联动
- Sparkle 更新的用户可见流程

产物：`platform-integration-inventory.md`

优先级：P2。

## 3. 推荐的逆向任务序列

下面是适合逐个执行的小目标。每个目标都应控制在一次会话或少数几次会话内完成。

| ID | 小任务 | 核心问题 | 方法 | 产出 | 优先级 |
|---|---|---|---|---|---|
| R00 | 整理证据台账 | 现有证据如何编号和引用？ | 整理已生成 artifacts | `evidence-ledger.md` | P0 |
| R01 | 修正功能总清单 | 菜单/设置/文档中有哪些功能？ | 静态字符串 + UI 菜单遍历 | `feature-inventory-v2.md` | P0 |
| R02 | 桥接边界高层图 | native 和 Web 层大概如何分工？ | ObjC 元数据 + JS 静态入口，不深入授权 | `architecture-boundary-v2.md` | P0 |
| R03 | hybrid/source 切换行为 | 两种模式如何同步内容和状态？ | 受控 Markdown 样本 + UI 实验 + 少量 JS 定向分析 | `mode-sync-matrix.md` | P0 |
| R04 | Markdown 输入即时结构化 | 输入哪些字符会触发块/行内转换？ | 逐语法受控输入实验 | `input-transform-matrix.md` | P0 |
| R05 | 光标/选区行为 | 光标进入块时源码何时显示？ | UI 实验 + accessibility/DOM 观察 | `cursor-selection-rules.md` | P0 |
| R06 | 撤销/重做一致性 | hybrid/source 切换后 undo 是否连续？ | 受控编辑序列实验 | `undo-redo-rules.md` | P0 |
| R07 | 文档打开/保存生命周期 | 保存、恢复、外部修改如何处理？ | 文件系统实验 | `document-lifecycle.md` | P1 |
| R08 | Articles 侧栏行为 | 摘要、排序、切换文件如何实现用户可见行为？ | UI 实验 + finder worker 静态选源 | `sidebar-articles.md` | P1 |
| R09 | 表格编辑行为 | 表格编辑规则是什么？ | 受控表格交互实验 | `table-editing.md` | P1 |
| R10 | 图片插入和资源路径 | 粘贴/拖拽图片时路径如何生成？ | 临时文件夹实验 | `image-path-rules.md` | P1 |
| R11 | Markdown 方言矩阵 | 哪些语法默认开启/关闭？ | 设置矩阵 + 渲染样本 | `markdown-dialect.md` | P1 |
| R12 | 导出矩阵 | 各导出格式的用户可见行为和输出是什么？ | 小样本导出，不分析授权 | `export-matrix.md` | P2 |
| R13 | 主题/设置持久化 | 设置存哪里、何时生效？ | 配置前后 diff + UI 观察 | `settings-persistence.md` | P2 |
| R14 | 平台集成清单 | AppleScript/CLI/QuickLook 等行为 | 合法接口实验 | `platform-integrations.md` | P2 |

## 4. 依赖关系和阶段门

### Phase A：基础建设

完成：R00–R02。  
目标：知道“有哪些东西”和“证据如何管理”。

### Phase B：编辑器核心

完成：R03–R06。  
目标：知道“为什么 Typora 是 Typora”，并形成可实现的行为规格。

**阶段门：只有完成 Phase B，才应该开始写 P0 编辑器原型。**

### Phase C：文件和导航

完成：R07–R08。  
目标：能做一个可用的一文件/一文件夹工作流。

### Phase D：高级编辑对象

完成：R09–R11。  
目标：表格、图片、Markdown 方言达到实用水平。

### Phase E：外围能力

完成：R12–R14。  
目标：导出、主题、平台集成逐步补齐。

## 5. 建议的立即下一步

最推荐的小目标是 **R03：hybrid/source 切换行为**。

原因：

1. 它是 Typora 的最核心交互。
2. 结果直接决定复刻版的数据模型。
3. 范围足够小，适合按 REA 方法做一次完整闭环。
4. 可以混合使用 UI 实验、accessibility 观察和少量定向 JS 分析，不需要全量扫描。

R03 的具体问题清单：

- hybrid → source 后，文档文本是否逐字节一致？
- source → hybrid 后，非法/不完整 Markdown 如何恢复？
- 光标在标题、粗体、链接、列表、代码块中时切换，位置如何映射？
- 切换模式后 undo/redo 是否跨模式连续？
- 未保存标记和文档内容所有权属于哪一层？
- source mode 的行号、软换行和缩进规则是什么？

验收产物：`mode-sync-matrix.md`，至少 20 个受控用例，每个用例包含初始文本、操作、观察结果、复刻要求和未知项。

## 6. 当前不建议做的事

- 不做全量 JavaScript 语义扫描：成本高、收益低。
- 不深入授权/激活模块：明确排除。
- 不复制主题 CSS、UI 文案、图标或实现细节。
- 不先写“外壳 + 侧栏 + 主题”：这会错把容易部分当核心。
- 不在没有行为矩阵前选择编辑器内核，否则可能选错底层模型。

## 7. 全局优先级结论

复刻 Typora 的真正关键路径是：

```text
hybrid/source 行为矩阵
  → Markdown 输入即时结构化规则
  → 光标/选区/撤销一致性
  → 文档模型设计
  → P0 编辑器原型
  → 文件列表和保存闭环
```

其他功能都应该服务于这条主线，而不是反过来。
