# ADR 0014：macOS 自动发布与客户端 OTA 更新

日期：2026-12-14  
状态：已接受（负责人 2026-12-14 确认）  
相关：[ADR 0001](0001-desktop-stack-and-product-direction.md) 第 6 节（性能预算）；[ADR 0002](0002-commands-and-keybindings.md)（命令注册）；[ADR 0003](0003-unsaved-content-recovery.md)（未保存内容恢复）；[路线图](../roadmap.md)；Issue #88

## 1. 背景

原计划把自动更新放在 v1.0，但 v0.5 需要负责人作为日常主力编辑器连续使用并高频迭代。负责人决定将 macOS 自动发布与客户端 OTA 更新提前插队至 v0.5（高优先级）：每次发布新 Release 时，GitHub Actions 自动构建并上传可直接在 macOS 安装的 `.dmg` 安装包与更新包；已安装用户的客户端自动检测到新版本并在界面给出更新按钮，点击后自动下载、校验、安装并重启。

## 2. 决定

### 2.1 发布渠道与构建范围

- **公开 GitHub Releases**：仓库已于 2026-12-14 切换为 `Public`，直接使用本仓库的 GitHub Releases 分发产物，不引入额外中转服务器。
- **更新清单端点**：固定指向 `https://github.com/Ergou-ren/typora-reverse-engineering/releases/latest/download/latest.json`。
- **目标平台与架构**：v0.5 仅构建 Apple Silicon（`aarch64-apple-darwin`）。Windows、Linux 与 Intel macOS 不在本阶段范围内。
- **独立发布工作流**：新增 `.github/workflows/release.yml`，仅在推送版本标签（`v*`）或手动触发时运行，不拖慢日常 PR CI（`.github/workflows/ci.yml`）。构建前先校验 `app/package.json`、`app/src-tauri/tauri.conf.json`、`app/src-tauri/Cargo.toml` 三处版本号与 tag 一致。
- **产物**：在 `app/src-tauri/tauri.conf.json` 开启 `"bundle": { "createUpdaterArtifacts": true, "targets": ["app", "dmg"] }`，每次 Release 自动上传：可拖拽安装的 `.dmg` 安装包、OTA 更新包 `.app.tar.gz`、签名文件 `.app.tar.gz.sig` 以及 `latest.json`。

### 2.2 签名与安全边界

- **更新包防篡改（强制开启）**：采用 Tauri 内置的免费 minisign 签名校验。公钥写入 `app/src-tauri/tauri.conf.json`（`plugins.updater.pubkey`）：
  ```text
  dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDBGMTdCQzc5MjRCNjFDODMKUldTREhMWWtlYndYRDVLcDg0bVBTU2F0Sm5iNDdVcE9wNURZQzdaTnFha3AvRDc1alZXQm91Z0UK
  ```
  私钥与密码仅存放在 GitHub Actions Secrets（`TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`）及负责人本机备份（`~/.tauri/workbench.key`），绝不进入仓库。签名校验失败时一律拒绝安装。
- **Apple 开发者签名与公证（分阶段）**：v0.5 暂不购买 Apple Developer 账号（$99/年），先以 ad-hoc 签名发布；`.github/workflows/release.yml` 预留 Apple 证书与公证 Secrets 接口（`APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD` 及 App Store Connect API Key 凭据），后续购买账号后补填 Secrets 即可自动升级为已签名公证包，应用代码无需改动。
- **不放宽 CSP**：更新检查和下载完全由 Rust 后端通过 `tauri-plugin-updater` 发起，前端 WebView 不直接访问外网，`tauri.conf.json` 的 `connect-src` 保持不变。

### 2.3 插件依赖与架构分层

- **新增依赖**：引入 Tauri 2 官方插件 `tauri-plugin-updater`（Rust）和 `tauri-plugin-process`（Rust，用于安装完成后重启），许可证均为 MIT / Apache-2.0。实现时按开发规约第 7 节锁定发布超过 7 天的确切版本，并提交 `Cargo.lock`。
- **平台抽象边界**：业务代码不直接引用 `@tauri-apps/plugin-updater` 或 `@tauri-apps/plugin-process`。由 Rust 侧封装命令（检查更新、下载并安装重启）和进度事件，通过 `app/src/platform/`（`Platform` 接口）统一暴露给前端；浏览器开发模式与单元测试使用 no-op / mock 实现。

### 2.4 交互与数据安全

- **后台检查不阻塞启动**：应用启动进入可编辑状态后延迟（例如 3 秒）异步检查一次更新，不影响 ADR 0001 第 6 节的冷启动预算；后台检查遇到网络异常静默忽略，不打扰写作。
- **命令与菜单**：按 ADR 0002 注册全局命令 `app.checkForUpdates`（"检查更新" / "Check for Updates"），挂入应用菜单；用户手动触发时，已是最新版或网络失败均给出明确提示。
- **更新入口位置**：在左侧图标栏（`app/src/shell/Sidebar.tsx` 的 `.wb-iconrail`）**最左下角**增加更新按钮（即使左侧面板折叠也常驻可见）：
  - 检测到新版本时显示**下载图标**并附醒目提示标记（悬停展示目标版本号），点击开始下载并展示进度状态；
  - 下载或安装失败时切换为**重试图标**（悬停展示失败原因），点击可重新尝试更新；
  - 无可用更新且无失败状态时不占据视觉注意力（手动检查通过菜单或命令面板进入）。
- **未保存文档保护**：点击更新并完成下载准备重启前，先检查所有打开卡片是否有未保存修改；存在未保存内容时提示用户保存或取消重启（同时依靠 ADR 0003 的自动恢复兜底），不做无提示的强制静默重启。
- **国际化与主题**：所有文案走 `app/src/i18n/`（中英文齐全），按钮与提示样式仅使用 `app/src/tokens.css` 变量。

## 3. 放弃的方案

- **保持私有仓库并自建更新代理**：增加服务端维护成本，且容易引入认证 Token 泄露风险；公开当前仓库最直接可靠。
- **等购买 Apple Developer 账号后再启动 OTA**：会拖延 v0.5 日常迭代；分两步走并预留 Secrets，可先享受自动发版与升级。
- **自行集成 Sparkle 原生框架**：需要维护额外的 Objective-C/Swift 胶水代码和 Appcast 清单；Tauri 2 官方 `tauri-plugin-updater` 已原生覆盖 macOS 替换、minisign 验签与 GitHub Actions 集成。
- **启动同步检查或下载后强制静默重启**：前者影响冷启动预算，后者会打断写作并带来丢数据风险。

## 4. 代价

- 未公证应用首次从 `.dmg` 拖入 `/Applications` 打开时，macOS Gatekeeper 会拦截，需要在"系统设置 → 隐私与安全性"手动点"仍要打开"（或执行 `xattr -dr com.apple.quarantine /Applications/Workbench.app`）。实测补充：若带隔离属性首次尝试启动后再仅移除顶层属性，macOS 可能仍将其置于 App Translocation 临时路径运行，需递归清理 `xattr -dr` 后重新启动（通过系统设置"仍要打开"放行的普通用户不会遇到）。
- 未公证（ad-hoc 签名）应用通过 OTA 覆盖自身重启的表现已于 2026-12-14 在 Apple Silicon macOS 上通过双版本实测确认（`v0.5.0-alpha.1` → `v0.5.0-alpha.2`，见 Issue #88 报告）：OTA 替换重启后不会重新触发 Gatekeeper 拦截，会话与已保存文档完整恢复；但若使用 `sudo` 安装导致 `.app` 属主为 `root`，OTA 替换阶段会弹出 macOS 管理员密码授权框（常规拖拽至 `/Applications` 为当前用户属主，不会触发）。
- 新增 Rust 插件依赖 `tauri-plugin-updater` 与 `tauri-plugin-process`（MIT / Apache-2.0），会略微增加二进制体积与编译时间。
