# 資料格式

所有內容都是本機的 UTF-8 文字檔，不裝擴充也能讀寫。本頁對應 `schema_version: 1`。

## 專案檔案

| 路徑 | 內容 | 備份 |
|---|---|---|
| `.worldbook/config.yaml` | 專案設定 | 必要 |
| `.worldbook/templates/` | 新條目使用的 Markdown 範本，檔名對應各類型的 `template` | 必要 |
| `.worldbook/templates/reply-format.md` | 附在交付文字最後的[回覆格式](guide.md#設定-ai-的回覆格式)，可省略 | 依需要 |
| `.worldbook/used-ids/` | 每個空檔案代表一個已保留的 ID，刪除條目後也請保留 | 必要 |
| `.worldbook/memo.md` | 創作備忘 | 必要 |
| `.worldbook/writing-tasks/` | [創作任務](#創作任務)，一個任務一個檔案 | 依需要 |
| `notes/` | 條目原稿，實際位置由設定檔決定 | 必要 |
| `notes/proposals/` | 待審提案，一律不進索引 | 依需要 |

索引只存放在記憶體，隨時可以重建。每個檔案上次選用的任務存放在 VS Code 本機儲存區，不寫入專案。

### 格式的相容性

從 1.0 起，所有 1.x 版本都使用 `schema_version: 1`，並遵守以下規則：

- 只新增可省略的欄位與設定，不改名、不刪除，也不改變既有欄位的意義。
- 舊專案不必修改就能在新版使用，工具也不會自行改寫。
- 新版加入的設定，在舊版會列為「沒有這項設定」的警告，其餘照常使用。
- 條目裡你自己加的欄位一律保留，不會提示。工具日後新增固定欄位時，會在更新說明列出名稱。
- 1.9 新增固定欄位 `applies_to_members`，1.11 新增 `loop_start`。設定檔已經用這些名稱宣告自己的欄位時，以你的宣告為準，工具不套用新的意義。

格式若必須改變，會改用新的 `schema_version`，並提供轉換方式。

### 條目範本

範本是一般的 Markdown 檔，開頭可以寫上這個類型常用的欄位：

```markdown
---
status: idea
version: 1.0.0
id:
type:
name_zh_tw:
countries: []
---

## 外觀
```

- `id`、`type`、名稱欄位與 `name_status` 由工具填寫，範本裡可以留空，用來決定順序。
- 其他欄位、註解與順序照範本。`status` 就是新條目的預設狀態，沒寫時為 `draft`。
- 範本沒列的必要欄位會補在最前面。整段開頭欄位都可省略。
- 欄位格式有誤時不會建立條目，並提示是哪個範本。

修改範本只影響之後建立的條目。

## 專案設定

```yaml
schema_version: 1
project_id: my-story
language: zh_tw
name_field: name_zh_tw
search_fields: [name_en]
exclude: [notes/views, notes/archive]
ignore_plain_files: true
types:
  character:
    label: 角色
    prefix: chr
    directory: notes/content/characters
    template: character.md
    references:
      countries: {target: country, many: true}
  country:
    label: 國度
    prefix: cty
    directory: notes/content/countries
```

| 欄位 | 說明 |
|---|---|
| `project_id` | 專案識別，初始化時自動產生 |
| `language` | 創作語言，影響草稿與交付文字的固定標題。以 `zh` 開頭時使用中文，其餘使用英文 |
| `name_field` | 存放顯示名稱的欄位 |
| `search_fields` | 可省略。其他可供搜尋的文字欄位，例如英文名。只供搜尋，不會在文字中自動命中，也不影響顯示名稱。禁止外送的條目仍會檢查這些名稱是否外洩 |
| `exclude` | 不讀取的資料夾，不分大小寫。類型的 `directory` 或 `query_directories` 的資料夾位於其中時，檔案不會讀取，並在該行顯示警告。`notes/proposals` 一律不讀取 |
| `query_directories` | 可省略。[查詢](#查詢)另外讀取的資料夾，例如 `[notes/tasks]`，包含子資料夾。其中的 Markdown 檔案不會成為條目，見[不是條目的檔案](#不是條目的檔案) |
| `ignore_plain_files` | 可省略。`true` 表示略過類型目錄中沒有 `id` 與 `type` 的檔案，見[類型目錄中的說明文件](#類型目錄中的說明文件)。新專案預設寫上 `true` |
| `types` | 條目類型。`prefix` 是新 ID 的前綴，`directory` 是存放位置，`template` 可省略 |
| `references` | 存放其他條目 ID 的欄位。`target` 須為已宣告的類型，`many: true` 表示清單，省略時只存一個 ID。只能宣告第一層欄位，填寫 `shifts.keeper` 這類路徑會視為設定錯誤 |
| `also` | 可省略，寫在引用欄位的設定中。`target` 以外也接受的類型，例如 `[organization]`，見[接受多種類型](#接受多種類型) |
| `story_order` | 可省略，寫在引用欄位的設定中。`true` 表示欄位中的條目發生得比較早，見[故事先後](#故事先後) |
| `valid_from`、`valid_until` | 可省略，寫在引用欄位的設定中。`true` 表示條目從該事件開始成立，或到該事件為止，見[開始與結束](#開始與結束) |
| `knows` | 可省略，寫在引用欄位的設定中，`target` 須為 `character`。`true` 表示欄位中的角色知道這個條目，見[角色的認知](#角色的認知) |
| `exclusive` | 可省略，寫在引用欄位的設定中，須搭配 `many: true`。`true` 表示清單中的條目只會發生其中一個，見[分歧與合流](#分歧與合流) |
| `reading_order` | 可省略，寫在引用欄位的設定中，須搭配 `many: true`。`true` 表示清單的排列就是閱讀順序，見[場景與閱讀順序](#場景與閱讀順序) |
| `fields` | 可省略，寫在類型的設定中。自訂欄位與可選的值，見[自訂欄位與狀態](#自訂欄位與狀態) |
| `search` | 可省略，寫在類型的設定中。`false` 表示這個類型不出現在條目搜尋與篩選，見[不進搜尋與創作背景](#不進搜尋與創作背景) |
| `context` | 可省略，寫在類型的設定中。`false` 表示這個類型不會自動帶進創作背景 |
| `ignore_references` | 可省略。不代表關聯的欄位名稱，例如 `[confused_with]`，在任何一層都有效。這些欄位的 ID 仍顯示名稱，但不算引用。不可填寫路徑、固定欄位或 `references` 已宣告的欄位 |
| `unique_fields` | 可省略。值不可重複的欄位，見[識別欄位查重](#識別欄位查重) |
| `images` | 可省略。尋找條目圖片的路徑，見[圖片路徑](#圖片路徑) |
| `context.depth` | 可省略。各創作模式預設的[關聯層數](guide.md#關聯層數與內文比對)，例如 `{new-character: 1, new-chapter: 2, free-ideas: 0}`。須為 0 以上的整數，沒寫的模式沿用內建值 1、1、0。只能填寫這三種內建模式，其他名稱會視為設定錯誤 |
| `context.modes` | 可省略。[自訂創作模式](#自訂創作模式) |

路徑使用正斜線，不可指向專案外部或使用目錄連結。引用欄位、名稱欄與 `search_fields` 不可互相重複，也不可與下節的固定欄位同名，否則設定檔無法載入。

存檔後會自動檢查設定檔，結果列在「問題」面板，點選可跳到該行：

| 情況 | 處理方式 |
|---|---|
| 內容有誤，例如缺少 `label` | 說明原因，修正前暫停使用這個專案 |
| 沒有這項設定，例如把 `template` 拼成 `templte` | 警告，並猜測正確的名稱。專案照常使用，但這項設定不會生效 |
| 兩個類型使用相同的 `prefix` | 警告。專案照常使用，但無法從 ID 分辨類型 |
| `schema_version` 比目前支援的新 | 提示更新 Worldbook，不讀取也不更動專案 |

多個類型可以共用同一個 `directory`。

### 類型目錄中的說明文件

類型目錄與其子資料夾中的每個 `.md` 都視為條目。要在裡面放 `README.md` 這類說明文件時，在設定檔加入：

```yaml
ignore_plain_files: true
```

- `id` 與 `type` 都沒有填寫的檔案不算條目，不列入「問題」面板，也不進入搜尋、引用檢查、創作背景與查詢。沒有開頭欄位，或只有其他欄位，都適用。
- 下列檔案很可能是有誤的條目，仍會提示：`id` 與 `type` 只填寫其中一個、YAML 有誤、開頭欄位沒有結尾或不是欄位與值，以及檔名符合工具產生的 ID 格式，例如 `chr_7km2x9qp4n8h.md`。
- 引用的 ID 與略過的檔案同名時，仍會提示找不到條目。
- 補上 `id` 與 `type` 後，檔案就成為條目。
- 省略或 `false` 時不略過，這些檔案都會提示。既有專案不會自動加上這項設定。

啟用後，手動建立的條目若完全漏寫 `id` 與 `type`，不會提示。

### 自訂欄位與狀態

在類型加入 `fields`，就能在填寫時補全欄位名稱，並列出可選的值：

```yaml
types:
  character:
    label: 角色
    prefix: chr
    directory: notes/content/characters
    fields:
      playable: {values: [true, false]}
      traits: {values: [勇敢, 謹慎, 固執], many: true}
      height: {}
  chore:
    label: 待辦
    prefix: chore
    directory: notes/chores
    fields:
      status: {values: [ready, in_progress, done]}
```

| 設定 | 說明 |
|---|---|
| `values` | 可省略。可選的值，接受文字、數字、`true` 與 `false`，不可重複。省略時只補全欄位名稱，不檢查值 |
| `many` | 可省略。`true` 表示可填多個值，寫成清單 |

- 只能宣告第一層欄位。名稱不可與固定欄位、名稱欄或該類型已有其他用途的欄位重複，`status` 例外。可以同時列入 `search_fields` 或 `unique_fields`。
- 已經填好的值也會列出全部選項，選取後取代原值，保留行末註解。操作方式見[自訂欄位與固定的值](guide.md#自訂欄位與固定的值)。
- 清單外的值列為警告，清單中逐項檢查。文字 `"true"` 與 `true` 是不同的值。沒有 `many: true` 的欄位填成清單時也會警告。檔案不會修改，條目照常使用。
- 沒有填寫、沒有 `values` 或沒有宣告的欄位不檢查。
- 在 `type` 已宣告的條目中，`status`、`name_status`、`visibility` 與 `external_use` 由工具提供選項，不必宣告。

宣告 `status` 會取代內建的四種狀態，只適用於該類型。須填寫 `values`，值都是文字，不可使用 `many`。清單外的值會列為問題。自訂的狀態沒有內建狀態的作用：

| 內建狀態 | 作用 |
|---|---|
| `idea` | 在創作背景中排在後面 |
| `deprecated` | 不進創作背景、關係圖、隸屬與數值的計算 |
| `spec` | 創作背景不標示未定案，其餘狀態都會標示 |

需要這些作用時，把對應的內建狀態也列入 `values`。

### 不進搜尋與創作背景

待辦等類型不屬於故事內容時，在類型加入 `search: false` 或 `context: false`，兩者可以分開使用，省略時都是 `true`：

- `search: false`：不出現在搜尋、篩選與其他選取條目的清單。引用欄位與 `[[` 的補全、跳轉、失效檢查與[查詢](#查詢)照常。
- `context: false`：文字提到名稱、連結或有引用關係時，都不會帶進創作背景。正在編輯的條目，以及作者指定或釘選的條目仍會列入。需要完全禁止交付時，改用條目的 `external_use: forbidden`。

### 識別欄位查重

供其他程式使用的英文代號等欄位，可用 `unique_fields` 檢查有無重複。這項設定寫在最外層，與 `types` 對齊：

```yaml
unique_fields:
  - {field: code_name, types: [character, organization]}
  - {field: code_name, types: [country]}
```

| 欄位 | 說明 |
|---|---|
| `field` | 必填。第一層的欄位名稱，不可使用[固定欄位](#條目) |
| `types` | 必填。一起比對的類型，須為已宣告的類型 |

- 同一條規則的類型一起比對，不同規則互不影響。上例中，角色與組織不可使用相同的 `code_name`，國度則可以和角色相同。
- 比對時不分大小寫，也忽略前後空白。只比對文字與數字，沒有填寫或填成清單時略過。
- 重複的每個條目都會在「問題」面板列為警告，並附上其他條目的位置。工具不會修改檔案。
- ID 相同的檔案只提示 ID 重複。

1.5 之前的版本會將 `unique_fields` 列為警告，其餘照常使用。

### 自訂創作模式

`context.modes` 加入的模式會排在內建的三種之後，用「選擇創作模式」切換：

```yaml
context:
  modes:
    refine-character:
      label: 完善角色
      description: 補充既有角色的生平與關係
      priority_types: [event, relationship]
      depth: 1
      max_entries: 30
      max_tokens: 8000
      instruction: 補充這個角色的生平，不更動既有事件。
```

| 欄位 | 說明 |
|---|---|
| 模式的鍵，例如 `refine-character` | 只能使用文字、數字、`_` 與 `-`，不可和內建模式同名。改名後，選用舊名稱的工作會改用「新增角色」並提示 |
| `label` | 必填。顯示的名稱 |
| `description` | 選單中的說明。省略時列出優先納入的類型 |
| `priority_types` | 優先納入的類型，須為已宣告的類型，排列順序沒有影響。只提高直接關聯條目的優先級，不會加入其他條目。國度不會自動優先，需要時一併列出 |
| `depth` | 關聯層數，0 以上的整數，預設 1 |
| `max_entries` | 最多考慮幾個條目，1 以上的整數，預設 30 |
| `max_tokens` | 背景的 token 上限，1 以上的整數，預設 8000 |
| `instruction` | 每次交付時放在「本次指示」最前面的文字，後面接作者當次的指示 |

1.2 之前的版本會將 `modes` 列為警告，其餘照常使用。

例如，在 `types:` 下方加入以下內容，就能建立、搜尋與引用「星球」。`planet` 須和 `character` 對齊。

```yaml
  planet:
    label: 星球
    prefix: pln
    directory: notes/content/planets
```

### 群組與關係

組織、隊伍、種族、同一角色的不同版本等，都用「群組」類型記錄，以 `kind` 區分，例如 `kind: 隊伍`。`kind` 自由填寫，沒有特別的行為，輪替等規則請寫在內文。

新專案已內建這個類型。0.2 以前建立的專案請先執行「初始化專案」補回 `organization.md` 範本，再把以下內容加入設定檔：

```yaml
  organization:
    template: organization.md
    label: 群組
    prefix: org
    directory: notes/content/organizations
    references:
      organizations: {target: organization, many: true}
```

角色的 `references` 也要加入 `organizations`：

```yaml
    references:
      organizations: {target: organization, many: true}
```

類型名稱須為 `organization`，欄位須為 `organizations`，群組頁才會列出成員。

- 成員可以是角色，也可以是其他群組，都由成員填寫自己的 `organizations`。
- 群組直接或間接屬於自己時，「問題」面板列為錯誤。
- 同群組的成員不會自動產生關係。群組的關係預設只屬於群組，在條目標明後才[沿用到成員](#沿用到成員)。
- 成員在何時加入、離開或擔任什麼身分，可另以[關係條目](#以關係記錄隸屬)記錄。

1.6 以前建立的專案顯示為「組織」，不修改也能照常使用。需要時加入以下設定：

1. 要讓群組包含群組，在 `organization` 加入上方的 `references`。
2. 要讓關係連到群組，在關係類型的 `from` 與 `to` 加入 [`also`](#接受多種類型)。
3. 要改變顯示名稱，把 `organization` 的 `label` 改為「群組」。

#### 接受多種類型

引用欄位可用 `also` 列出 `target` 以外也接受的類型。新專案的關係已內建，兩端可填角色或群組：

```yaml
  relationship:
    # 其他設定
    references:
      from: {target: character, also: [organization]}
      to: {target: character, also: [organization]}
```

- `also` 可省略，寫成清單，其中的類型都須已宣告。補全、跳轉與檢查都適用。
- 不可與 `story_order`、`reading_order`、`valid_from`、`valid_until`、`knows` 或 `exclusive` 並用，否則設定檔無法載入。
- 1.7 之前的版本會將 `also` 列為警告，並提示連到群組的關係類型不符。
- 關係的對象是物品、理想或地位時，先自訂類型，再加入 `also`。例如宣告類型 `ideal`，並將 `to` 改為 `{target: character, also: [organization, ideal]}`，就能記錄「船長追求自由」。

#### 關係條目

同時宣告 `from` 與 `to` 兩個引用欄位的類型視為關係，側欄會顯示方向與對象。關係條目可另填 `kind`，例如 `kind: 信任`。

一個條目記錄一段關係。關係結束時在 `ended_by` 填入事件，若轉為另一種關係，再建一個條目。新專案已內建 `ended_by`，既有專案請在關係類型的 `references` 加入：

```yaml
      event: {target: event, valid_from: true}
      ended_by: {target: event, valid_until: true}
```

#### 沿用到成員

關係的一端是群組時，填寫 `applies_to_members`，那一端的成員就適用同一段關係，不必逐人建立條目：

```yaml
from: org_5t9kw2x7md4q   # 稅關
to: org_7m4xq2t9kw6d     # 船隊
kind: 追查
applies_to_members: to   # 每個船員都被追查，但不是每個稅吏都參與
```

| 值 | 意義 |
|---|---|
| `from` | 起點群組的成員適用 |
| `to` | 終點群組的成員適用 |
| `both` | 兩端的成員都適用 |
| 省略 | 只屬於群組本身 |

- 下層群組的成員也適用。開始、結束與故事位置，都依群組的那個條目判斷。
- 結果由工具推算，不會產生檔案。群組的關係修改後，成員的頁面隨即更新。
- 填入其他值、該端不是群組，或填在不是關係的條目時，「問題」面板會提示。

個人的情形和群組不同時，另建一個關係條目。`kind` 完全相同的關係，由較具體的取代：

1. 人對人。
2. 人對群組。
3. 群組對群組。

- 同一層中，較內層的群組優先。仍分不出高下時並列，不替你選擇。
- 雙向關係的兩個方向分開判斷。只有在故事位置成立的關係才會取代別人。
- 數值寫 0 也算不同。例如船隊敵視稅關，其中一人的「敵視」填 0，表示他並不敵視。
- `kind` 不同或沒有填寫時互不取代，全部列出。

既有專案不需要改設定檔，直接在關係條目加上這個欄位即可。

#### 以關係記錄隸屬

平常只需填寫 `organizations`。要記錄中途加入、離開、身分或臥底時，在關係類型的 `kinds` 標明 `membership: true`：

```yaml
    kinds:
      - {label: 隊員, from: 隊員, to: 隊伍, membership: true}
      - {label: 臥底, membership: true}
```

再以這個種類建立關係，`from` 是成員，`to` 是群組：

```yaml
from: chr_4h8mq2w7kx9d
to: org_7m4xq2t9kw6d
kind: 臥底
event: evt_2w7tk4q9md6x
known_by: [chr_4h8mq2w7kx9d]
```

- 同一人與同一群組兩處都寫時，以關係條目為準。
- 離開之後，不再沿用群組的關係。`known_by` 的寫法和其他條目相同，用來記錄誰知道他的身分。
- `to` 不是群組時，「問題」面板會提示。

### 關係的種類

在關係類型加入 `kinds`，與 `references` 對齊，輸入 `kind` 時就會補全這些種類。新專案內建親子、手足、師徒、主從、信任與利用，可以自行增刪。

```yaml
    kinds:
      - 信任
      - {label: 師徒, from: 徒弟, to: 師父}
      - {label: 手足, mutual: true}
```

| 欄位 | 說明 |
|---|---|
| `label` | 種類的名稱，不可重複。只有名稱時可直接寫文字 |
| `from`、`to` | 可省略。起點與終點各是什麼身分，會顯示在側欄與交付文字，例如「送信人（徒弟）→ 港務長（師父）」 |
| `mutual` | 可省略。`true` 表示選用這個種類時，自動在條目加上 `mutual: true`。條目已有 `mutual` 時不更動 |
| `categories` | 可省略。這個種類屬於哪些大類，可填多個，供側欄與關係圖篩選 |
| `membership` | 可省略。`true` 表示起點是終點群組的成員，見[以關係記錄隸屬](#以關係記錄隸屬) |

大類固定為以下七種，例如 `{label: 戀人, categories: [affection]}`。填入其他值時，設定檔會列出警告。大類只供篩選，不影響[沿用的取捨](#沿用到成員)。

| 值 | 大類 | 例子 |
|---|---|---|
| `kinship` | 親屬 | 親子、手足、夫妻 |
| `affection` | 情感 | 戀人、朋友、仰慕 |
| `conflict` | 對立 | 敵對、競爭 |
| `hierarchy` | 上下 | 師徒、主從 |
| `cooperation` | 合作 | 同盟、契約 |
| `debt` | 恩怨 | 救命恩人、欠債 |
| `nature` | 本質 | 同一人的不同版本、轉世、創造者 |

- 清單只供補全。條目可以填寫其他種類，不會列為問題。
- 只有同時宣告 `from` 與 `to` 引用欄位的類型可以使用 `kinds`，否則設定檔無法載入。
- 雙向關係只建一個條目，在條目填寫 `mutual: true`，兩端的頁面都會列出。是否雙向只看條目，不看設定檔。`mutual` 只能是 `true` 或 `false`。

### 角色之間的數值

先在設定檔宣告數值的名稱與範圍。新專案只內建好感度，既有專案請自行加入。

```yaml
  character:
    # 其他設定
    attitudes:
      affection: {label: 好感度, min: 0, max: 100}
  relationship:
    # 其他設定
    shared_values:
      bond: {label: 羈絆, min: 0, max: 100}
```

| 位置 | 用途 |
|---|---|
| `character` 的 `attitudes` | 一個人對另一個人的數值，寫在角色檔。名稱不可為 `to` |
| 關係類型的 `shared_values` | 兩人共用的數值，寫在關係條目。名稱不可與固定欄位、名稱欄、搜尋欄、引用欄位、`kind` 或 `mutual` 相同 |

`label` 必填，`min` 與 `max` 可省略。接著在角色檔填寫：

```yaml
attitudes:
  - to: chr_4h8mq2w7kx9d
    affection:
      - {value: 50}
      - {value: 20, since: evt_6x3dm8w2kq7t}
```

數值不會改變時，直接寫 `affection: 50`。共用的數值寫在關係條目，寫法相同，例如 `bond: 70`。

兩個方向的數值不同時，在設定檔標明 `by_direction: true`，例如 `hostility: {label: 敵對程度, min: 0, max: 100, by_direction: true}`。甲恨乙 100、乙恨甲 10，就各建一個單向關係。寫在雙向關係的數值適用於兩個方向。同一方向寫在兩個條目時，仍會提示重複。

- `since` 是數值開始生效的事件。沒有 `since` 的是初始值，最多一筆。
- 每個對象只寫一筆，把對他的所有數值寫在一起。
- 共用的數值，同一對角色只能寫在一個關係條目。
- 超出範圍、對象重複、對象或事件不存在，以及沒有宣告的名稱，「問題」面板都會提示。

### 故事先後

引用欄位標上 `story_order: true` 後，填在其中的條目都比目前條目早發生。`target` 須與所在類型相同。新專案的事件與篇章已內建 `after`。

```yaml
  event:
    label: 事件
    prefix: evt
    directory: notes/lore/events
    references:
      after: {target: event, many: true, story_order: true}
      after_earlier_cycle: {target: event, many: true}
```

只需填寫直接相鄰的先後，其餘由工具推算。前後矛盾時，「問題」面板列為錯誤，並列出經過的條目。

迴圈分成兩種，寫法不同：

| 情形 | 寫法 |
|---|---|
| 同一段時間一再重來 | 自訂 `after_earlier_cycle` 之類的欄位，表示發生在更早的一輪。它沒有標 `story_order`，因此只算一般引用，指回同一個事件也不會報錯 |
| 後來的事造成先前的事，例如回到過去 | 照實填寫 `after`，再標明[迴圈的起點](#迴圈的起點) |

#### 迴圈的起點

後來的事造成先前的事時，`after` 會繞成一圈。在讀者最先遇到的事件填寫 `loop_start: true`：

```yaml
name_zh_tw: 收到設計圖
after: [evt_2f7jd5sz8p4g]   # 多年後寄出設計圖
loop_start: true
```

- 推算先後時，略過從圈內指回起點的 `after`，其餘照常計算。上例中，「收到設計圖」早於「寄出設計圖」。
- 每個迴圈各標一個起點。沒有標明的迴圈照舊列為錯誤，因為工具無法分辨是劇情還是填反了。能從篇章的閱讀順序判斷時，錯誤會建議標在哪個事件。
- 起點不在任何迴圈中時，「問題」面板會提示。

#### 分歧與合流

多結局或互斥的世界線，用標明 `exclusive: true` 的欄位列出只會發生其中一個的事件。新專案的事件已內建 `branches`，既有專案請自行加入：

```yaml
  event:
    # 其他設定
    references:
      after: {target: event, many: true, story_order: true}
      branches: {target: event, many: true, exclusive: true}
```

```yaml
name_zh_tw: 抉擇之日
branches: [evt_4k8xw2mq7t3d, evt_9r5hv1nc6y8b]
```

- `target` 須與所在類型相同，該類型也要有 `story_order` 欄位，否則設定檔無法載入。
- 列出的事件視為發生在分歧之後，不必再填 `after`。其他事件照常填寫 `after`，由工具推算各自屬於哪條線。分歧之中可以再有分歧。
- **合流。** `after` 同時填寫互斥的事件時，表示在任一個之後，其餘照舊表示全部之後。合流後的事件不屬於任何一條線。
- 互斥的事件少於兩個，或其中一個發生在另一個之後時，「問題」面板會提示。

故事位置在分歧前後時，各條線的狀態如下：

| 故事位置 | 事件、關係、事實、數值與認知 |
|---|---|
| 分歧之前 | 可能發生 |
| 其中一條線 | 這條線的照常判斷，其他線的為「不成立」 |
| 合流之後 | 先後未定，因為無法得知走過哪條線 |

### 開始與結束

事實、關係等條目可以記錄從哪個事件開始成立，到哪個事件為止。創作背景會依[故事位置](guide.md#撰寫前傳)判斷它們是否已發生或已結束。

```yaml
  fact:
    label: 事實
    prefix: fct
    directory: notes/lore/facts
    references:
      event: {target: event, valid_from: true}
      ended_by: {target: event, valid_until: true}
```

欄位名稱可自訂。每種類型各只能有一個，只存一個 ID，`target` 的類型須有 `story_order` 欄位，否則設定檔無法載入。新專案的事實與關係已將 `event` 標為 `valid_from`，關係另有標為 `valid_until` 的 `ended_by`。

沒有填寫開始的事件時，表示沒有記錄時間。結束早於開始時，「問題」面板列為錯誤。

### 場景與閱讀順序

引用欄位標上 `reading_order: true` 後，清單的排列就是閱讀順序，看過前一篇才看下一篇。清單放在哪種條目由你決定，新專案內建在國度的 `chapters`。

```yaml
  novel:
    label: 小說
    prefix: nov
    directory: notes/content/novels
    references:
      chapters: {target: chapter, many: true, reading_order: true}
```

- 小說、漫畫、電影把所有篇章放在同一份清單，就是線性。
- 可選擇地區的遊戲讓每個地區各有一份清單，地區之間沒有先後。
- 同一個篇章放在多份清單時，分開計算。
- 篇章不在任何清單時，只看解鎖條件。

被這種清單指向的類型，可以使用下列欄位。其他類型的同名欄位不受影響，也不檢查。

| 欄位 | 說明 |
|---|---|
| `scenes` | 場景清單，排列就是呈現的順序，欄位見下表 |
| `unlock` | 要先看過的篇章，每一項都要符合。`{any: [ID, ID, ID], count: 2}` 表示任選兩個，省略 `count` 時為一個 |
| `unlock_note` | 次數、道具等其他解鎖條件，只供顯示 |
| `requires` | 讀者必須先知道的事件或事實，填 ID。也可寫一句話，但無法檢查 |

```yaml
scenes:
  - heading: 收燈之前
    events: [evt_3x7kd9m2vt6p]
    reveals: [fct_6t3ym9r2wq8c, 賣燈人認得他]
    plants: [stl_4k7nw3q8pm5x]
  - heading: 鐘聲
    mentions: [evt_3x7kd9m2vt6p]
```

| 場景欄位 | 說明 |
|---|---|
| `heading` | 內文小節的標題，用來跳轉。還沒寫內文時可省略 |
| `events`、`mentions` | 這場戲發生的事件，以及只是提到或回憶的事件 |
| `reveals` | 讀者在這裡得知的條目，填 ID 或一句話 |
| `plants`、`hints`、`pays_off` | 鋪陳、暗示或回收的劇情線 |
| `scope` | 只適用於某些分支或角色版本的說明。填寫後，這場戲最多算可能看過 |

其他欄位可自由增加，例如 `purpose`、頁數或時長。

### 劇情線

類型名稱須為 `storyline`。線索可以寫在三個地方，工具會合併列出：

- 場景的 `plants`、`hints`、`pays_off`。
- 其他條目的同名欄位，例如卡片。建議在設定檔宣告，才有補全與類型檢查。
- 劇情線的 `clues`。適合不想在篇章提到劇情線名稱的時候。

```yaml
progress: planted
clues:
  - {in: chp_6d2xr9t4vh8m, heading: 收燈之前, role: plants}
```

`role` 填 `plants`、`hints` 或 `pays_off`。沒有 `in` 的項目視為你自己的筆記，不檢查。

`progress` 為 `planned`、`planted`、`partial`、`resolved`、`open` 或 `dropped`，依序為規劃中、鋪陳中、部分揭露、已回收、刻意留白、放棄。後兩者不會提示缺少回收。

### 升級既有專案

舊專案不必修改也能照常使用。需要劇情功能時，在設定檔加上 `story_order` 與 `reading_order` 的欄位即可。事實與關係的 `event` 可加上 `valid_from: true`。需要互斥的世界線時，在事件加上 [`branches`](#分歧與合流)。

### 圖片路徑

`images` 是可省略的清單，用來尋找各條目的圖片，供[瀏覽條目的圖片](guide.md#瀏覽條目的圖片)使用。放在類型底下，與 `references` 對齊。

```yaml
  character:
    label: 角色
    prefix: chr
    directory: notes/content/characters
    references:
      countries: {target: country, many: true}
    images:
      - {label: 肖像, path: "pictures/portraits/{picture_key}/{looks}/**/*"}
      - {label: 場景, path: "pictures/scenes/{countries.picture_key}/{picture_key}_*"}
```

| 寫法 | 說明 |
|---|---|
| `{looks}` | 代入目前條目的欄位。清單會逐一比對，沒有對應的資料夾時只是沒有結果 |
| `{countries.picture_key}` | 沿著 `references` 宣告的欄位，代入所引用條目的欄位。引用多個條目時逐一比對 |
| `*` | 比對一層資料夾或檔名中的任意文字 |
| `**` | 比對任意層資料夾，須單獨成一段 |

路徑從專案根目錄算起，使用正斜線，第一層須為固定的資料夾名稱。最後一段比對檔名，不寫副檔名，支援 PNG、JPG、WebP、GIF 與 SVG。大小寫視為相同。

同一張圖片可以符合多個條目的路徑，「圖片」頁會在圖片下方列出其他條目的連結。這些條目的類型都要設定 `images`。

欄位沒有填寫，或值含有斜線、萬用字元等不能當檔名的符號時，略過該條規則，避免列出其他條目的圖。`exclude` 的資料夾、名稱以 `.` 開頭的資料夾與連結不會讀取。

## 條目

每份條目是一個 Markdown 檔，以 `---` 包住的 YAML 欄位開頭。

```markdown
---
id: chr_7km2x9qp4n8h
type: character
status: draft
name_zh_tw: 送信人
name_en: Courier
aliases: [紅信使]
countries: [cty_f3w8ma2k7d9p]
---

# 送信人

她再也不接紅色信封。詳見 [[cty_f3w8ma2k7d9p|霧港]]。
```

| 欄位 | 說明 |
|---|---|
| `id` | 必填，專案內不可重複。改名、搬移或改類型時不變。由工具產生的 ID 為類型前綴、底線 `_` 加 12 個小寫英文字母或數字，用過就不再產生。也接受自訂的既有 ID，但工具不保留刪除後的自訂 ID，請自行避免重用。含有 `#`、`\|`、`[` 或 `]` 的 ID 只能用於引用欄位，無法用 `[[ ]]` 連結，「問題」面板會提示 |
| `type` | 必填，設定檔宣告的類型 |
| `status` | `idea`、`draft`、`spec`、`deprecated`，依序為靈感、草稿、定案、廢棄。廢棄條目不進創作背景。類型可以改用[自己的狀態](#自訂欄位與狀態) |
| `name_status` | `unnamed`、`temporary`、`confirmed`，依序為未命名、暫名、定名 |
| `aliases` | 別名清單，可搜尋，也會在文字中命中 |
| `former_names` | 舊名清單，只供搜尋，不會自動命中 |
| `keywords` | 文字出現這些詞時列為創作背景的候選。單一個字不會自動觸發 |
| `tags` | 標籤清單，只供[篩選](guide.md#依分類搜尋)，不會在文字中命中。也可只寫一個標籤 |
| `summary`、`summary_short` | 摘要與短摘要，空間不足時可替代全文 |
| `summary_hash` | 由「確認此條目的摘要」寫入，請勿手改。原文變動後會標示摘要過期 |
| `visibility` | `author` 或 `player`，未填視為 `author`。目前只檢查填寫是否有效 |
| `external_use` | `allowed`、`confirm`、`forbidden`。未填視為 `confirm`，無法辨識的值按 `forbidden` 處理。`forbidden` 的條目不會交付，可以[只允許一次](guide.md#這次允許交付) |
| `known_by` | 知道這項內容的角色 ID 清單，也可寫出[狀態與強度](#角色的認知)。未填表示沒有記錄，除了設定檔標記的參與者，不推定任何角色知情 |

其他欄位可自由增加，工具會原樣保留。其中符合工具產生格式且找得到條目的 ID [也算引用](guide.md#顯示名稱與相關條目)，巢狀欄位也一樣。自訂 ID 須放在 `references` 宣告的欄位才算。列入 `search_fields` 的欄位可供搜尋，每欄填一段文字。YAML 有誤時該檔暫不索引，並在「問題」面板指出位置，原稿不會被改寫。

內文以 `[[ID]]` 或 `[[ID|顯示文字]]` 連到其他條目，找不到對象時會在「問題」面板提示。ID 後可用 `#` 加上章節標題，例如 `[[ID#外貌]]` 或 `[[ID#外貌|顯示文字]]`，第一個 `#` 之前是 ID。在表格裡寫成 `[[ID\|顯示文字]]`，直線前加上 `\`，否則其他 Markdown 工具會把它當成欄位的分隔。章節須是以 `#` 標示的標題，比對時忽略首尾空白與英文大小寫，標題含有 `|`、`[` 或 `]` 時無法連結。標題以「猜想」或 `Guesses` 開頭的小節，以及 HTML 註解，不會進入交付內容。

### 角色的認知

`known_by` 每一筆可以只寫角色 ID，等於「知道，100」，也可以寫出細節：

```yaml
known_by:
  - chr_4h8mq2w7kx9d
  - {who: chr_5w8jm4r7hq2c, as: mistaken, strength: 80, since: evt_2w7tk4q9md6x, belief: 以為信是弟弟寫的}
```

| 欄位 | 說明 |
|---|---|
| `who` | 必填，角色 ID |
| `as` | `knows`、`suspects`、`mistaken`、`can_infer`，依序為知道、懷疑、誤信、可推理。省略時為 `knows` |
| `strength` | 0～100 的整數，省略時為 100。`knows` 填 0 表示忘記，視為不知情 |
| `since` | 可省略。從哪個事件開始 |
| `belief` | 角色以為的版本，或手上的線索。`knows` 以外必填 |

- **參與者自動知情。** 設定檔的引用欄位標上 `knows: true` 後，其中的角色視為「知道，100」，不必再寫進 `known_by`。新專案的事件 `participants` 已標記，既有專案可自行加上。
- **覆寫。** 同一角色兩邊都有時，以 `known_by` 為準。例如參與者當時昏迷，可填 `{who: ID, strength: 0}`。
- **填寫有誤。** 「問題」面板會指出欄位。狀態、強度等值無法辨識時，該筆視為不知情，不會退回參與者的「知道」。
- **不算關聯。** 角色不會因此列入相關條目。`since` 的事件改動時，會列在改動影響。

同一角色可以有多筆，例如先誤信，之後才知道。創作背景依故事位置選用其中一筆，見[從角色的視角寫作](guide.md#從角色的視角寫作)。

## 創作任務

側欄「創作背景」的設定存成創作任務，位於 `.worldbook/writing-tasks/`。檔名由工具產生，沒有意義，請用 `name` 分辨。通常從側欄修改，也可以直接編輯：

```yaml
name: 寫重逢
entry: chp_6d2xr9t4vh8m
mode: new-chapter
instruction: 把兩人在攤位前的重逢寫成五百字。
pinned:
  - rel_7c3mw8k5nq9h
```

| 欄位 | 說明 |
|---|---|
| `name` | 必填。任務的名稱 |
| `entry` 或 `path` | 必填其中一個。所屬條目的 ID。沒有 ID 的檔案改用相對於專案的路徑，搬移後需重新指定 |
| `mode` | 必填。`new-character`、`new-chapter`、`free-ideas` 或[自訂模式](#自訂創作模式)的鍵 |
| `instruction` | 本次指示 |
| `limits` | 創作限制，可填 `free`、`propose` 與 `keep` |
| `position`、`position_side` | 故事位置的 ID，以及 `before`、`at` 或 `after` |
| `viewpoint` | 視角角色的 ID |
| `pinned`、`required`、`excluded`、`summarized` | 釘選、必帶、排除與改用摘要的 ID |
| `images` | 圖片相對於專案的路徑 |
| `depth`、`match_text`、`max_entries`、`max_tokens` | 只為這個任務調整的範圍與上限，省略時沿用模式的預設值 |
| `model_capacity` | 接收模型的容量，可填 `total` 與 `reserved` |
| `section_order` | 輸出順序，由 `world`、`time`、`people` 與 `other` 組成 |

- 只寫入更動過的設定。你加的註解與其他欄位都會保留。
- 內容有誤時，側欄會指出檔案與行號，修正前不使用這個任務，也不改動檔案。
- 「[這次允許交付](guide.md#這次允許交付)」不會存入任務。
- 指示以原文儲存。專案公開或與他人共用時，請先檢查內容。

1.3 之前的版本不讀取這個資料夾。

## 提案檔

審閱結果記在 `notes/proposals/` 各檔的開頭欄位，由工具寫入，也可以自行修改。

| 欄位 | 說明 |
|---|---|
| `proposal_status` | `pending`、`reviewed`、`rejected`，依序為待審、已審閱、否決 |
| `sources` | 保存時背景條目的 ID 與指紋，用來判斷原稿後來是否改過 |
| `items` | 標記的段落。`kind` 為 `new`、`change`、`assumption` 或 `impact`，`text` 是段落原文，`decision` 為 `adopted`、`adapted`、`idea` 或 `rejected`，未填表示尚未決定。另記錄日期 `decided`、更動對象 `target`、對象當時的狀態 `target_status` 與建立的草稿 `entry` |

你自己加在檔案開頭或段落裡的欄位與註解，審閱時會保留。

## 查詢

寫在任何 Markdown 檔案的 `dataview` 程式碼區塊，語法是 Dataview 查詢語言的子集。查詢讀取條目與[另外列出的檔案](#不是條目的檔案)，不寫回檔案，也不執行程式碼。用法見[操作指南](guide.md#用查詢條列條目)。

```dataview
TABLE name_en AS 英文名, status AS 狀態
FROM "notes/content/characters"
WHERE status != "deprecated"
SORT name_zh_tw ASC
```

| 語句 | 說明 |
|---|---|
| `TABLE 欄位, …` | 表格，第一欄是條目。欄位可加 `AS 標題`，標題含空格時用雙引號 |
| `LIST` 或 `LIST 欄位` | 清單，最多附一個欄位 |
| `WITHOUT ID` | 接在 `TABLE` 或 `LIST` 後面，不顯示條目那一欄 |
| `FROM "資料夾"` | 從專案根目錄算起，包含子資料夾，也可指定一個檔案。可用 `AND`、`OR`、`-` 與括號組合。省略時查詢整個專案 |
| `WHERE 條件` | 只留下符合的條目 |
| `SORT 欄位 ASC` | `ASC` 由小到大，可省略。`DESC` 由大到小。用逗號加上第二個排序欄位 |
| `LIMIT 10` | 只留下前幾個 |
| `FLATTEN 欄位 AS 名稱` | 清單的每一項各成一列，後面的語句用這個名稱讀取該項。空清單不留下任何列，沒填或只有一個值時仍是一列 |
| `GROUP BY 欄位 AS 名稱` | 值相同的列合成一組，依值由小到大排列，沒填的自成一組。`FLATTEN` 與 `GROUP BY` 省略 `AS` 時，以欄位的寫法為名稱 |

語句的大小寫不拘。`FROM` 緊接在欄位之後，其餘語句依書寫的順序執行，可重複使用。`//` 之後到行尾是註解。

分組之後，每一列代表一組，第一欄改為分組的值，條目的欄位要從 `rows` 讀取。例如 `rows.type` 是組內所有條目的 `type`，`rows[0].file.link` 是第一個條目的連結，`length(rows)` 是組內的列數。範例見[計算引用數量](guide.md#計算引用數量)。

| 可用的值 | 寫法 |
|---|---|
| 開頭欄位 | `status`、`stall.place`、`looks[0]`。名稱含空格時寫成 `row["Flag Color"]` |
| 檔案 | `file.name`（檔名，不含 `.md`）、`file.path`、`file.link` |
| 分組 | `rows` 是組內的各列，`key` 是分組的值，也可用 `AS` 取的名稱 |
| 固定的值 | `"文字"`、`12`、`true`、`false`、`null`、`["甲", "乙"]` |
| 日期 | `date(2026-01-05)`、`date(today)`、`date(now)`。欄位中的 `2026-01-05` 會當成日期，須和 `date()` 比較，不能和文字比較 |
| 比較 | `=`、`!=`、`<`、`<=`、`>`、`>=`。不同種類的值不相等，沒填的欄位等於 `null`，並小於其他值 |
| 組合 | `AND`、`OR`、`!`。`AND` 與 `OR` 沒有優先之分，由左往右計算，混用時請加括號。`!` 只作用於緊接的值，要否定比較時寫成 `!(a = b)` |

| 函式 | 結果 |
|---|---|
| `contains(欄位, 值)` | 清單或文字含有這個值。清單中的文字只要部分相同就算 |
| `icontains(欄位, 值)` | 同上，不分大小寫 |
| `econtains(欄位, 值)` | 清單中有完全相同的值 |
| `length(欄位)` | 清單的項目數或文字的長度，沒填時為 0 |
| `default(欄位, 值)` | 沒填時改用後面的值 |
| `choice(條件, 甲, 乙)` | 條件成立時為甲，否則為乙 |
| `filter(清單, (名稱) => 條件)` | 只留下符合條件的項目，名稱代表其中一項，例如 `filter(rows, (r) => r.type = "country")`。沒填或不是清單時沒有值 |
| `list(甲, 乙, …)` | 組成清單，與 `["甲", "乙"]` 相同，也可放入欄位 |
| `link(目標, "文字")` | 條目的連結。目標為 `file.link`、ID、檔名或路徑，省略文字時顯示條目名稱 |
| `join(清單, "、")` | 連成一段文字，省略分隔時用逗號 |
| `lower`、`upper`、`startswith`、`endswith` | 轉換大小寫，或比對開頭與結尾 |

與 Dataview 的差異：

- 只列出 Worldbook 條目，以及 `query_directories` 中的 Markdown 檔案。Dataview 會列出所有檔案。
- 條目顯示名稱，不顯示檔名。其他檔案顯示第一個一級標題，沒有標題時才顯示檔名。欄位的值是其他條目的 ID 時，顯示成該條目的連結，比較時仍使用 ID。
- 文字依專案的 `language` 排序，中文的順序可能與 Dataview 不同。欄位中的 Markdown 與連結顯示為原文。
- 沒有 `SORT` 時依檔案路徑排列，Dataview 的順序可能不同。
- `link` 找不到條目時只顯示文字，Dataview 會顯示失效的連結。
- `filter` 的對象不是清單時沒有值，Dataview 會略過該列或回報錯誤。
- 不支援 `TASK`、`CALENDAR`、標籤與連結來源、`this`、加減乘除、`filter` 條件以外的 `=>`、行內查詢、行內欄位、`dataviewjs` 與上表以外的函式。使用時顯示原因與行號，不顯示部分結果。

### 不是條目的檔案

待辦、任務這類 Markdown 檔案不必做成條目，也能用查詢列出。在設定檔加入它們的資料夾，路徑從專案根目錄算起：

```yaml
query_directories: [notes/tasks]
```

- 檔案可以沒有開頭欄位或 ID。欄位照原文讀取，`status` 可填任何值，不受條目的四種狀態限制。YAML 有誤時仍會列出檔案，欄位視為沒有填寫。
- 檔案只供查詢使用，不進入搜尋、補全、關係圖、創作背景與交付，也不列入「問題」面板。
- `id` 只是一般欄位，不能用來引用檔案。`link` 可用路徑或檔名找到檔案，與條目同名時以條目優先。
- 位於類型目錄的檔案只依條目的規則處理，以 `ignore_plain_files` 略過的檔案也不列入查詢。`exclude` 的資料夾不會讀取。
- 查詢沒有結果，而 `FROM` 的資料夾都不在讀取範圍時，預覽會說明原因。

## 匯出檔

`sources.json` 的 `schema_version` 目前為 `1`。

| 欄位 | 說明 |
|---|---|
| `mode` | `new-character`、`new-chapter` 或 `free-ideas` |
| `sources` | 本次採用的條目。`detail` 為 `full` 或 `summary`，`version` 是內文指紋，`reasons` 是入選原因，`notices` 是需要留意的事項。設定故事位置時另有 `time`，為 `past`、`present`、`future`、`undecided` 或 `null`（沒有記錄時間），已結束的條目另有 `ended: true`。只交付角色以為的版本時，不列出該條目 |
| `attachments` | 圖片在匯出資料夾內的相對路徑 |
