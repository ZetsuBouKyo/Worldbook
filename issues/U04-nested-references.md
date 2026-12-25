---
status: decided
priority: normal
topic: 引用與連結
source: 實際使用時發現
---

# U4 巢狀欄位的引用

[清單](README.md)

## 現況

以下為 B8 之前的情況。名稱提示、懸停與 F12 已由 [B8](../tasks/B.md) 處理，其餘仍待討論。

引用只能宣告在 front matter 第一層。巢狀欄位沒有補全、跳轉、名稱提示與檢查。

同一份 front matter 因此有些 ID 旁顯示名稱，有些只剩隨機短碼。作者要逐一查 ID 才知道指的是誰，ID 寫錯也不會有警告。

### 範例

以[鐘樓範例](../examples/clock-tower)的設定為準，事件類型只宣告 `participants`。以下條目另外用 `shifts` 記錄每一班的守夜人。

```yaml
---
id: evt_6k2wq8n4xj5t
type: event
status: draft
name_zh_tw: 鐘樓守夜
participants:
  - chr_5w8jm4r7hq2c          # 有名稱提示：賣燈人
shifts:
  - start: "20:00"
    keeper: chr_9t3vk6p2ndx7      # 沒有提示，應為修鐘人
    visitors: [chr_5w8jm4r7hq2c]  # 沒有提示，應為賣燈人
    handover:
      witness: chr_0000000000zz   # 不存在的 ID，沒有警告
---
```

右側的 YAML 註解只用來說明結果，不是工具顯示的內容。

目前無法靠設定解決：

| `references` 的宣告 | 結果 |
|---|---|
| 不宣告 `shifts` | 巢狀的 ID 全部略過 |
| `shifts.keeper: {target: character, many: true}` | 設定檔可載入，但讀不到任何值，也沒有提示設定無效 |
| `shifts: {target: character, many: true}` | `shifts` 被判定為格式錯誤 |

## 可能的方向

- 在設定檔以路徑指定巢狀欄位，例如 `shifts.keeper`，途中遇到清單時逐項讀取。
- 只補名稱提示：front matter 中任何位置的值，只要符合 [U10](U10-id-format.md) 的 ID 格式且找得到條目，就顯示名稱。不需要設定，但無法檢查目標類型。

## 待討論

- 是否有足夠的實際需求？
- 路徑語法要多複雜？
- 宣告了目前不支援的路徑時，是否要提示設定無效？

## 結論

分兩次決定，後者取代前者的第 3 點。

### 名稱提示（2026-12-24，[B8](../tasks/B.md)）

1. Front matter 中任何位置的值，符合 [U10](U10-id-format.md) 的 ID 格式且找得到條目時顯示名稱，不需要設定。
2. 懸停與 F12 採用相同範圍，避免看得到名稱卻不能跳轉。
3. 這些值不算引用。

### 算引用（2026-12-24，[E1](../tasks/E.md)）

「未宣告的引用」指 ID 寫在 front matter，但設定檔沒有在該類型的 `references` 宣告這個欄位。

1. 符合 ID 格式且找得到條目時算引用，列入相關條目、Shift+F12、改動影響與創作背景，並顯示 `shifts.keeper` 這類路徑。仍不補全，也不檢查類型。
2. 在創作背景排在已宣告的引用之後，空間不足時先捨去。
3. 找不到條目，但前綴是專案已有的類型時列為資訊。前綴也不符時不提示，因為 `event_introduction` 這類文字也符合格式。
4. 不代表關聯的欄位列入設定檔的 `ignore_references`。這些欄位仍有名稱提示、懸停與跳轉，但不算引用，也不檢查。
5. `known_by` 不算引用，只在改動影響另列為「知情角色」。
6. 自訂 ID 無法和一般文字區分，仍須宣告欄位。
7. 在 `references` 宣告 `shifts.keeper` 這種路徑時視為設定錯誤，不再無聲失效。

### 理由

- 作者寫下 ID 多半就是要表示關聯。預設計入，改動影響才不會漏列，例外再逐欄排除。
- `known_by` 記錄誰知情。把知情角色自動帶進背景，容易讓祕密跟著擴散。

### 否決的做法

- **不進創作背景。** 較保守，但同一個 ID 在各處的意義會不一致。
- **以路徑宣告巢狀欄位。** 只有需要補全或檢查類型時才用得到，等有實際需求再評估。
