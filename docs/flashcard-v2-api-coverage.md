# 思源闪卡 V2 接口覆盖审计（v21.0.0）

> 目的：回答"后端能力是否对齐原生"，并作为以后思源升级新增接口时的对照表。
> 依据：`kernel/apicontract/contracts.go`（接口定义）+ `kernel/flashcard/*.go`（实现）+ 本机实测。
> 统计：原生 **45** 个 `/api/flashcard/*` 接口，插件已接 **18** 个。
> 更新于 2026-11-28：复习集管理（新建/改名/限额/删除/加卡）上线后，`mutateEntities`、`deleteReviewSet`、`setReviewSetMemberships` 已接。

## 一、已接（15）——覆盖「复习」主线

| 接口 | 插件用途 |
|---|---|
| `getMigrationStatus` | 判断是否 V2 内核（Active/Preparing/LegacyDiverged） |
| `previewReviewSet` | 全量拉卡（`returnCards` + 分页），V2 唯一正解 |
| `queryCards` | 按 `sourceID` 查同源卡（暂停同源用） |
| `getRenderModel` | 取卡片结构（**不含 DOM**，需再取块 DOM） |
| `reviewCard` | 逐张评分（`rating` = again/hard/good/easy） |
| `undoReview` | 撤销评分，真正回滚排期 |
| `manageCards` | suspend / resume / bury / unbury / reset / setDue / setFlag |
| `setCardEditLater` | 标记/取消「待编辑」（带 revisionID + changedAt） |
| `saveTag` | 新建/重命名闪卡标签 |
| `setTagAssignments` | 给 card / source 挂标签（整体替换语义） |
| `listEntities` | 读 tag / flagDefinition / reviewSet 等实体 |
| `summarizeReviewSets` | 各复习集的卡数/到期数 |
| `getStatistics` | 复习统计（series / overdue / futureDue） |
| `getCardHistory` | 单卡复习事件流（卡片信息用） |
| `getEntity` | 读实体修订（待编辑、改名、源信息都要它） |
| `mutateEntities` | 建/改复习集实体（**整实体覆盖**，改名必须先浅拷贝原 payload） |
| `deleteReviewSet` | 删除自建复习集（内置集 `legacyDeckID` 非空，UI 上禁删） |
| `setReviewSetMemberships` | 把卡加入/移出复习集（`mode` = include/exclude/automatic） |

## 二、未接（30），按"为什么不接"分组

### A. 制卡 / 编辑（6）——属于原生卡片编辑器，插件定位不做
`createAdvancedSource` `createBasicSource` `createQuickSources`
`updateAdvancedSource` `previewAdvancedSource` `reorderAdvancedSource`

> 这些要处理模板、字段、多步骤表单。插件的「更多 → 编辑」只做**跳转到块**，长期保持。
> 若哪天要「在闪卡体系内制卡」，才是补这一组的时机。

### B. Anki 互通（3）——插件不做
`ankiConnect` `importAnkiPackage` `previewAnkiPackage`

### C. 维护 / 修复（8）——原生管理面板的活，插件重复做风险高
`inspectInvalidSources` `deleteInvalidSources` `reconcileSource`
`listConflicts` `resolveConflict` `restoreSourceHistory` `getOrderedSourceDetails` `getSourceHistory`

> 这些是"数据坏了怎么修"，做错代价大，交给原生。

### D. 复习会话（4）——插件**刻意不用**
`startSession` `getSessionQueue` `finishSession` `updateSessionCard`

> 原因（实测）：会话的 `newLimit/reviewLimit` 会被复习集设置覆盖，传 `cardIDs` 也被截断到每日额度
> （309 张只回 73 张）；而 `reviewCard` 的 `sessionID` 可选 → 逐张提交才能保住"复习全部到期"。
> **这是设计选择，不是缺口。**

### E. 迁移（2）
`activateMigration` `previewMigration`

> 迁移由内核在加载时自动执行且不可逆，插件只**读状态**（`getMigrationStatus`），不触发。

### F. 学习策略（2）——按笔记本/文档，**不是**复习集维度
| 接口 | 说明 | 结论 |
|---|---|---|
| `getStudyPolicy` / `saveStudyPolicy` | `scopeType` 只接受 `notebook` / `document`，传 `reviewSet` 会报 `flashcard study policy scope type is invalid` | 插件不做 |

> ⚠️ 易踩的坑：复习集的每日上限**不在**这里，而在复习集实体 payload 的 `newLimit` / `reviewLimit`。
> 而且这两个值只对原生「间隔重复」会话生效——插件按自己的队列复习全部到期卡，不受它约束，
> 所以筛选面板那行「每日上限」只是只读参考，悬停会说明这一点。

### G. 卡源生命周期（1）
`manageSourceLifecycle`

> 实测只支持 `action = delete | restore`（**不是"暂停整个源"**）。
> "停用某个源"要靠批量 `suspend` 该源的全部卡 —— 插件已有「暂停同源卡片」，等效且更可控。

### H. 基础卡方向（1）
`updateBasicDirection`

> `direction` 取 `forward | reverse | bidirectional | closed`，但**只对 basic 类型卡源有效**。
> 本机卡源实测 `sourceType: "block"`（块来源，方向由挖空决定）→ **对当前数据不适用**。
> 若以后用户改用「基础卡源」制卡，才需要补。

## 三、插件额外依赖的非 flashcard 接口

| 接口 | 用途 |
|---|---|
| `/api/block/getBlockDOMs` | V2 渲染：`references[].entityID` → 块 HTML（批量） |
| `/api/query/sql` | 文档标题、块标签统计（**必须显式 `LIMIT`，否则只回 64 行**） |
| `/api/notebook/lsNotebooks` | 笔记本名/图标（V2 下 `{flashcard:true}` 返回 0，不能用） |
| `/api/file/readDir` `getFile` | 旧内核读 `storage/riff/*.cards`（V2 下已冻结，不再使用） |
| `/api/file/putFile` | 保存 `pinned.json` / `settings.json` |

## 四、结论

- **"复习"主线和复习集管理：后端能力已全覆盖。** 拉卡、渲染、评分、撤销、卡片管理、标签、统计、状态探测，
  以及复习集的新建 / 改名 / 限额 / 删除 / 加卡，都已接上。
- **缺口集中在"制卡 / 维护 / 导入 / 会话 / 迁移"五块**，属于插件定位外的东西，不是遗漏。
  其中「会话」是**刻意不用**（限额会截断，逐张 `reviewCard` 才保得住"复习全部到期"）。
- **一个"条件性缺口"**：基础卡源方向（`updateBasicDirection`，仅 `sourceType: "basic"` 有效；
  本机卡源是 `block`，用不上）。
- **一个界面形态上的长期妥协**：「编辑」是跳转而非打开原生编辑器。

## 五、怎么复查

思源升级后重新生成接口清单并对比：

```bash
# 原生接口全集
grep -oE '"/api/flashcard/[a-zA-Z]+"' kernel/apicontract/contracts.go | sort -u

# 插件已接
grep -oE 'post\("[a-zA-Z]+"' src/core/api.js | sort -u
```

差集里如果出现新的 **`manageCards` 动作**、**评分相关**、**拉卡/渲染相关**，才需要跟着适配；
新增的制卡/维护类接口继续按本文档的原则忽略。
