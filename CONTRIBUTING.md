# Git 工作流程

## 開始任務

1. 從[任務索引](tasks/README.md)確認前置條件與驗收項目。執行 `git status --short --branch`，保留他人或其他任務的未提交變更。
2. 首次提交直接建立在 `main`。之後從最新的 `main` 建立任務分支。若已設定上游，先在乾淨的主分支執行 `git pull --ff-only`。
3. 分支使用 `task/<小寫任務編號>-<簡述>`，例如 `git switch -c task/s2-language-policy`。簡述用小寫英文，單字以連字號分隔。

## Commit 訊息

Commit 標題與內文預設使用英文。標題格式為 `type(scope): summary`。類型用小寫英文，範圍可省略。若有任務編號，在摘要前加上 `[ID]`。摘要寫清楚這次改了什麼，必要時空一行補充原因與驗證結果。

| 類型 | 用途 |
|---|---|
| `docs` | 文件、企劃與任務清單 |
| `feat` | 新增功能 |
| `fix` | 修正錯誤 |
| `refactor` | 維持原有行為的程式重整 |
| `test` | 測試與虛構測試資料 |
| `chore` | 工具、建置與儲存庫維護 |

範例

```text
docs(repo): [S3] add project plan, task index, and Git workflow
test(fixtures): [P1] add same-name characters to test project isolation
fix(search): [B1] include all matching characters in alias searches
```

## 驗收與提交

1. 一次提交聚焦一項可獨立檢閱的變更。依任務驗收，文件檢查連結與內容一致性，程式變更執行相關測試。通過後才勾選任務。
2. 用 `git status --short` 和 `git diff` 檢查檔案與改動，再用 `git add -- <路徑>` 或 `git add -p` 選取本次內容。
3. 執行 `git diff --cached --check`，再以 `git diff --cached` 檢閱暫存內容。依[協作規則](AGENTS.md)排除私人資料、憑證和無關變更。首次提交前也要確認 Git 作者名稱與信箱適合公開。
4. 用 `git commit` 提交，再以 `git log -1` 和 `git status --short` 核對結果。

## 合併條件

合併前以 `git diff main...HEAD` 檢查整個任務的差異。確認驗收通過、相關檢查成功、沒有未解衝突或待處理的審閱意見，且內容可公開。

本機開發可切回 `main` 後執行 `git merge --ff-only task/s2-language-policy`（以 S2 為例）。若無法快轉，先在任務分支整合最新主線並重新驗收。透過 Pull Request 協作時，列出任務編號、變更摘要與驗證結果，依儲存庫的審閱規則合併。
