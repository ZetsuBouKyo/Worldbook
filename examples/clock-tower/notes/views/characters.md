# 條列條目

用「Markdown: 開啟預覽」查看結果。這個頁面不是條目，清單會隨條目更新。

## 所有角色

```dataview
TABLE name_en AS 英文名, organizations AS 組織, status AS 狀態
FROM "notes/content/characters"
SORT name_zh_tw ASC
```

## 修鐘人知道的事實

```dataview
LIST summary
WHERE type = "fact" AND contains(known_by, "chr_9t3vk6p2ndx7")
```
