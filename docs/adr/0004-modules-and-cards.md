# ADR 0004：模块与卡片接口

日期：2026-12-06  
状态：已接受  
相关：[ADR 0001](0001-desktop-stack-and-product-direction.md) 第 5 节（模块接口按插件接口设计）；[ADR 0002](0002-commands-and-keybindings.md)（命令作用域 `card:*`）；[ADR 0003](0003-unsaved-content-recovery.md)（恢复会话）；[UI 设计规格](../workbench-ui-design.md) 第 4、5、11、12 节；[路线图](../roadmap.md) v0.3

## 1. 背景

v0.1 和 v0.2 是单窗口、单文档：`App.tsx` 里有一个模块级的控制器，保存唯一的编辑器、文件路径、已保存版本和恢复会话。v0.3 要做多文档卡片、舞台、调度区、侧边栏；之后还有 PDF、终端、画图、表格等模块。

ADR 0001 要求模块接口从第一天就按插件接口来设计：内置模块和以后的第三方插件用同一套接口。这份 ADR 定义这套接口，以及卡片的生命周期。UI 的外观和交互已经在 UI 设计规格里定好，这里只定实现层面的约定。

## 2. 决定

### 2.1 模块

模块是功能的打包单位，一个模块可以提供多种卡片、命令、快捷键和侧边栏小组件。

```ts
interface ModuleDefinition {
  id: string                       // 'markdown'、'terminal'、'pdf'……发布后不改名
  cardKinds?: CardKindDefinition[]
  commands?: Command[]             // ADR 0002 的命令
  bindings?: Binding[]             // 默认快捷键
  sidebarWidgets?: SidebarWidgetDefinition[]
}
```

- **按需加载**：模块注册表里只放一份很小的描述（id、支持的文件扩展名、命令标题），模块代码在第一次用到时才用动态 import 加载。启动时只加载 Markdown 模块，保证启动速度不随模块数量变慢。
- **内置模块走同一套接口**，不允许绕过接口直接访问外壳的内部状态。
- **第三方插件不在 v0.3 范围内**。网页视图拥有调用 Rust 的权限，第三方代码直接在里面运行不安全。开放插件之前要另写 ADR，确定隔离方式（比如放进没有 IPC 权限的 iframe 或 worker），但接口本身不需要改。

### 2.2 卡片类型

```ts
interface CardKindDefinition {
  kind: string                     // 'markdown'、'terminal'……
  category: 'text' | 'canvas' | 'table' | 'reader' | 'session' | 'tool'
  fileExtensions?: string[]        // 打开文件时按扩展名选择卡片类型
  singleton?: boolean              // 日历、待办这类单例
  create(ctx: CardContext, input: CardInput): Promise<CardInstance>
}
```

`category` 决定 UI 设计规格第 11.1 节那张表里的共同规则：有没有未保存状态、能不能休眠、侧边栏大纲显示什么。

### 2.3 卡片实例

```ts
interface CardInstance {
  // 显示
  mount(container: HTMLElement): void   // 卡片自己管理容器里的 DOM
  unmount(): void
  focus(): void

  // 状态
  title(): string
  dirty(): boolean                      // 文本、画布、表格类有意义
  save?(): Promise<boolean>
  structure?(): StructureNode[]         // 侧边栏"当前卡片的结构"
  locate?(location: CardLocation): void // 书签、搜索结果跳转

  // 休眠
  suspend?(): SuspendedState            // 保存状态后释放资源
  resume?(state: SuspendedState): void

  // 快照
  snapshot?(): Promise<ImageBitmap | null>  // 画布类可以自己提供

  dispose(): void
  onChange(listener: (event: CardEvent) => void): () => void  // 标题、未保存状态等变化
}
```

- **卡片自己管理 DOM**。外壳（舞台、调度区、侧边栏）用 React 写，卡片内容由各自的引擎负责：CodeMirror、xterm.js、pdf.js 等。React 只渲染外层容器，不参与卡片内部的更新，所以打字不会触发外壳重新渲染。
- **卡片之间不能互相访问**。需要协作的功能，比如"PDF 摘录到最近使用的文档"，通过外壳提供的服务完成：外壳找到目标卡片，调用它公开的命令。

### 2.4 生命周期

```text
create ──▶ 舞台（已挂载、可见）
             │  ▲
        收起 │  │ 换回舞台
             ▼  │
           调度区（已挂载、隐藏）──超出策略──▶ 休眠（已卸载，只保留状态）
             │                                   │ 换回舞台：resume
        关闭 ▼                                   ▼
          dispose ◀───────────────────────── 关闭
```

- **收起只是隐藏，不卸载**：文档里没保存的修改、终端正在运行的程序都保留。
- **休眠策略按类别**：
  - 会话类（终端、SSH）**永不休眠**；
  - 文本类（Markdown）v0.3 不休眠，因为一个 CodeMirror 实例的成本主要来自文档本身，卸载省不了多少内存，还会丢失撤销历史；
  - 画布、表格、阅读器在调度区里超过一定时间（初始值 10 分钟，以后放进偏好设置）或卡片总数超过上限时休眠。

  休眠时调用 `suspend()` 保存页码、缩放、滚动位置、选区，然后卸载；换回舞台时用 `resume()` 恢复。
- **关闭前的保存提示**沿用 v0.1 的逻辑，但改成按卡片处理：关闭一张有未保存修改的卡片时，只提示这一张；退出应用时逐张提示，或者一次列出所有未保存的卡片（实现时再定交互）。

### 2.5 系统资源由 Rust 持有

终端会话、SSH 连接、文件监听、全文索引这些系统资源都由 Rust 后端持有，卡片只通过 id 引用。卡片卸载、休眠甚至崩溃，资源都还在。卡片关闭时，外壳通知 Rust 释放这张卡片引用的资源。这一条是为了避免旧原型里"关闭面板就结束终端会话"的问题。

### 2.6 文件和卡片的对应关系

- 同一个文件只对应一张卡片，以规范化后的绝对路径为键。再次打开同一个文件时，跳到已有的卡片（UI 设计规格第 4.1 节）。
- 每张文本卡片有自己的自动恢复会话（ADR 0003 的会话粒度从"窗口"变成"卡片"），恢复提示改成一次列出所有可恢复的文档。

### 2.7 命令作用域

- 获得焦点的卡片会激活 `card:<kind>` 作用域（ADR 0002 预留的写法）。单字母快捷键只能绑定在卡片作用域里。
- 命令执行时的上下文增加 `card`（焦点卡片的实例），代替现在的 `editor`。现有的 Markdown 命令改成从焦点卡片取编辑器。
- 现在 `App.tsx` 里的模块级控制器拆成"每张 Markdown 卡片一个控制器"，外壳只保存卡片列表、焦点和布局。

### 2.8 布局和恢复

- 舞台布局（分屏树、比例）、调度区顺序、每张卡片的类型、文件路径和休眠状态，保存在应用数据目录下的一个 JSON 文件里，带版本号。下次启动时据此恢复（路线图 v0.3 的"重新启动后恢复上次打开的文件和布局"）。
- 这是内部格式，不承诺兼容，格式变化时丢弃旧文件，从空工作台开始。

### 2.9 快照

按 UI 设计规格第 12 节的方案实现：卡片收起时由 Rust 截取卡片区域的图像（macOS 用 `WKWebView.takeSnapshot`，Windows 用 WebView2 的截图接口）。卡片可以通过 `snapshot()` 提供自己的图像，比如画布类直接用自己 canvas 的内容。截图失败时显示卡片类型图标和标题，不阻塞收起操作。

## 3. 放弃的方案

- **每张卡片一个独立的网页视图（多 WebView）**：隔离性好，但每个 WebView 都要单独付出一份内存和启动成本，卡片多了以后违反性能预算；卡片之间的拖放、快照、动画也更难做。
- **卡片内容也用 React 渲染**：CodeMirror、xterm.js、pdf.js 都自己管理 DOM，套一层 React 只会带来额外的重新渲染和同步问题。
- **现在就开放第三方插件**：在没有隔离方案的情况下，插件可以调用全部 Rust 命令，风险太大。

## 4. 代价

- 要把 v0.1、v0.2 里的单文档控制器重构成按卡片管理，涉及打开、保存、关闭提示、自动恢复、命令上下文，改动面大，需要完整的回归测试。
- 多张文本卡片同时打开时，内存随文档大小线性增长，没有休眠兜底。需要在 v0.3 结束时测量，必要时再调整文本类的休眠策略。
- Rust 端的截图需要分平台实现。
