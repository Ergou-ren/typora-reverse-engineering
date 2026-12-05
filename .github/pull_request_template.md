## 概述

<!-- 这个改动做什么、为什么做。一个合并请求只做一件事。 -->

## 规格依据

<!-- 涉及行为改动时注明对应的规格条目（R03–R10、evidence 等）。没有可写"无"。 -->

## 验证

- [ ] `npm run lint`、`npm run format:check`、`npm test`、`npm run build` 通过
- [ ] `cargo fmt --check` 通过，`cargo clippy --all-targets` 零警告，`cargo test` 通过
- [ ] 新增的逻辑有测试
- [ ] 改动编辑行为时完成开发规约第 6 节的手动检查
- [ ] 新增依赖时写明用途和许可证
- [ ] 需要时更新了文档（README、AGENTS.md、开发规约、路线图）

## 性能数字（如适用）

<!-- 改动高频路径时附上性能数字（打字 p50/p95、打开时间等）。 -->
