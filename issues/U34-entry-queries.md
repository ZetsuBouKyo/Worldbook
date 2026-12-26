---
status: decided
priority: normal
topic: 瀏覽與檢視
source: 實際使用時想自動條列某一類條目
---

# U34 用查詢條列條目

[清單](README.md)

## 現況

要列出某一類條目，只能用搜尋、分類檢索或手寫清單。手寫清單會過期，搜尋結果無法留在頁面上。

Obsidian 的 Dataview 可以在 Markdown 中寫查詢，但在 VS Code 內看不到結果。條目索引已保留 front matter 的所有欄位，資料足以回答這類查詢。

## 可能的方向

- 自訂一套查詢語法。使用者要另外學，已有的查詢頁也不能沿用。
- 支援 Dataview 查詢語法的子集。同一頁在 Obsidian 與 VS Code 都能使用。
- 直接引用 Dataview 的程式。它依賴 Obsidian 的介面，還會帶來額外依賴。

## 待討論

- 支援哪些語法？
- 結果顯示在哪裡？

## 結論

2026-12-25 決定支援 Dataview 查詢語法的子集，自行實作。任務為 [L1～L4](../tasks/L.md)。第 1、2 項已與作者確認，第 3～7 項是建檔時的建議，執行 L1 前可調整。

1. 讀取 `dataview` 程式碼區塊，支援 `TABLE`、`LIST`、`FROM`、`WHERE`、`SORT`，以及 `contains`、`length` 等少數函式。
2. 不支援 `dataviewjs`，不執行查詢頁裡的任何程式碼。自行撰寫解析器，不複製 Dataview 的程式碼、說明或圖示。文件只寫「相容 Dataview 查詢語法的子集」，不以 Dataview 為功能命名，也不暗示有合作關係。
3. 另支援 `AS`、`WITHOUT ID`、`LIMIT`、比較與 `AND`、`OR`、`!`，以及 `file.name`、`file.path`、`file.link`。`GROUP BY`、`FLATTEN`、`TASK`、`CALENDAR`、行內查詢、行內欄位與 lambda 先不做。
4. 結果顯示在 VS Code 內建的 Markdown 預覽與 Worldbook 的「預覽條目」。寫查詢的頁面不必是條目，「預覽條目」也能開啟這類頁面（2026-12-25 補充）。
5. 只查同一個專案的條目，`FROM` 的資料夾路徑從專案根目錄算起。沒有 ID 的一般 Markdown 不列入，這點與 Dataview 不同。
6. 遇到不支援的語法時，顯示原因與行號，不顯示部分結果。
7. 只供閱讀，不寫回檔案，不新增資料欄位。創作背景與交付只帶查詢原文，不帶查詢結果，以免夾帶禁止外送的條目。
