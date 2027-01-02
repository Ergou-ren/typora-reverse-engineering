# ADR 0007：项目许可证（`PolyForm-Noncommercial-1.0.0`）

日期：2027-01-02  
状态：已接受（项目负责人于 2027-01-02 正式批准采用方案 A：`PolyForm-Noncommercial-1.0.0`）  
相关：[ADR 0001](0001-desktop-stack-and-product-direction.md)（产品定位与技术栈）；[ADR 0023](0023-git-integration.md)（`git2`/`libgit2` 链接例外）；[开发规约 §7](../development-guide.md)；[Issue #363](https://github.com/Ergou-ren/typora-reverse-engineering/issues/363)

## 1. 背景

Pica 已完成 v1.0.0 核心功能交付并公开发布二进制版本。此前仓库尚未选定项目自身代码许可证（`docs/roadmap.md` 一直将 ADR 0007 留待对外正式开放与接受外部贡献前由项目负责人决策）。为明确个人用户、学术/非营利组织与商业使用方的权利边界，保护项目免受未经授权的商业套壳与再包装，同时保证与全部现有第三方开源依赖的合规兼容，需要正式敲定 Pica 的项目许可证。

## 2. 决定

项目负责人决定为 **Pica** 采用 **`PolyForm-Noncommercial-1.0.0`**（PolyForm Noncommercial License 1.0.0，SPDX 标识符 `PolyForm-Noncommercial-1.0.0`）：

- **版权署名与主体**：`Copyright (c) 2026-2027 Ergou-ren`，产品名 `Pica`。
- **允许范围（非商业用途）**：允许个人学习、研究、实验、个人日常写作与非商业用途，以及慈善、教育、公共研究与非营利组织免费使用、修改和再分发，分发时须保留仓库根目录 [`LICENSE`](../../LICENSE) 全文及 `Required Notice:` 版权声明行。
- **商业用途与商业授权**：任何商业用途（包括但不限于公司/商业实体内部生产使用、商业化再分发、付费托管或集成到商业软件产品中）均不在 `PolyForm-Noncommercial-1.0.0` 授权范围内，须另行联系版权方（`Ergou-ren`）获取书面商业授权。
- **仓库同步落盘**：
  - 仓库根目录新增标准未删改官方全文 [`LICENSE`](../../LICENSE)（顶部按 PolyForm 规范附 `Required Notice: Copyright (c) 2026-2027 Ergou-ren — Pica`）；
  - `app/package.json` 写入 `"license": "PolyForm-Noncommercial-1.0.0"`；
  - `app/src-tauri/Cargo.toml` 写入 `license = "PolyForm-Noncommercial-1.0.0"`；
  - `README.md` 新增许可证说明与商业授权指引。

### 2.1 与现有第三方依赖的许可证兼容性边界

经核查当前锁定的全部前端（`app/package-lock.json`）与后端（`app/src-tauri/Cargo.lock`）第三方依赖，`PolyForm-Noncommercial-1.0.0` 与全部现行依赖完全兼容：

1. **常规宽松许可证依赖**（`MIT`、`Apache-2.0`、`BSD-2-Clause`、`BSD-3-Clause`、`ISC`、`CC0-1.0`、`Zlib`、`Unlicense` / Public Domain）：均允许与采用任意许可证（含源码公开非商用协议）的主程序组合与分发，仅要求保留原有版权与许可声明（已随包附于 `app/THIRD_PARTY_NOTICES.txt`）。
2. **已批准例外 1：`git2` / `libgit2-sys` 与内嵌 `libgit2`**（[ADR 0023](0023-git-integration.md)）：
   - Rust 绑定 `git2` / `libgit2-sys` 采用 `MIT OR Apache-2.0`；
   - 底层静态链接的 `libgit2` 采用 **`GPL-2.0-only WITH GCC-exception-2.0`**（官方链接例外）。该链接例外明确允许将未修改的 `libgit2` 与非 GPL 主程序（含 `PolyForm-Noncommercial-1.0.0`）静态或动态链接，而不要求主程序改为 GPL；同时 Pica 完整保留 `libgit2` 版权声明及上游源码获取说明。
3. **已批准例外 2：`elkjs`（`EPL-2.0`）**（`docs/development-guide.md` §7）：
   - `elkjs`（经 `mermaid` 传递引入）采用 `EPL-2.0 OR GPL-3.0-or-later`，Pica 明确选用 **`EPL-2.0`**，且仅在渲染 ELK 布局图表时作为独立分块按需懒加载、未修改其源码；
   - EPL-2.0 属于模块级弱 Copyleft 协议，允许未修改的独立模块与不同许可证的主程序组合分发，前提是随发行包附带 EPL-2.0 全文与对应版本源码获取方式（已由 `app/scripts/gen-third-party-notices.mjs` 写入 `app/THIRD_PARTY_NOTICES.txt`）。
4. **其余弱 Copyleft 传递依赖**：`dompurify`（`MPL-2.0 OR Apache-2.0`）选用 `Apache-2.0`；Tauri/Servo 生态中未修改的 `MPL-2.0` 文件级弱 Copyleft 传递 crate（`cssparser`、`selectors`、`dtoa-short`、`option-ext`）允许以未修改依赖形式并入不同许可证的较大作品。

## 3. 放弃的方案

- **MIT / Apache-2.0 等纯宽松开源协议**：允许第三方无门槛直接套壳商用或闭源售卖，不符合项目负责人现阶段希望保留商业授权控制权的目标，故放弃。
- **GPL-3.0 / AGPL-3.0 强 Copyleft 协议**：会限制未来面向企业用户的灵活商业双许可策略且与部分下游集成条款沟通成本更高；在尚未建立贡献者协议（CLA）前引入强 Copyleft 不利于保持商业授权边界清晰，故放弃。
- **全保留版权（All Rights Reserved）不提供公开源码许可**：不利于个人开发者与技术写作者自由下载、审阅、研究和个人自编译，故放弃。

## 4. 后果

- **正面**：清晰划定「非商用免费使用/修改/分发」与「商用须单独书面授权」边界；标准 SPDX 标识符（`PolyForm-Noncommercial-1.0.0`）受 npm 与 Cargo 工具链原生识别；与全部现有第三方依赖（含 `libgit2` 链接例外与 `elkjs` EPL-2.0）完全合规兼容。
- **权衡**：`PolyForm-Noncommercial-1.0.0` 属于源码公开非商用协议而非 OSI 定义的「开源（Open Source）」协议，对外文案与说明须准确表述其非商用条款而非笼统称为「开源协议」；后续若接受外部 PR 贡献，需在贡献指南中明确版权或贡献授权约定。
