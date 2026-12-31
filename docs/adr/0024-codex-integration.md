# ADR 0024：Codex 原生侧栏集成（`codex app-server` 双向 stdio JSON-RPC 2.0、方案 1 瑞士编辑风对话流与审批卡）

日期：2026-12-31  
状态：已接受（负责人批准接入 OpenAI 官方 `codex app-server` 协议与方案 1 瑞士编辑风对话流 + 空态 C；**零新增 npm 依赖、零新增 Rust crate、零放宽主窗口 CSP、零密钥存储**）  
相关：[ADR 0001](0001-desktop-stack-and-product-direction.md)（单文本模型与性能预算）；[ADR 0002](0002-commands-and-keybindings.md)（命令与快捷键隔离）；[ADR 0004](0004-modules-and-cards.md)（工作台外壳与模块接口）；[ADR 0010](0010-local-terminal.md)（本地终端与进程回收）；[ADR 0023](0023-git-integration.md)（Git 集成与并排 Diff 卡片）；[Issue #324](https://github.com/Ergou-ren/typora-reverse-engineering/issues/324)

## 1. 背景

技术写作者在 Pica 工作台中编写文档、架构设计与代码注释时，常希望借助 AI 编程助手协助润色章节、补全 Mermaid 图表、检索工作区文件或运行格式化与校验命令。若切回外部终端运行独立 CLI，用户不仅要手动拷贝文件路径与选中行号，也无法在工作台内直接审阅变更文件的并排 Diff 或以直观卡片交互式审批敏感命令。

与此同时，OpenAI 官方 Codex CLI 已提供标准的 **`codex app-server`**（基于 stdio 换行分隔 JSON-RPC 2.0 的双向协议），直接复用用户本机已完成的 `codex login` 鉴权与 `~/.codex` 配置。因此，Pica 可以在**零新增第三方依赖、零采集/存储 API Key 或 OAuth Token、零削弱工作区安全边界**的前提下，原生构建面向写作者的 Codex 侧栏协作面板。

## 2. 决定

采用 **Rust 后端管理工作区级 `codex app-server` 子进程 + 前端方案 1 瑞士编辑风对话流** 架构，一期（Issue #324）聚焦单工作区交互式对话、上下文引用、工具摘要、审批与 Git Diff 联动：

### 2.1 零新依赖与零密钥存储边界

- **零新增依赖**：前端不新增任何 npm 包，Rust 后端不新增任何 Cargo crate（直接基于标准库 `std::process::Command`、后台读取线程与既有 `serde_json` / `tauri::async_runtime` 实现 stdio JSONL JSON-RPC 2.0 双向通信）；`tauri.conf.json` CSP 保持原样不放宽。
- **零密钥存储**：Pica 不采集、不持久化、不回显、不记录任何 OpenAI API Key、OAuth Token 或账单凭据，完全委托用户本机的 `codex login` 与 `~/.codex` 鉴权体系。
- **温和降级空态（空态 C）与安全一键自动安装**：当本机未安装 `codex` CLI、尚未登录或连接断开时，面板自动执行轻量探测并返回本机已安装的受支持包管理器白名单（`npm` / `Homebrew`），以克制的纯白细描边卡片与柔和 C1 主按钮呈现「一键自动安装 Codex CLI」（严格白名单参数数组：`npm install -g @openai/codex` 或 `brew install --cask codex`，零 shell 拼接、支持流式日志与随时取消回收）、复制命令与「在终端中登录 / 安装」（一键拉起 Pica 本地终端卡片），绝不弹窗骚扰或阻塞启动。

### 2.2 工作区授权边界、安全解析与零孤儿回收

- **严格 `check_grant` + `cwd = granted_root`**：启动 `codex app-server` 前必须对 `workspace_root` 执行 `check_grant(&grants, ...)`，并校验其规范化后为已授权目录，将子进程工作目录严格锁定在 `granted_root`。
- **安全二进制解析与白名单安装器（零 Shell 注入）**：跨 macOS/Linux/Windows 登录路径（涵盖 `/opt/homebrew/bin`、`/usr/local/bin`、`~/.nvm/versions/node/*/bin`、`~/Library/pnpm`、`~/.fnm/aliases/default/bin`、`~/.asdf/shims`、`~/.mise/shims`、`~/.local/share/mise/shims`、`~/.nodenv/shims`、`~/.npm-global/bin`、`~/.local/bin`、`$HOME/.cargo/bin` 与当前 `PATH`）逐项枚举并校验普通可执行文件，随后直接 `Command::new(resolved_bin).arg("app-server")`；一键自动安装同样采用固定枚举白名单与直接参数数组派生（拒绝任何任意命令字符串），单飞并发保护并在取消或应用退出时立即终止并 `wait()` 回收，严禁通过 `sh -c` / `cmd /C` 字符串拼接执行。
- **确定性进程回收（零孤儿进程）**：懒加载启动（首次连接时才派生子进程）；当用户主动断开、切换工作区或应用退出（`tauri::RunEvent::Exit` 与管理器 `Drop`）时，关闭子进程 stdin、发送终止信号并 `wait()` 回收，杜绝僵尸与孤儿进程残留。
- **交互式人工审批（零静默放行）**：Rust 后端拦截所有 `Server -> Client` 审批请求（如 `item/commandExecution/requestApproval`、`item/fileChange/requestApproval` 等），原样转为结构化 `codex-event` 推送前端暖琥珀内联审批卡片，等待用户显式点击「允许一次」「本次会话允许」或「拒绝」后回传 JSON-RPC 响应，绝不静默自动放行。

### 2.3 双向 JSON-RPC 2.0 协议与前后端契约

- Rust 侧暴露 11 条 Tauri 命令：`codex_probe`、`codex_install`、`codex_cancel_install`、`codex_connect`、`codex_disconnect`、`codex_model_list`、`codex_thread_list`、`codex_thread_start`、`codex_turn_start`、`codex_turn_interrupt`、`codex_respond_approval`，并通过结构化事件 `codex-event` 推送流式助手文本增量、工具/思考状态、变更文件摘要、审批请求、回合完成、安装日志/结束与错误。模型选择器严格动态拉取 `model/list` 返回的当前账号可用模型（不硬编码静态模型表），旧版降级时留空沿用 `~/.codex/config.toml` 默认模型。
- 所有 Codex 能力严格经 `app/src/platform/`（`types.ts`、`tauri.ts`、`browser.ts`）抽象，业务代码严禁直接导入 `@tauri-apps/*`；`browser.ts` 提供完整内存 Mock 以支撑前端 Vitest 单测与浏览器预览；Rust 侧通过内存管道 Mock Transport 对 JSON-RPC 帧编解码、请求-响应匹配、审批路由与授权边界做 100% 离线单测，CI 无需安装 `codex` CLI。

### 2.4 前端视觉与编辑器性能隔离

- **方案 1 瑞士编辑风对话流 + 空态 C**：用户消息采用素白细描边卡片并展示 `@文档 · 第 X–Y 行` 上下文微胶囊；工具/思考过程默认收起为单行摘要条，按需展开；助手 Markdown 回复经严格清洗后安全渲染（零 XSS）；变更文件摘要条展示 `+N −M · 查看 Diff →`，优先直开 Pica 主舞台 Git 并排 Diff 卡片（非 Git 仓库则直接打开原文件）；审批卡采用暖琥珀细描边 + 等宽预览 + 柔和 C1 淡底主按钮与素白描边次按钮，全界面零沉重暗色实心主按钮。
- **命令与输入隔离**：所有 Codex 快捷操作（`codex.toggle`、`codex.newThread` 等）经 ADR 0002 注册表接入，零全局 `window` `keydown` 监听；底部 Composer 具备完整中文 IME 组合态守卫（`compositionStart`/`End` + `isComposing` + `keyCode === 229`）；未打开 Codex 面板时零后台子进程与零逐键开销，守住 ADR 0001 §6 性能预算。

## 3. 放弃的方案

- **直连 OpenAI REST API 并在 Pica 内管理 API Key**：需要自行实现 Agent 循环、工具调用沙箱与密钥安全存储，维护面大且与用户已有 `codex login` 订阅割裂，故放弃。
- **在终端卡片内裸跑交互式 `codex` TUI**：无法提供结构化 `@当前文档` 选区行号注入、可折叠工具条、暖琥珀审批卡与一键直达 Git Split Diff 卡片，故放弃。

## 4. 后果与后续演进

- **正面**：零新增依赖、零密钥托管负担、安全授权边界与 Pica 工作区体系一致、写作与 AI 评审/修改/Diff 闭环无缝衔接。
- **权衡**：依赖用户本机自行安装并登录 `codex` CLI，但通过空态 C 与一键终端引导将上手门槛降至最低。
- **二期规划（不在本期范围）**：多 Agent 并发任务树、自定义 MCP 工具透传视图与会话全文检索。
