# 1.12 自訂欄位

[索引](README.md) · [範圍](../issues/U45-custom-fields-and-choices.md) 每項附可重現的驗證結果。

| 完成 | 編號 | 前置 | 規格 | 工作 | 驗收 |
|---|---|---|---|---|---|
| ☐ | Q1 | H7 | [U45](../issues/U45-custom-fields-and-choices.md) | 讀取與檢查各類型的 `fields`，並更新企劃書與格式說明 | `values` 與 `many` 都可省略。名稱重複或為路徑、`values` 是空的、含有重複或不支援的值時，說明原因並指向該行。拼錯的設定列為警告。沒有這項設定的專案結果不變。 |
| ☐ | Q2 | Q1 | [U45](../issues/U45-custom-fields-and-choices.md) | 補全自訂欄位的名稱 | 在角色輸入 `p` 會列出 `playable`，已填寫的欄位與其他類型的欄位不列出。選取後寫入 `playable: `，`many: true` 的欄位寫入 `[]`，有 `values` 時開啟候選清單。 |
| ☐ | Q3 | Q1 | [U45](../issues/U45-custom-fields-and-choices.md) | 列出可選的值 | 自訂欄位與 `status`、`name_status`、`visibility`、`external_use` 都列出選項，內建的值附有繁中與英文說明。已填值時仍列出全部選項，選取後只取代該值，保留行末註解。清單可逐項選取，單行與逐行的寫法都適用。需要引號的文字寫入後，重新讀取的值相同。 |
| ☐ | Q4 | Q3 | [U45](../issues/U45-custom-fields-and-choices.md) | 滑鼠點選時開啟清單 | 點到 Q3 的欄位值時開啟清單，值是空的也會開啟。以鍵盤移動游標、拖曳選取、點到其他欄位或內文時不開啟。選取後不會再次開啟。關閉 `editor.suggestOnTriggerCharacters` 時不自動開啟，仍可按 Ctrl+Space。 |
| ☐ | Q5 | Q1 | [U45](../issues/U45-custom-fields-and-choices.md) | 提示清單外的值 | 列為警告並指向該值，清單中逐項檢查，改正後消失。文字 `"true"` 與 `true` 視為不同的值。沒有設定 `many: true` 卻填成清單時也會提示。未填寫、沒有 `values` 或沒有宣告的欄位不提示。檔案不變，條目照常使用。 |
| ☐ | Q6 | Q2、Q4、Q5 | [範例情境](../DEVELOPMENT.md#範例情境) | 範例與操作說明 | 以鐘樓鎮示範補全名稱、點選值、清單外的值與復原。更新操作說明與更新紀錄，兩種語言的訊息一致。 |
