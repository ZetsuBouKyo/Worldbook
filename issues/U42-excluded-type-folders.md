---
status: decided
priority: normal
topic: 識別與檢查
source: 討論 U7 時檢查預設設定
---

# U42 類型目錄被排除

[清單](README.md)

## 現況

以下是提出時的情形，H13 已處理。

預設設定的 `exclude` 包含 `notes/ideas`，但沒有預設類型使用這個目錄，因此平常不起作用。作者自訂「靈感」類型並存放在該處時，新增條目會成功，條目卻不進入索引，也沒有提示。

## 結論

2026-12-26 決定如下。任務為 [H13](../tasks/H.md)。

1. 新專案不再預設排除 `notes/ideas`。這是沿用早期設定的結果，沒有找到需要保留的理由。未定案的構想可用 `status: idea` 標示。
2. `notes/views`、`notes/proposals` 與 `notes/archive` 維持排除。
3. 類型的 `directory` 等於或位於排除的資料夾時警告，不擋下。只排除其中的子資料夾是刻意安排，不提示。
4. 既有專案的設定檔不自動改寫。
