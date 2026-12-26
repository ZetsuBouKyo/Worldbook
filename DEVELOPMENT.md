# 開發環境與測試規範

本頁定義 0.1 的開發基準與驗收方式。[A1](tasks/A.md) 已提供建置與測試指令。[D5](tasks/D.md) 已加入 VSIX 打包。目前版號為 `1.11.0`，尚未發布。發行者為 `ZetsuBouKyo`，擴充識別碼是 `ZetsuBouKyo.worldbook`。

## 開發環境

| 工具 | 專案基準 | 核對方式與用途 |
|---|---|---|
| Node.js | 24.x LTS | `node --version`。用於建置與獨立執行核心測試。版本狀態見 [Node.js 發行表](https://nodejs.org/en/about/previous-releases)。 |
| npm | 11.x | `npm --version`。統一用 npm 管理依賴，驗收基準為 `packageManager` 記錄的 11.6.2。 |
| VS Code | 桌面穩定版 1.151.1 起，限 1.x | `code --version` 或「說明 → 關於」。以 [P2 實測環境](tests/P2.md) 作為初始驗收下限，A1 設定 `engines.vscode` 為 `^1.151.1`。這是專案選定的測試起點，尚未證明更早版本不相容。 |

原始碼遵循[程式碼與架構規範](ARCHITECTURE.md)。TypeScript、VS Code 型別、測試與打包工具列入本機開發依賴，透過 npm scripts 執行。型別採用不高於最低支援版本的穩定 API。開發用 Node.js 版本不代表擴充主機的執行環境，涉及編輯器的行為必須在實際主機驗證。

發布前在最低支援版與當時最新的相容桌面穩定版重跑整合測試，版本相同時只跑一次。調整下限時同步更新[擴充資訊清單](https://code.visualstudio.com/api/references/extension-manifest)、型別、測試紀錄與發布說明。

## 在專案根目錄執行

```sh
npm ci
npm run build
npm run test:unit
npm run test:integration
```

修改 TypeScript 後先重新建置，兩組測試都執行 `out/` 內的編譯結果。單元測試使用 Node.js 內建測試工具。整合測試另由 Node.js 啟動本機 VS Code，無須自動下載編輯器。若自動偵測失敗，將 `VSCODE_EXECUTABLE_PATH` 設為桌面版執行檔的絕對路徑，不要指向 CLI 批次檔。

若開發機僅有 Node.js，且已將 npm 解壓至本機的 `.tools/npm/`，可用 `node .tools/npm/bin/npm-cli.js` 代替上述指令開頭的 `npm`。此目錄不納入版本控制。

### 語言測試

預設以獨立的英文設定檔啟動，驗證指令能喚起擴充及回傳英文訊息。測試主機另開暫存空目錄，驗證初始化、讀取自訂類型及重跑不覆寫。另測繁中時，以下 PowerShell 指令將語言套件安裝至獨立測試目錄。首次安裝需連網，請勿指定日常設定檔。

```powershell
$env:WORLDBOOK_TEST_ZH_TW_DIR = Join-Path $PWD '.tools/locale-test'
code --user-data-dir "$env:WORLDBOOK_TEST_ZH_TW_DIR/user" --extensions-dir "$env:WORLDBOOK_TEST_ZH_TW_DIR/extensions" --install-extension MS-CEINTL.vscode-language-pack-zh-hant
npm run test:integration
```

若首次啟動回報實際語言為 `en`，檢查測試設定檔是否已產生 `user/languagepacks.json`，再重新執行整合測試。必須實際回報 `zh-tw` 且訊息為「世界書已啟動。」才算繁中通過。清除該環境變數後恢復預設測試。

## 依賴與建置流程

1. **首次建檔或刻意調整依賴。** 用 `npm install` 產生或更新 `package-lock.json`。一起檢閱及提交清單與鎖檔變更，保留單一鎖檔。記下新增依賴的用途，區分執行與開發依賴。
2. **重建環境。** 在乾淨的專案副本核對版本後執行 [`npm ci`](https://docs.npmjs.com/cli/v11/commands/npm-ci/)。此指令會清除現有的 `node_modules`。若清單與鎖檔不一致，查明差異後另行修正，驗收過程不自動改寫鎖檔。
3. **編譯及測試。** 按下表順序執行。任何一步失敗就先處理該錯誤，保留失敗紀錄。建置及測試不得更改已追蹤的原稿、範例或鎖檔。
4. **交付。** D5 從通過測試的提交產生 VSIX，包含離線執行所需的程式、依賴與範本。依[發布前檢查](CONTRIBUTING.md#公開與發布前檢查)核對成品，再交給 D6 在乾淨環境驗收同一個檔案。

| 指令 | 建立時機 | 成功條件 |
|---|---|---|
| `npm run build` | A1 | 嚴格型別檢查與編譯成功，產生資訊清單所指定的擴充入口。 |
| `npm run test:unit` | A1 | 不啟動 VS Code 即可執行核心測試。 |
| `npm run test:integration` | A1 | 在隔離的 [Extension Development Host](https://code.visualstudio.com/api/working-with-extensions/testing-extension) 載入擴充，驗證啟動及已實作的編輯器行為。 |
| `npm run benchmark` | D4 | 在實際主機以 1,000 與 10,000 份合成文件各量測五輪，列出中位數與範圍。只記錄結果，不設通過門檻。 |
| `npm run package:vsix` | D5 | 用專案鎖定的[打包工具](https://code.visualstudio.com/api/working-with-extensions/publishing-extension)建立本機 VSIX，核對版本與內容，不自動發布。 |

主機測試的「復原」步驟依賴視窗焦點，執行時請勿同時開啟其他測試視窗。

測試指令必須回報執行、失敗與略過數量。必要案例失敗時回傳非零結束碼。零案例或必要案例未執行時不得判為通過。

### 打包與檢查

`npm run package:vsix` 會清除舊的編譯結果、重新建置，產生 `worldbook.vsix`，再直接讀取成品核對內容。`.vscodeignore` 採允許清單，新檔案預設不打包。需要增加內容時，同步修改 `.vscodeignore` 與 `tests/package/check.ts`。成品出現未列入的檔案、本機路徑、測試標記或來源映射註記時，指令會失敗。

Windows 可執行 `scripts\install-local.cmd`（也可雙擊），一次完成打包、檢查，並安裝或覆蓋 VS Code 中的 Worldbook。`PATH` 沒有 Node.js 時改用 VS Code 內附的版本，沒有 npm 時改用 `.tools/npm/`。編輯器位置不同時設定 `VSCODE_EXECUTABLE_PATH`。附加的參數會傳給 VS Code，例如用 `--extensions-dir` 安裝到獨立目錄。此腳本不執行測試，安裝後需重新載入視窗。

打包工具會呼叫 `npm`，須能從 `PATH` 執行。要測試安裝後的內容，先用獨立目錄安裝，再將 `WORLDBOOK_TEST_EXTENSION_DIR` 設為安裝後的擴充資料夾，重新建置並執行整合測試。

```powershell
code --user-data-dir "$PWD/.tools/vsix-test/user" --extensions-dir "$PWD/.tools/vsix-test/extensions" --install-extension worldbook.vsix
```

### 從命令列新增條目

腳本或 AI 工具需要新條目時，用這個入口取得 ID，不自行編寫。建檔規則與「新增條目」相同，ID 會登記在 `.worldbook/used-ids/`。先執行 `npm run build`。

```sh
node out/src/cli.js create <專案資料夾> <類型> [名稱 ...]
```

一個名稱建立一份草稿，不填名稱時建立一份未命名草稿。每份輸出一行 JSON，包含 `id`、`name` 與 `path`。結束碼 0 為成功，1 為建檔失敗，2 為參數錯誤。沒有 Node.js 時，可設定 `ELECTRON_RUN_AS_NODE=1`，改用 VS Code 的 `Code.exe` 執行。

## 測試分層與通過條件

每項任務驗收已實作的行為，A1 先驗證一個可獨立執行的核心案例及擴充啟動。後續功能隨任務補測，D6 再依[首版驗收案例](Worldbook.md#10-測試風險與維護)完整重跑。

| 層級 | 測試範圍 | 通過條件 |
|---|---|---|
| 單元 | 解析與欄位映射、ID、引用、關聯去重、排序、預算及權限 | 不依賴編輯器、外部服務或私人資料。相同輸入得到預期結果，錯誤輸入產生可定位的診斷，禁止外送資料不進輸出。 |
| 整合 | 隔離使用者設定、檔案監看、未存編輯、改名、撤銷、補全、懸停與跳轉 | 用 [P1 副本](tests/fixtures/README.md) 交換根目錄順序。核對完整來源路徑，兩個同 ID 角色不混用，修正壞檔後診斷更新。預設不載入其他第三方擴充。 |
| 離線驗收 | 乾淨環境中的實際 VSIX，涵蓋安裝、首次啟動、建檔、搜尋、寫作、預覽、匯出與重開 | 全程斷網，不需另裝 Node.js、npm、其他擴充或登入 AI。完成下列流程並核對資料隔離及保存結果。 |

### 範例情境

新增或改變作者看得到的功能時，在同一項任務更新[範例專案](examples/README.md)，讓作者安裝後能直接試用。

1. **加入情境。** 優先沿用鐘樓鎮的條目與設定，放不下時才新增條目或素材。內容須符合[私人專案隔離](CONTRIBUTING.md#私人專案隔離)，圖片使用自製的小檔案。
2. **寫出步驟。** 在範例說明列出操作與預期結果。範例開啟時不得有問題提示，失效或錯誤的情形寫成改動步驟，並說明如何復原。
3. **加入測試。** 在 `tests/unit/example.test.ts` 核對步驟描述的結果。只能在編輯器驗證的部分由整合測試涵蓋，或在驗收紀錄列為未測。

只調整內部結構、建置或文件時不必新增，在驗收紀錄註明不適用。

### D6 離線重現步驟

1. 準備僅預裝相容桌面版 VS Code 的乾淨測試環境，帶入 VSIX 與虛構資料副本。先確認已斷網，再從本機安裝 VSIX，首次啟動不得沿用開發機快取。只指定失效代理的結果列為未驗證。
2. 從空資料夾建立專案，新增無姓名與立繪的角色，寫入備忘。補名、搜尋並確認 ID 不變。重開後核對原稿與備忘。
3. 以兩套 P1 副本重測同名搜尋與引用。選取「紅色信封」，核對來源、預覽及附件選擇，手動匯出。正文、摘要、來源、標題、附件名與紀錄均不得含兩套禁止外送標記或真相內容。
4. 在測試副本清除可重建快取後重開。確認索引結果一致、原稿與備忘完整，未採用提案沒有成為定案。

離線重建另需預備開發工具、鎖定套件與測試主機。開發機缺少下載快取時，將離線重建列為未測或失敗，與作者端的 VSIX 驗收分開記錄。

## 驗收紀錄

首版必測第 10 章的 01～05、07～09、11。06 先驗證關聯去重，10 先驗證手動視角與資料隔離。12 由 D4 使用 1,000 與 10,000 份合成文件記錄冷啟動、搜尋、更新、記憶體及面板反應，建立基準後再訂門檻。

每次記錄任務與提交、作業系統、適用的工具版本、受測 VSIX、指令或步驟、預期與實際結果。逐案標示「通過」「失敗」「未測」及原因。必要案例未通過時保留待辦。只保留可公開的摘要，避免附上本機路徑或原始日誌。
