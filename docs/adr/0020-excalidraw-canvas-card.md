# ADR 0020：Excalidraw 画图卡片（离线资产打包、按需懒加载与 Markdown SVG 嵌入）

日期：2026-12-24  
状态：已接受（负责人批准 `2A`；前端新增 `@excalidraw/excalidraw@0.18.1` [`MIT`]；**Rust 零新增依赖、零放宽主窗口 CSP**）  
相关：[ADR 0001](0001-desktop-stack-and-product-direction.md)（性能与安全底线）；[ADR 0002](0002-commands-and-keybindings.md)（命令与快捷键隔离）；[ADR 0004](0004-modules-and-cards.md)（`category: 'canvas'` 懒加载与休眠）；[ADR 0006](0006-export-renderer.md)（导出渲染器）；[UI 设计规格](../workbench-ui-design.md) 第 11.1、11.2 节；[远期模块概要](../future-modules.md) 第 2 节；[路线图](../roadmap.md)（v0.9 父任务 `#47`）

## 1. 背景

技术写作者在编写架构方案与设计文档时，除了 Mermaid 声明式图表外，还需要自由手绘架构草图、交互流程和白板示意。[远期模块概要](../future-modules.md) 第 2 节选定 `Excalidraw`（MIT）作为画图引擎，但在落地前必须明确：

1. **零 CDN 与零 CSP 放宽**：Excalidraw 默认会在运行时向外部 CDN 拉取字体与语言包，这与 Pica 本地离线优先原则及严格主窗口 CSP 冲突；
2. **包体与冷启动零退化**：Excalidraw 体积较大且依赖 React，必须严格按需懒加载；
3. **Markdown 嵌入策略**：画图如何与 Markdown 文档以及 ADR 0006 HTML/PDF 导出无缝联动；
4. **单字母工具快捷键隔离**：`V`/`R`/`D`/`O`/`A`/`L`/`P`/`T`/`E`/`H` 等白板快捷键如何遵循 ADR 0002 且不劫持外壳全局快捷键。

## 2. 决定

负责人于 2026-12-24 确认采用 **决策 `2A`**，Rust 零新增依赖、**零放宽主窗口 CSP**。

### 2.1 依赖锁定与 React 19 兼容性（发布 ≥7 天）

- 仅在 `app/package.json` 新增精确锁定版本：
  - `@excalidraw/excalidraw`: `"0.18.1"`（许可证 `MIT`，发布日期 `2026-04-20`，远超 7 天冷静期；`peerDependencies` 为 `react: "^17.0.2 || ^18.2.0 || ^19.0.0"`，原生兼容仓库当前 `react@19.3.1`）。
- 同步提交 `app/package-lock.json`；不引入任何 git 依赖或非宽松许可证包。

### 2.2 离线资产打包与零 CSP 放宽

1. **完全离线托管字体与本地化资源**：
   - 参照 `app/vite.config.ts` 中既有的 `pdfjsAssetsPlugin()` 模式，新增 `excalidrawAssetsPlugin()`，在构建与开发期将 `@excalidraw/excalidraw/dist/prod/` 下的本地字体与资源完整复制至 `dist/excalidraw/`；
   - 在动态加载 `@excalidraw/excalidraw` 之前设置 `window.EXCALIDRAW_ASSET_PATH = './excalidraw/'`；
   - 禁用 Excalidraw 的外部素材库外链/协作入口，确保运行时**零外部网络请求（零 CDN、零 `esm.sh` / Google Fonts 请求）**。
2. **主窗口 CSP 原封不动**：
   - 不放宽 `app/src-tauri/tauri.conf.json` 中的任何 CSP 指令（现有 `default-src 'self'`、`script-src 'self'`、`font-src 'self' data:`、`img-src 'self' data: blob: wbimg: ...`、`connect-src 'self' ...` 已完全满足离线 Excalidraw 字体、Canvas、`blob:` 与 SVG 导出需求，并天然在引擎层兜底阻断任何意外外链请求）。

### 2.3 动态懒加载 `DrawingCard`、主题同步与休眠

1. **零冷启动回归（ADR 0004）**：
   - 在 `app/src/shell/modules.ts` 以 `id: 'drawing'`、`fileExtensions: ['excalidraw']`、`category: 'canvas'` 注册 `load: () => import('./modules/drawing/module')`；
   - 主启动包中不包含任何 `@excalidraw/excalidraw` 代码或 CSS（仅在首次打开或新建 `.excalidraw` 时加载独立懒加载 chunk），确保未开画图时冷启动与纯 Markdown 内存零退化。
2. **文件格式与持久化**：
   - 直接采用标准 `.excalidraw` JSON 格式（`type: "excalidraw"`、`version: 2`、`elements`、`appState`、`files`），与社区 Excalidraw 100% 互通；
   - 读写全部经 `app/src/platform/`（Rust 路径授权 + 原子写入），维护脏状态（未保存红点 + `⌘S` 原地保存 + 关闭卡片/窗口前未保存确认）；损坏 JSON 显示清晰卡片内错误态而不崩溃。
3. **主题、专注模式、快照与休眠**：
   - 自动监听并跟随应用四套主题（暖纸浅/深、素白、曜黑）切换 Excalidraw `theme: 'light' | 'dark'`，并使画布与浮层 UI 边界融合 `tokens.css` 语义变量；
   - 完美适配专注模式（`⌘.` 全舞台无干扰画布）与侧边栏结构（`structure()` 可列出画布内 Frame 节点或返回空大纲）；
   - 收进调度区后：在 macOS 通过 `snapshot()` / `WKWebView.takeSnapshot` 提供真实缩略图预览；干净状态超时休眠（ADR 0004 §2.4）卸载重型 Excalidraw React/Canvas 实例释放 WebContent 内存，重新唤回时无损恢复画布与视口状态（存在未保存修改时内存中保留最新序列化场景快照，绝不丢笔画）。

### 2.4 ADR 0002 卡片作用域快捷键隔离

- 遵循 ADR 0002，禁止在 `window` 上注册裸全局 `keydown` 拦截；
- 仿照终端卡片的 `shouldDispatcherSkipTerminalKey` 机制，为画布类卡片建立显式分发隔离边界：
  - 全局外壳快捷键（`⌘K`、`⌘\`、`⌘.`、`⌃Tab`、`⌘W`、`⌘Q`、`⌘,`、`⌘S`、`⌘O`、`⌘N` 等）始终由 ADR 0002 分发器处理；
  - 无修饰单字母画图工具键（`V`/`R`/`D`/`O`/`A`/`L`/`P`/`T`/`E`/`H` 等）、`Space` 平移、画布内 `Delete`/`Backspace` 与画布内 `⌘Z`/`⇧⌘Z` 仅在当前 `DrawingCard` 处于聚焦态且焦点位于画布内时放行交由 Excalidraw 处理，失焦或切回 Markdown 卡片后零泄漏、零冲突。

### 2.5 Markdown 嵌入与联动（决策 `2A`）

1. **独立 `.excalidraw` 文件 + 一键「导出 SVG 并插入 Markdown」**：
   - 画图卡片提供一键动作（画布顶栏按钮 + 命令面板 `⌘K`）：调用 Excalidraw 离线 `exportToSvg` 生成高清矢量 SVG；
   - 将 SVG 写入最近聚焦 Markdown 文档同级 `assets/<name>.svg`（复用 R10 相对路径与路径授权机制；若目标 Markdown 尚未保存则友好提示先保存；内容变更时支持覆盖更新同名资源或按需避免无意义重复垃圾文件）；
   - 向最近聚焦 Markdown 文档的光标位置以单步可撤销（`⌘Z`）事务插入标准 Markdown 图片引用 `![](assets/<name>.svg)`，并附带指向原画图文件的标准相对回跳链接（如 `<!-- 或同行/次行注释外可见链接 -->` `[编辑原图](relative/path/to/diagram.excalidraw)`，用户 `⌘+点击` 经 `CardManager.openLink` 直接重新打开对应 `.excalidraw` 卡片继续编辑）。
   - **零方言锁定 & 导出原生支持**：既有 `wbimg:` 协议已原生允许 `image/svg+xml`，ADR 0006 HTML/PDF 导出零改造即可高质量渲染矢量图，且 `.md` 文件在 GitHub、Typora、VS Code 等任意外部工具中均可正常显示。
2. **新建画图入口**：
   - 提供 `drawing.new`（「新建画图」/ `New Drawing`）命令，接入命令面板 `⌘K`（支持英文与拼音 `huatu` / `baiban` / `excalidraw`），通过路径授权保存对话框创建空白 `.excalidraw` 文件并直接开卡编辑。

## 3. 明确非目标（Non-Goals）

- 不接入 Excalidraw+ 云端同步、多人实时协作房间或在线链接分享；
- 不支持从外部网站在线下载/导入第三方 Excalidraw 素材库（严守零外网请求）；
- 不实现自定义 `![](foo.excalidraw)` Markdown 方言渲染器与导出管线强耦合（决策 `2B` 已放弃）；
- 不做帧动画或视频导出。

## 4. 放弃的方案

- **决策 `2B`（Markdown 混合编辑器与导出管线直接解析渲染 `![](foo.excalidraw)`）**：会导致每次打开含图的 Markdown 文档或执行 HTML/PDF 导出时都必须加载重型 Excalidraw 引擎，违背冷启动与按需加载约束，且破坏标准 Markdown 在外部生态的通用性。
- **直接使用 Excalidraw 默认 CDN 字体加载**：离线不可用且需放宽主窗口 `connect-src` / `font-src` CSP，违反 Pica 安全与离线底线。

## 5. 代价与风险

- **前端打包体积增长**：`@excalidraw/excalidraw` 及其本地字体资产会增加应用安装包体积（预计数 MiB），但全部位于独立懒加载分块与 `dist/excalidraw/` 中，不进入主启动 chunk；将在 D1 Release 实测中如实记录安装包体积与未开画图冷启内存，验证零退化。
- **Excalidraw 内部 CSS 与 Pica 样式冲突**：Excalidraw 样式需严格隔离在 `.wb-drawing-root` 容器内，防止污染主舞台、菜单或 Markdown 编辑器样式，并需在素白/曜黑/暖纸双主题真机下目视核验。
- **SVG 回跳更新体验**：当用户重新编辑 `.excalidraw` 后，需要再次点击「导出 SVG」刷新 `assets/<name>.svg`（可检测原 `.md` 同名路径直接覆写更新并通知 Markdown 卡片刷新图片预览，保持操作轻快）。

## 6. 实施拆解

挂于 v0.9 父任务 `#47`，拆为 2 项顺序任务（独立目录 `app/src/modules/drawing/`，与轨道 A/C 零文件冲突）：

1. **B1（M，与 A1 并行）— 离线资产插件 + 懒加载 `DrawingCard` 底座**：
   - 锁定 `@excalidraw/excalidraw@0.18.1`，在 `vite.config.ts` 新增 `excalidrawAssetsPlugin()` 与 `EXCALIDRAW_ASSET_PATH` 离线配置（零 CDN、零 CSP 放宽）；
   - 实现 `app/src/modules/drawing/` 动态懒加载卡片：`.excalidraw` 读写与原子保存、四套主题同步、`snapshot()`、休眠与恢复、ADR 0002 单字母快捷键隔离、专注模式及单元测试。
2. **B2（S/M，依赖 B1）— Markdown SVG 嵌入联动、新建画图与真机验收**：
   - 实现一键「导出 SVG 并插入 Markdown」（写 `assets/<name>.svg` + 插入 `![](assets/<name>.svg)` + 原 `.excalidraw` 回跳链接并接入 `CardManager.openLink`）、`drawing.new` 命令与 `⌘K` 拼音关键词；
   - 补齐自动化集成测试、`docs/manual-test-plan.md` `### BC.` 及 macOS Debug `Pica.app` 双主题真机验证登记 `#101`。
