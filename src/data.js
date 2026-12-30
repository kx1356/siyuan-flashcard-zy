/**
 * 闪卡小助手（ZY）v20.0.3 —— 数据层：官方内核 API 拉卡（全部/笔记本/文档/卡包/标签）、标签统计（缓存）、并发上限、SQL 转义
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;
var C = require("./common");
var MODE = require("./core/mode");
var api = require("./core/api");
var API_CONCURRENCY = C.API_CONCURRENCY;
var SQL_IN_CHUNK = C.SQL_IN_CHUNK;

// V2 全量卡缓存：一次 previewReviewSet（分页）拿全部卡 + 复习状态 + 文档归属，
// 比旧路径"逐文档 getTreeRiffDueCards"少几个数量级的请求。30s 内复用，评分/删除后失效。
var V2_TTL_MS = 30 * 1000;
var v2Cache = { at: 0, key: "", list: null, inflight: null };

// 文档树 ID 缓存（30s TTL，按 rootID 独立）：避免每次点面包屑闪电都全表 path LIKE
var DOC_TREE_TTL_MS = 30 * 1000;
var docTreeCache = {};

var V2_STATE = { "new": 0, "learning": 1, "relearning": 1, "review": 2 };

/**
 * 按 cardID 去重。
 * _v2AllCards 是"逐复习集拉卡再拼起来"的，一张卡可以同时属于多个集合（V2 允许 include 到多个），
 * 所以任何统计/列表用途都必须先过这一道，否则同一个集合加一张卡到别处，数字就翻倍。
 * ⚠️ 唯独按复习集筛复习队列（_fetchCardsV2 的 deck 分支）不能先去重——它要靠 reviewSetID 判断归属。
 */
function uniqByCard(list) {
    var seen = {}, out = [];
    (list || []).forEach(function (c) {
        if (!c || !c.cardID || seen[c.cardID]) return;
        seen[c.cardID] = 1;
        out.push(c);
    });
    return out;
}

/**
 * 内核条目是否「能复习的活卡」。
 * 源块被删掉的卡会变成 generationStatus / sourceStatus = "orphaned"（这时 sourceAvailable
 * 为 false、sourceRootID 缺失），被清理的卡是 "deleted" —— 两者都没内容可复习，
 * 在「漏卡」判断里必须排除，否则每次打开复习都会劝用户去收一堆收不回来的卡。
 */
function isLiveEntry(entry) {
    var c = (entry && entry.card) || {};
    var gs = c.generationStatus;
    if (gs && gs !== "active") return false;
    if (entry && entry.sourceStatus && entry.sourceStatus !== "active") return false;
    if (entry && entry.sourceAvailable === false) return false;
    return true;
}

/** V2 reviewState → 插件内部卡片结构（字段与旧 /api/riff 返回保持同形） */
function toCard(entry, set) {
    var c = (entry && entry.card) || {};
    var st = (entry && entry.reviewState) || {};
    var due = Number(st.due) || 0;
    var sched = Number(st.scheduledDays) || 0;
    // 直接用内核给的 lastReview（ReviewStateSnapshot 里就有，omitempty）。
    // 旧实现按 due - scheduledDays×86400000 反推：学习阶段的卡 scheduledDays = 0
    // → 反推出 0 → 统计条「上次」永远显示 "--"，且跨夏令时会偏一小时。
    var lastReview = Number(st.lastReview) || 0;
    return {
        cardID: c.id,
        blockID: entry.sourceRootID || "",   // 精确块 ID 在渲染时由 renderModel.references 回填
        deckID: (set && set.legacyDeckID) || "",
        reviewSetID: (set && set.id) || "",
        state: V2_STATE[st.state] === undefined ? 0 : V2_STATE[st.state],
        stateName: st.state || "new",
        reps: Number(st.reps) || 0,
        lapses: Number(st.lapses) || 0,
        lastReview: lastReview,
        due: due,
        scheduledDays: sched,
        // FSRS 的 S / D：原生「管理」表格的稳定度、难度两列，管理面板也要用
        stability: Number(st.stability) || 0,
        difficulty: Number(st.difficulty) || 0,
        nextDues: {},                        // 渲染时由 getRenderModel.ratingIntervals 填
        suspended: !!st.suspended,
        buriedUntil: Number(st.buriedUntil) || 0,
        // 与内核 isStudyEligible 同一口径所需的两项（见 common.isDueCard）
        effectivePriority: entry.effectivePriority || "unset",
        generationStatus: c.generationStatus || "active",
        flag: Number(c.flag) || 0,
        editLater: c.editLater || null,      // {note, updatedAt}；null 表示未标记待编辑
        sourceID: c.sourceID || "",
        sourceRootID: entry.sourceRootID || "",
        sourceNotebookID: entry.sourceNotebookID || "",
        sourcePath: entry.sourcePath || "",
        effectiveTagIDs: entry.effectiveTagIDs || [],
        cardTagIDs: entry.cardTagIDs || [],      // 「标签 - 闪卡」的当前选中
        sourceTagIDs: entry.sourceTagIDs || [],  // 「标签 - 卡源」的当前选中
        stateRevisionID: st.stateRevisionID || "",
        variantKey: c.variantKey || "",
        _v2: true
    };
}

module.exports = {
    /** 供 UI 侧复用同一套去重口径（批量加卡要先按 cardID 去重再统计/提交） */
    _uniqCards: uniqByCard,
    _fetchFlashcardNotebooks: async function () {
        // V2：lsNotebooks({flashcard:true}) 会返回 0 个（"笔记本启用闪卡"是旧概念），
        // 改为从卡片数据按 sourceNotebookID 反推，再补上笔记本的名字/图标。
        if ((await MODE.get()) === MODE.V2) {
            var all = uniqByCard(await this._v2AllCards());
            var now = Date.now();
            var agg = {};
            all.forEach(function (c) {
                if (!c || !c.sourceNotebookID) return;
                var a = agg[c.sourceNotebookID] || (agg[c.sourceNotebookID] = { cards: 0, due: 0, nw: 0 });
                a.cards++;
                // 到期口径统一走 C.isDueCard（暂停 / 埋藏中 / paused 优先级 / 待编辑都不算）
                if (!C.isDueCard(c, now)) return;
                a.due++;
                if (c.stateName === "new") { a.nw++; }
            });
            var ids = Object.keys(agg);
            if (!ids.length) return [];
            var meta = {};
            try {
                var res0 = await fetchSyncPost("/api/notebook/lsNotebooks", {});
                if (res0 && res0.code === 0 && res0.data && res0.data.notebooks) {
                    res0.data.notebooks.forEach(function (n) { if (n && n.id) meta[n.id] = n; });
                }
            } catch (e) { /* 名字取不到就用 ID 兜底 */ }
            var list0 = ids.map(function (id) {
                var n = meta[id] || {};
                var a = agg[id];
                return {
                    id: id,
                    name: n.name || id,
                    icon: n.icon || "",
                    flashcardCount: a.cards,
                    dueFlashcardCount: a.due,
                    newFlashcardCount: a.nw
                };
            });
            list0.sort(function (a, b) { return (b.flashcardCount || 0) - (a.flashcardCount || 0); });
            return list0;
        }

        try {
            var res = await fetchSyncPost("/api/notebook/lsNotebooks", { flashcard: true });
            if (!res || res.code !== 0 || !res.data || !res.data.notebooks) return [];
            var list = [];
            (res.data.notebooks || []).forEach(function(n) {
                if (!n || !n.id) return;
                list.push({
                    id: n.id,
                    name: n.name || n.id,
                    icon: n.icon || "",
                    flashcardCount: n.flashcardCount || 0,
                    dueFlashcardCount: n.dueFlashcardCount || 0,
                    newFlashcardCount: n.newFlashcardCount || 0
                });
            });
            list.sort(function(a, b) { return (b.flashcardCount || 0) - (a.flashcardCount || 0); });
            return list;
        } catch (e) {
            console.error("[FlashcardPC] 获取笔记本失败:", e);
            return [];
        }
    },


    _nbIcon: function (icon) {
        if (!icon) return "📚";
        if (/^[0-9a-fA-F]+$/.test(icon) && icon.length <= 8) {
            try {
                var code = parseInt(icon, 16);
                if (code > 0x20 && code <= 0x10FFFF) {
                    return String.fromCodePoint(code);
                }
            } catch (e) { /* fallback */ }
        }
        return "📚";
    },

    // ==================== 选中笔记本 → 打开复习 ====================


    _fetchCards: async function (cardType, id, reviewedCards) {
        // flashcardMode 分流：V2（3.9+ 且已迁移）走新接口，其余保持旧 /api/riff 行为不变
        if ((await MODE.get()) === MODE.V2) {
            return this._fetchCardsV2(cardType, id);
        }
        // 返回 cardsData {cards, unreviewedCount, unreviewedNewCardCount, unreviewedOldCardCount}
        // reviewedCards: 已复习的卡（用于批次拉取下一批）
        var rc = reviewedCards || [];
        try {
            if (cardType === "notebook") {
                var r = await fetchSyncPost("/api/riff/getNotebookRiffDueCards", {
                    notebook: id, reviewedCards: rc
                });
                if (r && r.code === 0 && r.data) return r.data;
                return null;
            }
            if (cardType === "doc") {
                // 当前文档（文档树）的到期闪卡，对齐原生 Alt+F「间隔重复」
                var rt = await fetchSyncPost("/api/riff/getTreeRiffDueCards", {
                    rootID: id, reviewedCards: rc
                });
                if (rt && rt.code === 0 && rt.data) return rt.data;
                return null;
            }
            if (cardType === "docTree") {
                // 当前文档 + 所有子文档（旧内核逐文档拉取，合并去重）
                var treeDocs = await this._docTreeIDs(id);
                var treeCards = [];
                var treeSeen = {};
                var treeNew = 0;
                await this._mapLimit(treeDocs, API_CONCURRENCY, function(docId) {
                    return fetchSyncPost("/api/riff/getTreeRiffDueCards", {
                        rootID: docId, reviewedCards: rc
                    }).then(function(rt) {
                        if (rt && rt.code === 0 && rt.data && rt.data.cards) {
                            rt.data.cards.forEach(function(c) {
                                if (c && c.cardID && !treeSeen[c.cardID]) {
                                    treeSeen[c.cardID] = 1;
                                    treeCards.push(c);
                                    if (c.state === 0) { treeNew++; }
                                }
                            });
                        }
                    }).catch(function() { /* 忽略单文档失败 */ });
                });
                return {
                    cards: treeCards,
                    unreviewedCount: treeCards.length,
                    unreviewedNewCardCount: treeNew,
                    unreviewedOldCardCount: treeCards.length - treeNew
                };
            }
            if (cardType === "deck") {
                var rd = await fetchSyncPost("/api/riff/getRiffDueCards", {
                    deckID: id, reviewedCards: rc
                });
                if (rd && rd.code === 0 && rd.data) return rd.data;
                return null;
            }
            if (cardType === "tag") {
                // 按标签复习——逐文档 getTreeRiffDueCards（与按文档复习一致），合并去重；并发受限
                var tagDocs = await this._getTagDocs(id);
                var docIds = tagDocs.map(function(d) { return d.id; });
                var allCards = [];
                var seenCard = {};
                var newCnt = 0;
                await this._mapLimit(docIds, API_CONCURRENCY, function(docId) {
                    return fetchSyncPost("/api/riff/getTreeRiffDueCards", {
                        rootID: docId, reviewedCards: rc
                    }).then(function(rt) {
                        if (rt && rt.code === 0 && rt.data && rt.data.cards) {
                            rt.data.cards.forEach(function(c) {
                                if (c && c.cardID && !seenCard[c.cardID]) {
                                    seenCard[c.cardID] = 1;
                                    allCards.push(c);
                                    if (c.state === 0) { newCnt++; }
                                }
                            });
                        }
                    }).catch(function() { /* 忽略单文档失败 */ });
                });
                return {
                    cards: allCards,
                    unreviewedCount: allCards.length,
                    unreviewedNewCardCount: newCnt,
                    unreviewedOldCardCount: allCards.length - newCnt
                };
            }
            // 全部卡：先试空 deckID，再试 "all"（兼容不同内核版本语义）
            var r2 = await fetchSyncPost("/api/riff/getRiffDueCards", {
                deckID: "", reviewedCards: rc
            });
            if (r2 && r2.code === 0 && r2.data) return r2.data;
            var r3 = await fetchSyncPost("/api/riff/getRiffDueCards", {
                deckID: "all", reviewedCards: rc
            });
            if (r3 && r3.code === 0 && r3.data) return r3.data;
            return null;
        } catch (e) {
            return null;
        }
    },

    // ==================== Flashcard V2（3.9+）====================

    /** 复习集列表（60s 缓存，迁移后通常只有内置集） */
    _v2ReviewSets: async function (force) {
        var now = Date.now();
        if (!force && this._v2Sets && now - this._v2Sets.at < 60000) return this._v2Sets.list;
        if (this._v2SetsInflight) return this._v2SetsInflight;
        var self = this;
        var p = api.reviewSets().then(function (list) {
            self._v2Sets = { at: Date.now(), list: list };
            self._v2SetsInflight = null;
            return list;
        }, function () {
            self._v2SetsInflight = null;
            return [];
        });
        this._v2SetsInflight = p;
        return p;
    },

    /**
     * 全量卡（含复习状态与文档归属），带 30s 缓存 + 并发合并。
     * 只拉一次就能覆盖"全部/笔记本/文档/标签"四种范围，不再逐文档打内核。
     */
    _v2AllCards: async function (force) {
        var now = Date.now();
        if (!force && v2Cache.list && now - v2Cache.at < V2_TTL_MS) return v2Cache.list;
        if (v2Cache.inflight) return v2Cache.inflight;

        var self = this;
        var p = (async function () {
            var sets = await self._v2ReviewSets(force);
            var list = [];
            for (var i = 0; i < sets.length; i++) {
                // 必须带 includeSuspended：默认不返回暂停卡，否则「已暂停」汇总永远空，
                // 总卡数也会少算。过滤由调用方按用途决定（复习队列会排除它们）。
                var raw = await api.allCards({ reviewSetID: sets[i].id, now: now, includeSuspended: true });
                for (var j = 0; j < raw.length; j++) {
                    list.push(toCard(raw[j], sets[i]));
                }
            }
            // 兜底：把「没挂到任何复习集」的卡补进全量列表（见 _v2UnassignedRaw 说明）。
            // 差集按 cardID 做：同属多个集合的卡在 list 里会出现多次，补进来的只留一条，
            // 且 reviewSetID 为空、noSet=true，调用方可据此区分「未归属」。
            var seen = {};
            for (var k = 0; k < list.length; k++) {
                if (list[k] && list[k].cardID) { seen[list[k].cardID] = 1; }
            }
            var stray = await self._v2UnassignedRaw(now, seen);
            for (var m = 0; m < stray.length; m++) {
                if (seen[stray[m].cardID]) { continue; }
                seen[stray[m].cardID] = 1;
                list.push(stray[m]);
            }
            v2Cache = { at: Date.now(), list: list, inflight: null };
            return list;
        })();

        v2Cache.inflight = p;
        return p;
    },

    /**
     * 「不挂在任何复习集上」的卡（queryCards 全量，插件结构 + noSet 标记）。
     *
     * 为什么必须单独拉：内核的 previewReviewSet 只会返回**属于该集合**的卡。
     * 而思源 3.9-beta 的「块闪卡 / 快速制卡」只写 cardSourceRef / cardSource /
     * card / reviewState 四条实体，**不写 reviewSetMembership**——这类卡在任何
     * previewReviewSet 里都不可见，只按复习集拼接会让它们整批消失，用户看到的就是
     * 「明明制了卡却提示没有待复习的闪卡」（2026-12-04 实测：4 张新卡全部如此）。
     *
     * 两步走，正常情况零额外开销：
     *   ① 差集：全量卡 minus 各集合 preview 能看到的卡（调用方传入 seen 集合）。差集为空直接返回，
     *      不需要查归属表。
     *   ② 只有候选非空时才拉 reviewSetMembership 索引，剔掉「用户主动 exclude」的卡——
     *      它们同样不在 preview 里，但那是用户有意排除，不是漏卡，不能重新塞回队列。
     *
     * 查询语法说明：ver 1 没有 match-all 操作符（空 root 会回 unsupported operator），
     * `suspended = true 或 false` 是实测可行的恒真写法，与闪卡管理面板 _mgFetch 同源。
     * 任何异常都静默返回空数组：宁可退回旧行为，也不能让整条拉卡链失败。
     *
     * @param {number} now 时间基准
     * @param {Object} seen 已由 previewReviewSet 覆盖的 cardID 集合（可省略）
     */
    _v2UnassignedRaw: async function (now, seen) {
        if ((await MODE.get()) !== MODE.V2) return [];
        var out = [];
        try {
            var res = await api.queryCards({
                version: 1,
                root: {
                    operator: "or",
                    children: [
                        { operator: "predicate", field: "suspended", comparator: "equal", value: false },
                        { operator: "predicate", field: "suspended", comparator: "equal", value: true }
                    ]
                }
            }, {
                now: now || Date.now(),
                limit: 20000,              // 与闪卡管理面板同一量级；内核硬保护值
                includeInactive: false,
                includeSuspended: true,
                includeBuried: true,
                includePaused: true
            });
            if (!res || res.code !== 0 || !res.data || !res.data.cards) return [];
            var covered = seen || {};
            var cand = [];
            var candSeen = {};
            res.data.cards.forEach(function (entry) {
                if (!entry || !entry.card || !entry.card.id) return;
                // 只看「能复习的活卡」：源块已被删的 orphaned 卡（generationStatus /
                // sourceStatus = orphaned）与已删卡（deleted）本身就没内容可复习，
                // 它们没归属是应该的，不能混进「漏卡」候选里反复打扰用户。
                if (!isLiveEntry(entry)) return;
                if (covered[entry.card.id] || candSeen[entry.card.id]) return;
                candSeen[entry.card.id] = 1;
                cand.push(entry);
            });
            if (!cand.length) return [];   // 没有差集：不查归属表

            // ② 剔掉「明确 exclude」的卡：它们不在 preview 是用户主动排除的结果
            var memIdx = {};
            try { memIdx = api.membershipIndex(await api.memberships()); } catch (e) { memIdx = {}; }
            cand.forEach(function (entry) {
                var id = entry.card.id;
                var mem = memIdx[id];
                if (!mem) {
                    // 完全没有归属记录 = 真正的孤儿卡
                } else if (Object.keys(mem.include || {}).length) {
                    // 有 include 却不在 preview：属于「该集合已失效/被移出其它集合」等边界，
                    // 不当作漏卡插入，避免把不该出现的卡塞进队列
                    return;
                } else {
                    // 只有 exclude：用户主动排除，保留排除语义
                    return;
                }
                var c = toCard(entry, null);
                c.noSet = true;
                out.push(c);
            });
            return out;
        } catch (e) {
            return [];
        }
    },

    /**
     * 本范围内「存在但未加入任何复习集」的到期卡。
     * 只对 all / notebook / doc / docTree / tag 四类范围有意义：deck 是按集合取的，
     * 内置「全部」集合的队列已在 _fetchCardsV2 里把未归属卡并入（不需要先补归属），
     * 自定义集与未归属卡无关，所以 deck 范围不在这里返回候选。
     * @return {Promise<Array>} 卡片数组（可直接喂 _adoptUnassigned）
     */
    _v2UnassignedCards: async function (cardType, id) {
        if ((await MODE.get()) !== MODE.V2) return [];
        var all = await this._v2AllCards();
        var now = Date.now();
        var scope = null;
        if (cardType === "tag" && id) { scope = await this._v2TagRoots(id); }
        if (cardType === "docTree" && id) {
            var uids = await this._docTreeIDs(id);
            scope = {};
            uids.forEach(function (x) { scope[x] = 1; });
        }
        if (cardType === "deck" || cardType === "ftag") { return []; }

        var out = [];
        var seen = {};
        for (var i = 0; i < all.length; i++) {
            var c = all[i];
            if (!c || !c.cardID || !c.noSet || seen[c.cardID]) continue;
            if (cardType === "doc" && c.sourceRootID !== id) continue;
            if (cardType === "docTree" && !(scope && scope[c.sourceRootID])) continue;
            if (cardType === "notebook" && c.sourceNotebookID !== id) continue;
            if (cardType === "tag" && !(scope && scope[c.sourceRootID])) continue;
            if (!C.isDueCard(c, now)) continue;
            seen[c.cardID] = 1;
            out.push(c);
        }
        return out;
    },

    /** 未归属卡要加入的默认复习集：上次用过的 → 内置集 → 第一个 */
    _defaultReviewSetForAdopt: async function () {
        var sets = await this._v2ReviewSets();
        if (!sets || !sets.length) return null;
        var i;
        for (i = 0; i < sets.length; i++) {
            if (this._collectDeckID && sets[i].id === this._collectDeckID) return sets[i];
        }
        for (i = 0; i < sets.length; i++) {
            if (sets[i].legacyDeckID) return sets[i];
        }
        return sets[0];
    },

    /**
     * 把一批未归属卡挂到某个复习集（批量 include，200 张一片）。
     * 成功后清缓存，并把该集合记为「上次用过」，下次一键入口直接命中。
     * @return {Promise<number>} 实际提交成功的张数
     */
    _adoptUnassigned: async function (cards, set) {
        var ids = [];
        var seen = {};
        (cards || []).forEach(function (c) {
            if (c && c.cardID && !seen[c.cardID]) { seen[c.cardID] = 1; ids.push(c.cardID); }
        });
        if (!ids.length || !set || !set.id) return 0;
        var done = 0;
        for (var i = 0; i < ids.length; i += 200) {
            var chunk = ids.slice(i, i + 200);
            try {
                var res = await api.setMemberships({ reviewSetID: set.id, cardIDs: chunk, mode: "include" });
                if (res && res.code === 0) { done += chunk.length; }
            } catch (e) { /* 单批失败不影响其它批 */ }
        }
        if (done) {
            this._collectDeckID = set.id;
            this._saveSettings();
            this._invalidateV2Cards();
            this._invalidateTagsCache();
        }
        return done;
    },

    /** 标签 → 文档 ID 集合（复用 _getTagDocs 的 SQL，不依赖卡片数据） */
    _v2TagRoots: async function (tagName) {
        var docs = await this._getTagDocs(tagName);
        var set = {};
        (docs || []).forEach(function (d) { if (d && d.id) set[d.id] = 1; });
        return set;
    },

    /**
     * V2 拉卡：一次全量 → 本地按范围过滤 → 只留到期且未暂停。
     * cardType: all / notebook / doc / deck / tag
     */
    _fetchCardsV2: async function (cardType, id) {
        var all = await this._v2AllCards();
        var now = Date.now();
        var scope = null;
        var sets = null;
        // 内置「全部」复习集（带 legacyDeckID）：把未归属卡也算进它的队列。
        // V2 快速制卡不写 reviewSetMembership，这类卡在 previewReviewSet 里永远看不到；
        // 之前只在 all/doc/tag 范围靠 _v2UnassignedRaw 兜底，按复习集取卡时会漏掉。
        var includeNoSet = false;

        if (cardType === "tag" && id) {
            scope = await this._v2TagRoots(id);
        } else if (cardType === "docTree" && id) {
            var treeIds = await this._docTreeIDs(id);
            scope = {};
            treeIds.forEach(function (x) { scope[x] = 1; });
        } else if (cardType === "deck" && id) {
            sets = await this._v2ReviewSets();
            var hit = null;
            for (var s = 0; s < sets.length; s++) {
                if (sets[s].id === id || sets[s].legacyDeckID === id) { hit = sets[s]; break; }
            }
            if (!hit) return { cards: [], unreviewedCount: 0, unreviewedNewCardCount: 0, unreviewedOldCardCount: 0 };
            id = hit.id;
            includeNoSet = !!hit.legacyDeckID;
        }

        var cards = [];
        var newCnt = 0;
        var suspended = 0;
        var buried = 0;
        var seen = {};
        for (var i = 0; i < all.length; i++) {
            var c = all[i];
            if (!c || !c.cardID || seen[c.cardID]) continue;
            // 先按范围过滤，再判断暂停/到期：这样 suspended 统计的是"本范围内"的数量
            if (cardType === "doc" && c.sourceRootID !== id) continue;
            if (cardType === "docTree" && !(scope && scope[c.sourceRootID])) continue;
            if (cardType === "notebook" && c.sourceNotebookID !== id) continue;
            if (cardType === "deck" && c.reviewSetID !== id && !(includeNoSet && c.noSet)) continue;
            if (cardType === "tag" && !(scope && scope[c.sourceRootID])) continue;
            if (cardType === "ftag") {
                // 闪卡标签：卡上或卡源上挂了都算（与 _fetchFlashTags 同口径）
                var onCard = (c.cardTagIDs || []).indexOf(id) >= 0;
                var onSource = (c.sourceTagIDs || []).indexOf(id) >= 0;
                if (!onCard && !onSource) continue;
            }
            // 到期口径统一走 C.isDueCard：暂停 / 埋藏中 / paused 优先级 / 待编辑都不可复习
            if (!C.isDueCard(c, now)) {
                // 仅用于空队列提示，帮用户搞清楚「卡去哪了」
                if (c.suspended) suspended++;
                else if ((c.buriedUntil || 0) > now) buried++;
                continue;
            }
            seen[c.cardID] = 1;
            cards.push(c);
            if (c.state === 0) newCnt++;
        }

        return {
            cards: cards,
            unreviewedCount: cards.length,
            unreviewedNewCardCount: newCnt,
            unreviewedOldCardCount: cards.length - newCnt,
            suspendedCount: suspended,
            buriedCount: buried
        };
    },

    /**
     * 当前文档 + 全部后代文档的 ID 列表（含自身，首个即 rootID）。
     * 思源 blocks.path 形如 /<boxID>/<ancestorID>/.../<docID>/，因此
     * path LIKE '%/<rootID>/%' 同时命中自身与所有层级子文档。
     * 用 _sqlEsc + ESCAPE '\' 避免通配符误匹配；结果缓存 30s。
     * SQL 失败或结果被截断时置 _docTreeDegraded = true，由浮层明确提示，不静默降级。
     */
    _docTreeIDs: async function (rootID) {
        if (!rootID || !/^[0-9a-zA-Z-]{8,64}$/.test(rootID)) {
            this._docTreeDegraded = !!rootID;
            return rootID ? [rootID] : [];
        }
        this._docTreeDegraded = false;
        var cached = docTreeCache[rootID];
        if (cached && Date.now() - cached.at < DOC_TREE_TTL_MS) return cached.ids.slice();
        try {
            var esc = this._sqlEsc(rootID);
            var res = await fetchSyncPost("/api/query/sql", {
                stmt: "SELECT id FROM blocks WHERE type='d' AND path LIKE '%/" + esc + "/%' ESCAPE '\\' LIMIT 20000"
            });
            if (!(res && res.code === 0 && res.data)) {
                this._docTreeDegraded = true;
                return [rootID];
            }
            var rows = res.data;
            var ids = [rootID];
            var seen = {};
            seen[rootID] = 1;
            for (var i = 0; i < rows.length; i++) {
                var id = rows[i] && rows[i].id;
                if (id && !seen[id]) { seen[id] = 1; ids.push(id); }
            }
            if (rows.length >= 20000) { this._docTreeDegraded = true; }
            docTreeCache[rootID] = { at: Date.now(), ids: ids.slice() };
            return ids;
        } catch (e) {
            this._docTreeDegraded = true;
            return [rootID];
        }
    },

    /**
     * 面包屑「复习范围」浮层的两项统计：当前文档到期数 / 含子文档到期数 / 子文档个数。
     * 到期口径与 _fetchCardsV2 一致（C.isDueCard），避免「浮层说有 N 张、点进去空队列」。
     */
    _docScopeDueCounts: async function (rootID) {
        var out = { current: 0, tree: 0, childDocs: 0, degraded: false, currentNew: 0, treeNew: 0 };
        if (!rootID) return out;
        var ids = await this._docTreeIDs(rootID);
        out.degraded = !!this._docTreeDegraded;
        out.childDocs = Math.max(0, ids.length - 1);
        if ((await MODE.get()) === MODE.V2) {
            var all = uniqByCard(await this._v2AllCards());
            var scope = {};
            ids.forEach(function (x) { scope[x] = 1; });
            var now = Date.now();
            all.forEach(function (c) {
                if (!c || !c.cardID || !scope[c.sourceRootID]) return;
                if (!C.isDueCard(c, now)) return;
                var isNew = c.state === 0 || c.stateName === "new";
                out.tree++;
                if (isNew) out.treeNew++;
                if (c.sourceRootID === rootID) {
                    out.current++;
                    if (isNew) out.currentNew++;
                }
            });
            return out;
        }
        var a = await this._fetchCards("doc", rootID);
        var b = await this._fetchCards("docTree", rootID);
        out.current = (a && a.cards) ? a.cards.length : 0;
        out.currentNew = (a && a.unreviewedNewCardCount) || 0;
        out.tree = (b && b.cards) ? b.cards.length : 0;
        out.treeNew = (b && b.unreviewedNewCardCount) || 0;
        return out;
    },

    // ==================== 筛选面板的三维数据（复习集 / 标签 / 来源） ====================

    /**
     * 复习集列表 + 卡数/到期数（V2）。旧内核退化为卡包（getRiffDecks，无精确到期数时按 0）。
     * @return {Promise<Array<{id,name,cards,due,legacy:boolean}>>}
     */
    _fetchReviewSets: async function (force) {
        if ((await MODE.get()) !== MODE.V2) {
            try {
                var res = await fetchSyncPost("/api/riff/getRiffDecks", {});
                var decks = (res && res.code === 0 && res.data) ? res.data : [];
                return decks.map(function (d) {
                    return { id: d.id, name: d.name || d.id, cards: d.size || 0, due: 0, legacy: true };
                });
            } catch (e) {
                return [];
            }
        }
        var sets = await this._v2ReviewSets(force);
        if (!sets.length) return [];
        var summaries = await api.reviewSetSummaries(sets.map(function (s) { return s.id; }));
        // 内置「全部」集（legacyDeckID）：把未归属卡（V2 快速制卡不写归属）并进它的统计，
        // 否则内核 summarize 对它报 0 张 / 0 到期，页签显示跟实际能复习的张数对不上。
        var hasBuiltin = sets.some(function (s) { return !!s.legacyDeckID; });
        var strayCards = 0, strayDue = 0;
        if (hasBuiltin) {
            try {
                var allCards = await this._v2AllCards();
                var nowMs = Date.now();
                var seenStray = {};
                (allCards || []).forEach(function (c) {
                    if (!c || !c.cardID || !c.noSet || seenStray[c.cardID]) return;
                    seenStray[c.cardID] = 1;
                    strayCards++;
                    if (C.isDueCard(c, nowMs)) strayDue++;
                });
            } catch (e) { /* 取不到全量卡就只显示内核汇总 */ }
        }
        return sets.map(function (s) {
            var sum = summaries[s.id] || {};
            var addStray = !!s.legacyDeckID;
            return {
                id: s.id,
                name: s.name || s.id,
                cards: (sum.cards || 0) + (addStray ? strayCards : 0),
                due: (sum.due || 0) + (addStray ? strayDue : 0),
                // 复习集自带的每日上限（原生 startSession 会用它覆盖入参，所以"一次只给多少张"由它决定）
                newLimit: s.newLimit || 0,
                reviewLimit: s.reviewLimit || 0,
                legacy: false,
                // 下面三个只在「管理复习集」时用（改名/删除要版本号，写回要完整 payload）
                revisionID: s.revisionID || "",
                payload: s.payload || null,
                legacyDeckID: s.legacyDeckID || ""
            };
        });
    },

    /**
     * 「来源」维度：笔记本 → 文档 两级，都带卡数与到期数。
     * V2 从全量卡聚合（一次请求），文档标题用一次 SQL 补齐；
     * 旧内核只有笔记本层（沿用 lsNotebooks，docs 为空 → UI 不展开）。
     */
    _fetchSources: async function () {
        if ((await MODE.get()) !== MODE.V2) {
            var nbs0 = await this._fetchFlashcardNotebooks();
            return nbs0.map(function (n) {
                return {
                    id: n.id,
                    name: n.name,
                    icon: n.icon,
                    cards: n.flashcardCount || 0,
                    due: n.dueFlashcardCount || 0,
                    docs: []
                };
            });
        }

        var all = uniqByCard(await this._v2AllCards());
        var now = Date.now();
        var nbMap = {};
        all.forEach(function (c) {
            if (!c || !c.sourceNotebookID) return;
            var nb = nbMap[c.sourceNotebookID] || (nbMap[c.sourceNotebookID] = {
                id: c.sourceNotebookID, cards: 0, due: 0, docs: {}
            });
            var isDue = C.isDueCard(c, now);
            nb.cards++;
            if (isDue) nb.due++;
            if (!c.sourceRootID) return;
            var doc = nb.docs[c.sourceRootID] || (nb.docs[c.sourceRootID] = {
                id: c.sourceRootID, name: "", cards: 0, due: 0
            });
            doc.cards++;
            if (isDue) doc.due++;
        });

        var nbIds = Object.keys(nbMap);
        if (!nbIds.length) return [];

        // 笔记本名/图标
        var meta = {};
        try {
            var r = await fetchSyncPost("/api/notebook/lsNotebooks", {});
            if (r && r.code === 0 && r.data && r.data.notebooks) {
                r.data.notebooks.forEach(function (n) { if (n && n.id) meta[n.id] = n; });
            }
        } catch (e) { /* 名字取不到用 ID */ }

        // 文档标题：一次 SQL 批量取（分片）
        var docIds = [];
        nbIds.forEach(function (id) {
            Object.keys(nbMap[id].docs).forEach(function (d) { docIds.push(d); });
        });
        var titles = await this._docTitles(docIds);

        var out = nbIds.map(function (id) {
            var nb = nbMap[id];
            var m = meta[id] || {};
            var docs = Object.keys(nb.docs).map(function (d) {
                var x = nb.docs[d];
                return { id: x.id, name: titles[x.id] || x.id, cards: x.cards, due: x.due };
            }).sort(function (a, b) { return (b.due || 0) - (a.due || 0) || (b.cards || 0) - (a.cards || 0); });
            return {
                id: id,
                name: m.name || id,
                icon: m.icon || "",
                cards: nb.cards,
                due: nb.due,
                docs: docs
            };
        }).sort(function (a, b) { return (b.due || 0) - (a.due || 0) || (b.cards || 0) - (a.cards || 0); });
        // 数组自带属性（不参与 forEach/map）：去重后的真实卡总数，
        // 复习集页签的「全部闪卡」用它，避免同一张卡属于多个集合时把总数加重复。
        out.__unique = all.length;
        return out;
    },

    /** 批量取文档标题：id → content */
    _docTitles: async function (ids) {
        var out = {};
        if (!ids || !ids.length) return out;
        var self = this;
        var chunks = [];
        for (var i = 0; i < ids.length; i += SQL_IN_CHUNK) {
            chunks.push(ids.slice(i, i + SQL_IN_CHUNK));
        }
        await this._mapLimit(chunks, 2, function (slice) {
            var inClause = slice.map(function (x) { return "'" + self._sqlEsc(x) + "'"; }).join(",");
            return fetchSyncPost("/api/query/sql", {
                // ⚠️ 思源 /api/query/sql 不写 LIMIT 时只返回 64 行（响应里的 limit 字段），
                // 文档多了会静默截断，必须显式给 LIMIT
                stmt: "SELECT id, content FROM blocks WHERE type='d' AND id IN (" + inClause + ") LIMIT " + slice.length
            }).then(function (r) {
                if (r && r.code === 0 && r.data) {
                    r.data.forEach(function (b) {
                        if (b && b.id) out[b.id] = String(b.content || "").trim();
                    });
                }
            }).catch(function () { /* 单片失败忽略 */ });
        });
        return out;
    },

    /**
     * V2 闪卡标签 + 卡数/到期数。
     * 口径：**合并 card 与 source 两类挂载**——用户心智里"这张卡有这个标签"，
     * 不关心它是挂在卡上还是挂在卡源上（原生菜单里两者仍分开挂）。
     */
    _fetchFlashTags: async function () {
        if ((await MODE.get()) !== MODE.V2) return [];
        var tags = await api.tags();
        if (!tags.length) return [];
        var all = uniqByCard(await this._v2AllCards());
        var now = Date.now();
        var agg = {};
        tags.forEach(function (t) { agg[t.id] = { cards: 0, due: 0 }; });
        all.forEach(function (c) {
            if (!c) return;
            var hit = {};
            (c.cardTagIDs || []).forEach(function (id) { hit[id] = 1; });
            (c.sourceTagIDs || []).forEach(function (id) { hit[id] = 1; });
            if (!Object.keys(hit).length) return;
            var isDue = C.isDueCard(c, now);
            Object.keys(hit).forEach(function (id) {
                if (!agg[id]) return;
                agg[id].cards++;
                if (isDue) agg[id].due++;
            });
        });
        return tags.map(function (t) {
            return {
                id: t.id,
                name: t.name,
                cards: agg[t.id].cards,
                due: agg[t.id].due,
                // 置顶键加前缀，避免与同名笔记标签撞车
                key: "flash:" + t.id
            };
        }).sort(function (a, b) {
            return (b.due || 0) - (a.due || 0) || (b.cards || 0) - (a.cards || 0);
        });
    },

    /**
     * 单张卡的「所属标签」（复习界面统计条第三行用）。
     * ① 闪卡标签：cardTagIDs ∪ sourceTagIDs，名字走 api.tags()（结果缓存在 _flashTagNames）。
     * ② 笔记标签：卡块与来源文档的 blocks.tag（#xx#），一次 SQL 拿两个块。
     * 同名去重且闪卡优先——两套标签撞名时只留一个，避免「优先」出现两枚同色系却不同色的 chip。
     * @return {Promise<Array<{kind:"flash"|"note", name:string}>>}
     */
    _cardTags: async function (card) {
        var out = [];
        if (!card) return out;
        var seen = {};
        var self = this;

        var ids = [];
        (card.cardTagIDs || []).forEach(function (id) { if (id) ids.push(id); });
        (card.sourceTagIDs || []).forEach(function (id) { if (id) ids.push(id); });
        if (ids.length) {
            try {
                if (!this._flashTagNames) {
                    var map = {};
                    var list = await api.tags();
                    (list || []).forEach(function (t) { map[t.id] = t.name; });
                    this._flashTagNames = map;
                }
                ids.forEach(function (id) {
                    var nm = self._flashTagNames[id];
                    if (nm && !seen[nm]) { seen[nm] = 1; out.push({ kind: "flash", name: nm }); }
                });
            } catch (e) { /* 取名失败就只显示笔记标签，不影响复习 */ }
        }

        var blockIDs = [];
        if (card.blockID) blockIDs.push(card.blockID);
        if (card.sourceRootID && card.sourceRootID !== card.blockID) blockIDs.push(card.sourceRootID);
        if (blockIDs.length) {
            try {
                // 整轮预取已完成就直接读表，避免每切一张卡打一次 SQL（一轮 255 张 = 255 次）
                if (!this._tagMap) {
                    this._tagPrefetch = this._tagPrefetch || this._prefetchCardTags(this._cards);
                    try { await this._tagPrefetch; } catch (e) { /* 预取失败走单查 */ }
                }
                if (this._tagMap) {
                    blockIDs.forEach(function (id) {
                        (self._tagMap[id] || []).forEach(function (nm) {
                            if (nm && !seen[nm]) { seen[nm] = 1; out.push({ kind: "note", name: nm }); }
                        });
                    });
                } else {
                    var inClause = blockIDs.map(function (x) { return "'" + self._sqlEsc(x) + "'"; }).join(",");
                    var res = await fetchSyncPost("/api/query/sql", {
                        stmt: "SELECT tag FROM blocks WHERE id IN (" + inClause + ") LIMIT " + blockIDs.length
                    });
                    var rows = (res && res.code === 0 && res.data) ? res.data : [];
                    rows.forEach(function (b) {
                        String((b && b.tag) || "").replace(/#([^#]+)#/g, function (_, nm) {
                            nm = String(nm || "").trim();
                            if (nm && !seen[nm]) { seen[nm] = 1; out.push({ kind: "note", name: nm }); }
                            return "";
                        });
                    });
                }
            } catch (e) { /* 查不到就空着 */ }
        }
        return out;
    },

    /**
     * 整轮预取笔记标签：把本轮所有卡片的 blockID + sourceRootID 分块查掉，存 _tagMap。
     * 一轮 255 张卡各自查一次 SQL 太浪费，这里按 SQL_IN_CHUNK 分片、并发 2，通常 1~2 个请求搞定。
     * 只缓存"有查到的块"，没标签的块不入表（_tagMap 里查不到就是没标签）。
     */
    _prefetchCardTags: function (cards) {
        var self = this;
        var list = cards || this._cards || [];
        var seen = {}, ids = [];
        list.forEach(function (c) {
            if (!c) return;
            [c.blockID, c.sourceRootID].forEach(function (id) {
                if (id && !seen[id]) { seen[id] = 1; ids.push(id); }
            });
        });
        // 没有可预取的 id（还没拿到本轮卡片）：保持 _tagMap 为 null，让调用方走单查，
        // 绝不能在这里置成 {}——那会让后续所有卡都读到空表、显示成"没有标签"
        if (!ids.length) { return Promise.resolve(0); }
        var map = {};
        var chunks = [];
        for (var i = 0; i < ids.length; i += SQL_IN_CHUNK) { chunks.push(ids.slice(i, i + SQL_IN_CHUNK)); }
        return this._mapLimit(chunks, 2, function (slice) {
            var inClause = slice.map(function (x) { return "'" + self._sqlEsc(x) + "'"; }).join(",");
            return fetchSyncPost("/api/query/sql", {
                stmt: "SELECT id, tag FROM blocks WHERE id IN (" + inClause + ") LIMIT " + slice.length
            }).then(function (r) {
                ((r && r.data) || []).forEach(function (b) {
                    if (!b || !b.id || !b.tag) return;
                    var names = [];
                    String(b.tag).replace(/#([^#]+)#/g, function (_, nm) {
                        nm = String(nm || "").trim();
                        if (nm) { names.push(nm); }
                        return "";
                    });
                    if (names.length) { map[b.id] = names; }
                });
            }).catch(function () { /* 单片失败：这些块走单查兜底 */ });
        }).then(function () {
            self._tagMap = map;
            return ids.length;
        });
    },

    /** V2 下让缓存失效（评分/删除/改期后调用） */
    _invalidateV2Cards: function () {        v2Cache = { at: 0, list: null, inflight: null };
    },

    /**
     * 「被暂停」与「待编辑」两类卡——它们不会进正常复习队列，必须单独给入口，
     * 否则用户标记完就再也找不到（表现为"卡丢了"）。
     * @param {string} kind "suspended" | "editLater"
     * @return {Promise<{cards: Array, titles: Object}>} titles: sourceRootID → 文档标题
     */
    _v2ManagedCards: async function (kind) {
        var all = uniqByCard(await this._v2AllCards(true));
        var cards = [];
        all.forEach(function (c) {
            if (!c) return;
            if (kind === "suspended" ? c.suspended : !!c.editLater) { cards.push(c); }
        });
        var titles = {};
        if (cards.length) {
            var ids = [];
            var seen = {};
            cards.forEach(function (c) {
                if (c.sourceRootID && !seen[c.sourceRootID]) {
                    seen[c.sourceRootID] = 1;
                    ids.push(c.sourceRootID);
                }
            });
            titles = await this._docTitles(ids);
        }
        return { cards: cards, titles: titles };
    },

    /** 两类卡的数量（给筛选面板做入口徽章用，走同一份缓存） */
    _v2ManagedCounts: async function () {
        if ((await MODE.get()) !== MODE.V2) return { suspended: 0, editLater: 0 };
        var all = uniqByCard(await this._v2AllCards());
        var suspended = 0, editLater = 0;
        all.forEach(function (c) {
            if (!c) return;
            if (c.suspended) suspended++;
            if (c.editLater) editLater++;
        });
        return { suspended: suspended, editLater: editLater };
    },

    /**
     * 「我的点评」汇总：有点评的卡 + 文档名。
     * 有点评但已不在卡库（卡被删了）的仍列出，标 _missing 供界面提示。
     * 注意 this._notes 在 plugin 实例上（settings.js 加载），与 data.js 共享同一实例。
     */
    _v2NoteCards: async function () {
        var notes = this._notes || {};
        var ids = Object.keys(notes);
        if (!ids.length) return { cards: [], titles: {} };
        var map = {};
        ids.forEach(function (id) { map[id] = 1; });
        var all = uniqByCard(await this._v2AllCards(true));
        var cards = [];
        all.forEach(function (c) {
            if (c && map[c.cardID]) {
                map[c.cardID] = 0;    // 标记已找到
                cards.push(c);
            }
        });
        ids.forEach(function (id) {
            if (map[id]) {
                cards.push({ cardID: id, sourceID: "", sourceRootID: "", sourcePath: "", _missing: true });
            }
        });
        var titles = {};
        var rootIds = [];
        var seen = {};
        cards.forEach(function (c) {
            if (c.sourceRootID && !seen[c.sourceRootID]) {
                seen[c.sourceRootID] = 1;
                rootIds.push(c.sourceRootID);
            }
        });
        if (rootIds.length) { titles = await this._docTitles(rootIds); }
        return { cards: cards, titles: titles };
    },

    /** 复习数据准备：清理旧界面 → 拉卡 → 设置状态。返回是否成功。 */

    _fetchTags: async function (force) {
        var cacheMs = (this._tagsCacheMs > 0) ? this._tagsCacheMs * 1000 : 0;
        if (!force && cacheMs > 0 && this._tagsCache && (Date.now() - this._tagsCache.ts < cacheMs)) {
            return this._tagsCache.tags;
        }
        // 并发合并：Dock / 筛选面板 / 后台预热同时触发时只打一轮内核
        if (this._tagsInflight) { return this._tagsInflight; }
        var self = this;
        var gen = this._tagsGen || 0;
        var p = this._fetchTagsUncached(gen).then(function(tags) {
            if (self._tagsInflight === p) { self._tagsInflight = null; }
            return tags;
        }, function() {
            if (self._tagsInflight === p) { self._tagsInflight = null; }
            return [];
        });
        this._tagsInflight = p;
        return p;
    },

    /** 评分 / 删除 / 改缓存策略后丢掉统计，并让进行中的拉取结果不可写入 */

    _invalidateTagsCache: function () {
        this._tagsGen = (this._tagsGen || 0) + 1;
        this._tagsCache = null;
        this._tagsInflight = null;
    },

    _fetchTagsUncached: async function (gen) {
        try {
            var res = await fetchSyncPost("/api/query/sql", {
                // 显式 LIMIT：不写只回 64 行，有标签的文档多时会漏标签
                stmt: "SELECT id, tag FROM blocks WHERE type='d' AND tag != '' LIMIT 5000"
            });
            if (!res || res.code !== 0 || !res.data) return [];
            var tagMap = {};
            (res.data || []).forEach(function(b) {
                if (!b.tag) return;
                var matches = b.tag.match(/#[^#]+#/g) || [];
                matches.forEach(function(m) {
                    var name = m.slice(1, -1).trim();
                    if (!name) return;
                    if (!tagMap[name]) tagMap[name] = { name: name, docs: [], docSet: {} };
                    if (!tagMap[name].docSet[b.id]) {
                        tagMap[name].docSet[b.id] = 1;
                        tagMap[name].docs.push(b.id);
                    }
                });
            });
            var tags = Object.keys(tagMap).map(function(k) { return tagMap[k]; });
            if (!tags.length) return [];

            var seenDoc = {};
            var allDocIds = [];
            tags.forEach(function(t) {
                t.docs.forEach(function(d) {
                    if (!seenDoc[d]) { seenDoc[d] = 1; allDocIds.push(d); }
                });
            });

            var totalMap = await this._fetchDocCardTotals(allDocIds);

            // 无制卡块的文档到期数必为 0，跳过 getTreeRiffDueCards
            var dueDocIds = [];
            allDocIds.forEach(function(d) {
                if ((totalMap[d] || 0) > 0) { dueDocIds.push(d); }
            });
            var dueMap = await this._getDocsDueCount(dueDocIds);

            tags.forEach(function(t) {
                var cards = 0, due = 0;
                t.docs.forEach(function(d) {
                    cards += totalMap[d] || 0;
                    due += dueMap[d] || 0;
                });
                t.count = cards;
                t.due = due;
                delete t.docSet;
            });
            tags.sort(function(a, b) { return (b.count || 0) - (a.count || 0); });
            if ((this._tagsGen || 0) !== (gen || 0)) {
                return (this._tagsCache && this._tagsCache.tags) || tags;
            }
            this._tagsCache = { ts: Date.now(), tags: tags };
            return tags;
        } catch (e) {
            console.error("[FlashcardPC] 获取标签失败:", e);
            return [];
        }
    },

    /** 按文档统计制卡块总数（SQL IN 分片） */

    _fetchDocCardTotals: async function (allDocIds) {
        var self = this;
        var totalMap = {};
        if (!allDocIds.length) return totalMap;
        // V2：一次全量按文档根聚合，替掉 SQL 的 ial LIKE + GROUP BY
        if ((await MODE.get()) === MODE.V2) {
            var all = uniqByCard(await this._v2AllCards());
            var want = {};
            allDocIds.forEach(function (id) { want[id] = 1; });
            all.forEach(function (c) {
                if (c && c.sourceRootID && want[c.sourceRootID]) {
                    totalMap[c.sourceRootID] = (totalMap[c.sourceRootID] || 0) + 1;
                }
            });
            return totalMap;
        }
        var chunks = [];
        for (var i = 0; i < allDocIds.length; i += SQL_IN_CHUNK) {
            chunks.push(allDocIds.slice(i, i + SQL_IN_CHUNK));
        }
        await this._mapLimit(chunks, 2, function(slice) {
            var inClause = slice.map(function(x) { return "'" + self._sqlEsc(x) + "'"; }).join(",");
            return fetchSyncPost("/api/query/sql", {
                // LIMIT 与 IN 基数一致：GROUP BY 的行数最多等于文档数，不写会卡在 64 行
                stmt: "SELECT root_id, COUNT(*) AS cnt FROM blocks WHERE root_id IN (" + inClause +
                    ") AND ial LIKE '%custom-riff-decks%' GROUP BY root_id LIMIT " + slice.length
            }).then(function(rT) {
                if (rT && rT.code === 0 && rT.data) {
                    rT.data.forEach(function(x) {
                        if (x && x.root_id) totalMap[x.root_id] = x.cnt;
                    });
                }
            }).catch(function(e) {
                console.error("[FlashcardPC] 统计标签文档卡数失败:", e);
            });
        });
        return totalMap;
    },

    /**
     * 并发受限地逐项执行异步任务（结果按输入顺序返回；单项异常不中断整体）。
     * 用于逐文档拉卡/统计，避免文档很多时对内核的请求风暴。
     */

    _mapLimit: function (items, limit, fn) {
        return new Promise(function(resolve) {
            var out = new Array(items.length);
            var next = 0;
            var active = 0;
            function step() {
                if (next >= items.length && active === 0) { resolve(out); return; }
                while (active < limit && next < items.length) {
                    (function(idx) {
                        active++;
                        Promise.resolve().then(function() { return fn(items[idx]); })
                            .then(function(r) { out[idx] = r; })
                            .catch(function() { /* 单项失败由 fn 内部兜底 */ })
                            .then(function() {
                                active--;
                                step();
                            });
                    })(next++);
                }
            }
            step();
        });
    },

    /**
     * 批量统计每个文档的到期卡数（逐文档调 getTreeRiffDueCards，与按文档复习一致）。
     * 并发上限 API_CONCURRENCY。返回 { docId: 到期数 }
     */

    _getDocsDueCount: async function (docIds) {
        var dueMap = {};
        if (!docIds || !docIds.length) return dueMap;
        // V2：同一份全量缓存直接算到期数，零额外请求
        if ((await MODE.get()) === MODE.V2) {
            var all = uniqByCard(await this._v2AllCards());
            var now = Date.now();
            var want = {};
            docIds.forEach(function (id) { want[id] = 1; dueMap[id] = 0; });
            all.forEach(function (c) {
                if (!c || c.suspended || !want[c.sourceRootID]) return;
                if (c.stateName !== "new" && (!c.due || c.due > now)) return;
                dueMap[c.sourceRootID] = (dueMap[c.sourceRootID] || 0) + 1;
            });
            return dueMap;
        }
        await this._mapLimit(docIds, API_CONCURRENCY, function(docId) {
            return fetchSyncPost("/api/riff/getTreeRiffDueCards", {
                rootID: docId, reviewedCards: []
            }).then(function(rt) {
                dueMap[docId] = (rt && rt.code === 0 && rt.data && rt.data.cards) ? rt.data.cards.length : 0;
            }).catch(function() {
                dueMap[docId] = 0;
            });
        });
        return dueMap;
    },

    /**
     * 按标签复习——直接复习该标签下所有文档内的闪卡。
     * 数据驱动：逐文档 getTreeRiffDueCards（与按文档复习一致），合并去重。
     */

    _sqlEsc: function (s) {
        return String(s)
            .replace(/\\/g, "\\\\")
            .replace(/'/g, "''")
            .replace(/%/g, "\\%")
            .replace(/_/g, "\\_");
    },

    /**
     * 获取带指定标签的全部文档（仅文档块）。
     * 思源标签存储在 blocks.tag 字段（格式 #标签名#，空格分隔多个）：
     *   · 文档块 tag = 文档的标签
     */

    _getTagDocs: async function (tagName) {
        // 标签统计缓存里已有该标签的文档 ID，省一次 SQL（点选复习时常见）
        if (this._tagsCache && this._tagsCache.tags) {
            for (var i = 0; i < this._tagsCache.tags.length; i++) {
                var t = this._tagsCache.tags[i];
                if (t && t.name === tagName && t.docs && t.docs.length) {
                    return t.docs.map(function(id) {
                        return { id: id, name: id, box: "", rootID: id };
                    });
                }
            }
        }
        try {
            var esc = this._sqlEsc(tagName);
            var res = await fetchSyncPost("/api/query/sql", {
                stmt: "SELECT id, content, box, root_id FROM blocks WHERE type='d' AND tag LIKE '%#" + esc + "#%' ESCAPE '\\' LIMIT 2000"   // ESCAPE 子句：让 _sqlEsc 的 \% \_ 转义真正生效；LIMIT 见下
            });
            var docs = [];
            if (res && res.code === 0 && res.data) {
                res.data.forEach(function(b) {
                    if (!b || !b.id) return;
                    docs.push({
                        id: b.id,
                        name: (b.content || "").trim() || b.id,
                        box: b.box || "",
                        rootID: b.root_id || b.id
                    });
                });
            }
            return docs;
        } catch (e) {
            console.error("[FlashcardPC] 查询标签文档失败:", e);
            return [];
        }
    },

};
