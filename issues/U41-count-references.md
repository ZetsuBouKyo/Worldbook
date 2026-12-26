---
status: decided
priority: normal
topic: 瀏覽與檢視
source: 使用條目查詢時，想在表格中列出每個條目被引用的次數
---

# U41 在查詢中計算引用數量

[清單](README.md)

## 現況

以下是提出時的情形，L5 已完成。

查詢的每一列只能讀取該條目自己的欄位。引用寫在另一方時，例如角色檔填寫所屬的國度，國度的表格就無法列出「有幾名角色」。

Dataview 可以用 `FLATTEN` 與 `GROUP BY` 算出數量，但 Worldbook 不支援這些語法。同一頁在 Obsidian 有結果，在 VS Code 只顯示錯誤。

### 範例

下列查詢列出每個國度的角色數，沒有角色的國度顯示 0。查詢同時讀取國度與角色，以國度的 ID 分組，再從每組取出國度本身。

```dataview
TABLE WITHOUT ID link(country.file.link, country.name_zh_tw) AS 國度, length(filter(rows.type, (t) => t = "character")) AS 角色數
FROM "notes/content/countries" OR "notes/content/characters"
FLATTEN choice(type = "country", list(id), countries) AS country_id
GROUP BY country_id
FLATTEN filter(rows, (r) => r.type = "country")[0] AS country
WHERE country
SORT country.name_zh_tw ASC
```

## 可能的方向

- 支援 Dataview 的 `GROUP BY`、`FLATTEN` 與少數函式。同一頁在兩邊都能使用，也能用於其他統計，但查詢較長。
- 自訂計算引用的函式。查詢較短，但在 Obsidian 會出錯。

## 結論

2026-12-26 決定。作者要求能在查詢中計算引用某個條目的數量，並與該條目的其他欄位列在同一張表，任務為 [L5](../tasks/L.md)。以下細節是規劃時的建議，作者指示執行後照此實作，未逐項確認。

1. 採用第一個方向，延續 [U34](U34-entry-queries.md) 讓同一頁在兩邊都能使用的原則。U34 第 3 項暫緩的 `GROUP BY`、`FLATTEN` 與 lambda 改為支援。
2. 新增 `GROUP BY 欄位 AS 名稱`、`FLATTEN 欄位 AS 名稱`、`rows`，以及函式 `filter`、`list`、`link`。
3. `參數 => 運算式` 只能作為 `filter` 的條件，由解析器處理，不執行 JavaScript。
4. 分組後的第一欄改為分組的值。值是條目的 ID 時，沿用現有規則顯示成連結。
5. 結果只供閱讀，不寫回檔案，交付內容仍只含查詢原文。

### 不包含

- `file.inlinks`。Dataview 只計入連結格式的引用，不計入純 ID，兩邊的結果會不同。
- `map`、`sum` 等其他函式、加減乘除與 `dataviewjs`。有需要再討論。
