# ADR 0018：SSH 远程终端会话（系统 `ssh` 复用、只读配置发现与远端安全边界）

日期：2026-12-23  
状态：已接受（负责人批准 `1A + 2A + 3A`；**零新增 Rust/npm 依赖、零放宽主窗口 CSP**）  
相关：[ADR 0001](0001-desktop-stack-and-product-direction.md)（性能与安全底线）；[ADR 0002](0002-commands-and-keybindings.md)（命令与快捷键分级隔离）；[ADR 0004](0004-modules-and-cards.md)（`category: 'session'` 永不休眠、系统资源由 Rust 持有）；[ADR 0010](0010-terminal-and-ssh.md)（v0.7 本地终端基座与 4A 代码块安全策略）；[UI 设计规格](../workbench-ui-design.md) 第 6.4、7.1 节；[路线图](../roadmap.md)

## 1. 背景

ADR 0010（v0.7）落地了基于 `portable-pty` + `@xterm/xterm` 的本地终端卡片、三层防幽灵进程保障与文档代码块安全联动，并曾将 SSH 会话支持暂置于 v1.0 之后。随着日常写作与运维联调的推进，负责人决定提前补齐「在工作台内直接创建与管理 SSH 远程终端会话」的能力。

本 ADR 约束 SSH 远程终端会话的架构、安全边界与产品范围，核心原则是**完全复用 ADR 0010 既有的 PTY/xterm.js 基座与三层防幽灵进程保障**，不引入内置 SSH 协议栈依赖，不接触任何用户密码或私钥，并将 `~/.ssh/config` 只读访问纳入显式白名单审计边界。

## 2. 决定

负责人于 2026-12-23 确认采用 **`1A + 2A + 3A`** 组合方案，**零新增 Rust/npm 依赖、零放宽主窗口 CSP**。

### 2.1 传输层、认证与进程安全架构（决策 1A）

1. **直接复用系统 OpenSSH 客户端与既有 PTY 管线**：
   - Rust 后端通过既有 `portable-pty` 与 `spawn_pty_command(ShellCommandSpec { program, args, ... })` 直接拉起系统 `ssh` 可执行文件，**严禁通过 `/bin/sh -c`、PowerShell 或任何字符串拼接壳层执行命令**；
   - 完整继承 ADR 0010 §2.3 的全部运行时保障：`1 MiB` `ByteRingBuffer` 环形历史缓冲、~16 ms / 64 KiB 批量 `Channel` 输出合帧与有界背压、三层防幽灵进程回收（Unix `-pgid` `SIGHUP → SIGTERM/SIGKILL` + `waitpid`、`FD_CLOEXEC`、Linux `PR_SET_PDEATHSIG(SIGTERM)`、Windows Job Object `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`）。
2. **严格参数数组与防选项注入校验（Rust 侧硬门禁）**：
   - **配置别名模式**（来自 `~/.ssh/config`）：固定参数数组 `["ssh", "--", alias]`；
   - **直连 / 书签模式**：固定参数数组 `["ssh", ...(["-p", port] 若指定), "--", user ? "${user}@${host}" : host]`；
   - Rust 侧对 `alias`、`host`、`user`、`port` 执行严格白名单校验：
     - 拒绝空字符串、以 `-` 开头（彻底阻断 OpenSSH 选项注入）、包含任何空白字符（空格、`\t`、`\r`、`\n`）、ASCII 控制字符（`< 0x20` 或 `0x7f`）或 NUL（`\0`）；
     - 直连模式下 `user` 与 `host` 不得包含 `@`；`port` 必须为有效整数 `1..=65535`；
     - **绝不接受或透传**前端传入的任意原始 SSH 标志（如 `-o`、`-i`、`-F`、`-L`、`-R`、`-D`、`ProxyCommand` 等）。
3. **零凭据留存与完整原生 OpenSSH 能力**：
   - 原生继承用户环境中的 `ssh-agent`、FIDO2 / 硬件安全密钥、`ProxyJump` 跳板、`known_hosts` 主机指纹校验与交互式密码/密钥口令输入（全部在 PTY 终端流中由系统 `ssh` 原生完成）；
   - Pica 前后端永不采集、不缓存、不落盘任何密码、口令或私钥内容。
4. **`ssh` 可执行文件探测与友好错误**：
   - 按 `PATH` 探测 `ssh`（Unix 兜底 `/usr/bin/ssh`，Windows 兜底 `%SystemRoot%\System32\OpenSSH\ssh.exe`）；若系统未安装 OpenSSH 客户端，返回明确可读错误，不崩溃。
5. **活跃会话判定与 IPC 模型向后兼容扩展**：
   - `TerminalSessionInfo` 扩展 `sessionKind: 'local' | 'ssh'` 与可选 `sshTarget` 展示元数据（`{ kind: 'alias' | 'direct', label, alias?, host?, user?, port? }`）；
   - 由于 SSH 会话的直接子进程即 `ssh` 本身，当 `sessionKind === 'ssh'` 且 `running === true` 时，`terminal_has_foreground_process` 固定返回 `{ hasForegroundProcess: true, processName: "ssh" }`（确保活跃 SSH 关闭必弹确认）；连接断开退出（`running === false`）后返回 `false`，允许静默关闭。

### 2.2 主机发现、`~/.ssh/config` 只读边界与无密书签存储（决策 2A）

1. **`~/.ssh/config` 显式只读白名单（ADR 0018 授权例外）**：
   - 新增 Rust 命令 `ssh_list_config_hosts()`，仅以**只读**方式读取 `$HOME/.ssh/config`（文件不存在时静默返回空数组，绝不创建或修改 `~/.ssh/config`）；
   - **`Include` 递归安全护栏**：
     - 解析后的目标路径经规范化（`canonicalize`）必须严格位于 `$HOME/.ssh/` 目录内（拒绝 `..` 越界与指向 `~/.ssh/` 外部的符号链接）；
     - 最大递归深度 `≤ 4`、基于规范路径集合防止循环 `Include`、总读取字节上限 **`1 MiB`**、返回主机数上限 `512`；
   - **字段最小化提取**：仅解析非通配符（跳过含 `*`、`?`、`!` 的模式，忽略 `Match` 块）的 `Host` 别名，以及可选 `HostName`、`User`、`Port` 展示元数据；
   - **绝对禁止读取**：永不打开或读取任何私钥文件（`id_*`、`*.pem`、`IdentityFile` 指向路径）、`known_hosts` 或 `authorized_keys`。
2. **应用内无密 SSH 书签（`ssh-hosts.json`）**：
   - 用户可通过「新建 SSH 连接…」弹窗输入 `user@host[:port]`（或主机与可选用户名/端口）立即发起直连会话，并可选择保存为无密书签；
   - 书签以原子写入（临时文件 + rename）存放在应用配置目录 `<app_config_dir>/ssh-hosts.json`，Unix 权限固定 `0600`（与 ADR 0002 / 0003 一致）；
   - JSON 结构固定为 `{ version: 1, hosts: [{ id, name, host, user?, port? }] }`，**严禁包含密码、私钥路径或原始 SSH 参数字段**，写入前执行与 §2.1 相同的严格校验；
   - 提供 `ssh_list_saved_hosts`、`ssh_save_host`、`ssh_delete_host` 三个 Rust 命令，前端业务代码一律通过 `app/src/platform/{types,tauri,browser}.ts` 抽象访问，绝不直接导入 `@tauri-apps/*`。

### 2.3 会话视觉区分、生命周期与代码块发送安全边界（决策 3A）

1. **复用 `TerminalCard` 与显著远端标识**：
   - 复用既有按需懒加载 `TerminalCard`（`kind: 'terminal'`，`category: 'session'`，遵守 ADR 0004 §2.4 收进调度区**永不休眠**、零冷启动开销）；
   - `sessionKind === 'ssh'` 的卡片与侧边栏会话条目使用独立远端图标（`Server`）、强调色 `SSH` 徽标与目标主机名，一眼区分本地终端与远端会话；四套主题（暖纸浅/深、素白、曜黑）对比度均纳入 `tokens.css` 语义变量。
2. **连接生命周期与安全默认**：
   - **活跃关闭保护**：活跃 SSH 会话关闭卡片时必弹应用内确认框；
   - **断开保留与一键重连**：SSH 断开或退出后保留 `1 MiB` 环形缓冲中的最后输出，在卡片顶部显示退出码横幅及「重新连接 / 关闭」操作（「重新连接」复用该卡 `sshTarget` 新建干净的 SSH PTY 会话）；
   - **重启绝不自动重连**：`session.json` 不持久化也不在应用重启时自动复活 SSH 会话，避免无人值守自动发起远端连接或意外弹出硬件密钥/口令提示。
3. **侧边栏「会话」面板与命令面板（UI 规格 §6.4、§7.1）**：
   - 侧边栏「会话」面板保留顶部「运行中」列表（同列本地与 SSH 会话，清晰区分图标/徽标）并补齐「SSH 配置」区：分组展示 `~/.ssh/config`（只读标识，点击直连）与已保存无密书签（点击直连，支持编辑/删除），底部提供「新建 SSH 连接…」入口；
   - 命令面板（`⌘K`）新增「远程」分组，支持英文与拼音关键词（`ssh`、`yuancheng`）快速唤起「新建 SSH 连接…」或一键连接已列出的 SSH 主机。
4. **Markdown 代码块发往 SSH 的安全增强（继承并强化 ADR 0010 §2.4 4A）**：
   - 严格保持 ADR 0010 4A 底线：单行发送**绝不自动追加 `\r`**；多行发送**先确认后经 Bracketed Paste（`\x1b[200~...\x1b[201~`）填入且绝不自动执行**；
   - 当目标会话为 `sessionKind === 'ssh'` 时：
     - **单行发送**：底部提示条（`role="status"`）明确标出远端目标主机名（如「已填入 SSH 终端 `prod-web`，按 Enter 执行」/ `Inserted into SSH terminal prod-web — press Enter to run`）；
     - **多行发送**：确认对话框顶部以醒目警示样式标出 **`目标：远端 SSH — <host>`**（英文 `Target: Remote SSH — <host>`），防止运维/写作时误将命令发往生产主机。

## 3. 明确非目标（Non-Goals）

本 ADR 明确不做以下功能，避免范围膨胀与安全面失控：

- 不内置 `russh` 或自实现 SSH 协议栈；
- 不做 SFTP / SCP 图形化文件浏览器或文件传输面板；
- 不做密码保险库、密钥管理、私钥读取或自动填充口令；
- 不做图形化端口转发（`-L`/`-R`/`-D`）配置，不透传任意 `-o` 选项；
- 不自动编辑或写回用户的 `~/.ssh/config`。

## 4. 放弃的方案

- **决策 1B（引入 Rust `russh` 内置 SSH 客户端）**：需新增大量加密与协议传递依赖，并重造主机指纹弹窗、`ProxyJump`、`ssh-agent`、FIDO2 与交互式认证状态机，维护成本与安全审计面远高于直接复用系统 OpenSSH。
- **决策 2B（仅支持手动输入与书签，不读取 `~/.ssh/config`）**：虽然零接触 `~/.ssh/`，但重度 SSH 用户需要把已有配置逐条重复录入，日常体验割裂；通过严格白名单、`Include` 越界/防环护栏与零私钥读取，2A 在安全与体验间取得最佳平衡。
- **决策 3B（彻底禁止 Markdown 代码块发送到 SSH 终端）**：虽更保守，但削弱了技术写作者/运维人员对照 Runbook 笔记安全发送命令的核心工作流；通过保留 4A 不自动执行底线并醒目标注远端主机名，风险已充分受控。

## 5. 代价与风险

- **OpenSSH 客户端可用性差异**：macOS 与主流 Linux 默认自带 OpenSSH；Windows 10/11 通常内置 `System32\OpenSSH\ssh.exe` 但可能被裁剪，需做好可执行文件探测与清晰提示，并在三平台 CI 中覆盖参数校验、配置解析与进程清理测试。
- **`~/.ssh/config` 语法边界**：OpenSSH 配置支持 `Include`、多别名 `Host a b`、`=` 与空白分隔、引号与注释等语法；解析器须以纯 Rust 单元测试覆盖通配符过滤、`Match` 跳过、路径越界/符号链接逃逸、循环 `Include` 与大文件上限。
- **多任务并发与安全提示可见性**：需在真实 macOS `Pica.app`（四套主题）下目视核验 SSH 徽标区分、断开重连横幅与多行代码块发往 SSH 的远端警示清晰度，并记录至 `docs/manual-test-plan.md` 与 `#101`。

## 6. 实施拆解

按 S/M 粒度拆为 3 项顺序任务（均为零新增依赖、零 CSP 变更）：

1. **Task 1（M）— Rust SSH PTY 启动、`~/.ssh/config` 只读解析、无密书签与平台桥接（含三平台 CI）**：
   - 扩展 `app/src-tauri/src/terminal/mod.rs` 支持 `sessionKind: 'local' | 'ssh'`、严格防选项注入 `ssh` argv 构造、活跃 SSH `has_foreground_process === true`、`ssh` 探测与友好报错；
   - 新增 `app/src-tauri/src/terminal/ssh_config.rs`（只读 `$HOME/.ssh/config` 解析、通配/`Match` 过滤、`Include` 越界/深度/防环/1 MiB 守卫）与 `ssh-hosts.json`（`0600` 原子写无密书签 CRUD）；
   - 更新 `app/src/platform/{types,tauri,browser}.ts` 平台抽象与全量 Rust 单测/防注入测试，并跑通三平台 CI。
2. **Task 2（M，依赖 T1）— 前端 SSH 卡片视觉区分、侧边栏「会话」SSH 区、新建连接弹窗与命令面板**：
   - `TerminalCard` 适配 `sessionKind: 'ssh'`（远端图标、SSH 徽标、主机标题、断开重连横幅、重启不自动重连）；
   - 侧边栏「会话」面板新增「SSH 配置」区（`~/.ssh/config` 只读项 + 可增删无密书签 +「新建 SSH 连接…」应用内弹窗）；接入 `⌘K` 命令面板「远程」分组。
3. **Task 3（S，依赖 T2）— 代码块发往 SSH 远端目标警示、`docs/manual-test-plan.md` `### AZ.` 与真机验证**：
   - 升级 `CardManager.sendToTerminal` 远端 SSH 目标识别与醒目警示（单行提示远端主机名、多行确认框突出标注远端 SSH 目标，严格保持 4A 不补 `\r`）；
   - 补齐自动化单测、`docs/manual-test-plan.md` `### AZ.` 与 macOS Debug `Pica.app` 真机验证登记 `#101`。
