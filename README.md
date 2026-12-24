# 世界書 Worldbook

Worldbook 是為遊戲編劇與世界觀設定作者規劃的 VS Code 桌面擴充功能，目標是讓作者在寫作時找回散落在不同文件裡的設定，查到原文，再決定這一幕要用哪些資料。

**目前可從原始碼離線初始化專案、查看條目類型、新增 Markdown 草稿及建立索引。** 尚未發布 VSIX，搜尋及匯出仍在規劃中。

## 從原始碼啟動

依[開發環境與測試規範](DEVELOPMENT.md)準備 Node.js、npm 和 VS Code。在專案根目錄執行 `npm ci`。用 VS Code 開啟根目錄，按 F5 選擇 Worldbook。在新開的擴充開發主機中，以命令選擇區執行 `Worldbook: Show Status` 或「Worldbook: 顯示狀態」。出現啟動通知即表示指令已載入。

## 初始化第一個創作專案

1. 在擴充開發主機中開啟一個本機空資料夾，與 Worldbook 原始碼分開。執行「Worldbook: 初始化專案」（`Worldbook: Initialize Project`）。多根工作區會要求選擇目標資料夾。
2. 按「開啟設定檔」查看 `.worldbook/config.yaml`。每個新專案都有自己的識別碼。七份 Markdown 範本存放在 `.worldbook/templates/`，創作目錄位於 `notes/`。初始化只使用隨附檔案，無需網路。
3. 執行「Worldbook: 顯示條目類型」（`Worldbook: Show Entry Types`）。可依名稱、識別字、前綴或目錄篩選。選取一項會開啟設定檔。

例如，想加入「星球」時，在設定檔的 `types:` 下方追加以下內容，讓 `planet` 和 `character` 對齊。

```yaml
  planet:
    label: 星球
    prefix: pln
    directory: notes/content/planets
```

儲存後重新執行「顯示條目類型」即可查看。若某個欄位要存放其他條目的 ID，在該類型下加入 `references`，例如 `countries: {target: country, many: true}`。`target` 須為已宣告的類型識別字，`many: true` 表示清單，省略時只存一個 ID。引用欄位不可使用名稱欄或 `id`、`type`、`status`、`name_status`、`aliases`、`former_names`，不符時設定檔無法載入。再次初始化會建立缺少的目錄並補回缺少的內建範本，保留現有設定檔與範本。自訂範本由作者自行放入 `.worldbook/templates/`，使用 `template` 欄位指定相對檔名。路徑使用正斜線，請勿指向專案外部或使用目錄連結。

## 新增條目

1. 在擴充開發主機中執行「Worldbook: 新增條目」（`Worldbook: Create Entry`），選擇角色、事件或自訂類型。
2. 輸入暫名或描述後按 Enter，也可以留白建立未命名草稿。按 Esc 取消。新文件會自動開啟，包含 YAML 欄位、一級標題與選用的 Markdown 範本內容。
3. 以角色為例，檔案會存入 `notes/content/characters/`，檔名類似 `chr_7km2x9qp4n8h.md`。改名時編輯名稱欄與標題，定名後可將 `name_status` 改為 `confirmed`。搬移時保留原檔名與 `id`。廢棄時將 `status` 改為 `deprecated`。

**請將 `.worldbook/used-ids/` 與原稿一起備份及納入創作專案的版本控制。** 其中每個空檔案代表已保留的 ID，刪除條目後也請保留。每次建檔會檢查已設定內容目錄中的現有 ID，並保留符合產生格式的舊 ID。匯入前已刪除且沒有紀錄的 ID 無法追溯。

## 重建索引

執行「Worldbook: 重建索引」（`Worldbook: Rebuild Index`），會重新讀取所選專案中各類型目錄的 Markdown，回報條目數與有問題的檔案數。`exclude` 目錄與連結不會讀取，壞檔不影響其他條目。索引依專案根目錄分開存放在記憶體，關閉視窗即清除，不會更動原稿。目前只讀取已儲存的內容，修改後需重新執行。

## 首版目標：從一句靈感到一段劇情

1. **先記下人物。** 寫到「郵局職員每次都把鐘撥慢五分鐘」時，選取這句話就能建立角色草稿，保留日記原文的連結。名字和立繪都可以晚點補。
2. **續寫時找回線索。** 下次寫到郵局，搜尋「撥慢五分鐘」就能回到角色與日記。即使另一款遊戲也有同名角色，搜尋結果仍限於目前專案。
3. **挑選這一幕需要的背景。** 指定故事位置，查看相關事件和入選原因。作者可以直接離線續寫，也可以排除尚未揭露的秘密，預覽後手動匯出背景交給 AI。

## 首版 0.1 規劃範圍

| 工作 | 預計支援 |
|---|---|
| 離線建檔 | 以 VSIX 離線安裝，從空資料夾建立專案。創作原稿以本機 Markdown 和 YAML 欄位保存，核心功能無需帳號或 AI。 |
| 日常寫作 | 依名稱、別名或永久 ID 搜尋，補全引用、跳轉到原文、檢查失效引用。角色改名後保留原有 ID。 |
| 整理背景 | 提供新增角色、新增篇章與自由發想三種模式。從選定文字和一層關聯找出資料，支援釘選、排除、排序與 Token 預算提示。 |
| 手動交給 AI | 複製或匯出 Markdown，自選附件與來源清單。未採用的提案與定案資料分開保存。 |

## 首版暫不支援

- 完整互動關係圖與時間線、自動判斷所有劇情矛盾。
- 內建 AI 聊天、直接連接模型、精確計算所有模型的 Token 用量。
- 全面遷移舊專案、相容 SillyTavern 世界書檔案格式或執行遊戲。

## 專案文件

- [版本管理與開發路線圖](ROADMAP.md)
- [開發任務與進度](tasks/README.md)
- [程式碼與架構規範](ARCHITECTURE.md)
- [開發環境與測試規範](DEVELOPMENT.md)
- [完整企劃與創作情境](Worldbook.md)
- [文件與介面語言策略](Worldbook.md#文件與介面語言策略)
- [協作與公開資料規則](AGENTS.md)
- [Git 工作流程與 Commit 訊息規範](CONTRIBUTING.md)
