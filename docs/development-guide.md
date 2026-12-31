# 开发规约

日期：2026-12-05  
适用范围：`app/` 中的全部开发工作，包括人和 AI agent。  
上位文档：[ADR 0001：产品定位与桌面技术栈](adr/0001-desktop-stack-and-product-direction.md)。本规约和 ADR 冲突时，以 ADR 为准。

## 1. 开始之前

新加入的开发者按这个顺序阅读：

1. [ADR 0001](adr/0001-desktop-stack-and-product-direction.md)：产品是什么、为什么这样选型、性能预算。
2. 本文。
3. [路线图](roadmap.md)：现在在做什么、接下来做什么。
4. 和手头任务相关的行为规格：R03 到 R10，以及 `spec/` 和 `fixtures/`。
5. 做界面相关的工作时，阅读 [工作台 UI 设计规格](workbench-ui-design.md)。

仓库里标注了"已被取代"或"实现已冻结"的文档只作为历史记录，不作为实现依据。

## 2. 仓库结构与边界

| 目录 | 状态 | 规则 |
|---|---|---|
| `app/` | 正在开发 | 所有新代码都写在这里 |
| `docs/`、`spec/`、`fixtures/`、`evidence/` | 有效 | 行为规格和实测数据，是编辑器的验收标准 |
| `design/` | 有效 | UI 交互原型，只用于设计参考 |
| `prototype/` | 冻结 | 只作为行为参考，可以从中挑选代码复用，但不再修改 |
| `core/`、`platform/` | 归档 | 不再修改 |
| `experiments/` | 历史 | Typora 行为探测脚本，含硬编码路径，运行前先阅读 |

**洁净室边界**：不复制 Typora 的代码、主题、图标、文字资源、授权或激活逻辑。只依据行为规格，独立编写实现。

## 3. 环境与命令

需要的环境：macOS 13 及以上、Xcode Command Line Tools、Node 26 和 npm 12、Rust stable（`app/src-tauri/Cargo.toml` 里声明的最低版本是 1.86）。

```sh
cd app
npm install
npm run dev                      # 浏览器里跑前端，使用内存中的示例文档
npm run tauri dev                # 开发版桌面应用
npm run lint                     # oxlint
npm test                         # vitest
npm run build                    # tsc 类型检查 + vite 构建
npm run tauri build -- --debug   # 打包调试版 .app
npm run gen-fixtures             # 生成 fixtures-perf/ 下的 1MB、10MB 测试文档

cd src-tauri
cargo fmt
cargo clippy --all-targets       # 必须零警告
cargo test
```

开发用的环境变量（只在开发时使用）：

| 变量 | 作用 |
|---|---|
| `WORKBENCH_OPEN=<路径>` | 启动时直接打开这个文件 |
| `WORKBENCH_BENCH=1` | 打开文件后运行打字基准测试，结果输出到控制台和状态栏 |
| `WORKBENCH_DEBUG_CMDS=1` | 在状态栏显示每个命令的触发来源（菜单、编辑器、窗口监听）和次数 |

用户快捷键文件在 `~/Library/Application Support/dev.workbench.app/keybindings.json`，也可以从菜单"视图 → Open Keybindings File"打开。

## 4. 架构规则

### 4.1 分层

```text
src-tauri/           Rust：文件、权限、索引、终端、SSH 等系统能力
src/platform/        平台抽象：前端访问系统能力的唯一入口
src/commands/        命令注册表和快捷键系统（见 4.4）
src/modules/<名称>/  各个模块：markdown，以后还有 pdf、terminal 等
src/shell/           工作台外壳：卡片、调度区、侧边栏（v0.3 建立）
src/perf/            性能测量工具
```

- **业务代码只能从 `src/platform/` 访问系统能力**，不能直接引用 `@tauri-apps/*`。这样前端才能在浏览器和单元测试里运行，以后也能替换桌面壳。
- **模块之间不直接互相引用。** 模块需要协作时，通过命令、事件或共享服务进行。
- **模块按需加载。** 启动时只加载编辑器。

### 4.2 编辑器

- **CodeMirror 的文档内容就是 Markdown 原文。** 不允许引入第二份文本模型或结构树来表示文档内容。
- **混合模式只用装饰来实现。** 装饰的计算写成纯函数（参照 `src/modules/markdown/hybrid.ts`），在 Node 里做单元测试，再由视图插件包一层。
- **装饰只计算可见区域**（`view.visibleRanges`），语法树只遍历需要的范围。
- **输入法组字期间不重新计算装饰**，只把现有装饰随文本变化平移，组字结束后再重新计算。不要删掉这段保护。
- **不要对隐藏的语法符号使用 `atomicRanges`**，光标必须能逐个走过这些符号。
- **改变编辑行为时，在提交说明里注明依据的规格条目**（比如 R05 的某条规则）。没有规格依据的行为改动，先补规格，或者写清楚是有意和 Typora 不同。

### 4.3 React

- React 只负责界面外壳，比如状态栏、侧边栏、对话框。编辑器的状态由 CodeMirror 管理，不放进 React 的状态里。
- 编辑器的变化只能以节流或防抖后的方式通知 React。全局状态放在 `src/store.ts` 这类外部存储里，值没有变化时不触发重新渲染。

### 4.4 命令与快捷键

- **所有用户操作都先注册成命令**，命令包括 id、标题、执行函数和生效范围（全局，或者某张卡片、某个模块内部）。菜单、快捷键、命令面板都只触发命令，不直接写处理逻辑。
- **不允许在代码里写死快捷键**，包括 `keydown` 监听和 CodeMirror 的 `keymap.of` 里的组合键。快捷键统一从快捷键表读取：表里有默认映射，用户的自定义映射覆盖默认值。
- **全局快捷键必须带修饰键**（⌘、⌥、⌃）。单个字母的快捷键只能在某张卡片或某个模块内部生效，比如画图工具里的 V 和 R。
- **原生菜单上显示的快捷键也从同一张表生成**，保证菜单、命令面板、实际行为三者一致。
- 设计见 [ADR 0002](adr/0002-commands-and-keybindings.md)。新增一个操作的步骤：
  1. 在模块的命令文件里注册命令（参照 `src/modules/markdown/commands.ts`），全局命令写在 `src/commands/defaults.ts`；
  2. 需要默认快捷键时，和命令一起提供默认绑定；
  3. 需要出现在菜单里时，加进 `src/menu.ts` 的菜单结构。
- 带菜单快捷键的命令只走原生菜单这一条按键路径，编辑器和窗口监听会跳过这些键，以保证每次只执行一次。
- `src/commands/guard.test.ts` 会检查代码里有没有新增 `keydown` 监听，或者写死的按键绑定。

### 4.5 Rust 后端

- **命令一律用 `async`**，耗时的读写和计算放进 `spawn_blocking`，不能阻塞主线程。例外是菜单这类必须在主线程上执行的界面操作（比如 `set_menu`），它们保持同步，并且不能做读写文件之类的耗时工作。
- **文件权限**：只能读写用户通过对话框授权过的路径（参照 `Grants`）。以后的"打开文件夹"按目录授权，同样经过这套机制。前端不能传任意路径进来读写。
- **保存一律用原子写入**：先写临时文件，`sync_all` 后再替换原文件；保留原文件的权限，遇到符号链接时写到它指向的真实文件。
- 错误信息要带上下文（操作和路径），返回给前端，由前端显示出来，不能吞掉。
- 内容安全策略（`tauri.conf.json` 里的 `csp`）不能设为 `null`，需要放宽时在提交说明里写明原因。

### 文件访问的威胁模型（2026-12-06 负责人确认）

- **要防的对象**：网页视图里运行的代码。文档内容（Markdown 里的原始 HTML、PDF、以后的 EPUB）可能是别人写的；如果网页视图被利用，它也只能调用 Rust 命令，授权检查保证它只能读写用户通过对话框选过的路径。
- **不在防御范围内**：本机上已经以同一用户身份运行、并且能写入工作区的其他程序。比如在"检查授权"和"打开文件"之间，把工作区里的某个目录换成指向别处的符号链接（TOCTOU）。这样的程序本来就能直接读取用户的所有文件，绕过我们的检查得不到额外权限，所以这类残余风险接受，不为它做按平台的额外处理。
- **仍然要做的**：路径先规范化再检查（`canonicalize_strict`），符号链接解析后的真实路径要重新检查授权，不能用文本方式解析 `..`。新增读写文件的 Rust 命令都按这个标准实现。

## 5. 性能规约

性能预算见 ADR 0001 第 6 节，以下做法禁止出现在按键、滚动等高频路径上：

- 把整篇文档转成字符串（`doc.toString()`）或做整篇比较；
- 遍历整棵语法树，或者处理视口以外的内容；
- 每次按键都触发 React 重新渲染；
- 在界面线程上做同步的文件读写，或者重度计算。

需要全文处理的工作（字数统计、索引、"是否已修改"的检查）放在停止输入后的防抖里，或者放进 Worker、Rust 后端。

**改动高频路径时**（编辑器扩展、装饰、状态通知、启动流程），在提交说明或合并请求里附上修改前后的测量值：

1. 启动到可以编辑的时间，看状态栏或控制台里的 `[perf] startup-to-editable`；
2. 打开 `fixtures-perf/1mb.md` 和 `10mb.md` 的时间（`WORKBENCH_OPEN`）；
3. 打字基准的 `typing`（仅编辑器同步 dispatch）与 `paint`（含排版与绘制提交）p50 / p95（`WORKBENCH_BENCH=1`）。

### 5.1 Release 构建基准测量方法（Issue #72）

里程碑收尾验证 ADR 0001 第 6 节性能预算时，在空闲 Apple Silicon macOS 机器上按以下可重复步骤执行：

1. **生成基准文档与 Release 包**：
   ```sh
   cd app
   npm run gen-fixtures                       # 生成 fixtures-perf/{1mb,10mb,blocks-heavy-10mb}.md
   npm run tauri build -- --bundles app       # 产出 app/src-tauri/target/release/bundle/macos/Pica.app
   ```
2. **冷启动、文档打开与打字/绘制延迟**：
   - 运行 `WORKBENCH_DEBUG_CMDS=1 WORKBENCH_OPEN=<文档路径> app/src-tauri/target/release/bundle/macos/Pica.app/Contents/MacOS/workbench` 读取底部 `.wb-perfline` 中的 `startup <ms>`（从 Rust `main()` 启动至首帧 `nextPaint()` 并聚焦编辑器）与 `open <bytes>B <ms>`；冷启动与 1MB / 10MB 打开各测 3 轮取中位数。
   - 追加 `WORKBENCH_BENCH=1` 运行 `app/src/perf/bench.ts`：每帧执行 1 次单字符插入、共 200 帧，同时记录：
     - `typing p50/p95/max`：同步 `EditorView.dispatch()` 耗时；
     - `paint p50/p95/max`：在同一 `requestAnimationFrame` 内通过 `MessageChannel` 投递的 post-rAF 宏任务回读 `performance.now() - t0`，覆盖同步 dispatch + WebKit 样式重算、排版、绘制与帧提交的真实端到端工作耗时；
     - `snap main`：一次真实自动恢复快照的主线程耗时（`doc.toString()` + IPC 同步发送部分）；
     - 分屏模式下追加 `WORKBENCH_MODE=split` 可同时测左源码栏与右混合栏。
3. **空闲 CPU 与多进程内存（含 WebKit 独立进程）**：
   - 使用 `WORKBENCH_DEBUG_CMDS=1 WORKBENCH_OPEN=<文档>`（不开启 `WORKBENCH_BENCH=1`，避免自动打字污染空载态）打开单个文档并静置 4 秒等待首次渲染与语法树稳定；
   - 通过启动前后快照对比识别本次实例派生的全部 WebKit XPC 进程，统计 **4 类进程**：主进程（`workbench` / `Pica`）、`com.apple.WebKit.WebContent`、`com.apple.WebKit.Networking`、`com.apple.WebKit.GPU`（同时记录不含 GPU 的 3 进程小计便于横向对比）；
   - 使用 macOS `proc_pid_rusage(pid, RUSAGE_INFO_V4)` 采样各进程 **Physical Footprint**（`ri_phys_footprint`，与「活动监视器」内存列口径一致，并辅以 `ps` RSS 参考）与连续 5 秒窗口内的 CPU 占用率 `((Δri_user_time + Δri_system_time) / Δwall) * 100%`；
   - 测量 PDF 参考指标时，同样以 `WORKBENCH_DEBUG_CMDS=1 WORKBENCH_OPEN=<pdf 路径>` 记录 `open <ms>`、4 进程 Physical Footprint 与空闲 CPU。
4. **记录归档**：将结果追加到 `docs/roadmap.md` 第 4 节；若有超出 ADR 0001 第 6 节预算的项，分别登记修复 Issue 挂至对应父任务下。

## 6. 测试规约

- **纯逻辑必须有单元测试**：装饰计算、字数统计、快捷键解析、路径授权等。
- **修复缺陷时先写一个能复现问题的测试**，再修复。
- **行为改动要对照规格**：能从 `spec/` 或 `fixtures/` 转成测试用例的，就转成测试用例。
- **下面这些无法自动化的检查，在改动相关代码后手动完成**，并在合并请求里勾选：
  - 中文输入法：在加粗和链接文字里用拼音输入，检查候选框、光标和组字时的显示；
  - 方向键逐个走过隐藏的语法符号；
  - 打开、保存、另存为对话框；
  - 混合模式和源码模式来回切换后，撤销和选区是否正常。
- **完整的界面测试清单**在 [manual-test-plan.md](manual-test-plan.md)：环境准备、开发用环境变量、应用数据位置、按功能编号的用例和汇报格式。新增需要人工验证的界面功能时，把用例补进去。

## 7. 依赖规约

- **只用宽松许可证**：MIT、Apache 2.0、BSD、ISC、CC0-1.0、公有领域（CC0 和公有领域于 2026-12-06 经负责人确认加入）。不使用"源码公开但生产环境需要付费"的库。
  - **已批准的例外**：
    - `elkjs`（2026-12-05，项目负责人确认）：EPL-2.0 或 GPL-3.0-or-later，选用 EPL-2.0，作为 `mermaid` 的传递依赖，只在渲染 ELK 布局的图表时按需加载。分发时必须附带它的许可证声明，并说明源码获取方式。
    - `libgit2`（2026-12-31，项目负责人确认，ADR 0023）：`GPL-2.0-only WITH GCC-exception-2.0`（链接例外），经 Rust `git2` / `libgit2-sys`（`MIT OR Apache-2.0`）静态链接用于本地与远端 Git 集成。分发时须在 `THIRD_PARTY_NOTICES.txt` 附带其许可声明与源码获取方式。
    - 确定项目许可证（ADR 0007）时统一复核上述例外；新增任何例外都要先经负责人确认。
- **锁定确切版本**，优先选发布超过 7 天的版本，提交 `app/package-lock.json` 和 `app/src-tauri/Cargo.lock`。
- 更新依赖后，在 `app/` 下用 `node scripts/gen-third-party-notices.mjs` 从已安装的 npm 包和 Apple 芯片 Mac 对应的 Cargo 本地缓存重新生成 [第三方软件声明](../app/THIRD_PARTY_NOTICES.txt)。检查版本、源码地址及随包许可原文，确认后提交。清单包含可选依赖和构建依赖，实际分发的代码、字体等资源还需逐项核对。
- **依赖装在 `app/` 里。** 不要在仓库根目录执行 `npm install`。
- **npm 12 默认禁止 git 来源的依赖。** 安装失败时，不要通过修改 npm 安全设置来绕过，先找替代版本。
- **新增依赖时，在提交说明里写明用途和许可证**，并优先考虑体积。

## 8. 代码风格

- **TypeScript**：开启严格模式；不加分号，用单引号，两个空格缩进；组件文件用 `PascalCase.tsx`，其他文件用 `camelCase.ts`。格式由 Prettier 强制（`npm run format` / `npm run format:check`，配置在 `app/.prettierrc.json`）；引入格式化的那次全量重排提交记录在 `.git-blame-ignore-revs` 里，不污染 blame。
- **Rust**：`cargo fmt` 加 `cargo clippy` 零警告。
- **注释**：只解释"为什么"，不复述代码在做什么。
- **代码写紧凑**：不为可能永远不会出现的情况做抽象，也不过度处理错误。

## 9. Git 与提交

- **分支**：`main` 始终可以构建。新功能在 `feat/<简述>` 分支上开发，修复在 `fix/<简述>` 分支上，通过合并请求合入。
- **提交信息**：英文祈使句，首字母大写，结尾不加句号，比如 `Add keymap registry`，和现有历史保持一致。正文说明"为什么"，涉及行为改动时注明规格条目，涉及高频路径时附上性能数字。
- **一个提交只做一件事。** 不要把格式调整和功能改动混在一起。
- **不要提交**：`node_modules/`、`dist/`、`src-tauri/target/`、`fixtures-perf/`、`.verify/`。这些都已经写进 `.gitignore`。

### 合并请求的检查清单

- [ ] `npm run lint`、`npm run format:check`、`npm test`、`npm run build` 通过
- [ ] `cargo fmt --check` 通过，`cargo clippy --all-targets` 零警告，`cargo test` 通过
- [ ] 新增的逻辑有测试
- [ ] 改动高频路径时附上性能数字
- [ ] 改动编辑行为时完成第 6 节的手动检查，并注明规格依据
- [ ] 新增依赖时写明用途和许可证
- [ ] 需要时更新了文档（README、AGENTS.md、本规约、路线图）

持续集成在 `.github/workflows/ci.yml`：每次推送 `main` 或发起合并请求时，先由轻量 `changes` 作业通过内置 `git diff --name-only` 判定变更范围，按需并行触发 `linux-frontend-checks`（运行 `lint`、`format:check`、`build`）、`linux-frontend-test`（独占 runner 单独运行 `vitest` 避免 CPU 争抢，与 `linux-frontend-checks` 共用 SHA 锁定的 `actions/cache` 缓存 `app/node_modules`，仅改动 `app/` 非 `app/src-tauri/` 或 `ci.yml` 时运行）与 `linux-rust`（仅改动 `app/src-tauri/` 或 `ci.yml` 时运行，`cargo fmt --check` 前置秒级 fail-fast）；纯文档变更无需触发编译。`workflow_dispatch` 手动触发时始终运行全量 `linux-frontend-checks` + `linux-frontend-test` + `linux-rust`，同时运行 macOS 与 Windows 跨平台作业（Windows 在 checkout 前关闭 `core.autocrlf` 以避免 CRLF 干扰格式检查）。

### 本机 Apple Silicon 一键发版

需要快速验证或在本机复用增量 Cargo 缓存发布 macOS Apple Silicon 版本时，可使用 `app/scripts/release-local.sh`（产物命名、minisign 签名与 `latest.json` 生成逻辑与 `.github/workflows/release.yml` 保持一致）：

```sh
# 仅本机构建、签名并生成 latest.json，不推送 GitHub Release
TAURI_SIGNING_PRIVATE_KEY_FILE=~/.tauri/pica.key \
  app/scripts/release-local.sh --tag v0.10.0-alpha.1 --dry-run

# 构建、签名并发布当前 HEAD 对应 tag 的 GitHub Release（默认不跑测试，可加 --with-tests 或 --draft）
TAURI_SIGNING_PRIVATE_KEY_FILE=~/.tauri/pica.key \
  app/scripts/release-local.sh
```

- 私钥可通过 `TAURI_SIGNING_PRIVATE_KEY` 环境变量或 `TAURI_SIGNING_PRIVATE_KEY_FILE` 指向仓库外的本机私钥文件提供，严禁提交到仓库；可选的 Apple 签名/公证环境变量（`APPLE_CERTIFICATE*`、`APPLE_API_*`）与 `.github/workflows/release.yml` 一致，临时 `.p8` 文件会在退出时自动清理。
- 常用参数：`--tag <vX.Y.Z>`、`--draft`、`--dry-run`、`--with-tests`、`--allow-dirty`、`--help`。

## 10. 文档规约

- **需要写 ADR 的情况**：影响架构、技术栈、数据格式（包括用户可见的配置文件格式，比如快捷键表）或许可证的决定。ADR 放在 `docs/adr/NNNN-简述.md`，一页以内，写清背景、决定、放弃的方案和代价，由项目负责人确认后再实施。
- **语言**：面向团队的文档用中文；`AGENTS.md`、代码注释、提交信息用英文。
- **文档跟着代码走**：改了命令、目录、开发流程，就同步改 README、`AGENTS.md` 和本规约。

## 11. AI agent 协作规约

这个仓库之前出现过 agent 自行决定技术路线、产出大量验证文档、主线却没有进展的情况，所以对 agent 有额外的要求：

- **agent 不能自行做出 ADR 级别的决定。** 遇到这类问题时停下来，写出选项和建议，交给负责人决定。
- **工作按路线图里的任务进行。** 每个任务有明确的验收标准，完成就停，不能自行扩展成一连串的"阶段"或"关卡"。
- **验证实验必须限定时间，并且要回答一个具体的问题**，结论写进对应的 ADR 或路线图，而不是产出新的证据矩阵文档。
- **agent 的改动必须经过人工审查才能合入。** agent 提交的说明要列出：改了什么、怎么验证的、哪些没能验证。
- **agent 不能为了让构建或测试通过而修改安全设置**（npm 安全设置、CSP、文件权限检查）。

### 规划者与开发者分工（2026-12-06 负责人确认）

- **规划和审查**：写 ADR 草案、把确认后的设计拆成任务、审查合并请求。
- **开发**：由其他 agent（目前是 Gemini）按任务实现。
- **任务**放在 GitHub Issues，使用 `.github/ISSUE_TEMPLATE/task.md` 模板，写明范围、不做的内容、验收标准、必须有的测试和验证方法。Issue 归属到对应里程碑。
- **每个 Issue 一个分支、一个合并请求**，合并请求写 `Closes #N` 并填完模板。CI 通过、审查通过后才合并；开发者不合并自己的合并请求，也不直接推送到 `main`。
- **计划近详远略**：当前里程碑写完整的 ADR 和详细任务；下一个里程碑写 ADR 草案和粗略任务；更远的模块只保留一页概要（`docs/future-modules.md`），到时候再细化。
- 审查重点：架构边界（ADR）、安全（文件授权、Rust 命令、HTML 过滤、CSP）、性能预算、依赖许可证、测试是否覆盖验收标准。审查的完整步骤、清单和合并规则见 [审查规则](review-guide.md)。

## 12. 完成的定义

一个任务满足下面所有条件，才算完成：

1. 达到任务的验收标准；
2. 合并请求检查清单全部完成；
3. 没有引入新的写死快捷键、高频路径上的全文处理，也没有绕过 `src/platform/` 的调用；
4. 文档已经同步更新。
