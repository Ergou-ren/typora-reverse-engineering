# ADR 0025：Antigravity CLI（`agy acp`）独立侧栏面板集成（方案 B · 原生拱形 A 徽标）

日期：2026-12-31  
状态：已接受（负责人批准采用方案 B 独立侧栏入口 + 官方 `agy acp --stdio --sandbox` JSON-RPC 2.0 驱动，**零新增 npm 依赖、零新增 Rust crate、零放宽主窗口 CSP、零凭据存储**）  
相关：[ADR 0001](0001-desktop-stack-and-product-direction.md)（单文本模型与性能预算）；[ADR 0002](0002-commands-and-keybindings.md)（命令与快捷键系统）；[ADR 0023](0023-git-integration.md)（Git 集成与并排 Diff 卡片）；[Issue #325](https://github.com/Ergou-ren/typora-reverse-engineering/issues/325)（双侧边栏左右自由停靠）；[Issue #332](https://github.com/Ergou-ren/typora-reverse-engineering/issues/332)

## 1. 背景

技术写作者在 Pica 中编写长文、查阅 PDF/EPUB、维护文档库与代码仓时，经常需要调用本地已安装的 AI 编程/写作代理协作起草、核校、重构或排查问题。此前用户必须切到外部终端或独立 IDE 运行 `agy`，再手动把文件路径、选区行号与修改结果来回搬运，割裂了写作流；另一方面，若由 Pica 自行管理 API Key、私有模型代理或直接调用未公开接口，会引入凭据存储风险、账号策略风险与维护负担。

Google Antigravity CLI（`agy`）官方原生提供标准 Agent Client Protocol（ACP）接口 `agy acp --stdio --sandbox`（基于 stdio 换行分隔 JSON-RPC 2.0），直接复用用户本机既有 `~/.gemini/antigravity-cli` 登录态，并内建沙箱隔离与工具执行审批机制。因此，在 Pica 侧边栏中以最小依赖、最高安全基线原生集成 `agy acp`，既能让用户在不离开文档工作台的前提下与 Antigravity 协作，又能配合双侧边栏（Issue #325）将 Antigravity 自由拖放停靠到右侧，实现「左文件树 · 中主舞台 · 右 Antigravity」三栏并行写作流。

## 2. 决定

采用 **方案 B（独立图标轨面板 + Rust 原生 `std::process::Command` stdio JSON-RPC 2.0 ACP 桥接）**，按一期 → 二期演进：

- **一期（Issue #332）**：
  - 独立侧栏入口（图标轨 5 号原生拱形 A 线框徽标 `AntigravityBadgeIcon`，支持双侧栏左右拖拽/右键停靠与暖琥珀审批角标）；
  - Rust 侧零新增 crate 驱动 `agy acp --stdio --sandbox` 完整生命周期与 8 条 Tauri IPC 命令 + `antigravity-event` 事件流；
  - 瑞士编辑风（风格 1 柔雾 C1、零深色实心主按钮、素白零钴蓝）多轮流式对话面板：会话下拉切换/新建、纯 React 安全 Markdown 渲染（零 `innerHTML`）、可折叠工具调用明细、改动文件药丸直达 Git 并排 Diff 卡片（`git-diff`）、暖琥珀内联权限审批卡（允许本次 / 本会话允许 / 拒绝）、`@ 当前文档` 自动附带焦点 Markdown 相对路径与选区行号、冷启动空态 C（未检测到 `agy` / 未登录 / 已就绪快速连接与内置终端 `agy login` 引导）。
- **二期（后续规划）**：模型与权限模式选择器、自定义工作区内 `@` 任意文件多选补全、历史会话恢复加载（`session/load` / `session/resume`）与流式思考过程展示。

### 2.1 零新增依赖与零凭据原则

- **零新增 npm 依赖**、**零新增 Rust crate**、**零放宽 `app/src-tauri/tauri.conf.json` CSP**。Rust 侧仅使用标准库 `std::process::{Command, Stdio}`、后台读/写线程与既有 `serde` / `serde_json` / `tauri` 实现完整双向 JSONL JSON-RPC 2.0 传输。
- **严禁存储任何 API Key、Token 或账号凭据**：全部认证由 `agy` 本机登录态（`~/.gemini/antigravity-cli`）承载；未登录时引导用户在 Pica 内置终端执行 `agy login`。
- **绝不绕过安全沙箱**：固定以 `agy acp --stdio --sandbox` 启动子进程，**严禁**传入 `--dangerously-skip-permissions` 或任何关闭审批/沙箱的参数；严禁经由 `sh -c` / shell 字符串拼接启动。

### 2.2 路径授权、二进制探测与进程防孤儿边界

- **严格 `check_grant` 与工作目录约束**：`antigravity_connect`、`antigravity_session_new`、`antigravity_session_list`、`antigravity_prompt_start` 均对 `workspace_root` 执行 `check_grant(&grants, ...)`，子进程 `current_dir` 固定为已授权工作区根目录。
- **`@file` 相对路径穿越校验**：所有上下文附件 `relPath` 禁止绝对路径、禁止 `..` 路径分段、禁止空字节（`\0`）与换行符，防止提示词上下文越权读取工作区外文件。
- **安全探测与富 `PATH` 注入**：`antigravity_probe` 与 `antigravity_connect` 纯通过文件系统元数据校验探测 `agy` 可执行文件（覆盖 `PATH`、`~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin`、`~/.nvm/versions/node/*/bin`、`~/.npm-global/bin`、`~/.cargo/bin`、`~/Library/pnpm`、`~/.fnm/aliases/default/bin`、`~/.asdf/shims`、`~/.mise/shims`、`~/.local/share/mise/shims`、`~/.nodenv/shims`），并通过 `std::env::join_paths` 将命中目录及常见路径前置注入子进程 `PATH`，确保从 macOS Finder 启动 `.app`（极简默认 `PATH`）时仍可稳定解析 shebang 与子工具。
- **并发互斥与零孤儿进程回收**：
  - `AntigravityManager` 使用 `connect_lock` 串行化连接建立，并用 `Option::replace` 显式关闭被替换的旧会话；
  - `AntigravitySession` 实现幂等 `shutdown()` 与 `Drop`（先发 ACP `session/cancel` 通知、关闭 stdin 通道、有界等待正常退出、超时则 `kill()` + `wait()` 彻底收割）；
  - 在显式断开、切换工作区、`finish_leave` 关闭窗口及 `RunEvent::Exit` 应用退出时全链路调用 `shutdown_all()`，确保零僵尸/零孤儿进程残留。

### 2.3 ACP JSON-RPC 2.0 线协议与前端架构边界

- **标准 ACP 方法**：
  - 客户端 → 服务端：`initialize`（`protocolVersion: 1`、`clientCapabilities`、`clientInfo`）、`session/new`（`cwd`、`mcpServers: []`）、`session/list`（`cwd`，不可用时安全降级为本地最近会话索引）、`session/prompt`（`sessionId`、`prompt: [{ type: "text", text }]`）、`session/cancel`（通知）。
  - 服务端 → 客户端：`session/update` 通知（兼容解析 `agent_message_chunk`、`tool_call`、`tool_call_update`、`plan` 等 snake_case / camelCase 负载并映射为结构化 `antigravity-event`）、`session/request_permission` 反向请求（按请求 `id` 挂起待审批映射，用户决策后回写标准 `outcome: { outcome: "selected", optionId }` 或 `{ outcome: "cancelled" }`）。
- **平台抽象层隔离**：8 条命令与 `onAntigravityEvent` 全部经 `app/src/platform/`（`types.ts`、`tauri.ts`、`browser.ts`）暴露，业务代码零直接 `@tauri-apps/*` 导入。
- **Store 生命周期保活订阅**：`antigravityStore.ts` 在连接/store 级幂等维护 `antigravity-event` 订阅，**不随 `AntigravityPanel` 卸载而取消订阅**，保证切换左侧/右侧其他面板期间后台流式输出、回合结束状态与图标轨暖琥珀审批角标持续生效。
- **零逐键开销与零 XSS**：仅在点击 `@ 当前文档` 或发送时按需读取焦点 Markdown 卡片路径与选区起止行号，零逐键监听、零 `doc.toString()` 全文扫描；助手消息全部通过纯 React 节点渲染（零 `innerHTML` / `dangerouslySetInnerHTML`，仅放行 `http://` 与 `https://` 链接协议）；快捷命令按 ADR 0002 注册，零全局 `window` `keydown` 监听。

## 3. 放弃的方案

- **在 Pica 内嵌终端仅跑文本命令**：无法提供结构化会话切换、可折叠工具调用卡片、内联权限审批按钮、改动文件一键直达并排 Diff 与图标轨审批提醒，写作协作体验割裂，故放弃。
- **直连第三方 HTTP API 并由 Pica 保存 API Key**：增加敏感凭据管理责任、需放宽主窗口 CSP 或自建代理，且无法复用用户本机 Antigravity CLI 沙箱与工具执行能力，故放弃。
- **仅复用其他面板（方案 A 合并入口）**：无法借助双侧栏自由停靠把 Antigravity 单独常驻右侧，与文件树/Git 并行使用，故放弃。

## 4. 后果

- **正面**：零新增前后端依赖、零 CSP 放宽、零凭据存储、复用官方 `agy acp --stdio --sandbox` 协议与登录态、支持双侧栏并行写作流与 Git Diff 无缝联动，且离线单测可在无 `agy` 安装的 CI 环境下完整验证协议与进程回收。
- **权衡**：依赖用户本机安装并登录 `agy` CLI；通过清晰的冷启动空态 C（安装命令一键复制、内置终端 `agy login` 引导与一键重新探测）将首次上手成本降至最低。

## 5. 2027-01-01 修订：统一 Agent 侧栏入口与方案 2 单行引擎切换（Issue #352）

- **背景与决策**：在 Codex（ADR 0024）与 Antigravity（ADR 0025）双引擎均落地并完成 6 处工作台协同入口（Issues #336–#341）后，负责人评审确认将图标轨中并列的两个 AI 入口合并为单一的 **`Agent`** 槽位（图标轨由 6 项收敛为 5 项：`home` / `search` / `sessions` / `git` / `agent`），采用 **方案 2（单行 40px 引擎下拉药丸顶栏）**，由 `AgentPanel` 统一承载 Antigravity（`agy acp`）与 Codex（`codex app-server`）。
- **延续的硬边界**：本修订为纯前端交互架构演进，**不改动任何 Rust 后端进程桥接、不新增任何前后端依赖、不放宽主窗口 CSP、不改变 `agy acp --stdio --sandbox` 沙箱策略与零凭据原则**；双引擎继续支持通过统一的 `agent` 图标轨入口在左/右侧栏自由拖拽与右键停靠。
- **核心约束**：
  - **严格按需懒连接 + 100% 后台保活**：未激活引擎在首次切入或被工作台定向点名送入前绝不主动探测或连接；切换引擎时仅隐藏非活动引擎容器，绝不断开既有子进程或丢失流式输出、输入框草稿与待审批队列；
  - **跨引擎审批可见性**：图标轨 `agent` 角标汇总双引擎待审批总数；非活动引擎存在待审批项时，顶栏引擎药丸右上显示暖琥珀提示点，展开下拉菜单后在对应引擎行高亮展示待审批计数；
  - **旧配置零痛平滑迁移**：旧 `localStorage` 与 `session.json` 中遗留的 `'codex'` / `'antigravity'` 图标轨项与活动面板自动折叠映射为 `'agent'` 并初始化 `activeAgentEngine`（原停靠在右侧的 Agent 槽位保持停靠在右侧，绝不跳回左侧）。
