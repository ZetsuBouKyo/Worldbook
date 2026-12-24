---
status: open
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

2026-12-24 先決定名稱提示的部分，任務為 [B8](../tasks/B.md)。路徑宣告尚未決定，`status` 維持 `open`。

### 決定

1. Front matter 中任何位置的值，符合 [U10](U10-id-format.md) 的 ID 格式且找得到條目時顯示名稱，不需要設定。
2. 懸停與 F12 採用相同範圍，避免看得到名稱卻不能跳轉。
3. 這些值不算引用，不補全、不檢查，也不列入 Shift+F12、相關條目與創作背景。

### 理由

- 作者不必修改設定，現有條目就能看懂 ID，也不會留下日後難以更改的設定語法。
- 只憑格式無法確定是 ID，例如 `event_introduction` 也符合。要求找得到條目，可避免誤判，因此也不對找不到的值提出警告。

自訂 ID 在未宣告的欄位中不提示。
