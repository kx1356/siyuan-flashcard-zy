/**
 * 闪卡小助手（ZY）v19.0.0 —— 数据层：官方内核 API 拉卡（全部/笔记本/文档/卡包/标签）、标签统计（缓存）、并发上限、SQL 转义
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;
var C = require("./common");
var API_CONCURRENCY = C.API_CONCURRENCY;
var SQL_IN_CHUNK = C.SQL_IN_CHUNK;

module.exports = {
    _fetchFlashcardNotebooks: async function () {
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
                stmt: "SELECT id, tag FROM blocks WHERE type='d' AND tag != ''"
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
        var chunks = [];
        for (var i = 0; i < allDocIds.length; i += SQL_IN_CHUNK) {
            chunks.push(allDocIds.slice(i, i + SQL_IN_CHUNK));
        }
        await this._mapLimit(chunks, 2, function(slice) {
            var inClause = slice.map(function(x) { return "'" + self._sqlEsc(x) + "'"; }).join(",");
            return fetchSyncPost("/api/query/sql", {
                stmt: "SELECT root_id, COUNT(*) AS cnt FROM blocks WHERE root_id IN (" + inClause +
                    ") AND ial LIKE '%custom-riff-decks%' GROUP BY root_id"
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
                stmt: "SELECT id, content, box, root_id FROM blocks WHERE type='d' AND tag LIKE '%#" + esc + "#%' ESCAPE '\\'"   // ESCAPE 子句：让 _sqlEsc 的 \% \_ 转义真正生效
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
