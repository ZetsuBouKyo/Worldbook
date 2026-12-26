# 國度與角色數

用「Worldbook: 預覽條目」查看結果。角色檔填寫所屬的國度，國度檔不必記錄人數。

```dataview
TABLE WITHOUT ID link(country.file.link, country.name_zh_tw) AS 國度, length(filter(rows.type, (t) => t = "character")) AS 角色數
FROM "notes/countries" OR "notes/characters"
FLATTEN choice(type = "country", list(id), countries) AS country_id
GROUP BY country_id
FLATTEN filter(rows, (r) => r.type = "country")[0] AS country
WHERE country
SORT country.name_zh_tw ASC
```
