# ADR 0023：Git 版本控制集成（嵌入式 `git2` / `libgit2`、侧栏 Git 面板与并排 Diff 卡片）

日期：2026-12-31  
状态：已接受（负责人批准内嵌 `git2` / `libgit2` 及对应 `GPL-2.0-only WITH GCC-exception-2.0` 链接例外，按一期 → 二期演进；**零新增 npm 依赖、零放宽主窗口 CSP**）  
相关：[ADR 0001](0001-desktop-stack-and-product-direction.md)（单文本模型与性能预算）；[ADR 0002](0002-commands-and-keybindings.md)（命令与快捷键隔离）；[ADR 0004](0004-modules-and-cards.md)（懒加载工具卡片接口）；[Issue #318](https://github.com/Ergou-ren/typora-reverse-engineering/issues/318)

## 1. 背景

技术写作者在 Pica 中以本地文件夹作为文档库日常编写 Markdown、思维导图、画图与表格，天然依赖 Git 进行版本提交、差异审阅、分支切换与远端同步。此前用户必须切回外部终端或独立 Git 客户端查看修改、暂存、提交与对比差异，上下文切换成本高；同时，若直接调用系统 `git` 命令行，会引入不同平台/版本 `git` 可执行文件缺失、PATH 差异、locale 输出解析脆弱与 shell 注入面等问题。

因此，需要在不引入外部 `git` 二进制依赖、不削弱工作区路径授权边界、不影响冷启动与打字性能预算的前提下，在 Pica 内建原生的 Git 版本控制能力。

## 2. 决定

采用 **Rust 后端内嵌 `git2`（静态链接 vendored `libgit2`）** 方案，前端零新增 npm 依赖，按两期交付：

- **一期（Issue #318）**：核心本地仓库管理与远端同步（初始化、状态、暂存/取消暂存、放弃更改、提交/Amend、分支切换与新建、Fetch/Pull/Push）、侧栏 Git 面板（方案 3 v2 树/列表双模式 + 风格 1 柔雾 C1 提交栏 + 空态 C）、文件树状态微标（`M`/`U`/`A`/`D` 与折叠目录脏点），以及按需懒加载的主舞台默认并排 Diff 卡片（`git-diff`）；
- **二期（后续规划）**：提交历史浏览、Stash 储藏、逐块（Hunk）级暂存、行内 Blame 与合并冲突三栏解析。

### 2.1 依赖与许可证例外（已获负责人批准）

- Rust 后端锁定引入 `git2 = "=0.22.0"`（`MIT OR Apache-2.0`，发布超 7 天），启用 `default-features = false` 与 `features = ["https", "ssh", "vendored-libgit2"]`（Unix 目标附加 `vendored-openssl`；Windows 沿用原生 WinHTTP / WinCNG），实现全平台开箱即用、零系统 `git`/`libgit2-dev`/`libssl-dev` 依赖。
- 其传递绑定的底层 C 库 `libgit2`（经 `libgit2-sys`）采用 **`GPL-2.0-only WITH GCC-exception-2.0`**（链接例外）。项目负责人已于 2026-12-31 明确批准该许可证例外，记录于 `docs/development-guide.md` §7、`AGENTS.md` 与 `app/THIRD_PARTY_NOTICES.txt`；确定项目最终许可证（ADR 0007）时复核其声明文本与源码获取说明。
- 前端严格 **零新增 npm 依赖**、**零放宽 `tauri.conf.json` CSP**。

### 2.2 路径授权与安全边界

- **严格 `check_grant` + `Repository::open`**：每一条 Rust Git 命令在触碰磁盘前，必须先对 `workspace_root` 执行 `check_grant(&grants, ...)`，并严格使用 `git2::Repository::open(&granted_root)`（**严禁使用 `Repository::discover` 向上遍历父目录**，杜绝突破已授权工作区边界读取上层目录的 `.git` 仓库）。
- **路径穿越与符号链接防护**：`git_stage`、`git_unstage`、`git_discard`、`git_file_diff` 传入的相对路径均禁止绝对路径、`..` 分段与空字节；`git_discard` 删除未跟踪文件前额外校验规范化路径仍处于已授权工作区内。
- **异步非阻塞执行**：所有 `git2` I/O 与网络操作统一在 `tauri::async_runtime::spawn_blocking` 中执行，绝不阻塞主线程或编辑器打字。
- **远端认证安全上限**：`git_fetch` / `git_pull` / `git_push` 的 `RemoteCallbacks::credentials` 依次支持 SSH Agent、`~/.ssh` 默认密钥与 Git HTTPS 凭据助手，**严格限制最多 3 次认证重试**以防止凭据失败时死循环，且严禁将任何密钥、口令或凭据原文写入日志或错误字符串。
- **非破坏性 Pull**：`git_pull` 仅执行安全的 Fast-Forward 推进；当工作区存在未提交冲突或远端分支分叉时返回明确可操作的错误提示，绝不静默丢弃或覆写用户改动。
- **Diff 二进制与大文件护栏**：`git_file_diff` 自动识别二进制文件与超大文本文件（超过体积/行数上限时返回结构化标记与说明），防止超大 Diff 阻塞前端渲染。

### 2.3 前端模块边界与性能隔离

- 所有 Git IPC 能力严格经 `app/src/platform/`（`types.ts`、`tauri.ts`、`browser.ts`）暴露，业务代码不直接导入 `@tauri-apps/*`。
- 状态刷新严格采用**事件驱动 + 防抖**（响应工作区文件变更 `onFsChanged` 与 Git 操作完成），**零逐键处理**，守住 ADR 0001 §6 10MB 打字 p95 ≤ 16ms 预算。
- 主舞台差异卡片 `git-diff` 注册为 `app/src/shell/modules.ts` 懒加载工具模块（`app/src/modules/git/`），首次点击变动文件打开 Diff 时才按需加载，冷启动零膨胀；所有 Git 快捷命令经 ADR 0002 注册表接入，零全局 `window` `keydown` 监听。

## 3. 放弃的方案

- **调用系统 `git` CLI**：依赖用户环境安装 `git`（Windows 常缺失或路径不统一），且需解析受 locale 与配置影响的 CLI 文本输出，存在命令参数注入与进程频繁派生开销，故放弃。
- **纯前端 JS 实现（`isomorphic-git`）**：无法复用本机 SSH Agent / Git Credential Helper，大仓性能弱且增加前端主包体积，故放弃。

## 4. 后果

- **正面**：零系统 `git` 依赖、全平台一致的结构化状态与字级并排 Diff、严格遵守 Pica 工作区授权模型、前端零新增依赖且 Diff 卡片按需懒加载。
- **权衡**：静态链接 vendored `libgit2` 会略增 Rust 首次编译时间与二进制体积，但通过 CI Cargo 缓存与 `lto = "thin"` 保持可控；且 `libgit2` 需在 `THIRD_PARTY_NOTICES.txt` 中随包附带许可声明。
