# ADR 0010：本地终端（PTY 会话、安全交互与进程回收）

日期：2026-12-21  
状态：已接受（负责人批准 `1A + 2A + 3A + 4A` 与三层防幽灵进程强保障；本 ADR 仅约束 v0.7 本地终端，后续于 2026-12-23 经 [ADR 0018](0018-ssh-remote-terminal.md) 提前增补基于系统 `ssh` 的远程终端会话，内置 `russh` 仍保持放弃）  
相关：[ADR 0001](0001-desktop-stack-and-product-direction.md)（第 6 节性能与内存预算）；[ADR 0002](0002-commands-and-keybindings.md)（命令与快捷键分级隔离）；[ADR 0004](0004-modules-and-cards.md)（`category: 'session'` 会话类卡片永不休眠、系统资源由 Rust 持有）；[ADR 0018](0018-ssh-remote-terminal.md)（SSH 远程终端会话增补）；[UI 设计规格](../workbench-ui-design.md) 第 4.1、6.4 节；[路线图](../roadmap.md) v0.7（父任务 `#45`）

## 1. 背景

技术写作者在写作时经常需要并行执行本地命令（构建、跑测试、查日志、操作 Git，或直接运行系统 `ssh` 登录远端主机），并在文档代码块与终端输出之间高频往返。v0.7 在工作台内引入原生本地终端卡片（`kind: 'terminal'`，`category: 'session'`），实现：

- Rust 后端持有本地伪终端（PTY）会话生命周期，卡片收进调度区、重新挂载或分屏重排时不中断会话；
- 文档代码块安全发送到终端（多行先确认、绝不自动执行），终端选中输出一键插入最近活跃的 Markdown 卡片；
- 终端配色跟随 Pica 全部四套主题（暖纸浅/深、素白、曜黑），且满足 ADR 0001 §6 的启动耗时、内存与主窗口 CSP 硬底线。

内置 SSH 客户端（`russh`、主机指纹弹窗、SSH 面板）明确推迟到 v1.0 之后；v0.7 期间如需连接远端主机，直接在本地终端运行系统 `ssh` 即可。

## 2. 决定

负责人于 2026-12-21 确认采用 **`1A + 2A + 3A + 4A`** 组合方案，并加入**三层防幽灵进程强保障**。

### 2.1 依赖选型、渲染器与跨平台合规（决策 1A）

所有新增依赖均满足宽松许可证（MIT / Apache-2.0 / BSD / ISC）、发布 ≥ 7 天、精确锁版本（`Cargo.lock` / `package-lock.json`）、npm 12 兼容，且**零放宽主窗口 CSP**（`app/src-tauri/tauri.conf.json` 保持不变）：

| 层 | 依赖 | 精确版本 | 许可证 | 职责与边界 |
|---|---|---|---|---|
| Rust PTY 后端 | `portable-pty` | `=0.9.0` | MIT | 统一封装 macOS/Linux POSIX PTY 与 Windows 原生 ConPTY（全部传递依赖经核查均为 MIT / Apache-2.0 / BSD-2-Clause） |
| 前端终端核心 | `@xterm/xterm` | `6.0.0` | MIT | 终端仿真器本体（0 传递依赖），按 ADR 0004 §2.1 动态 `import()` 懒加载，冷启动零开销 |
| 前端适配插件 | `@xterm/addon-fit` | `0.11.0` | MIT | 跟随卡片分屏/拖拽尺寸自动重算 `cols × rows` 并通知 Rust PTY `resize` |
| 前端链接插件 | `@xterm/addon-web-links` | 精确锁版（≥7 天） | MIT | 仅放行 `http:` / `https:` 链接并经 `platform.openExternalUrl` 打开，拦截其他协议 |
| 前端宽字符插件 | `@xterm/addon-unicode11` | 精确锁版（≥7 天） | MIT | 保证中文、日韩宽字符与 Emoji 2 列宽对齐 |

- **渲染器（决策 1A）**：直接使用 `@xterm/xterm` 6.x **内置 DOM 渲染器**，**不引入** `@xterm/addon-webgl`。
  - 理由：规避 macOS `WKWebView` 活跃 WebGL 上下文硬上限（多终端/多卡易黑屏或 context loss）以及 CJK 大字符集撑爆 WebGL `TextureAtlas` 造成的 GPU 显存膨胀；同时原生复用系统字体 Retina 抗锯齿渲染且无需任何 CSP 放宽。
- **默认 Shell 与编码环境**：
  - macOS / Linux：优先读取 `SHELL` 环境变量，不可用时回退 `/bin/zsh` → `/bin/sh`；以登录 shell（`-l`）启动，注入 `TERM=xterm-256color`、`COLORTERM=truecolor`，保留用户 `LANG` / `LC_*`（缺失时补 `UTF-8` locale 防中文乱码）；
  - Windows：依次探测 `pwsh.exe` → `powershell.exe` → `cmd.exe` 通过 ConPTY 启动。
- **平台抽象边界**：前端业务代码一律经 `app/src/platform/` 调用终端命令，绝不直接导入 `@tauri-apps/*`。

### 2.2 快捷键冲突与焦点边界（决策 2A，ADR 0002）

通过 xterm.js `attachCustomKeyEventHandler` 与 ADR 0002 `dispatcher.ts` 命令表分级协作，明确终端聚焦时的按键归属：

1. **Shell 绝对优先（直接透传至 PTY，不被工作台全局劫持）**：
   - 终端控制键：`Ctrl+C`（`SIGINT`）、`Ctrl+D`（`EOF`）、`Ctrl+Z`（`SIGTSTP`）、`Ctrl+R`（历史搜索）、`Ctrl+A` / `Ctrl+E` / `Ctrl+L`、`Tab`、`Shift+Tab`；
   - **终端聚焦时的 `Esc`**：必须透传给终端（确保 `vim` / `less` / `fzf` 内按 `Esc` 正常工作，绝不被专注模式等全局 `Esc` 拦截器偷走）。
2. **Pica 全局工作台优先**：
   - macOS：`⌘K`（命令面板）、`⌘.`（专注模式）、`⌘\`（侧边栏切换）、`⌘W`（关闭卡片，触发活跃前台进程保护检查）、`⌘,`（偏好设置）、`⌘Q`（退出应用）、`⌃Tab` / `⌃⇧Tab`（调度区切换）、`⌘F`（终端内查找）；
   - Windows / Linux：避免在终端聚焦时用 `Ctrl+W` / `Ctrl+K` 误关卡片或抢占 Shell 键位，复制粘贴走 `Ctrl+Shift+C` / `Ctrl+Shift+V`。
3. **智能复制粘贴**：
   - macOS 下 `⌘C` 在有终端选区时执行复制并清除选区、无选区时不向 PTY 发 `SIGINT`（`Ctrl+C` 专职发中断信号）；`⌘V` 经 Bracketed Paste 安全粘贴至 PTY。

### 2.3 会话保活、输出背压、防幽灵进程、目录与主题联动（决策 3A）

1. **Rust 侧会话持有、调度区保活与 1 MiB 环形缓冲**：
   - PTY 会话由 Rust 后端 `TerminalManager` 持有，前端卡片仅通过 `session_id` 订阅输出与发送输入（ADR 0004 §2.5）；
   - 严格遵守 ADR 0004 §2.4：`category: 'session'` 卡片**永不休眠**；收进调度区时仅隐藏 DOM 保活（切回舞台 0ms 瞬显）；
   - Rust 为每个会话维护 **`1 MiB` 字节环形缓冲**（自动对齐安全 UTF-8 边界截断旧字节），当卡片重新挂载、分屏重排或前端重连时一键回放历史输出；
   - 输出经 Tauri `Channel` 按约 **16 ms 批量合帧**推送给前端，并施加有界通道背压（前端积压未消费时读线程自然减速），防止 `cat` 大文件或 `yes` 等海量输出拖垮 UI 主线程。
2. **三层防幽灵进程强保障（核心硬约束）**：
   - **第一层（正常关闭与退出回收）**：关闭终端卡片或退出应用（含 `ExitRequested` / `RunEvent::Exit` / `Drop` 兜底）时，Rust 向子进程所属整棵进程组（Unix `-pgid`）发送 `SIGHUP` → 等待最多 `300 ms` → 仍存活则升级 `SIGTERM` / `SIGKILL` 并执行 `waitpid` 彻底回收，确保零僵尸进程（`defunct`）与零孤儿后台任务残留；
   - **第二层（POSIX 内核级断联信号）**：关闭 PTY master fd 时内核自动向控制终端前台进程组投递 `SIGHUP`；Linux 平台额外在子进程 `pre_exec` 设置 `PR_SET_PDEATHSIG(SIGTERM)`，确保即便主进程异常崩溃（`SIGKILL`），内核仍立即终止子进程；
   - **第三层（Windows Job Object 内核级回收）**：Windows 下将 ConPTY 子进程绑定至带 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 标志的 Win32 Job Object，主进程任何形式退出或句柄关闭时由 Windows 内核自动终止整棵进程树。
   - **前台活跃任务检测与关闭保护**：Unix 通过 `tcgetpgrp(master_fd)` 对比 shell 自身 `pgid`（Windows 检测 Job Object 活跃进程数）判定是否存在正在运行的前台子进程（如 `cargo build`、`vim`、`ssh`）。空闲 shell 关闭卡片直接静默回收；存在活跃前台任务时弹应用内确认框，防止误关中断长任务。
   - **已退出会话保留与不跨重启复活**：用户在 shell 中主动执行 `exit` 后，卡片保留最后输出并在顶部显示退出码横幅及「重新启动 / 关闭」按钮；应用完全重启后**不自动复活**旧本地终端进程（避免重启后出现幽灵 shell）。
3. **默认工作目录 `cwd` 解析优先级**：
   - 新建本地终端时按顺序解析默认 `cwd`：**当前聚焦文档所在目录 → 当前打开的工作区根目录 → 用户 `$HOME`**（目标目录不存在或不可访问时自动向下回退）。
4. **四套主题实时跟随**：
   - 在 `app/src/tokens.css` 中为暖纸浅、暖纸深、素白（Pure White）、曜黑（True Black）四套主题成对定义终端前景色、背景色、光标、选区与完整 ANSI 16 色变量，纳入 `app/src/tokens.test.ts` 对比度自动化守卫；主题切换时实时热更新所有已挂载终端的 `term.options.theme`，无需重启会话。
5. **侧边栏「会话」面板**：
   - 按 UI 设计规格 §6.4 新增精简版侧边栏「会话」面板：仅展示当前运行中/已退出的本地终端列表（状态点、标题/当前目录、所在位置「舞台 / 调度区」、点击跳转聚焦、关闭按钮）与「新建本地终端」按钮，**不包含**任何 SSH 配置区。

### 2.4 文档 ↔ 终端双向交互安全边界（决策 4A）

1. **Markdown 代码块「发送到终端」**（接入 `#60` `codeBlock.ts` 标题条，默认发往最近活跃的运行中本地终端；若无运行中终端则自动新建一个并等待就绪后填入）：
   - **单行代码（4A 最安全策略）**：仅将命令文本填入终端当前提示符，**不自动追加 `\r` 执行**；同时聚焦目标终端卡片，由用户核对后按一下 `Enter` 执行；
   - **多行代码块（4A 最安全策略）**：先弹出应用内确认对话框（清晰展示前几行预览与总行数），用户确认后再通过 **Bracketed Paste（`\x1b[200~...\x1b[201~`）** 粘贴至终端且**绝不自动追加回车执行**，杜绝误触代码块直接运行高危/破坏性命令。
2. **终端选中输出「插入到 Markdown」**：
   - 终端选区浮条与命令面板提供「插入到 Markdown」动作，复用外壳服务 `insertIntoLastMarkdownCard`（支持从调度区自动唤回最近 Markdown 卡片，单步 `⌘Z` 撤销）；无已打开 Markdown 卡片时弹出 `role="status"` 提示；
   - 插入前经纯函数剥离全部 ANSI CSI/OSC 转义序列与控制字符，按输出内容中的最大连续反引号长度动态升阶围栏（至少 ```` ``` ````）包裹为标准代码块。

## 3. 放弃的方案

- **决策 1B（默认启用 `@xterm/addon-webgl`）**：虽然极端刷屏帧率略高，但在 macOS `WKWebView` 下受限于活跃 WebGL 上下文数量上限与 CJK 字形图集显存膨胀，且需额外维护 context loss 降级与调度区释放状态机；内置 DOM 渲染器更稳健且内存更可控。
- **决策 4B（单行代码块发送时自动补 `\r` 立即执行）**：虽减少一次回车，但误点文档内包含 `rm` / `git reset` / 生产运维命令的单行代码块会立即生效，安全风险不可接受。
- **v0.7 内置 SSH 客户端（`russh`）**：涉及密钥/口令、主机指纹、`ProxyJump` 与 `known_hosts` 管理，复杂度高且非写作主干阻塞项；延后至 v1.0 之后，当前直接通过本地终端运行系统 `ssh` 覆盖全部需求。

## 4. 代价与风险

- **平台差异与三平台测试**：Unix PTY 进程组信号（`tcgetpgrp` / `-pgid` / `PR_SET_PDEATHSIG`）与 Windows ConPTY + Job Object 属于平台特定系统调用，必须通过跨平台封装模块与三平台 CI（macOS / Linux / Windows）持续验证。
- **中文输入法（IME）与宽字符渲染**：`WKWebView` 下 xterm.js DOM 渲染器配合中文拼音 IME 组字与 `vim` / `tmux` 场景需真机逐项验证并写入 `docs/manual-test-plan.md`。
- **新增依赖与包体积**：引入 `portable-pty`（Rust）与 `@xterm/*`（前端动态懒加载分块），需在 Task 5 Release 实测中核验冷启动零退化与安装包增量，并将实测数据记入 `docs/roadmap.md` §4。

## 5. 实施拆解（挂父任务 `#45`）

1. **Task 1（M）**：Rust PTY 会话服务（`portable-pty = "=0.9.0"`、`1 MiB` 环形缓冲、~16ms 批量 `Channel` + 背压、前台子进程检测、三层防幽灵进程强保障、关闭/异常断联防僵尸集成测试、`src/platform/` 抽象桥接与三平台 CI）；
2. **Task 2（M，依赖 T1）**：懒加载 `terminal` 模块与 xterm.js 卡片（1A DOM 渲染器、2A 快捷键分级隔离含 `Esc` 透传、3A 四套主题 ANSI 16 色联动、调度区保活、活跃进程关闭确认与已退出横幅）；
3. **Task 3（S，依赖 T2，可与 T4 并行）**：侧边栏「会话」面板（仅本地终端）、命令面板「新建终端」与默认 `cwd` 联动；
4. **Task 4（M，依赖 T2，可与 T3 并行）**：Markdown 代码块「发送到终端」（4A 安全策略 + Bracketed Paste）与终端选区「插入到 Markdown」（剥离 ANSI + 动态围栏）；
5. **Task 5（S，依赖 T3 & T4）**：v0.7 综合验收（CJK/中文 IME/`vim` `Esc`/大输出背压/防僵尸回归）、`docs/manual-test-plan.md`、全链路真机验收登记 `#101` 与 macOS Release 性能复测追加 `docs/roadmap.md` §4。
