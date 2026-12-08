# ADR 0011：PDF 批注重新定位状态持久化

日期：2026-12-07  
状态：已接受（负责人批准）  
相关：[ADR 0005](0005-metadata-storage.md)（元数据存储与表结构版本）；[ADR 0009](0009-pdf-reader.md)（PDF 批注与 `anchor_json` v1）

## 1. 背景

按照 ADR 0005 第 2.3 节和 ADR 0009 第 2.4 节，当同一路径上的 PDF 内容哈希变化时，后端在首次打开时返回 `possiblyOutdated = true` 并保存新的内容哈希，前端按 `quote` 在原页及前后各一页重新定位每条批注。

如果某条批注的原文已被删除或改动导致找不到，前端会将其标为“未能定位”并跳过按旧 `rects` 绘制高亮。由于新哈希已在首次打开时写入 `documents.content_hash`，下次再次打开同一份替换后的 PDF 时 `possiblyOutdated` 为 `false`。如果“未能定位”仅保存在内存中，重新打开文档后该状态会丢失，界面会重新按失效的旧 `rects` 把高亮画在错误位置上。

## 2. 决定

1. **元数据数据库升级到 schema v2**：在 `annotations` 表新增列：
   ```sql
   ALTER TABLE annotations ADD COLUMN unlocated INTEGER NOT NULL DEFAULT 0 CHECK (unlocated IN (0, 1));
   ```
   - 既有 v1 数据库通过现有带备份和 `IMMEDIATE` 事务的迁移机制自动升级，历史批注默认 `unlocated = 0`（`false`）；新装数据库直接迁移至 v2。
2. **字段语义**：
   - `unlocated = 1`（`true`）表示针对当前文档内容哈希的最近一次 `quote` 重新定位失败。
   - 前端加载批注时以此字段初始化未定位集合：不在页面上按失效旧 `rects` 绘制高亮，在侧边栏批注列表显示“未能定位”提示，点击仍可打开编辑浮层修改批注内容/颜色或删除（普通编辑保持原 `unlocated` 状态不变）。
   - 下次文档再次变化触发 `possiblyOutdated` 时，会重新尝试按 `quote` 定位；一旦定位成功，写入新 `page` / `rects` 并将 `unlocated` 复位为 `0`（`false`）。
3. **保持 `anchor_json` v1 格式不变**：
   - `anchor_json` 仍严格保持 ADR 0009 第 2.4 节的 `{ v: 1, page, rects, quote }`，不引入额外字段。
   - **理由**：`anchor_json` 只描述批注所锚定的原文与坐标（便于导出/导入与跨版本稳定校验）；“在当前修订版中是否未能定位”属于与当前文件哈希相关的元数据状态，放在 `annotations` 表列中职责更清晰，也无需变更锚点格式版本。

## 3. 放弃的方案

- **仅在内存中维护 `unlocated`**：关闭再打开替换后的 PDF 后状态丢失，失效的旧 `rects` 会重新画到错误位置。
- **把 `unlocated` 塞进 `anchor_json`**：把位置描述和当前修订版的定位结果混在一起，且需要改动 ADR 0009 的 `anchor_json` v1 校验规则。

## 4. 代价

- 触发一次 `metadata.sqlite` 的 v1 → v2 表结构迁移（单条 `ALTER TABLE ... ADD COLUMN`，在既有在线备份和事务回滚保护下执行，开销极小）。
- `AnnotationRecord` / `AnnotationUpsertInput` 增加布尔字段 `unlocated`。
