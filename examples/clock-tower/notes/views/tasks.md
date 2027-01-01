# 待辦

待辦不是條目。`.worldbook/config.yaml` 的 `query_directories` 列出了它們的資料夾，所以能在這裡查詢。

## 未完成

```dataview
TABLE id AS 編號, status AS 狀態, depends_on AS 要先完成
FROM "notes/tasks"
WHERE status != "done"
SORT id ASC
```
