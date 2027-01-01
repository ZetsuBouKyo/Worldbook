# 待討論問題

[任務索引](../tasks/README.md) · [規格](../Worldbook.md) · [範本](TEMPLATE.md)

這裡收錄實際使用時發現、尚未決定做法的問題，一個問題一個檔案。**`status: open` 的項目都要先和作者討論，不可直接執行。** 「可能的方向」只是討論的起點，不代表已採用的做法。

問題檔只記錄討論過程，不是規格。決定後的做法以[企劃書](../Worldbook.md)、[格式說明](../docs/format.md)與任務表為準。

## Front matter

每個問題檔的開頭都有以下四個欄位，全部必填。狀態以 front matter 為準，內文不重複寫。

| 欄位 | 值 | 說明 |
|---|---|---|
| `status` | `open`、`decided`、`dropped` | 見下表 |
| `priority` | `high`、`normal` | 討論的優先順序，預設 `normal`。會阻擋其他工作時才用 `high` |
| `topic` | 主題名稱 | 對應「待決」清單的分組，優先沿用現有主題 |
| `source` | 一句話 | 問題從哪裡來，例如實際使用時發現或某項任務。依[私人專案隔離](../CONTRIBUTING.md#私人專案隔離)填寫，不寫私人專案的名稱 |

| `status` | 意義 |
|---|---|
| `open` | 尚未決定，不可執行 |
| `decided` | 已決定做法。需要實作時另有任務 |
| `dropped` | 決定不處理，理由寫在「結論」 |

## 處理方式

1. **新增。** 複製[範本](TEMPLATE.md)，在「待決」對應的主題加一列。編號接續最大號，不重用，也不表示優先順序。
2. **討論。** 先確認問題是否需要處理，再決定做法、範圍與驗收條件。只決定一部分時，先把該部分寫進「結論」與相關規格，`status` 維持 `open`。
3. **決定。** 把 `status` 改成 `decided`，在「結論」寫下日期、決定、理由與否決的做法。同步更新規格文件。需要實作時，在對應階段的任務表新增一列並連回該檔，再從「結論」連到任務。
4. **不處理。** 把 `status` 改成 `dropped`，在「結論」寫下日期與理由。
5. **更新清單。** 結案後把該列從「待決」移到「已結案」。檔案保留，不刪除。

## 待決

優先欄只標示 `high`，留空表示 `normal`。

### 瀏覽與檢視

| 編號 | 問題 | 優先 |
|---|---|---|
| [U13](U13-entry-images.md) | 瀏覽條目的圖片 | |

## 已結案

| 編號 | 問題 | 狀態 | 結果 |
|---|---|---|---|
| [U1](U01-markdown-links.md) | Markdown 連結是否算引用 | `decided` | 不算引用，維持現狀，不另列任務 |
| [U2](U02-broken-wikilinks.md) | 內文連結失效時的提示 | `decided` | 依 ID 格式分為警告與資訊，任務為 [B7](../tasks/B.md) |
| [U3](U03-section-links.md) | 連到條目內的章節 | `decided` | 從第一個 `#` 拆開，章節失效時提示，任務為 [B11、B12](../tasks/B.md) |
| [U4](U04-nested-references.md) | 巢狀欄位的引用 | `decided` | 找得到條目就算引用，可排除欄位，任務為 [B8](../tasks/B.md) 與 [E1](../tasks/E.md) |
| [U8](U08-id-scope.md) | ID 的唯一範圍 | `dropped` | 改用永久 ID 即可，不另設唯一範圍 |
| [U10](U10-id-format.md) | ID 格式是否定案 | `decided` | 類型前綴加 12 位隨機短碼，不另列任務 |
| [U12](U12-reveal-timing.md) | 內容的揭露時機 | `decided` | 由場景反查，不另設欄位，任務為 [F7](../tasks/F.md) |
| [U14](U14-entry-preview.md) | 在同一頁預覽條目 | `decided` | 擴充圖片面板，分成預覽、屬性、圖片三頁，任務為 [B13～B15](../tasks/B.md) |
| [U15](U15-scenes-and-order.md) | 場景與閱讀順序 | `decided` | 場景寫在篇章的 `scenes`，閱讀順序由清單決定，任務為 [F3～F5](../tasks/F.md) |
| [U16](U16-change-impact.md) | 改動影響與改名 | `decided` | 反向追查，預設 2 層且可調整，內文不自動取代，任務為 [E2～E4](../tasks/E.md) |
| [U17](U17-organizations.md) | 組織與關係的顯示 | `decided` | 成員記在角色，由組織反查，任務為 [E6](../tasks/E.md) |
| [U18](U18-proposal-review.md) | 提案逐項審閱與回覆格式 | `decided` | 作者逐段決定，格式由使用者設計，任務為 [E7、E8](../tasks/E.md) |
| [U19](U19-story-management.md) | 0.3 劇情管理的範圍與資料 | `decided` | 0.3 做到劇情線與揭露，其餘延到 0.4，任務為 [F1～F8](../tasks/F.md) |
| [U20](U20-perspective-and-prequel.md) | 0.4 視角與前傳的範圍與順序 | `decided` | 六項都做，先做故事位置與前傳，任務為 [G1～G11](../tasks/G.md) |
| [U21](U21-story-position.md) | 故事位置與前傳 | `decided` | 位置分成之前、當下、之後，未來獨立列出，任務為 [G1～G4](../tasks/G.md) |
| [U22](U22-character-knowledge.md) | 角色視角與認知 | `decided` | 四種狀態加上強度，參與者自動知情，任務為 [G8、G9](../tasks/G.md) |
| [U23](U23-relationship-changes.md) | 關係的變化 | `decided` | 種類自由填寫，記錄開始與結束的事件，任務為 [G3、G5](../tasks/G.md) |
| [U24](U24-relation-depth.md) | 創作背景的關聯深度 | `decided` | 第 2 層起只順著宣告的引用走，層數可設定，任務為 [G7](../tasks/G.md) |
| [U25](U25-relationship-attributes.md) | 關係的自訂數值與好感度 | `decided` | 好感度寫在角色檔，羈絆寫在關係條目，任務為 [G10](../tasks/G.md) |
| [U26](U26-relationship-kinds.md) | 常用的關係種類 | `decided` | 設定檔列出種類供補全，可標記雙向，任務為 [G6](../tasks/G.md) |
| [U27](U27-common-names.md) | 內文的常用詞帶進無關條目 | `decided` | 名稱命中不帶進引用它的條目，並可關閉內文比對，任務為 [G12](../tasks/G.md) |
| [U29](U29-stable-release-scope.md) | 1.0 日用穩定版的範圍 | `decided` | 專注穩定性，關係圖與時間線移到 1.1，後順延到 1.2，任務待試用 0.4 後建立 |
| [U30](U30-scene-priority.md) | 篇章背景的預設挑選 | `decided` | 場景寫到的條目與出場角色優先，任務為 [H1、H2](../tasks/H.md) |
| [U5](U05-template-front-matter.md) | 範本包含 front matter 欄位 | `decided` | 欄位與順序照範本，ID、類型與名稱由工具填寫，任務為 [H4](../tasks/H.md) |
| [U6](U06-default-status.md) | 新條目的預設狀態 | `decided` | 寫在範本的 `status`，任務為 [H4](../tasks/H.md) |
| [U11](U11-guide-context-example.md) | 創作背景與手動交付的說明 | `decided` | 補上用途與完整例子，任務為 [H5](../tasks/H.md) |
| [U31](U31-config-check-and-format-freeze.md) | 設定檔檢查與格式凍結 | `decided` | 拼錯的設定只警告，1.x 只新增可省略的欄位，任務為 [H7、H8](../tasks/H.md) |
| [U32](U32-allow-forbidden-once.md) | 單次允許禁止外送的條目 | `decided` | 逐條指定並確認，交付一次後失效，任務為 [I1](../tasks/I.md) |
| [U33](U33-event-timeline.md) | 事件時間線 | `decided` | 先做時間線，只放事件且只供閱讀，關係圖延後，任務為 [J1～J3](../tasks/J.md) |
| [U28](U28-custom-modes.md) | 自訂創作模式 | `decided` | 寫在設定檔的 `context.modes`，內建維持三種，任務為 [K1～K3](../tasks/K.md) |
| [U34](U34-entry-queries.md) | 用查詢條列條目 | `decided` | 支援 Dataview 查詢語法的子集，顯示在 Markdown 預覽，任務為 [L1～L4](../tasks/L.md) |
| [U35](U35-multiple-writing-tasks.md) | 管理多個創作任務 | `decided` | 任務屬於檔案，一個檔案可有多個，存在 `.worldbook/`，任務為 [M1～M4](../tasks/M.md) |
| [U7](U07-change-entry-type.md) | 轉換條目類型 | `decided` | 確認後改寫類型並搬檔，連結只列出不改寫，任務為 [E9](../tasks/E.md) |
| [U9](U09-unique-custom-fields.md) | 自訂識別欄位的重複檢查 | `decided` | 在設定檔逐條列出欄位與類型，重複時警告，任務為 [N1～N3](../tasks/N.md) |
| [U36](U36-relationship-graph.md) | 互動關係圖 | `decided` | 以角色、篇章、國度、組織或整個專案為範圍，設有顯示上限，任務為 [R1～R5](../tasks/R.md) |
| [U37](U37-groups.md) | 通用的群組 | `decided` | 沿用組織類型，成員可為角色或群組，關係也可連到群組，任務為 [T1～T5](../tasks/T.md) |
| [U38](U38-membership-and-inherited-relations.md) | 隸屬的畫法與上層關係的沿用 | `decided` | 以外框表示隸屬，群組的關係可沿用到成員，並支援世界線與迴圈，任務為 [V](../tasks/V.md)、[W](../tasks/W.md)、[X](../tasks/X.md)、[Y](../tasks/Y.md) |
| [U39](U39-force-directed-layout.md) | 關係圖的力導向排列 | `decided` | 與放射狀並存，先用於整個專案，任務為 [R7](../tasks/R.md) |
| [U41](U41-count-references.md) | 在查詢中計算引用數量 | `decided` | 支援 Dataview 的分組與展開語法，不自訂計數函式，任務為 [L5](../tasks/L.md) |
| [U40](U40-public-use.md) | 讓其他人能夠使用 | `decided` | 全部採用 MIT，在 GitHub 發布 VSIX，暫不上架，任務為 [Z1～Z6](../tasks/Z.md) |
| [U42](U42-excluded-type-folders.md) | 類型目錄被排除 | `decided` | 移除 `notes/ideas` 的預設排除，類型目錄被排除時警告，任務為 [H13](../tasks/H.md) |
| [U43](U43-exclude-single-files.md) | 排除條目資料夾中的說明文件 | `decided` | 以 `ignore_plain_files` 略過沒有 `id` 與 `type` 的檔案，任務為 [H14、H15](../tasks/H.md) |
| [U44](U44-query-plain-pages.md) | 查詢不是條目的 Markdown 檔案 | `decided` | 在設定檔列出可查詢的資料夾，只供查詢使用，任務為 [L6](../tasks/L.md) |
| [U45](U45-custom-fields-and-choices.md) | 自訂欄位與可選的值 | `decided` | 在各類型的 `fields` 宣告欄位與選項，清單外的值只警告，任務為 [Q1～Q8](../tasks/Q.md) |

## 改用 GitHub Issues 時

儲存庫推上 GitHub 後，外部的 Issues 取代這裡的討論。

1. 依[私人專案隔離](../CONTRIBUTING.md#私人專案隔離)檢查內容，只轉移 `status: open` 的項目。
2. 標題保留 U 編號。GitHub 會自行編號，兩者不會一致。`topic` 與 `priority` 可轉成標籤。
3. 在原檔加上 issue 連結並停止更新，之後以 GitHub 為準。
4. 結案後把 `status` 與結論寫回原檔，離線時仍可查閱。已結案的檔案留在這裡。
