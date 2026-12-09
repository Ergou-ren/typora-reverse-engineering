# PDF 批注导出格式 v1

本文档定义 `pdf.exportAnnotations` 和 `metadata.exportAllAnnotations` 写出的 JSON 文件格式，以及 `metadata.importAnnotations` 的导入规则。这是用户可保存、复制和在机器之间迁移的数据格式；后续格式变更必须保留 `format` 并增加 `version`。

## 1. 顶层结构

```json
{
  "format": "workbench-annotations",
  "version": 1,
  "documents": [
    {
      "contentHash": "64 位小写 SHA-256 十六进制字符串",
      "fileName": "paper.pdf",
      "annotations": [
        {
          "id": "全局唯一的批注 id",
          "kind": "highlight 或 note",
          "color": "yellow、green、blue 或 pink",
          "pageIndex": 0,
          "anchorJson": {
            "v": 1,
            "page": 1,
            "rects": [[0, 0, 10, 10]],
            "quote": { "exact": "原文", "prefix": "前文", "suffix": "后文" }
          },
          "note": "用户笔记，可为空字符串",
          "unlocated": false,
          "createdAt": 1770000000000,
          "updatedAt": 1770000000000
        }
      ]
    }
  ]
}
```

规则：

- `format` 必须精确等于 `workbench-annotations`；`version` 必须为 `1`。
- 导入器拒绝未知字段。新增字段必须配合格式版本升级。
- `documents` 中的 `contentHash` 不能重复；每个 hash 必须是 64 位小写十六进制 SHA-256。
- `fileName` 只作为人的提示信息，不参与匹配；不能为空，最长 512 个字符。
- `pageIndex` 是从 0 开始的页码；`anchorJson.page` 沿用锚点格式，是从 1 开始的页码。二者必须满足 `pageIndex = anchorJson.page - 1`。
- `anchorJson` 使用 ADR 0009 定义的锚点格式 v1。
- `createdAt`、`updatedAt` 使用 Unix 毫秒时间戳。

## 2. 导出范围

- `pdf.exportAnnotations` 导出当前 PDF。它会等待文档身份解析完成；如果后台内容哈希还没有算完，导出会报错并提示稍后重试。
- `metadata.exportAllAnnotations` 导出所有已经有内容哈希、并且至少有一条批注的 PDF。没有批注的文档不会出现在 `documents` 里；尚未完成哈希计算的文档也不会出现。
- `metadata.exportAllAnnotations` 同时导出仍处在待匹配区的批注，避免“导入后尚未打开对应 PDF”的备份遗漏。它们会按 `contentHash` 和已有文档条目合并；某个 hash 只在待匹配区出现时，也会生成一个条目，`fileName` 使用导入文件里保存的文件名。批注 `id` 在整个导出文件里必须唯一；如果同一个 `id` 出现在多个内容版本里，导出保留 `updatedAt`（并列时再比较 `createdAt`）最新的那一份，并把它留在对应的内容版本条目里；时间完全相同时，已关联到文档的批注优先于待匹配副本，保证文件仍能重新导入。
- 如果本机有多份内容完全相同的 PDF 副本，它们会按 `contentHash` 合并成同一个 `documents` 条目；这是因为导入只能按内容哈希匹配，无法在 JSON 里区分相同字节的不同副本。`fileName` 使用最近打开过的那条记录，批注按 `id` 去重。
- JSON 使用两个空格缩进并以换行结尾，便于人工查看和版本管理。

## 3. 导入匹配规则

- 只按 `contentHash` 匹配本机已知 PDF，不按路径或 `fileName` 匹配。因此文件被改名或移动后仍能导入；字节不同的修订版不会被误认为同一个文档。
- 如果本机有多个相同内容的 PDF 文档记录，批注导入到最近打开过的那一条记录（`last_opened_at` 较大者）。这是为了覆盖/移动恢复的文档优先于从未打开的副本；同一路径重复导入仍按批注 id 去重，不会产生重复批注。
- 每一条批注按 `id` 去重。重复导入同一个文件，或导入两个包含相同批注 id 的文件，第二次不会插入重复行。
- 匹配不到的文档会连同批注内容暂存在本机元数据库的待匹配区。以后打开内容哈希相同的 PDF 时，这些批注会自动关联并显示；关联成功后待匹配记录会删除。
- 导入结束显示“导入了 N 条，M 条暂未匹配到文档”。其中 M 是这次文件里尚未匹配文档的批注数量，不是全库历史待匹配总数。

## 4. 元数据清理

偏好设置“通用”页的“清理元数据”会列出同时满足下面两个条件的文档数量：

1. 记录中的文件路径已经不存在，或路径存在但不是普通文件；
2. 上次打开时间距今超过 90 天。

用户确认后才删除这些文档记录；不会自动删除。删除文档时，关联的批注、阅读状态和 PDF 全文索引随数据库外键一起删除。网络 UNC 路径不会被本机探测为缺失，避免误删暂时离线的网络盘文件。权限不足等无法判断的路径也不会删除。

## 5. 兼容性承诺

- 读取方必须先检查 `format` 和 `version`；不认识的版本应当拒绝，不能猜测字段含义。
- `id` 在格式内必须稳定。重新导出已有批注时必须保留原 `id`，否则会造成重复导入。
- `contentHash` 是跨机器关联身份的唯一依据。导出文件不需要也不应该包含本机绝对路径。
