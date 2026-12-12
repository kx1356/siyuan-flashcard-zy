/**
 * 闪卡小助手（ZY）v21 —— Flashcard V2 接口层（唯一的契约面）
 *
 * 所有 /api/flashcard/* 调用都收在这里，alpha 期内核改字段只改这一个文件。
 * 端点与字段均按本机 3.9.0-alpha.6 实测返回确认，不是照 Go 结构体猜的：
 *
 *   getMigrationStatus  → {state:"Active",...}
 *   listEntities        → {entities:[{entityID, payload:{id,name,legacyDeckID,newLimit,reviewLimit}}], total}
 *   summarizeReviewSets → {summaries:{<id>:{reviewSetID,cards,due,included,excluded}}}
 *   previewReviewSet    → {cardIDs:[...], cards:[{card,reviewState,sourceRootID,sourcePath,sourceNotebookID,
 *                                                 effectiveTagIDs,suspended...}]}   ← returnCards:true 才有详情
 *   getRenderModel      → {card,reviewState,source,references:[{entityID,fieldID,role}],template:{frontSpec,backSpec},
 *                          ratingIntervals:{again:"1 分钟",hard:"5 分钟",good:"10 分钟",easy:"16 天"}}
 *   reviewCard          → 必需 operationID/cardID/rating/reviewedAt/reviewMode；sessionID 可选
 *                          （只有传 reviewSetID 时才强制要 session），这条让插件不必建会话、不受每日限额
 *   undoReview / manageCards / getStatistics
 *   /api/block/getBlockDOMs（官方批量取 DOM，渲染用）
 *
 * 注意：渲染模型**不含 DOM**，必须按 references[].entityID 批量取块 DOM 自己拼。
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;

var PAGE_SIZE = 500;      // 单页拉卡上限（内核按 limit 返回，超过按实际）
var MAX_PAGES = 40;       // 保护：最多 20000 张
var RATING = { 1: "again", 2: "hard", 3: "good", 4: "easy" };
// 时间口径统一放在 common.js（nextLocalDay / dueAfterDays / isDueCard），这里只做复用
var C = require("../common");
var nextLocalDay = C.nextLocalDay;

// 同步 / 迁移留下的实体冲突会让内核拒绝返回复习集与卡片（"has an unresolved conflict"），
// 插件这边表现为整块数据为空。这里把冲突错误统一上报，由 UI 层弹解决对话框。
var CONFLICT_RE = /unresolved conflict/i;
var conflictListener = null;

function post(name, body) {
    return fetchSyncPost("/api/flashcard/" + name, body || {}).then(function (res) {
        res = res || { code: -1, msg: "empty response" };
        if (res.code !== 0 && CONFLICT_RE.test(res.msg || "") && conflictListener) {
            var msg = res.msg;
            // 脱离当前请求链再通知，避免对话框里的 listConflicts 与本请求重入
            setTimeout(function () {
                try { conflictListener(msg); } catch (e) { /* 监听器异常不影响请求 */ }
            }, 0);
        }
        return res;
    }, function (err) {
        return { code: -1, msg: (err && err.message) || "request failed" };
    });
}

function uuid() {
    try {
        if (typeof crypto !== "undefined" && crypto && typeof crypto.randomUUID === "function") {
            return crypto.randomUUID();
        }
        if (typeof crypto !== "undefined" && crypto && crypto.getRandomValues) {
            var b = new Uint8Array(16);
            crypto.getRandomValues(b);
            b[6] = (b[6] & 0x0f) | 0x40;
            b[8] = (b[8] & 0x3f) | 0x80;
            var hex = [];
            for (var i = 0; i < 16; i++) {
                hex.push((b[i] + 0x100).toString(16).slice(1));
            }
            return hex.slice(0, 4).join("") + "-" + hex.slice(4, 6).join("") + "-" +
                hex.slice(6, 8).join("") + "-" + hex.slice(8, 10).join("") + "-" + hex.slice(10).join("");
        }
    } catch (e) { /* 落到时间戳兜底 */ }
    // 兜底：时间戳 + 随机（幂等键只要求全局唯一，不要求密码学强度）
    return "op-" + Date.now().toString(16) + "-" + Math.random().toString(16).slice(2, 10);
}

module.exports = {
    uuid: uuid,
    RATING: RATING,

    /** 注册 / 注销内核冲突监听（fn 为空即注销）；由插件生命周期统一挂载 */
    setConflictListener: function (fn) {
        conflictListener = typeof fn === "function" ? fn : null;
    },

    /**
     * 未解决的实体冲突。返回 [{entityType, entityID, selectedRevisionID, revisions:[...]}]，
     * selectedRevisionID 是内核建议保留的分支（通常是最新修订），不存在冲突时为空数组。
     */
    listConflicts: async function () {
        var res = await post("listConflicts", { limit: 1000 });
        if (!res || res.code !== 0 || !Array.isArray(res.data)) return [];
        return res.data;
    },

    /**
     * 解决单个实体冲突：selectedRevisionID 必须是冲突分支之一。
     * operationID / resolvedAt 是内核幂等与时间戳校验必需字段。
     */
    resolveConflict: function (c) {
        return post("resolveConflict", {
            entityType: c.entityType,
            entityID: c.entityID,
            selectedRevisionID: c.selectedRevisionID,
            operationID: uuid(),
            resolvedAt: Date.now()
        });
    },

    migrationStatus: function () {
        return post("getMigrationStatus");
    },

    /**
     * 复习集列表（payload.name / legacyDeckID / newLimit / reviewLimit）
     * revisionID 与完整 payload 一并带出：改名/删除要 expectedRevisionID，读改写要保留原字段。
     */
    reviewSets: async function () {
        var res = await post("listEntities", { entityType: "reviewSet", options: { limit: 1000, offset: 0 } });
        if (!res || res.code !== 0 || !res.data || !res.data.entities) return [];
        return res.data.entities.map(function (e) {
            var p = e.payload || {};
            return {
                id: e.entityID || p.id,
                name: p.name || e.entityID,
                legacyDeckID: p.legacyDeckID || "",
                newLimit: p.newLimit || 0,
                reviewLimit: p.reviewLimit || 0,
                updatedAt: e.updatedAt || 0,
                revisionID: e.revisionID || "",
                payload: p
            };
        });
    },

    /**
     * 新建复习集。内核只要求 payload.id + name；order / 限额给显式默认值，
     * 免得继承到内核里与插件语义不符的缺省（插件排队列不看限额，这里只影响思源原生界面）。
     * @param {object} o {id?, name, newLimit?, reviewLimit?}
     */
    createReviewSet: function (o) {
        var id = o.id || uuid();
        return post("mutateEntities", {
            operationID: uuid(),
            mutations: [{
                entityType: "reviewSet",
                entityID: id,
                requireAbsent: true,
                updatedAt: Date.now(),
                payload: {
                    id: id,
                    name: o.name,
                    order: { mode: "priorityDue" },
                    newLimit: typeof o.newLimit === "number" ? o.newLimit : 20,
                    reviewLimit: typeof o.reviewLimit === "number" ? o.reviewLimit : 200,
                    defaultReviewMode: "normal"
                }
            }]
        });
    },

    /**
     * 更新复习集（改名等）。内核是整实体覆盖，payload 必须是完整对象，
     * 所以调用方要先拿到原 payload 再改字段，只传 {name} 会把限额/排序清掉。
     * @param {object} o {id, expectedRevisionID, payload}
     */
    updateReviewSet: function (o) {
        return post("mutateEntities", {
            operationID: uuid(),
            mutations: [{
                entityType: "reviewSet",
                entityID: o.id,
                expectedRevisionID: o.expectedRevisionID,
                updatedAt: Date.now(),
                payload: o.payload
            }]
        });
    },

    /** 删除复习集（卡片本身不会被删，只是这个集合没了） */
    deleteReviewSet: function (o) {
        return post("deleteReviewSet", {
            operationID: uuid(),
            reviewSetID: o.id,
            expectedRevisionID: o.expectedRevisionID,
            deletedAt: Date.now()
        });
    },

    /**
     * 批量改卡片归属。
     * mode: include 显式加入 / exclude 显式排除 / automatic 交回自动规则(queryAST)
     * changedAt 是必需的，漏了内核直接回 "flashcard review set membership operation is incomplete"。
     * @param {object} o {reviewSetID, cardIDs, mode}
     */
    setMemberships: function (o) {
        return post("setReviewSetMemberships", {
            operationID: uuid(),
            changedAt: Date.now(),
            reviewSetID: o.reviewSetID,
            cardIDs: o.cardIDs || [],
            mode: o.mode || "include"
        });
    },

    /** 每个复习集的卡数/到期数：summaries[reviewSetID] = {cards,due,included,excluded} */
    reviewSetSummaries: async function (ids) {
        var res = await post("summarizeReviewSets", { reviewSetIDs: ids || [], now: Date.now() });
        if (!res || res.code !== 0 || !res.data) return {};
        return res.data.summaries || {};
    },

    /**
     * 全量归属记录（reviewSetMembership 实体表，自动分页）。
     * 用途：判断「这张卡到底有没有进过任何复习集」。
     * 内核 previewReviewSet 只返回属于该集合的卡，拿不到差集，只能从实体表反查。
     * @return {Promise<Array<{cardID, reviewSetID, mode}>>} 已剔除 deleted 记录
     */
    memberships: async function () {
        var out = [];
        var offset = 0;
        var LIMIT = 500;                      // 内核单页硬上限 1000，500 更稳
        for (var page = 0; page < 200; page++) {
            var res = await post("listEntities", { entityType: "reviewSetMembership", options: { limit: LIMIT, offset: offset } });
            if (!res || res.code !== 0 || !res.data) break;
            var ents = res.data.entities || [];
            for (var i = 0; i < ents.length; i++) {
                var e = ents[i];
                if (!e || e.deleted) continue;
                var p = e.payload || {};
                if (!p.cardID) continue;
                out.push({ cardID: p.cardID, reviewSetID: p.reviewSetID || "", mode: p.mode || "include" });
            }
            var total = Number(res.data.total) || 0;
            if (!ents.length || out.length >= total) break;
            offset += LIMIT;
        }
        return out;
    },

    /**
     * 卡的归属索引：cardID → {include: Set(reviewSetID), exclude: Set(reviewSetID)}
     * 语义与内核一致：同一张卡可以 include 到多个集合；exclude 只针对某一个集合。
     * 「是否进了复习队列」= include 非空。只有 exclude = 明确被排除，不算漏卡。
     */
    membershipIndex: function (list) {
        var idx = {};
        (list || []).forEach(function (m) {
            if (!m || !m.cardID) return;
            var rec = idx[m.cardID] || (idx[m.cardID] = { include: {}, exclude: {} });
            if (m.mode === "exclude") { rec.exclude[m.reviewSetID] = 1; }
            else { rec.include[m.reviewSetID] = 1; }
        });
        return idx;
    },

    /**
     * 全量拉卡（自动分页）。按 previewReviewSet 的"预览"语义：不建会话、不改数据。
     * @param {object} opts {reviewSetID, includeSuspended, now}
     * @return {Promise<Array>} 原始条目 [{card, reviewState, sourceRootID, ...}]
     */
    allCards: async function (opts) {
        var o = opts || {};
        var now = o.now || Date.now();
        var out = [];
        var offset = 0;
        for (var page = 0; page < MAX_PAGES; page++) {
            var res = await post("previewReviewSet", {
                reviewSetID: o.reviewSetID || "",
                options: {
                    now: now,
                    returnCards: true,
                    includeSuspended: !!o.includeSuspended,
                    limit: PAGE_SIZE,
                    offset: offset
                }
            });
            if (!res || res.code !== 0 || !res.data) break;
            var cards = res.data.cards || [];
            if (!cards.length) break;
            out = out.concat(cards);
            if (cards.length < PAGE_SIZE) break;
            offset += PAGE_SIZE;
        }
        return out;
    },

    /** 渲染模型（含各档间隔） */
    renderModel: function (cardID, withIntervals) {
        return post("getRenderModel", { cardID: cardID, includeRatingIntervals: !!withIntervals });
    },

    /** 批量取块 DOM：ids → {blockID: dom} */
    blockDOMs: async function (ids) {
        if (!ids || !ids.length) return {};
        try {
            var res = await fetchSyncPost("/api/block/getBlockDOMs", { ids: ids });
            if (res && res.code === 0 && res.data) return res.data;
        } catch (e) { /* 单块降级 */ }
        var out = {};
        for (var i = 0; i < ids.length; i++) {
            try {
                var r = await fetchSyncPost("/api/block/getBlockDOM", { id: ids[i] });
                if (r && r.code === 0 && r.data && r.data.dom) out[ids[i]] = r.data.dom;
            } catch (e2) { /* 跳过 */ }
        }
        return out;
    },

    /**
     * 评分。不传 sessionID / reviewSetID → 不受复习集每日限额约束，插件自己的队列说了算。
     * @param {object} p {cardID, rating(1-4 或字符串), stateRevisionID, durationMS}
     */
    review: function (p) {
        var rating = typeof p.rating === "number" ? (RATING[p.rating] || "good") : p.rating;
        var reviewedAt = p.reviewedAt || Date.now();
        // 兄弟卡埋藏日界：官方前端恒定传 nextLocalDay(reviewedAt)。不传会被内核判失败，
        // 所以这里无条件带上（预设没开埋藏时内核直接忽略该字段）。
        var buryUntil = p.buryUntil || nextLocalDay(reviewedAt);
        if (buryUntil <= reviewedAt) { buryUntil = reviewedAt + 86400000; }   // 兜底：时钟异常也不至于 <= reviewedAt
        var body = {
            operationID: p.operationID || uuid(),
            cardID: p.cardID,
            rating: rating,
            reviewedAt: reviewedAt,
            reviewMode: p.reviewMode || "normal",
            buryUntil: buryUntil
        };
        if (p.learnAhead) body.learnAhead = true;
        if (p.stateRevisionID) body.stateRevisionID = p.stateRevisionID;
        if (typeof p.durationMS === "number" && p.durationMS >= 0) body.durationMS = p.durationMS;
        if (p.answerResult !== undefined) body.answerResult = p.answerResult;
        return post("reviewCard", body);
    },

    /** 撤销上一次评分（V2 才有） */
    undoReview: function (p) {
        return post("undoReview", p || {});
    },

    /** 卡片管理：flag / 暂停 / 埋藏 / 改到期 / 删除等（action 见内核 flashcard.ManageAction） */
    manage: function (p) {
        var body = { operationID: (p && p.operationID) || uuid(), changedAt: Date.now() };
        if (p) {
            // 白名单必须覆盖内核校验用到的字段：bury 强制要 reason + 未来的 buriedUntil，
            // 漏掉 reason 会被 validate 拒绝（"burying a flashcard requires a future time and reason"）
            ["cardIDs", "action", "due", "buriedUntil", "reason", "flag", "presetID", "priority"]
                .forEach(function (k) {
                    if (p[k] !== undefined) body[k] = p[k];
                });
        }
        return post("manageCards", body);
    },

    /** 统计：{overview, history, series, byHour, overdue, futureDue, ...} */
    statistics: function (p) {
        var o = p || {};
        var now = o.now || Date.now();
        // 区间按官方复习日界对齐：from = N 天前的本地 0 点，to = 次日 0 点（exclusive），
        // 否则首尾两个桶是残的（官方 flashcardV2Statistics 用的是同一套边界）。
        return post("getStatistics", {
            reviewSetID: o.reviewSetID || "",
            now: now,
            from: o.from !== undefined ? o.from : (C.localDayStart(now) - 29 * 86400000),
            to: o.to !== undefined ? o.to : nextLocalDay(now),
            bucket: o.bucket || "day",
            timezoneOffsetMinutes: new Date().getTimezoneOffset() * -1,
            futureDays: o.futureDays === undefined ? 30 : o.futureDays
        });
    },

    /** 单卡复习历史（事件流） */
    cardHistory: function (cardID, limit, offset) {
        return post("getCardHistory", { cardID: cardID, limit: limit || 50, offset: offset || 0 });
    },

    /**
     * 按 QueryAST 查卡（可含暂停/埋藏/失效卡）。
     * 「暂停同源卡片」用它按 sourceID 取出同源的全部卡。
     */
    queryCards: function (query, options) {
        var o = options || {};
        return post("queryCards", {
            query: query,
            options: {
                now: o.now || Date.now(),
                includeInactive: o.includeInactive !== false,
                includeSuspended: o.includeSuspended !== false,
                includeBuried: o.includeBuried !== false,
                includePaused: o.includePaused !== false,
                limit: o.limit || 1000000
            }
        });
    },

    /** 读取实体修订（「待编辑」要先拿 revisionID 才能改） */
    getEntity: function (entityType, entityID) {
        return post("getEntity", { entityType: entityType, entityID: entityID });
    },

    /** 标记 / 取消「待编辑」（需要卡片当前 revisionID；changedAt 为必填） */
    setEditLater: function (p) {
        return post("setCardEditLater", {
            operationID: (p && p.operationID) || uuid(),
            cardID: p.cardID,
            enabled: !!p.enabled,
            note: p.enabled ? (p.note || "") : "",
            expectedRevisionID: (p && p.expectedRevisionID) || "",
            changedAt: (p && p.changedAt) || Date.now()
        });
    },

    /** 闪卡标签实体（V2 自己的标签体系，与思源块标签 #xxx# 不是一回事） */
    tags: async function () {
        var res = await post("listEntities", { entityType: "tag", options: {} });
        if (!res || res.code !== 0 || !res.data || !res.data.entities) return [];
        return res.data.entities.map(function (e) {
            var p = e.payload || {};
            return {
                id: e.entityID || p.id,
                name: p.name || e.entityID,
                parentID: p.parentID || "",
                revisionID: e.revisionID || "",   // 重命名/删除时要带，避免覆盖别的窗口的修改
                payload: p                        // 删实体时必须原样回传（内核校验 name/normalizedName）
            };
        });
    },

    /**
     * 删除标签实体。
     * 内核**没有** deleteTag 端点（3.9.0-alpha.12 已复查），唯一通道是
     * mutateEntities 的 mutation.deleted —— 三件事缺一不可：
     *   ① 带 expectedRevisionID（否则并发覆盖）
     *   ② payload 原样回传（缺 name/normalizedName 会报 "flashcard tag name is required"）
     *   ③ deleted: true
     * 只解除归属不会让标签消失：listEntities 是按实体表返回的，0 张卡的标签照样在列。
     */
    deleteTag: function (p) {
        var payload = (p && p.payload) || {
            id: p && p.id,
            name: p && p.name,
            normalizedName: (p && p.name) || ""
        };
        return post("mutateEntities", {
            operationID: uuid(),
            mutations: [{
                entityType: "tag",
                entityID: p.id,
                expectedRevisionID: p.revisionID || "",
                deleted: true,
                updatedAt: Date.now(),
                payload: payload
            }]
        });
    },

    /** 旗标定义（名称）；未建时返回空数组，调用方用内置颜色名兜底 */
    flagDefinitions: async function () {
        var res = await post("listEntities", { entityType: "flagDefinition", options: {} });
        if (!res || res.code !== 0 || !res.data || !res.data.entities) return [];
        return res.data.entities.map(function (e) {
            var p = e.payload || {};
            return { flag: p.flag, name: p.name || "" };
        });
    },

    /** 设置标签（**整体替换**该 target 的标签集合）：targetType = card | source */
    setTags: function (p) {
        return post("setTagAssignments", {
            operationID: (p && p.operationID) || uuid(),
            targetType: p.targetType,
            targetIDs: p.targetIDs,
            tagIDs: (p && p.tagIDs) || [],
            changedAt: Date.now()
        });
    },

    /**
     * 新建 / 重命名闪卡标签（V2 自己的标签体系，与思源块标签 #xxx# 无关）。
     * 新建：客户端生成 tagID + operationID；重命名：带上 expectedRevisionID 防并发覆盖。
     * 内核没有删除标签的接口，原生面板也只能建/改名。
     */
    saveTag: function (p) {
        var body = {
            operationID: (p && p.operationID) || uuid(),
            tagID: p.tagID || "",
            name: (p && p.name) || "",
            updatedAt: (p && p.updatedAt) || Date.now()
        };
        if (p && p.parentID !== undefined) { body.parentID = p.parentID; }
        if (p && p.expectedRevisionID) { body.expectedRevisionID = p.expectedRevisionID; }
        return post("saveTag", body);
    }
};
