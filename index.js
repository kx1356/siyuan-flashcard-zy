/**
 * 闪卡小助手（ZY）v19.0.2 —— 本文件由 build.js 从 src/ 模块打包生成，请勿直接修改！
 * 源码结构：src/main.js（入口/生命周期）、src/common.js（公共常量）、src/data.js（拉卡统计）、
 *           src/review.js（复习面板）、src/settings.js（设置/面包屑）、src/ui.js（悬浮球/筛选/Dock）
 * 改代码：改 src/ 下对应模块 → 在插件目录执行 node build.js → node --check index.js 验证
 *
 * 悬浮球交互：
 *   单击 → 「选择复习范围」面板（按文档 / 按标签双页签，支持置顶与拖动排序），已打开则收起
 *   选择 → 数据驱动复习（PC: 右侧页签；移动端: 自研全屏面板）
 *   Alt+F（PC）→ 复习当前打开的文档
 *   编辑器面包屑「复习当前文档」图标按钮（新版思源 3.8.2+ 的 addBreadcrumbButton 插件 API；旧版静默跳过）
 *   Dock 栏（左下，闪卡图标）→ 常驻「闪卡筛选」面板（与悬浮球同款筛选 UI，点选条目直接复习，Dock 保持开启）
 *   其他插件可调用 openReviewPanel() 切换复习面板（如「胶囊启动器」）
 *   插件设置（齿轮）可隐藏悬浮球 / 关闭面包屑复习按钮（只用胶囊启动器 / Alt+F 时开启）
 *
 * 复习数据全部来自官方内核 API（拉卡 / 评分 / 跳过），不模拟按键、不逆向官方 DOM。
 * 性能：标签统计带缓存（时长可设置，复习操作后失效）；逐文档拉卡并发上限 API_CONCURRENCY。
 */

(function () {
    // ===== 由 build.js 生成的微型 CommonJS 模块加载器（模块体逐字嵌入，无任何改写） =====
    var __modules = {
        "./main": function (module, exports, require) {
/**
 * 闪卡小助手（ZY）v19.0.2 —— 插件入口：生命周期 + Alt+F 拦截 + 资源清理
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 * 模块结构：common 公共常量 / data 拉卡统计 / review 复习面板 / settings 设置与面包屑 / ui 悬浮球·筛选面板·Dock
 */
var Plugin = require("siyuan").Plugin;
var getActiveEditor = require("siyuan").getActiveEditor;
var showMessage = require("siyuan").showMessage;
var C = require("./common");
var isMobile = C.isMobile;
var SZ = C.SZ;
var TAB_TYPE = C.TAB_TYPE;

class FlashcardPc extends Plugin {

    onload() {
        this._ball = null;
        this._panel = null;
        this._review = null;     // 复习界面：页签 Custom 实例 / Dialog 实例 / 自研 div（极端兜底）
        this._cards = [];
        this._cardsData = null;  // 最近一次拉取的 cardsData（计数显示/更多操作更新用）
        this._cardType = "all";  // 当前复习范围类型：all / doc / notebook / deck
        this._cardID = "";
        this._idx = 0;
        this._dragActive = false;
        this._mv = false;
        this._sx = 0; this._sy = 0;
        this._er = isMobile() ? 8 : 10;
        this._ey = innerHeight / 2 - SZ / 2;   // 启动默认：右侧贴边、垂直居中（PC 与移动端一致）
        this._escFn = null;
        this._keysFn = null;     // 键盘快捷键监听（PC）
        this._altFFn = null;     // Alt+F 拦截监听（PC）
        this._tid = 0;
        this._rootIdCache = {};  // blockID → 文档 rootID（统计条点击打开文档）
        this._pathCache = {};    // blockID → 路径文本（路径行缓存）
        this._tagsCache = null;  // 标签统计缓存 { ts, tags }（时长可设置，复习操作后失效）
        this._tagsGen = 0;       // 标签缓存代数；失效时 +1，丢弃过期 inflight 结果
        this._tagsInflight = null;  // 进行中的标签统计 Promise（合并并发请求）
        this._pinned = null;     // 置顶列表内存缓存
        this._domCache = {};     // blockID → getBlockDOM 预取
        this._domPending = {};   // blockID → 正在预取
        this._imgCache = {};     // 资产路径 → data URL（复习卡片图片缓存，避免重复拉取）
        this._ocbdFn = null;     // 官方 openCardByData（探测到则缓存，未暴露为 null）
        this._ocbdProbed = false;
        this._outsideClickFn = null;  // 筛选面板「点击外部关闭」监听器（关闭面板时须摘除）
        this._outsideClickTimer = null;
        this._dock = null;     // Dock 栏「闪卡筛选」面板状态 { element, nbs, tags, pinned, currentTab }
        // ===== 设置项（持久化到 settings.json）=====
        this._hideBall = false;       // 隐藏悬浮球（仅用启动器胶囊 / Alt+F 时开启）
        this._defaultTab = "tag";     // 筛选面板默认页签：tag 按标签 / doc 按文档
        this._tagsCacheMs = 60;       // 标签统计缓存秒数；0 = 禁用缓存
        this._doneAction = "stay";    // 复习完成行为：stay 停留 / close 自动关闭
        this._showBreadcrumb = true;  // 编辑器面包屑「复习当前文档」按钮（默认开启）
        this._breadcrumbBtn = false;  // 当前是否已注册面包屑按钮（去重用）
        this._breadcrumbScale = 2;    // 面包屑闪卡按钮放大倍数（1~4，0.5 步进；默认 2 倍）
        this._bfPosReady = false;    // 面包屑位置修正是否已挂观察器 / 事件
        this._bfObservers = [];      // 各 .protyle-breadcrumb 的 childList 观察器
        this._bfObservedEls = [];
        this._bfProtyleFn = null;
        this._rateBusy = false;      // 评分/跳过进行中，防连点重复提交
        this._doneTimer = null;      // 复习完成自动关闭定时器
        this._session = { t0: 0, rated: 0, forgot: 0, newRated: 0, skipped: 0 };
        this._history = [];          // 本次复习操作栈（撤销上一步）
        var self = this;
        this.addTab({
            type: TAB_TYPE,
            init: function() {
                // this = Custom 页签实例（含 element / data）
                var custom = this;
                custom.element.classList.add("fqa-tab-container");
                custom.element.innerHTML = self._reviewHtml();
                self._review = custom;
                var t = (custom.data && custom.data.title) || "闪卡复习";
                var titleEl = custom.element.querySelector(".fqa-review-title");
                if (titleEl) { self._setReviewTitle(titleEl, t); }
                self._bindReviewEvents(custom.element.querySelector(".fqa-review"));
                self._updateMeta();
                self._renderCard();
            },
            destroy: function() {
                if (self._doneTimer) { clearTimeout(self._doneTimer); self._doneTimer = null; }
                self._unbindKeys();
                if (self._review) { self._review = null; }
                self._cards = [];
                self._cardsData = null;
                self._idx = 0;
                self._rateBusy = false;
                if (typeof self._resetSession === "function") { self._resetSession(); }
            }
        });

        // 注册 Dock 栏「闪卡筛选」面板（PC 左下 Dock，与悬浮球 / Alt+F / 复习面板漏斗菜单并存）
        this.addDock({
            config: {
                position: "LeftBottom",
                size: { width: 280, height: 460 },
                icon: "iconRiffCard",
                title: "闪卡筛选"
            },
            data: {},
            type: "fqa-dock",
            init: function() { self._initDockPanel(this.element); },
            destroy: function() {
                if (self._dock && self._dock.element === this.element) { self._dock = null; }
            }
        });

        // PC 端：拦截 Alt+F（内置「间隔重复」），改为打开自研复习面板
        this._bindAltF();

        // 注：插件设置面板（SDK Setting 组件）改在 onLayoutReady 读取存档后再构建，
        // 这样开面板时各控件回显的是已保存的值，而不是默认值
    }


    async onLayoutReady() {
        await this._loadSettings();   // 先读设置（决定是否建球/面包屑按钮），再排建球
        this._initSetting();          // 读档后再构建设置面板，控件回显已保存的值
        this._applyBreadcrumbBtn();   // 依「编辑器面包屑显示复习按钮」开关注册/移除（含位置观察）
        this._applyBreadcrumbScale(); // 应用面包屑闪卡按钮放大倍数
        var s = this;
        this._tid = setTimeout(function() { s._mk(); }, 500);
        // 空闲时预热标签统计，第一次打开筛选面板可走缓存
        this._warmTid = setTimeout(function() { s._fetchTags(); }, 800);
    }


    onunload() { this._cleanup(); }

    uninstall() { this._cleanup(); }

    // ==================== 设置（持久化到 settings.json） ====================

    /** 读取存档。文件不存在或损坏时回退默认值 */

    _cleanup() {
        clearTimeout(this._tid);
        if (this._warmTid) { clearTimeout(this._warmTid); this._warmTid = 0; }
        if (this._longTimer) { clearTimeout(this._longTimer); this._longTimer = null; }
        this._teardownBreadcrumbPos();
        if (this._doneTimer) { clearTimeout(this._doneTimer); this._doneTimer = null; }
        this._unbindOutsideClick();
        if (this._escFn) { document.removeEventListener("keydown", this._escFn); this._escFn = null; }
        this._unbindKeys();
        this._unbindAltF();
        if (this._review) { this._closeReview(); }
        if (this._panel) { this._panel.remove(); this._panel = null; }
        this._dock = null;
        if (this._ball) { this._ball.remove(); this._ball = null; }
    }

    // ==================== Alt+F 拦截 ====================


    _bindAltF() {
        if (isMobile()) return;
        var self = this;
        this._unbindAltF();
        // 捕获阶段拦截：思源内置 keymap 监听在 window 冒泡阶段，
        // 此处 document 捕获阶段 preventDefault + stopPropagation 可阻断原生「间隔重复」面板。
        this._altFFn = function(e) {
            if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
                (e.key === "f" || e.key === "F")) {
                e.preventDefault();
                e.stopPropagation();
                self._onAltF();
            }
        };
        document.addEventListener("keydown", this._altFFn, true);
    }


    _unbindAltF() {
        if (this._altFFn) {
            document.removeEventListener("keydown", this._altFFn, true);
            this._altFFn = null;
        }
    }

    /** Alt+F 行为：对齐原生「间隔重复」——复习当前打开的文档；protyle 可显式指定编辑器（面包屑按钮回调直接传入） */

    async _onAltF(protyleOrEv) {
        this._closePanel();
        // 取当前活动文档根 ID：优先用入参 protyle（面包屑按钮回调给到），否则回退到活动编辑器
        var protyle = (protyleOrEv && protyleOrEv.block && protyleOrEv.block.rootID) ? protyleOrEv : null;
        var rootID = protyle ? protyle.block.rootID : "";
        if (!rootID) {
            var editor = typeof getActiveEditor === "function" ? getActiveEditor() : null;
            protyle = editor && editor.protyle ? editor.protyle : null;
            rootID = protyle && protyle.block ? protyle.block.rootID : "";
        }
        if (!rootID) {
            showMessage("未检测到当前打开的文档，无法复习", 3000);
            return;
        }
        var docName = this._docTitleFromProtyle(protyle) || "当前文档";
        if (isMobile()) {
            await this._openCustomReview("doc", rootID, docName);
        } else {
            await this._openTabReview("doc", rootID, docName);
        }
    }

    // ==================== 编辑器面包屑「复习当前文档」按钮 ====================

    /** 按设置开关应用面包屑按钮（注册或移除）；旧版思源无该 API 时静默跳过 */

}

// 其余方法（data / review / settings / ui 四个模块）挂到原型上，行为与类内定义完全一致
Object.assign(FlashcardPc.prototype,
    require("./data"),
    require("./review"),
    require("./settings"),
    require("./ui")
);

module.exports = FlashcardPc;

        },
        "./common": function (module, exports, require) {
/**
 * 闪卡小助手（ZY）v19.0.2 —— 公共常量与工具
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 */

/** 移动端判定（每次调用时求值，窗口宽度跨阈值后行为自适应；悬浮球尺寸等创建时属性仍取加载时结果） */
function isMobile() {
    return /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || innerWidth < 768;
}

var SZ = isMobile() ? 44 : 36;   // 悬浮球直径（与胶囊启动器球体同径：移动端 44 / PC 36）
var BALL_Z = isMobile() ? 1101 : 999;   // 移动端悬浮球浮于自研面板之上（面板 1001~1030 / 复习 1002）
var QUICK_DECK_ID = "20230218211946-2kw8jgx";   // 官方快捷卡包（删除闪卡/重置用）
var PINNED_PATH = "/data/storage/petal/siyuan-flashcard-zy/pinned.json";
var SETTINGS_PATH = "/data/storage/petal/siyuan-flashcard-zy/settings.json";
var TAB_TYPE = "fqa-review";        // 复习页签类型（实际注册名为 this.name + TAB_TYPE）
var API_CONCURRENCY = isMobile() ? 4 : 8;   // 逐文档拉卡/统计并发上限（PC 本地内核可更高；移动端保守）
var SQL_IN_CHUNK = 400;             // 标签文档卡数 SQL 的 IN 分片，避免超长语句

module.exports = {
    isMobile: isMobile,
    SZ: SZ,
    BALL_Z: BALL_Z,
    QUICK_DECK_ID: QUICK_DECK_ID,
    PINNED_PATH: PINNED_PATH,
    SETTINGS_PATH: SETTINGS_PATH,
    TAB_TYPE: TAB_TYPE,
    API_CONCURRENCY: API_CONCURRENCY,
    SQL_IN_CHUNK: SQL_IN_CHUNK
};

        },
        "./data": function (module, exports, require) {
/**
 * 闪卡小助手（ZY）v19.0.2 —— 数据层：官方内核 API 拉卡（全部/笔记本/文档/卡包/标签）、标签统计（缓存）、并发上限、SQL 转义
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

        },
        "./review": function (module, exports, require) {
/**
 * 闪卡小助手（ZY）v19.0.2 —— 复习面板：页签/Dialog/移动端全屏三形态兜底链、卡片渲染与挖空遮盖、评分与卡片管理、打卡统计、原生 openCardByData 探测接管
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;
var showMessage = require("siyuan").showMessage;
var openTab = require("siyuan").openTab;
var getAllTabs = require("siyuan").getAllTabs;
var Dialog = require("siyuan").Dialog;
var Menu = require("siyuan").Menu;
var C = require("./common");
var isMobile = C.isMobile;
var QUICK_DECK_ID = C.QUICK_DECK_ID;
var TAB_TYPE = C.TAB_TYPE;

module.exports = {
    _hasFlashcardPanel: function () {
        return !!document.querySelector(
            '[data-key="dialog-opencard"], [data-key="dialog-viewcards"], .card__main, [data-type="siyuan-card"]'
        );
    },

    // ==================== 官方 openCardByData 探测 + 数据驱动复习 ====================

    /** 探测官方是否暴露 openCardByData（仅首次调用时探测并缓存；暴露则优先用它打开原生复习界面） */

    _findOpenCardByData: function () {
        if (!this._ocbdProbed) {
            this._ocbdProbed = true;
            this._ocbdFn = null;
            var roots = [
                window,
                (window.siyuan || {}),
                (window.siyuan && window.siyuan.card) || {},
                (window.siyuan && window.siyuan.flashcard) || {}
            ];
            for (var r = 0; r < roots.length; r++) {
                if (typeof roots[r].openCardByData === "function") {
                    this._ocbdFn = roots[r].openCardByData;
                    break;
                }
            }
        }
        return this._ocbdFn;
    },

    /** 打开「全部闪卡」复习（openCardByData 优先，未暴露则数据驱动自研面板） */

    _openAllNative: async function () {
        var ocbd = this._findOpenCardByData();

        if (ocbd) {
            var cardsData = await this._fetchCards("all", "");
            if (cardsData && cardsData.cards && cardsData.cards.length) {
                try {
                    await ocbd(this.app, cardsData, "all", "", "全部闪卡");
                    await this._delay(500);
                    if (this._hasFlashcardPanel()) {
                        return;
                    }
                } catch (e) { /* 打开失败，落入数据驱动路径 */ }
            } else {
                showMessage("没有待复习的闪卡", 3000);
                return;
            }
        }

        await this._openCustomReview("all", "", "全部闪卡");
    },

    /** 选笔记本：数据驱动精确拉该笔记本的卡（openCardByData 优先） */

    _openNativeForNotebook: async function (nb) {
        var ocbd = this._findOpenCardByData();

        if (ocbd) {
            var cardsData = await this._fetchCards("notebook", nb.id);
            if (cardsData && cardsData.cards && cardsData.cards.length) {
                try {
                    await ocbd(this.app, cardsData, "notebook", nb.id, nb.name);
                    await this._delay(500);
                    if (this._hasFlashcardPanel()) {
                        showMessage("已打开「" + nb.name + "」复习", 2000);
                        return true;
                    }
                } catch (e) { /* 打开失败，落入数据驱动路径 */ }
            } else {
                showMessage("没有待复习的闪卡", 3000);
                return true;
            }
        }

        await this._openCustomReview("notebook", nb.id, nb.name);
        return true;
    },

    // ==================== 清理所有闪卡界面（保证单一 .card__main） ====================


    _purgeFlashcardUI: async function () {
        // 1. 官方 dialogs 数组：销毁闪卡 dialog（含 element.data-key 或内部含 dialog-opencard）
        var hadNative = false;
        var dialogs = (window.siyuan && window.siyuan.dialogs) || [];
        for (var i = dialogs.length - 1; i >= 0; i--) {
            var d = dialogs[i];
            if (!d || !d.element) continue;
            var el = d.element;
            var isCard = false;
            if (el.getAttribute) {
                var k = el.getAttribute("data-key") || "";
                if (k === "dialog-opencard" || k === "dialog-viewcards") isCard = true;
            }
            if (!isCard && el.querySelector) {
                isCard = !!el.querySelector('[data-key="dialog-opencard"], [data-key="dialog-viewcards"]');
            }
            if (isCard) {
                hadNative = true;
                try { d.destroy(); } catch (e) { /* 忽略 */ }
            }
        }

        var leftover = false;
        document.querySelectorAll(".card__main").forEach(function(node) {
            if (!node.closest(".fqa-review")) leftover = true;
        });
        if (!leftover && document.querySelector('[data-type="siyuan-card"] .card__main')) leftover = true;

        // 没有原生面板、也没有残留节点：跳过固定等待（每次打开复习可省 ~300ms）
        if (!hadNative && !leftover) return;

        if (hadNative) { await this._delay(200); }

        // 2. 兜底：移除页面上残留的 .card__main（不在自研复习面板内）
        document.querySelectorAll(".card__main").forEach(function(node) {
            if (!node.closest(".fqa-review")) {
                try { node.remove(); } catch (e) { /* 忽略 */ }
            }
        });

        // 3. 清理 siyuan-card tab 内的闪卡内容（若存在）
        document.querySelectorAll('[data-type="siyuan-card"] .card__main').forEach(function(node) {
            try { node.remove(); } catch (e) { /* 忽略 */ }
        });

        if (hadNative) { await this._delay(100); }
    },

    // ==================== 关闭自研复习页签（PC） ====================


    _closeReviewTabs: function () {
        if (typeof getAllTabs !== "function") return;
        try {
            var type2 = this.name + TAB_TYPE;
            getAllTabs(type2).forEach(function(t) {
                if (t && typeof t.close === "function") {
                    try { t.close(); } catch (e) { /* 忽略单个页签异常 */ }
                }
            });
        } catch (e) {
            console.warn("[FlashcardPC] 关闭复习页签失败:", e);
        }
    },

    // ==================== 自研筛选面板 ====================


    _pickNotebook: async function (nb) {
        // 界面清理由 _prepareReviewData 内的 _purgeFlashcardUI 统一负责，此处不再重复（省 ~300ms）
        if (isMobile()) {
            await this._openNativeForNotebook(nb);
            return;
        }

        await this._openTabReview("notebook", nb.id, nb.name);
    },

    // ==================== 复习面板（页签/Dialog 承载，数据驱动） ====================


    _openTagReview: async function (tagName) {
        if (isMobile()) {
            await this._openCustomReview("tag", tagName, tagName);
        } else {
            await this._openTabReview("tag", tagName, tagName);
        }
    },

    /** SQL 关键字转义（防注入 + LIKE 通配符转义） */

    _prepareReviewData: async function (cardType, id) {
        this._closeReview();

        // 保证页面上只有一个 .card__main（统计定位准确）
        await this._purgeFlashcardUI();

        // 数据驱动拉卡（官方内核 API，不模拟任何 UI）
        var cardsData = await this._fetchCards(cardType, id);
        if (!cardsData || !cardsData.cards || !cardsData.cards.length) {
            var remain = (cardsData && cardsData.unreviewedCount) ? cardsData.unreviewedCount : 0;
            showMessage("没有待复习的闪卡" + (remain ? "（剩余 " + remain + " 张尚未到期）" : ""), 3000);
            return false;
        }

        // 广播 updateCards：让统计 / 排序类插件拿到与原生一致的数据源（跳过自身，避免递归）
        cardsData = await this._broadcastCardsData(cardsData);
        if (!cardsData || !cardsData.cards || !cardsData.cards.length) {
            showMessage("没有待复习的闪卡", 3000);
            return false;
        }

        this._cardsData = cardsData;
        this._cards = cardsData.cards || [];
        this._cardType = cardType;
        this._cardID = id;
        this._idx = 0;
        this._resetSession();
        return true;
    },

    /** 从当前编辑器取文档名（头栏 📍 后面展示） */
    _docTitleFromProtyle: function (p) {
        if (!p) return "";
        try {
            var el = p.title && (p.title.editElement || p.title.element);
            if (el && el.textContent) {
                var t = String(el.textContent).replace(/\s+/g, " ").trim();
                if (t) return t;
            }
            if (p.background && p.background.ial && p.background.ial.title) {
                return String(p.background.ial.title).trim();
            }
        } catch (e) { /* 读标题失败则回退 */ }
        return "";
    },

    /** 头栏标题：范围用图标；当前文档 PC 为 📍+文档名，手机只显示 📍 */
    _setReviewTitle: function (titleEl, title) {
        if (!titleEl) return;
        title = title || "闪卡复习";
        if (title.indexOf("标签：") === 0) title = title.slice(3);
        if (title.indexOf("卡包：") === 0) title = title.slice(3);
        if (title === "当前文档复习") title = "当前文档";

        var kind = this._cardType || "";
        var icon = "";
        if (kind === "tag") icon = "🏷️";
        else if (kind === "doc") icon = "📍";
        else if (kind === "notebook") icon = "📄";
        else if (kind === "deck") icon = "📦";
        else if (kind === "all") icon = "🗂️";

        var tip = title;
        if (kind === "tag") tip = "标签：" + title;
        else if (kind === "doc") tip = (title && title !== "当前文档") ? ("从当前文档复习：" + title) : "从当前文档复习";
        else if (kind === "notebook") tip = "文档：" + title;
        else if (kind === "deck") tip = "卡包：" + title;

        if (kind === "doc" && isMobile()) {
            titleEl.innerHTML = '<span class="fqa-review-title-icon" aria-hidden="true">📍</span>';
            titleEl.title = tip;
            return;
        }

        if (icon) {
            titleEl.innerHTML =
                '<span class="fqa-review-title-icon" aria-hidden="true">' + icon + '</span>' +
                '<span class="fqa-review-title-name">' + this._esc(title) + '</span>';
            titleEl.title = tip;
        } else {
            titleEl.textContent = title;
            titleEl.removeAttribute("title");
        }
    },

    /** 复习界面 HTML（页签 / Dialog 共用；含打卡统计条 + 文档路径行） */
    _reviewHtml: function () {
        return '<div class="fqa-review">' +
                '<div class="fqa-review-head">' +
                    '<div class="fqa-review-head-main">' +
                        '<span class="fqa-review-title"></span>' +
                        '<span class="fqa-review-new fn__none" title="当前是新卡">新</span>' +
                        '<span class="fqa-review-meta fn__none"></span>' +
                        '<span class="fqa-review-progress"></span>' +
                    '</div>' +
                    '<div class="fqa-review-head-actions">' +
                        '<button class="fqa-review-nb" title="筛选"><svg viewBox="0 0 24 24" width="14" height="14"><use xlink:href="#iconFilter"></use></svg></button>' +
                        '<button class="fqa-review-more" title="更多">⋯</button>' +
                        '<button class="fqa-review-refresh" title="刷新（重新拉取当前范围）"><svg viewBox="0 0 24 24" width="14" height="14"><use xlink:href="#iconRefresh"></use></svg></button>' +
                        '<button class="fqa-review-close" title="关闭">✕</button>' +
                    '</div>' +
                '</div>' +
                '<div class="card__main fn__flex-1 fqa-card-main">' +
                    '<div class="fqa-stats" title="打卡统计（点击打开文档）">' +
                        '<div class="fqa-stats__stats">' +
                            '<span class="fqa-stats__empty">点击「显示答案」查看</span>' +
                        '</div>' +
                        '<div class="fqa-stats__path"><span class="fqa-stats__path-text"></span></div>' +
                    '</div>' +
                    '<div class="card__block fn__flex-1" data-type="render"></div>' +
                    '<div class="fqa-review-foot-inner">' +
                        '<div class="fqa-actions-before">' +
                            '<button class="fqa-btn fqa-btn-prev" data-type="-2" title="' + (isMobile() ? "撤销上一步" : "撤销上一步 (p/q)") + '">← 上一步</button>' +
                            '<button class="fqa-btn fqa-btn-reveal">显示答案</button>' +
                            '<button class="fqa-btn fqa-btn-skip" data-type="-3">跳过</button>' +
                        '</div>' +
                        '<div class="fqa-actions-after fn__none">' +
                            '<div class="fqa-nav-row">' +
                                '<button class="fqa-btn fqa-btn-prev" data-type="-2" title="' + (isMobile() ? "撤销上一步" : "撤销上一步 (p/q)") + '">← 上一步</button>' +
                                '<button class="fqa-btn fqa-btn-skip" data-type="-3">跳过</button>' +
                            '</div>' +
                            '<div class="fqa-rate-row">' +
                                '<button class="fqa-btn fqa-rate fqa-rate-1" data-type="1"></button>' +
                                '<button class="fqa-btn fqa-rate fqa-rate-2" data-type="2"></button>' +
                                '<button class="fqa-btn fqa-rate fqa-rate-3" data-type="3"></button>' +
                                '<button class="fqa-btn fqa-rate fqa-rate-4" data-type="4"></button>' +
                            '</div>' +
                        '</div>' +
                    '</div>' +
                '</div>' +
            '</div>';
    },

    /** 绑定复习界面事件（页签 / Dialog / 兜底面板共用） */

    _bindReviewEvents: function (reviewEl) {
        var self = this;
        reviewEl.querySelector(".fqa-review-close").addEventListener("click", function(e) {
            e.stopPropagation();
            self._closeReview();
        });
        reviewEl.querySelector(".fqa-review-nb").addEventListener("click", function(e) {
            e.stopPropagation();
            self._openFilterMenu();
        });
        reviewEl.querySelector(".fqa-review-more").addEventListener("click", function(e) {
            e.stopPropagation();
            var card = self._cards[self._idx];
            if (card) self._openMoreMenu(card);
        });
        reviewEl.querySelector(".fqa-review-refresh").addEventListener("click", function(e) {
            e.stopPropagation();
            self._refreshReview();
        });
        reviewEl.querySelector(".fqa-btn-reveal").addEventListener("click", function() {
            self._reveal();
        });
        reviewEl.querySelectorAll(".fqa-btn-prev").forEach(function(btn) {
            btn.addEventListener("click", function() {
                self._prev();
            });
        });
        reviewEl.querySelectorAll(".fqa-btn-skip").forEach(function(btn) {
            btn.addEventListener("click", function() {
                self._skip();
            });
        });
        reviewEl.querySelectorAll(".fqa-rate").forEach(function(btn) {
            btn.addEventListener("click", function() {
                self._rate(btn.getAttribute("data-type"));
            });
        });
        // 打卡统计条：点击打开所在文档（仅 PC）
        if (!isMobile()) {
            var statsEl = reviewEl.querySelector(".fqa-stats");
            if (statsEl) {
                statsEl.addEventListener("click", function(e) {
                    e.stopPropagation();
                    self._openStatsDoc();
                });
            }
        }
        this._bindEsc(function() { self._closeReview(); });
        this._bindKeys();
    },

    /** PC 版：打开复习页签（页签栏右侧窗口） */

    _openTabReview: async function (cardType, id, title) {
        var ok = await this._prepareReviewData(cardType, id);
        if (!ok) return;

        var t = title || "闪卡复习";
        try {
            await openTab({
                app: this.app,
                position: "right",
                custom: {
                    id: this.name + TAB_TYPE,
                    title: t,
                    icon: "iconRiffCard",
                    data: { cardType: cardType, id: id, title: t }
                }
            });
        } catch (e) {
            await this._openCustomReview(cardType, id, title);
        }
    },

    /**
     * 复习面板（Dialog 承载，数据驱动）：移动端主路径 / PC 页签失败兜底。
     * 功能对齐原生：更多菜单 / 上一步 / 批次拉取 / 筛选菜单 / 挖空规则。
     */

    _openCustomReview: async function (cardType, id, title) {
        var ok = await this._prepareReviewData(cardType, id);
        if (!ok) return;

        // 移动端：自研 fixed 全屏面板（与筛选面板同构，绕开官方 Dialog 的
        // max-width:88vw / 容器挤压，保证真全屏无白边）
        if (isMobile()) {
            this._openMobilePanelReview(cardType, id, title);
            return;
        }

        var self = this;
        var dlg = null;
        try {
            dlg = new Dialog({
                positionId: "dialog-opencard",
                content: this._reviewHtml(),
                width: "92vw",
                height: "88vh",
                hideCloseIcon: true,
                destroyCallback: function() {
                    self._review = null;
                    self._cards = [];
                    self._cardsData = null;
                    self._idx = 0;
                    self._rateBusy = false;
                    self._resetSession();
                }
            });
        } catch (e) { /* Dialog 创建失败，落入自研面板兜底 */ }

        if (!dlg || !dlg.element) {
            // 极端兜底：自研固定定位面板（Dialog 不可用时的最后手段）
            var div = document.createElement("div");
            div.className = "fqa-review";
            div.innerHTML = this._reviewHtml();
            var w = Math.min(innerWidth - 40, 1200);
            var h = Math.min(innerHeight - 40, 900);
            div.style.cssText = "width:" + w + "px;height:" + h + "px;left:" + ((innerWidth - w) / 2) + "px;top:" + ((innerHeight - h) / 2) + "px";
            document.body.appendChild(div);
            this._review = div;
            this._bindReviewEvents(div.querySelector(".fqa-review"));
            this._setReviewTitle(div.querySelector(".fqa-review-title"), title);
            this._updateMeta();
            this._renderCard();
            return;
        }

        dlg.element.setAttribute("data-key", "dialog-opencard");
        dlg.element.classList.add("fqa-dialog");
        this._review = dlg;
        this._bindReviewEvents(dlg.element.querySelector(".fqa-review"));
        this._setReviewTitle(dlg.element.querySelector(".fqa-review-title"), title);
        this._updateMeta();
        this._renderCard();
    },

    /** 移动端：自研 fixed 全屏复习面板（绕开官方 Dialog，与筛选面板同构） */

    _openMobilePanelReview: function (cardType, id, title) {
        this._closeMobileReviewPanel();
        var wrap = document.createElement("div");
        wrap.className = "fqa-mobile-review";
        wrap.innerHTML = this._reviewHtml();
        document.body.appendChild(wrap);
        this._review = wrap;
        this._bindReviewEvents(wrap.querySelector(".fqa-review"));
        this._setReviewTitle(wrap.querySelector(".fqa-review-title"), title);
        this._updateMeta();
        this._renderCard();
    },


    _closeMobileReviewPanel: function () {
        var el = document.querySelector(".fqa-mobile-review");
        if (el) el.remove();
    },

    /** 头部计数：进度为已复习 / 剩余。「待复习」与剩余重复，不再显示。 */

    _updateMeta: function () {
        if (!this._review) return;
        var el = this._review.element ? this._review.element : this._review;
        if (!el || !el.querySelector) return;
        var m = el.querySelector(".fqa-review-meta");
        if (m) {
            m.textContent = "";
            m.classList.add("fn__none");
        }
        var p = el.querySelector(".fqa-review-progress");
        if (p && this._idx < (this._cards ? this._cards.length : 0)) {
            p.textContent = this._progressText();
        }
    },

    /** 本次已评分张数 + 队列剩余；有新卡 / 本场遗忘才追加 */

    _progressText: function () {
        var rated = (this._session && this._session.rated) || 0;
        var remain = this._remainingCount();
        var nNew = this._newRemainingCount();
        var forgot = (this._session && this._session.forgot) || 0;
        var bits;
        if (isMobile()) {
            bits = ["已 " + rated, "剩 " + remain];
            if (nNew) { bits.push("新 " + nNew); }
            if (forgot) { bits.push("忘 " + forgot); }
        } else {
            bits = ["已复习 " + rated, "剩余 " + remain];
            if (nNew) { bits.push("新 " + nNew); }
            if (forgot) { bits.push("遗忘 " + forgot); }
        }
        return bits.join(" · ");
    },

    _remainingCount: function () {
        var cd = this._cardsData || {};
        var total = typeof cd.unreviewedCount === "number" ? cd.unreviewedCount
            : ((cd.unreviewedNewCardCount || 0) + (cd.unreviewedOldCardCount || 0));
        if (!total) {
            total = (this._cards && this._cards.length) || 0;
        }
        var remain = total - (this._idx || 0);
        return remain > 0 ? remain : 0;
    },

    /** 队列里还剩几张新卡（含当前这张；含尚未拉取的后续批次） */

    _newRemainingCount: function () {
        var cards = this._cards || [];
        var idx = this._idx || 0;
        var processedNew = 0;
        var batchNew = 0;
        for (var i = 0; i < cards.length; i++) {
            if (cards[i] && cards[i].state === 0) {
                batchNew++;
                if (i < idx) { processedNew++; }
            }
        }
        var totalNew = (this._cardsData && this._cardsData.unreviewedNewCardCount) || 0;
        if (!totalNew) { totalNew = batchNew; }
        var remain = totalNew - processedNew;
        return remain > 0 ? remain : 0;
    },

    _syncNewBadge: function (dlg, card) {
        var el = dlg && dlg.querySelector ? dlg.querySelector(".fqa-review-new") : null;
        if (!el) return;
        if (card && card.state === 0) { el.classList.remove("fn__none"); }
        else { el.classList.add("fn__none"); }
    },

    _showCardLoading: function () {
        if (!this._review) return;
        var dlg = this._review.element ? this._review.element : this._review;
        var blockEl = dlg && dlg.querySelector ? dlg.querySelector(".card__block") : null;
        if (!blockEl) return;
        this._removeCloze(blockEl);
        blockEl.classList.remove("fqa-inline-mark-on");
        blockEl.innerHTML = '<div class="fqa-empty-card fqa-card-loading">加载中…</div>';
    },

    /** 当前复习宿主是否为自研固定定位面板（移动端全屏 / PC 兜底，z-index 1002）。
     *  纯元素宿主无 .element 属性；Dialog / 页签实例均有。 */

    _reviewHostSelfMade: function () {
        return !!(this._review && !this._review.element);
    },

    /** 官方弹层的 z-index 取自全局计数器 ++window.siyuan.zIndex（通常远低于 1002），
     *  会被自研面板盖住。此处把计数器推到 1150+ 再 ++，使当前弹层高于面板，
     *  且之后再打开的官方弹层（对话框/菜单）仍按后开在上正常叠放。 */

    _layerAbovePanel: function () {
        try {
            if (window.siyuan && (typeof window.siyuan.zIndex !== "number" || window.siyuan.zIndex < 1150)) {
                window.siyuan.zIndex = 1150;
            }
            return window.siyuan ? (++window.siyuan.zIndex) : 1151;
        } catch (e) {
            return 1151;
        }
    },

    /** 打开官方菜单（移动端 fullscreen / PC 锚点弹出）；宿主为自研面板时把菜单与遮罩提到面板之上。
     *  原缺陷根因：SDK Menu 复用预置 #commonMenu 元素——DOM 顺序在动态插入的复习面板之前，
     *  CSS 兄弟选择器（.fqa-mobile-review ~ .b3-menu）永远失配；且其 z-index 来自全局计数器，
     *  远低于面板的 1002，菜单被面板盖住不可见。 */

    _openMenuAbove: function (menu, rect) {
        if (isMobile()) {
            menu.fullscreen();
        } else {
            menu.open({ x: rect.left, y: rect.bottom });
        }
        if (!this._reviewHostSelfMade()) return;   // 页签 / Dialog 宿主走官方层叠体系，无需干预
        try {
            var z = this._layerAbovePanel();
            var mel = menu.element;
            if (mel) { mel.style.zIndex = String(z); }
            var scrim = document.getElementById("commonMenuScrim");
            if (scrim && !scrim.classList.contains("fn__none")) { scrim.style.zIndex = String(z - 1); }
        } catch (e) { /* 提层级失败不影响菜单自身 */ }
    },

    /** 筛选菜单（对齐原生：全部 / 按笔记本 / 卡包列表） */

    _openFilterMenu: function () {
        var self = this;
        var el = this._review.element ? this._review.element : this._review;
        var btn = el ? el.querySelector(".fqa-review-nb") : null;
        var rect = btn ? btn.getBoundingClientRect() : { left: innerWidth - 120, bottom: 0 };
        var menu = new Menu();
        menu.addItem({
            id: "all", iconHTML: "", label: "全部闪卡",
            click: function() { self._reopenReview("all", "", "全部闪卡"); }
        });
        menu.addItem({
            id: "notebook", iconHTML: "", label: "按文档筛选",
            click: function() { self._showFilterPanel("doc"); }
        });
        menu.addItem({
            id: "tag", iconHTML: "", label: "按标签筛选",
            click: function() { self._showFilterPanel("tag"); }
        });
        fetchSyncPost("/api/riff/getRiffDecks", {}).then(function(res) {
            var decks = (res && res.code === 0 && res.data) ? res.data : [];
            if (decks && decks.length) {
                menu.addSeparator();
                decks.forEach(function(deck) {
                    menu.addItem({
                        iconHTML: "",
                        label: "卡包：" + self._esc(deck.name),
                        click: function() { self._reopenReview("deck", deck.id, deck.name); }
                    });
                });
            }
            self._openMenuAbove(menu, rect);
        }).catch(function() {
            self._openMenuAbove(menu, rect);
        });
    },

    /** 更多菜单（对齐原生：设置到期时间 / 重置 / 删除闪卡 / 卡片信息） */

    _openMoreMenu: function (card) {
        var self = this;
        var el = this._review.element ? this._review.element : this._review;
        var btn = el ? el.querySelector(".fqa-review-more") : null;
        var rect = btn ? btn.getBoundingClientRect() : { left: innerWidth - 60, bottom: 0 };
        var menu = new Menu();
        menu.addItem({
            id: "setDueTime", icon: "iconClock", label: "设置到期时间",
            click: function() { self._setDueTime(card); }
        });
        if (card.state !== 0) {
            menu.addItem({
                id: "reset", icon: "iconRefresh", label: "重置",
                click: function() { self._resetCard(card); }
            });
        }
        menu.addItem({
            id: "removeRiffCard", icon: "iconTrashcan", label: "删除闪卡",
            click: function() { self._removeCard(card); }
        });
        menu.addSeparator();
        menu.addItem({
            id: "cardInfo", iconHTML: "", type: "readonly",
            label:
                '<div class="fn__flex"><div class="fn__flex-1 ft__breakword">遗忘次数</div><div class="fn__space"></div><div>' + card.lapses + '</div></div>' +
                '<div class="fn__flex"><div class="fn__flex-1 ft__breakword">复习次数</div><div class="fn__space"></div><div>' + card.reps + '</div></div>' +
                '<div class="fn__flex"><div class="fn__flex-1 ft__breakword">卡片状态</div><div class="fn__space"></div><div class="' + (card.state === 0 ? "ft__primary" : "ft__success") + '">' + (card.state === 0 ? "新卡" : "复习卡") + '</div></div>' +
                (card.lastReview > 0 ? '<div class="fn__flex"><div class="fn__flex-1 ft__breakword">最后复习时间</div><div class="fn__space"></div><div>' + self._esc(self._fmtDate(card.lastReview)) + '</div></div>' : '')
        });
        this._openMenuAbove(menu, rect);
    },

    /** 设置到期时间（对齐原生：batchSetRiffCardsDueTime，随后移除当前卡） */

    _setDueTime: function (card) {
        var self = this;
        var dlg;
        try {
            dlg = new Dialog({
                title: "设置到期时间",
                content: '<div class="b3-dialog__content"><div class="b3-label__text">设置该卡片的到期天数</div><div class="fn__hr"></div><input class="b3-text-field fn__block" id="fqa-due-days" type="number" step="1" min="1" value="1"></div><div class="b3-dialog__action"><button class="b3-button b3-button--cancel" id="fqa-due-cancel">取消</button><div class="fn__space"></div><button class="b3-button b3-button--text" id="fqa-due-confirm">确定</button></div>',
                width: isMobile() ? "92vw" : "520px"
            });
        } catch (e) {
            showMessage("无法打开对话框", 2000);
            return;
        }
        // 宿主为自研面板（移动端全屏 / PC 兜底）时，官方 Dialog 的 z-index 同样取自全局计数器，
        // 会被面板盖住，需提到面板之上
        if (dlg && dlg.element && this._reviewHostSelfMade()) {
            dlg.element.style.zIndex = String(this._layerAbovePanel());
        }
        var cancelBtn = dlg.element.querySelector("#fqa-due-cancel");
        var confirmBtn = dlg.element.querySelector("#fqa-due-confirm");
        var input = dlg.element.querySelector("#fqa-due-days");
        if (cancelBtn) { cancelBtn.addEventListener("click", function() { dlg.destroy(); }); }
        if (confirmBtn) {
            confirmBtn.addEventListener("click", function() {
                var days = parseInt(input.value, 10);
                if (!days || days < 1) { showMessage("请输入有效天数", 2000); return; }
                var due = self._dueStr(days);
                fetchSyncPost("/api/riff/batchSetRiffCardsDueTime", {
                    cardDues: [{ id: card.cardID, due: due }]
                }).then(function(res) {
                    if (res && res.code === 0) {
                        // 对齐原生：移除当前卡，index 回退让下一张顶上
                        self._invalidateTagsCache();   // 到期分布已变，标签统计缓存失效
                        self._decCardCount(card);
                        self._cards.splice(self._idx, 1);
                        self._idx--;
                        dlg.destroy();
                        self._updateMeta();
                        self._renderCard();
                        showMessage("已设置到期时间", 1500);
                    } else {
                        showMessage("设置失败：" + ((res && res.msg) || "未知错误"), 3000);
                    }
                }).catch(function(e) {
                    showMessage("设置失败", 3000);
                });
            });
        }
        if (input) { dlg.bindInput(input, function() { if (confirmBtn) confirmBtn.click(); }); input.focus(); input.select(); }
    },

    /** 重置卡片（对齐原生：resetRiffCards，转为新卡） */

    _resetCard: async function (card) {
        try {
            var res = await fetchSyncPost("/api/riff/resetRiffCards", {
                type: this._cardType === "deck" ? "all" : this._cardType,
                id: this._cardID,
                deckID: QUICK_DECK_ID,
                blockIDs: [card.blockID]
            });
            if (res && res.code === 0) {
                this._invalidateTagsCache();   // 卡片状态已变，标签统计缓存失效
                card.lapses = 0;
                card.reps = 0;
                card.state = 0;
                card.lastReview = -62135596800000;
                card.nextDues = { "1": "1 分钟", "2": "5 分钟", "3": "10 分钟", "4": "6 天" };
                if (this._cardsData) {
                    this._cardsData.unreviewedOldCardCount = Math.max(0, (this._cardsData.unreviewedOldCardCount || 0) - 1);
                    this._cardsData.unreviewedNewCardCount = (this._cardsData.unreviewedNewCardCount || 0) + 1;
                }
                this._updateMeta();
                this._renderCard();
                showMessage("已重置", 1500);
            } else {
                showMessage("重置失败：" + ((res && res.msg) || "未知错误"), 3000);
            }
        } catch (e) {
            showMessage("重置失败", 3000);
        }
    },

    /** 删除闪卡（对齐原生：transaction removeFlashcards，随后移除当前卡） */

    _removeCard: async function (card) {
        try {
            var res = await fetchSyncPost("/api/transaction", {
                undo: [{ action: "removeFlashcards", deckID: QUICK_DECK_ID, blockIDs: [card.blockID] }],
                redo: []
            });
            if (res && res.code === 0) {
                this._invalidateTagsCache();   // 卡片已删除，标签统计缓存失效
                this._decCardCount(card);
                this._cards.splice(this._idx, 1);
                this._idx--;
                this._updateMeta();
                this._renderCard();
                showMessage("已删除闪卡", 1500);
            } else {
                showMessage("删除失败：" + ((res && res.msg) || "未知错误"), 3000);
            }
        } catch (e) {
            showMessage("删除失败", 3000);
        }
    },

    /** 从计数中扣减一张卡（按 state 区分新卡/复习卡） */

    _decCardCount: function (card) {
        if (!this._cardsData) return;
        if (card.state === 0) {
            this._cardsData.unreviewedNewCardCount = Math.max(0, (this._cardsData.unreviewedNewCardCount || 0) - 1);
        } else {
            this._cardsData.unreviewedOldCardCount = Math.max(0, (this._cardsData.unreviewedOldCardCount || 0) - 1);
        }
        if (typeof this._cardsData.unreviewedCount === "number") {
            this._cardsData.unreviewedCount = Math.max(0, this._cardsData.unreviewedCount - 1);
        }
    },

    _resetSession: function () {
        this._session = { t0: Date.now(), rated: 0, forgot: 0, newRated: 0, skipped: 0 };
        this._history = [];
    },

    _pushAction: function (card, type) {
        if (!this._session) { this._resetSession(); }
        var wasNew = !!(card && card.state === 0);
        this._history.push({
            card: card,
            type: String(type),
            wasNew: wasNew,
            idx: this._idx,
            cards: (this._cards || []).slice(),
            cardsData: this._cardsData ? Object.assign({}, this._cardsData, { cards: (this._cards || []).slice() }) : null
        });
        if (String(type) === "-3") {
            this._session.skipped++;
        } else {
            this._session.rated++;
            if (String(type) === "1") { this._session.forgot++; }
            if (wasNew) { this._session.newRated++; }
        }
    },

    _popAction: function () {
        if (!this._history || !this._history.length) return null;
        var last = this._history.pop();
        if (!this._session) { return last; }
        if (String(last.type) === "-3") {
            this._session.skipped = Math.max(0, this._session.skipped - 1);
        } else {
            this._session.rated = Math.max(0, this._session.rated - 1);
            if (String(last.type) === "1") { this._session.forgot = Math.max(0, this._session.forgot - 1); }
            if (last.wasNew) { this._session.newRated = Math.max(0, this._session.newRated - 1); }
        }
        return last;
    },

    _fmtDuration: function (sec) {
        sec = Math.max(0, Math.round(sec));
        if (sec < 60) return sec + " 秒";
        var m = Math.floor(sec / 60);
        var s = sec % 60;
        if (m < 60) return s ? (m + " 分 " + s + " 秒") : (m + " 分钟");
        var h = Math.floor(m / 60);
        m = m % 60;
        return m ? (h + " 小时 " + m + " 分") : (h + " 小时");
    },

    _renderDone: function (dlg) {
        var self = this;
        var s = this._session || { t0: Date.now(), rated: 0, forgot: 0, newRated: 0, skipped: 0 };
        var sec = (Date.now() - (s.t0 || Date.now())) / 1000;
        var chips = [];
        chips.push('<div class="fqa-done-chip"><b>' + (s.rated || 0) + '</b><span>复习</span></div>');
        chips.push('<div class="fqa-done-chip"><b>' + (s.forgot || 0) + '</b><span>遗忘</span></div>');
        if (s.newRated) { chips.push('<div class="fqa-done-chip"><b>' + s.newRated + '</b><span>新卡</span></div>'); }
        if (s.skipped) { chips.push('<div class="fqa-done-chip"><b>' + s.skipped + '</b><span>跳过</span></div>'); }
        dlg.querySelector(".fqa-review-progress").textContent = "完成";
        this._syncNewBadge(dlg, null);
        var doneEl = dlg.querySelector(".card__block");
        doneEl.innerHTML =
            '<div class="fqa-done">' +
                '<div class="fqa-done-title">本次复习完成</div>' +
                '<div class="fqa-done-stats">' + chips.join("") + '</div>' +
                '<div class="fqa-done-time">用时 ' + this._fmtDuration(sec) + '</div>' +
            '</div>';
        dlg.querySelector(".fqa-actions-before").classList.remove("fn__none");
        dlg.querySelector(".fqa-actions-after").classList.add("fn__none");
        dlg.querySelector(".fqa-btn-reveal").classList.add("fn__none");
        dlg.querySelectorAll(".fqa-btn-skip").forEach(function(b) { b.classList.add("fn__none"); });
        dlg.querySelectorAll(".fqa-btn-prev").forEach(function(btn) {
            btn.textContent = "← 撤销上一步";
            if (self._history && self._history.length) { btn.removeAttribute("disabled"); }
            else { btn.setAttribute("disabled", "disabled"); }
        });
        var sEl = dlg.querySelector(".fqa-stats");
        if (sEl) { sEl.classList.add("fn__none"); }
        if (this._doneAction === "close") {
            if (this._doneTimer) { clearTimeout(this._doneTimer); }
            this._doneTimer = setTimeout(function() { self._closeReview(); }, 1200);
        }
    },

    /** 上一步：撤销最近一次评分/跳过，回到该卡。再次评分时内核按官方 reviewCardCache 恢复原状态再记新分。 */

    _prev: async function () {
        if (this._rateBusy) return;
        if (!this._history || !this._history.length) return;
        if (this._doneTimer) { clearTimeout(this._doneTimer); this._doneTimer = null; }
        this._rateBusy = true;
        try {
            var last = this._popAction();
            if (!last) return;
            this._cards = last.cards;
            this._cardsData = last.cardsData;
            this._idx = last.idx;
            this._updateMeta();
            this._emitFlashcardAction("-2", last.card);
            if (String(last.type) === "-3") {
                showMessage("已撤销跳过", 1200);
            } else {
                showMessage("已回到上一张，请重新评分", 1500);
            }
            await this._renderCard();
        } finally {
            this._rateBusy = false;
        }
    },

    /** 重新打开复习（切换范围：全部/笔记本/卡包） */

    _reopenReview: async function (cardType, id, title) {
        if (isMobile()) {
            await this._openCustomReview(cardType, id, title);
        } else {
            await this._openTabReview(cardType, id, title);
        }
    },

    /** 刷新：重新拉取当前范围的到期卡，从第一张开始（不重开界面、不清已完成评分） */

    _refreshReview: async function () {
        if (!this._cardType) return;
        var cardsData = await this._fetchCards(this._cardType, this._cardID);
        if (cardsData) { cardsData = await this._broadcastCardsData(cardsData); }
        this._cardsData = cardsData || null;
        this._cards = (cardsData && cardsData.cards) || [];
        this._idx = 0;
        this._resetSession();
        this._updateMeta();
        this._renderCard();
        showMessage(this._cards.length ? "已刷新，共 " + this._cards.length + " 张" : "没有待复习的闪卡", 1800);
    },

    /** 批次拉取：一批复习完后拉下一批（对齐原生 fetchNewRound） */

    _fetchNextRound: async function () {
        this._showCardLoading();
        var cardsData = await this._fetchCards(this._cardType, this._cardID, this._cards);
        if (cardsData) { cardsData = await this._broadcastCardsData(cardsData); }
        if (cardsData && cardsData.cards && cardsData.cards.length) {
            this._cardsData = cardsData;
            this._cards = cardsData.cards || [];
            this._idx = 0;
            this._updateMeta();
            await this._renderCard();
        } else {
            // 全部完成：保留本轮队列，idx 指到末尾，完成页用会话统计而不是 length=0
            this._cardsData = cardsData;
            this._idx = this._cards.length;
            await this._renderCard();
        }
    },

    /** 键盘快捷键（PC：空格/回车、0/x 跳过、p/q 上一步；不含 1-4 数字评分） */

    _bindKeys: function () {
        if (isMobile()) return;
        var self = this;
        this._unbindKeys();
        this._keysFn = function(e) {
            if (!self._review) return;
            var t = e.target;
            if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
            var el = self._review.element ? self._review.element : self._review;
            if (!el || !el.querySelector) return;
            var k = e.key;
            if (k && k.length === 1) { k = k.toLowerCase(); }
            var done = self._idx >= (self._cards ? self._cards.length : 0);
            if (done) {
                if (k === "p" || k === "q") {
                    e.preventDefault();
                    self._prev();
                }
                return;
            }
            var before = el.querySelector(".fqa-actions-before");
            var revealed = !before || before.classList.contains("fn__none");
            if (k === " " || k === "Enter") {
                e.preventDefault();
                if (!revealed) { self._reveal(); } else { self._rate("3"); }
            } else if (k === "0" || k === "x") {
                e.preventDefault();
                self._skip();
            } else if (k === "p" || k === "q") {
                e.preventDefault();
                self._prev();
            }
        };
        document.addEventListener("keydown", this._keysFn);
    },


    _unbindKeys: function () {
        if (this._keysFn) {
            document.removeEventListener("keydown", this._keysFn);
            this._keysFn = null;
        }
    },


    _closeReview: function () {
        if (this._doneTimer) { clearTimeout(this._doneTimer); this._doneTimer = null; }
        this._unbindKeys();
        // 页签版：关闭复习页签
        this._closeReviewTabs();
        if (this._review) {
            if (this._review.destroy) {
                try { this._review.destroy(); } catch (e) { /* 忽略 */ }
            } else if (this._review.remove) {
                try { this._review.remove(); } catch (e) { /* 忽略 */ }
            }
            this._review = null;
        }
        this._cards = [];
        this._cardsData = null;
        this._idx = 0;
        this._rateBusy = false;
        this._resetSession();
    },


    /**
     * 把本次拉到的 cardsData 交给其它插件的 updateCards（官方钩子）。
     * 统计插件据此拿到数据源；排序/过滤插件可改写队列。跳过自身以免递归。
     */
    _broadcastCardsData: async function (cardsData) {
        var plugins = this.app && this.app.plugins ? this.app.plugins : [];
        var next = cardsData;
        for (var i = 0; i < plugins.length; i++) {
            var p = plugins[i];
            if (!p || p === this || typeof p.updateCards !== "function") continue;
            try {
                var out = await p.updateCards(next);
                if (out) { next = out; }
            } catch (e) { /* 忽略单个插件异常 */ }
        }
        return next;
    },

    _emitFlashcardAction: function (type, card) {
        var plugins = this.app && this.app.plugins ? this.app.plugins : [];
        (plugins || []).forEach(function(p) {
            if (p && p.eventBus && typeof p.eventBus.emit === "function") {
                try {
                    p.eventBus.emit("click-flashcard-action", { type: type, card: card });
                } catch (e) { /* 忽略 */ }
            }
        });
    },

    /** 打卡统计条（合并自 flashcard-punch-card）——复习次数 / 遗忘次数 / 上次复习时间 */

    _renderStats: function (card) {
        if (!card) return;
        var el = this._review.element ? this._review.element : this._review;
        var statsEl = el ? el.querySelector(".fqa-stats__stats") : null;
        if (!statsEl) return;
        var reps = typeof card.reps === "number" ? card.reps : 0;
        var lapses = typeof card.lapses === "number" ? card.lapses : 0;
        var dateStr = "--";
        if (card.lastReview && card.lastReview > 0) {
            try {
                var d = new Date(card.lastReview);
                if (!isNaN(d.getTime())) {
                    dateStr = d.getFullYear() + "-" + this._pad(d.getMonth() + 1) + "-" + this._pad(d.getDate());
                }
            } catch (e) { /* 保持 -- */ }
        }
        statsEl.innerHTML =
            '<span class="fqa-stats__item">复习 <b>' + reps + '</b> 次</span>' +
            '<span class="fqa-stats__sep">·</span>' +
            '<span class="fqa-stats__item">遗忘 <b>' + lapses + '</b> 次</span>' +
            '<span class="fqa-stats__sep">·</span>' +
            '<span class="fqa-stats__item">上次复习 <b>' + dateStr + '</b></span>';
        // 文档路径行（异步，切卡防串）
        this._renderStatsPath(card.blockID);
    },

    /** 文档路径行（路径显示缓存 + 切卡防串） */

    _renderStatsPath: function (blockId) {
        if (!blockId) return;
        var self = this;
        if (this._pathCache[blockId] !== undefined) {
            this._updatePathLine(this._pathCache[blockId]);
            return;
        }
        this._updatePathLine("…");
        fetchSyncPost("/api/block/getBlockBreadcrumb", { id: blockId, excludeTypes: [] }).then(function(res) {
            if (res && res.code === 0 && res.data && res.data.length) {
                // 缓存文档 rootID（统计条点击打开文档用）
                if (res.data[0] && res.data[0].id) {
                    self._rootIdCache[blockId] = res.data[0].id;
                }
                var names = [];
                for (var i = 0; i < res.data.length; i++) {
                    if (res.data[i].name) names.push(res.data[i].name);
                }
                var path = names.join(" > ");
                self._pathCache[blockId] = path;
                // 已切卡则忽略本次结果
                if (!self._cards[self._idx] || self._cards[self._idx].blockID !== blockId) return;
                self._updatePathLine(path);
            }
        }).catch(function() { /* 路径加载失败保持占位 */ });
    },

    /** 更新路径行文本（转义安全） */

    _updatePathLine: function (text) {
        var el = this._review.element ? this._review.element : this._review;
        var pEl = el ? el.querySelector(".fqa-stats__path-text") : null;
        if (!pEl) return;
        var div = document.createElement("div");
        div.textContent = text || "";
        pEl.innerHTML = div.innerHTML;
    },

    /** 点击统计条 → 打开当前卡片所在文档（仅 PC） */

    _openStatsDoc: function () {
        var card = this._cards[this._idx];
        if (!card || !card.blockID) return;
        var rootId = this._rootIdCache[card.blockID];
        if (rootId) { window.open("siyuan://blocks/" + rootId, "_blank"); return; }
        var self = this;
        fetchSyncPost("/api/block/getBlockInfo", { id: card.blockID }).then(function(res) {
            if (res && res.code === 0 && res.data && res.data.rootID) {
                self._rootIdCache[card.blockID] = res.data.rootID;
                window.open("siyuan://blocks/" + res.data.rootID, "_blank");
            } else {
                showMessage("无法定位文档", 2000);
            }
        }).catch(function() { showMessage("无法定位文档", 2000); });
    },


    _renderCard: async function () {
        var self = this;
        if (!this._review) return;
        var dlg = this._review.element ? this._review.element : this._review;
        if (!dlg || !dlg.querySelector) return;

        if (this._idx >= this._cards.length) {
            this._renderDone(dlg);
            return;
        }

        var card = this._cards[this._idx];
        var cachedDom = this._domCache[card.blockID];
        if (!cachedDom) {
            this._showCardLoading();
        }

        dlg.querySelector(".fqa-review-progress").textContent = this._progressText();
        this._syncNewBadge(dlg, card);
        var statsBar = dlg.querySelector(".fqa-stats");
        if (statsBar) { statsBar.classList.remove("fn__none"); }

        dlg.querySelector(".fqa-btn-reveal").classList.remove("fn__none");
        dlg.querySelectorAll(".fqa-btn-skip").forEach(function(b) { b.classList.remove("fn__none"); });
        dlg.querySelectorAll(".fqa-btn-prev").forEach(function(btn) {
            btn.textContent = "← 上一步";
            if (self._history && self._history.length) { btn.removeAttribute("disabled"); }
            else { btn.setAttribute("disabled", "disabled"); }
        });

        var nd = card.nextDues || {};
        var labels = { "1": "遗忘", "2": "困难", "3": "良好", "4": "简单" };
        dlg.querySelectorAll(".fqa-rate").forEach(function(btn) {
            var t = btn.getAttribute("data-type");
            if (isMobile()) {
                // 移动端：只留间隔时间；多段时间（如「1 个月 21 天」）分两行显示
                var due = nd[t] || "";
                var parts = due.match(/\d+\s*[^\d\s]+/g);
                if (parts && parts.length > 1) {
                    btn.innerHTML = parts.join("<br>");
                } else {
                    btn.textContent = due;
                }
            } else {
                // PC 端：分两行——第一行评级词（遗忘/困难/良好/简单），第二行间隔时间
                var due2 = nd[t] || "";
                btn.innerHTML = '<span class="fqa-rate-label">' + labels[t] + '</span>' +
                                 '<span class="fqa-rate-due">' + due2 + '</span>';
            }
        });

        // 打卡统计条 + 文档路径行（随卡片渲染）
        this._renderStats(card);

        var blockEl = dlg.querySelector(".card__block");
        if (!blockEl) return;
        var res = cachedDom
            ? { code: 0, data: { dom: cachedDom } }
            : await fetchSyncPost("/api/block/getBlockDOM", { id: card.blockID });
        if (res && res.code === 0 && res.data && res.data.dom) {
            blockEl.innerHTML = '<div class="protyle-wysiwyg">' + res.data.dom + '</div>';

            // ===== 图片：getFile 取 base64 → data URL（带认证，API Token / 加密笔记本均可用）=====
            this._fillImages(blockEl);

            // ===== 挖空遮盖（对齐原生机制：容器状态类 + CSS）=====
            // 按设置启用的制卡类型给 .card__block 挂 fqa-hide-* 状态类，问题阶段隐藏答案；
            // 显示答案时 _reveal() 统一摘除。CSS 规则以 custom-riff-decks 属性锚定制卡块，
            // 只遮制卡块自身的答案，不误遮嵌套的非制卡块（规则见 index.css「答案隐藏」段）。
            this._applyCloze(blockEl);

        } else {
            blockEl.innerHTML = '<div class="fqa-empty-card">无法加载卡片内容</div>';
        }

        dlg.querySelector(".fqa-actions-before").classList.remove("fn__none");
        dlg.querySelector(".fqa-actions-after").classList.add("fn__none");

        // 预取后两张 DOM，翻卡时少等一次 getBlockDOM
        if (this._cards[this._idx + 1]) { this._prefetchCardDom(this._cards[this._idx + 1]); }
        if (this._cards[this._idx + 2]) { this._prefetchCardDom(this._cards[this._idx + 2]); }
    },

    /** 卡片内图片：getFile 取 base64 → data URL（带缓存；API Token / 加密笔记本均可用） */

    _prefetchCardDom: function (card) {
        if (!card || !card.blockID) return;
        if (this._domCache[card.blockID] || this._domPending[card.blockID]) return;
        var self = this;
        this._domPending[card.blockID] = 1;
        fetchSyncPost("/api/block/getBlockDOM", { id: card.blockID }).then(function(res) {
            delete self._domPending[card.blockID];
            if (res && res.code === 0 && res.data && res.data.dom) {
                var keys = Object.keys(self._domCache);
                if (keys.length >= 16) { delete self._domCache[keys[0]]; }
                self._domCache[card.blockID] = res.data.dom;
            }
        }).catch(function() {
            delete self._domPending[card.blockID];
        });
    },

    _fillImages: function (blockEl) {
        var self = this;
        blockEl.querySelectorAll('img').forEach(function(img) {
            var src = img.getAttribute("src") || "";
            var raw = img.getAttribute("data-src") || src;
            if (!raw) return;
            // 已是 data URL → 跳过
            if (raw.indexOf("data:") === 0) return;
            // 外链图片 → 保留
            if (/^https?:\/\//i.test(raw)) return;
            // 兼容 /api/asset/read?path= 形式
            var m = raw.match(/\/api\/asset\/read\?path=(.+)/);
            var path = m ? decodeURIComponent(m[1]) : raw.replace(/^\/+/, "");
            if (!path) return;
            var ext = (path.split(".").pop() || "png").toLowerCase();
            var mime = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
                webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp", avif: "image/avif",
                ico: "image/x-icon" }[ext] || "image/png";
            img.setAttribute("loading", "eager");
            img.removeAttribute("data-src");
            (function(imgEl, p, mimeType) {
                var cached = self._imgCache[p];
                if (cached) { imgEl.src = cached; return; }
                fetchSyncPost("/api/asset/getFile", { path: p }).then(function(r) {
                    if (r && r.code === 0 && r.data && r.data.content) {
                        // 容量护栏：超限整体清空（base64 体积大，宁可重拉也不无限涨内存）
                        if (Object.keys(self._imgCache).length >= 120) {
                            var oldest = Object.keys(self._imgCache)[0];
                            if (oldest) { delete self._imgCache[oldest]; }
                        }
                        var url = "data:" + mimeType + ";base64," + r.data.content;
                        self._imgCache[p] = url;
                        imgEl.src = url;
                    }
                }).catch(function() { /* 图片加载失败保持占位 */ });
            })(img, path, mime);
        });
    },

    /** 制卡类型 → 答案隐藏状态类（对齐原生 card__block--hide* 机制，CSS 见 index.css）。
     *  blockHide 为 v16.0.0 新增的块挖空（借鉴 siyuan-plugin-highlight-cloze）：
     *  问题阶段把带 custom-hide="true" 属性的块整体隐藏（不占空间、零信息泄露）。
     *  在 _applyCloze 中**无条件挂载**（无需开关/快捷键，也不依赖「设置→闪卡」的类型开关），
     *  卡片内无 custom-hide 块时 CSS 选择器不命中，天然无副作用。
     *  注：mark 高亮挖空（平时透明、hover 显示）由 index.css 全局规则实现（编辑器常驻生效），
     *  复习面板「显示答案」后由 _reveal 给 .card__block 挂 .fqa-inline-mark-on 恢复可见。 */

    _clozeTypes: function () {
        return {
            mark: "fqa-hide-mark",
            list: "fqa-hide-list",
            superBlock: "fqa-hide-sb",
            blockquote: "fqa-hide-bq",
            callout: "fqa-hide-callout",
            blockHide: "fqa-hide-block"
        };
    },

    /** 按设置启用的制卡类型，给卡片容器挂答案隐藏状态类（问题阶段）。
     *  blockHide 始终挂载（块挖空，无需开关）；其余类型跟随「设置→闪卡」的开关。 */

    _applyCloze: function (blockEl) {
        var cfg = (window.siyuan && window.siyuan.config && window.siyuan.config.flashcard) || {};
        var map = this._clozeTypes();
        this._removeCloze(blockEl);
        blockEl.classList.remove("fqa-inline-mark-on");   // 回到问题阶段：mark 透明由全局挖空 CSS 生效
        Object.keys(map).forEach(function(k) {
            if (k === "blockHide") {
                blockEl.classList.add(map[k]);
                return;
            }
            if (cfg[k]) { blockEl.classList.add(map[k]); }
        });
    },

    /** 摘除全部答案隐藏状态类（显示答案 / 重置渲染时） */

    _removeCloze: function (blockEl) {
        var map = this._clozeTypes();
        Object.keys(map).forEach(function(k) {
            blockEl.classList.remove(map[k]);
        });
    },


    _reveal: function () {
        if (!this._review) return;
        var dlg = this._review.element ? this._review.element : this._review;
        if (!dlg || !dlg.querySelectorAll) return;
        var blockEl = dlg.querySelector(".card__block");
        if (blockEl) {
            this._removeCloze(blockEl);
            blockEl.classList.add("fqa-inline-mark-on");   // 显示答案：恢复 mark 高亮文字可见
        }
        dlg.querySelector(".fqa-actions-before").classList.add("fn__none");
        dlg.querySelector(".fqa-actions-after").classList.remove("fn__none");
    },


    _rate: async function (type) {
        var card = this._cards[this._idx];
        if (!card || this._rateBusy) return;
        this._rateBusy = true;

        try {
            var res = await fetchSyncPost("/api/riff/reviewRiffCard", {
                deckID: card.deckID,
                cardID: card.cardID,
                rating: parseInt(type, 10),
                reviewedCards: this._cards.map(function(c) { return { cardID: c.cardID }; })
            });
            if (!res || res.code !== 0) {
                showMessage("评分失败：" + ((res && res.msg) || "未知错误"), 3000);
                return;
            }
            this._invalidateTagsCache();   // 评分后到期分布已变，标签统计缓存失效
            this._pushAction(card, type);
            this._emitFlashcardAction(type, card);
            this._idx++;
            if (this._idx >= this._cards.length) {
                await this._fetchNextRound();
            } else {
                await this._renderCard();
            }
        } catch (e) {
            showMessage("评分失败", 3000);
        } finally {
            this._rateBusy = false;
        }
    },


    _skip: async function () {
        var card = this._cards[this._idx];
        if (!card || this._rateBusy) return;
        this._rateBusy = true;

        try {
            var res = await fetchSyncPost("/api/riff/skipReviewRiffCard", {
                deckID: card.deckID, cardID: card.cardID
            });
            if (!res || res.code !== 0) {
                showMessage("跳过失败：" + ((res && res.msg) || "未知错误"), 3000);
                return;
            }
            this._invalidateTagsCache();   // 跳过后到期分布已变，标签统计缓存失效
            this._pushAction(card, "-3");
            this._emitFlashcardAction("-3", card);
            this._idx++;
            if (this._idx >= this._cards.length) {
                await this._fetchNextRound();
            } else {
                await this._renderCard();
            }
        } catch (e) {
            showMessage("跳过失败", 3000);
        } finally {
            this._rateBusy = false;
        }
    },


    _delay: function (ms) {
        return new Promise(function(r) { setTimeout(r, ms); });
    },


    _fmtDate: function (ts) {
        try {
            var d = new Date(ts);
            return d.getFullYear() + "-" + this._pad(d.getMonth() + 1) + "-" + this._pad(d.getDate());
        } catch (e) { return ""; }
    },


    _dueStr: function (days) {
        var d = new Date(Date.now() + days * 86400000);
        return "" + d.getFullYear() + this._pad(d.getMonth() + 1) + this._pad(d.getDate()) +
            this._pad(d.getHours()) + this._pad(d.getMinutes()) + this._pad(d.getSeconds());
    },


    _pad: function (n) { return n < 10 ? "0" + n : "" + n; },


    _esc: function (s) {
        var d = document.createElement("div");
        d.textContent = s;
        return d.innerHTML;
    },
};

        },
        "./settings": function (module, exports, require) {
/**
 * 闪卡小助手（ZY）v19.0.2 —— 设置：settings.json 读写、设置面板（SDK Setting 组件）、编辑器面包屑「复习当前文档」按钮
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;
var Setting = require("siyuan").Setting;
var C = require("./common");
var isMobile = C.isMobile;
var SETTINGS_PATH = C.SETTINGS_PATH;

module.exports = {
    _loadSettings: async function () {
        try {
            var res = await fetchSyncPost("/api/file/getFile", { path: SETTINGS_PATH });
            if (res && res.code === 404) return;
            var obj = res && res.data && typeof res.data === "object" ? res.data : res;
            if (obj && typeof obj === "object" && !Array.isArray(obj)) {
                if (typeof obj.hideBall === "boolean") { this._hideBall = obj.hideBall; }
                if (obj.defaultTab === "doc" || obj.defaultTab === "tag") { this._defaultTab = obj.defaultTab; }
                if (typeof obj.tagsCacheMs === "number") { this._tagsCacheMs = obj.tagsCacheMs; }
                if (obj.doneAction === "stay" || obj.doneAction === "close") { this._doneAction = obj.doneAction; }
                if (typeof obj.showBreadcrumb === "boolean") { this._showBreadcrumb = obj.showBreadcrumb; }
                if (typeof obj.breadcrumbScale === "number") { this._breadcrumbScale = Math.min(4, Math.max(1, obj.breadcrumbScale)); }
            }
        } catch (e) { console.warn("[FlashcardPC] 读取设置失败:", e); }
    },

    /** 保存设置到 settings.json */

    _saveSettings: async function () {
        try {
            var payload = {
                hideBall: !!this._hideBall,
                defaultTab: this._defaultTab,
                tagsCacheMs: this._tagsCacheMs,
                doneAction: this._doneAction,
                showBreadcrumb: this._showBreadcrumb !== false,
                breadcrumbScale: this._breadcrumbScale
            };
            var blob = new Blob([JSON.stringify(payload)], { type: "application/json" });
            var fd = new FormData();
            fd.append("path", SETTINGS_PATH);
            fd.append("file", new File([blob], "settings.json"));
            fd.append("isDir", "false");
            await fetch("/api/file/putFile", { method: "POST", body: fd });
        } catch (e) {
            console.warn("[FlashcardPC] 保存设置失败:", e);
        }
    },

    /** 切换悬浮球显示（设置对话框调用）；关闭后仍可从 Alt+F / 启动器胶囊进入 */

    _setHideBall: function (hide) {
        this._hideBall = !!hide;
        if (this._hideBall) {
            if (this._ball) { this._ball.remove(); this._ball = null; }
        } else {
            this._mk();
        }
        this._saveSettings();
    },

    /** 插件设置（思源 SDK Setting 组件；设置面板 → 齿轮图标自动集成） */

    _initSetting: function () {
        var self = this;
        var setting = new Setting({
            width: isMobile() ? "92vw" : "640px",
            height: "auto",
            confirmCallback: function() { self._saveSettings(); }
        });

        setting.addItem({
            title: "隐藏悬浮球",
            direction: "row",
            description: "只用「胶囊启动器」或 Alt+F 时开启；关闭后仍可从本设置重新开启",
            createActionElement: function() {
                var el = document.createElement("input");
                el.type = "checkbox";
                el.className = "b3-switch";
                el.checked = !!self._hideBall;
                el.addEventListener("change", function() { self._setHideBall(el.checked); });
                return el;
            }
        });

        setting.addItem({
            title: "筛选面板默认页签",
            direction: "row",
            description: "打开「选择复习范围」面板时默认展开的页签",
            createActionElement: function() {
                var el = document.createElement("select");
                el.className = "b3-select";
                var opts = [
                    { v: "tag", t: "按标签" },
                    { v: "doc", t: "按文档" }
                ];
                for (var i = 0; i < opts.length; i++) {
                    var o = document.createElement("option");
                    o.value = opts[i].v;
                    o.textContent = opts[i].t;
                    if (opts[i].v === self._defaultTab) { o.selected = true; }
                    el.appendChild(o);
                }
                el.addEventListener("change", function() {
                    self._defaultTab = el.value;
                    self._saveSettings();   // 变更即时落盘：不点「确定」直接关面板也不丢失
                });
                return el;
            }
        });

        setting.addItem({
            title: "标签统计缓存",
            direction: "row",
            description: "各标签卡数 / 到期数统计的缓存时长；文档多时可避免每次打开都逐文档统计",
            createActionElement: function() {
                var el = document.createElement("select");
                el.className = "b3-select";
                var opts = [
                    { v: "0", t: "不缓存" },
                    { v: "30", t: "30 秒" },
                    { v: "60", t: "60 秒（默认）" },
                    { v: "120", t: "2 分钟" },
                    { v: "300", t: "5 分钟" }
                ];
                for (var i = 0; i < opts.length; i++) {
                    var o = document.createElement("option");
                    o.value = opts[i].v;
                    o.textContent = opts[i].t;
                    if (parseInt(opts[i].v, 10) === self._tagsCacheMs) { o.selected = true; }
                    el.appendChild(o);
                }
                el.addEventListener("change", function() {
                    self._tagsCacheMs = parseInt(el.value, 10) || 60;
                    self._invalidateTagsCache();   // 缓存策略变化，立即失效重算
                    self._saveSettings();     // 变更即时落盘
                });
                return el;
            }
        });

        setting.addItem({
            title: "复习完成后",
            direction: "row",
            description: "一批卡全部复习完后的行为",
            createActionElement: function() {
                var el = document.createElement("select");
                el.className = "b3-select";
                var opts = [
                    { v: "stay", t: "停留显示完成页" },
                    { v: "close", t: "自动关闭复习界面" }
                ];
                for (var i = 0; i < opts.length; i++) {
                    var o = document.createElement("option");
                    o.value = opts[i].v;
                    o.textContent = opts[i].t;
                    if (opts[i].v === self._doneAction) { o.selected = true; }
                    el.appendChild(o);
                }
                el.addEventListener("change", function() {
                    self._doneAction = el.value;
                    self._saveSettings();   // 变更即时落盘
                });
                return el;
            }
        });

        setting.addItem({
            title: "编辑器面包屑显示复习按钮",
            direction: "row",
            description: "在编辑器面包屑添加「复习当前文档」一键按钮（需思源 3.8.2+，旧版自动隐藏）",
            createActionElement: function() {
                var el = document.createElement("input");
                el.type = "checkbox";
                el.className = "b3-switch";
                el.checked = self._showBreadcrumb !== false;
                el.addEventListener("change", function() { self._setShowBreadcrumb(el.checked); });
                return el;
            }
        });

        setting.addItem({
            title: "面包屑闪卡按钮放大倍数",
            direction: "row",
            description: "仅放大面包屑里的闪卡按钮，不动其余面包屑元素（拖动即时生效）",
            createActionElement: function() {
                var wrap = document.createElement("div");
                wrap.style.display = "flex";
                wrap.style.alignItems = "center";
                wrap.style.gap = "8px";
                var el = document.createElement("input");
                el.type = "range";
                el.min = "1";
                el.max = "4";
                el.step = "0.5";
                el.className = "b3-slider";
                el.style.width = "180px";
                el.value = String(self._breadcrumbScale);
                var label = document.createElement("span");
                label.className = "fn__on-surface";
                label.style.minWidth = "34px";
                label.textContent = "×" + self._breadcrumbScale;
                el.addEventListener("input", function() {
                    self._breadcrumbScale = parseFloat(el.value) || 1;
                    self._applyBreadcrumbScale();
                    label.textContent = "×" + self._breadcrumbScale;
                });
                el.addEventListener("change", function() {
                    self._breadcrumbScale = parseFloat(el.value) || 1;
                    self._applyBreadcrumbScale();
                    self._saveSettings();
                });
                wrap.appendChild(el);
                wrap.appendChild(label);
                return wrap;
            }
        });

        this.setting = setting;
    },


    _applyBreadcrumbBtn: function () {
        if (this._showBreadcrumb !== false) {
            this._registerBreadcrumbBtn();
            this._setupBreadcrumbPos();
        } else {
            this._removeBreadcrumbBtn();
            this._teardownBreadcrumbPos();
        }
    },

    /** 应用面包屑闪卡按钮放大倍数：把倍数写到 :root 的 CSS 变量，index.css 里按该变量 calc 缩放，实时生效 */

    _applyBreadcrumbScale: function () {
        var s = Math.min(4, Math.max(1, this._breadcrumbScale || 1));
        document.documentElement.style.setProperty("--fqa-breadcrumb-scale", String(s));
    },

    /** 面包屑按钮位置修正：思源会在切文档时重建面包屑，需把闪卡按钮插到锁定编辑与文档属性之间。
        用编辑器事件 + 各面包屑 childList 观察器，不再 500ms 轮询。 */

    _setupBreadcrumbPos: function () {
        if (this._bfPosReady) {
            this._bindBreadcrumbBars();
            this._scheduleMoveBreadcrumbBtn();
            return;
        }
        this._bfPosReady = true;
        var self = this;
        this._bfObservers = [];
        this._bfObservedEls = [];
        this._bfProtyleFn = function() {
            self._bindBreadcrumbBars();
            self._scheduleMoveBreadcrumbBtn();
        };
        if (this.eventBus && typeof this.eventBus.on === "function") {
            this.eventBus.on("loaded-protyle-static", this._bfProtyleFn);
            this.eventBus.on("switch-protyle", this._bfProtyleFn);
            this.eventBus.on("destroy-protyle", this._bfProtyleFn);
        }
        this._bindBreadcrumbBars();
        this._scheduleMoveBreadcrumbBtn();
    },

    /** 给当前页面上的每条面包屑挂 childList 观察器；顺带丢掉已卸载编辑器上的旧观察器 */

    _bindBreadcrumbBars: function () {
        var self = this;
        if (!this._bfObservers) { this._bfObservers = []; this._bfObservedEls = []; }
        var liveEls = [];
        var liveObs = [];
        for (var i = 0; i < this._bfObservedEls.length; i++) {
            if (this._bfObservedEls[i] && this._bfObservedEls[i].isConnected) {
                liveEls.push(this._bfObservedEls[i]);
                liveObs.push(this._bfObservers[i]);
            } else if (this._bfObservers[i]) {
                try { this._bfObservers[i].disconnect(); } catch (e) { /* 忽略 */ }
            }
        }
        this._bfObservedEls = liveEls;
        this._bfObservers = liveObs;
        var bars = document.querySelectorAll(".protyle-breadcrumb");
        for (var b = 0; b < bars.length; b++) {
            var bar = bars[b];
            if (this._bfObservedEls.indexOf(bar) >= 0) continue;
            this._bfObservedEls.push(bar);
            var obs = new MutationObserver(function() { self._scheduleMoveBreadcrumbBtn(); });
            obs.observe(bar, { childList: true });
            this._bfObservers.push(obs);
        }
    },

    _teardownBreadcrumbPos: function () {
        if (this._bfProtyleFn && this.eventBus && typeof this.eventBus.off === "function") {
            this.eventBus.off("loaded-protyle-static", this._bfProtyleFn);
            this.eventBus.off("switch-protyle", this._bfProtyleFn);
            this.eventBus.off("destroy-protyle", this._bfProtyleFn);
        }
        this._bfProtyleFn = null;
        if (this._bfObservers) {
            for (var i = 0; i < this._bfObservers.length; i++) {
                try { this._bfObservers[i].disconnect(); } catch (e) { /* 忽略 */ }
            }
        }
        this._bfObservers = [];
        this._bfObservedEls = [];
        this._bfPosReady = false;
        if (this._bfMoveRaf) {
            cancelAnimationFrame(this._bfMoveRaf);
            this._bfMoveRaf = 0;
        }
        if (this._bfDelayTimer) {
            clearTimeout(this._bfDelayTimer);
            this._bfDelayTimer = 0;
        }
    },

    _scheduleMoveBreadcrumbBtn: function () {
        var self = this;
        if (this._bfMoveRaf) { return; }
        this._bfMoveRaf = requestAnimationFrame(function() {
            self._bfMoveRaf = 0;
            self._moveBreadcrumbBtn();
        });
    },

    /** 把闪卡按钮插到锁定编辑（🔓）和文档属性（📄）两按钮**的正中间**（视觉上夹在两者之间，不紧贴任何一侧）。
        物理 DOM 插入 + marginLeft 居中偏移，不依赖 flex/order。 */

    _moveBreadcrumbBtn: function () {
        var sel = '[data-plugin-name="siyuan-flashcard-zy"]' +
                  ',[data-id^="siyuan-flashcard-zy:"]';
        var nodes = document.querySelectorAll(sel);
        for (var i = 0; i < nodes.length; i++) {
            var btn = nodes[i];
            var container = btn.closest('.protyle-breadcrumb__plugin') || btn;
            var breadcrumb = btn.closest('.protyle-breadcrumb');
            if (!breadcrumb || !breadcrumb.contains(container)) { continue; }
            var lockBtn = breadcrumb.querySelector('button.block__icon[data-type="readonly"]');
            var docBtn  = breadcrumb.querySelector('button.block__icon[data-type="doc"]');
            if (!lockBtn || !breadcrumb.contains(lockBtn)) { continue; }
            // 1. DOM 位置：先让闪卡容器插到 锁定编辑之后、文档属性之前（lockBtn.nextSibling 之前）
            var targetAnchor = lockBtn.nextSibling;
            if (!(container === targetAnchor || container.previousElementSibling === lockBtn)) {
                breadcrumb.insertBefore(container, targetAnchor);
            } else if (container.style.marginLeft) {
                continue;   // 已就位且算过边距，跳过 getBoundingClientRect
            }
            // 2. 视觉居中：清除旧的margin，加 lockBtn 宽度一半的左 margin，使图标正好落在两按钮间距正中
            var gapHalf = 0;
            try {
                var lw = lockBtn.getBoundingClientRect().width;
                var dw = docBtn ? docBtn.getBoundingClientRect().width : lw;
                var cw = container.getBoundingClientRect().width || 0;
                gapHalf = Math.round(Math.max(0, (lw - cw) / 2));
            } catch (e) { gapHalf = 0; }
            container.style.marginLeft = gapHalf ? gapHalf + 'px' : '8px';
            container.style.marginRight = '0';
        }
    },

    

    /** 注册面包屑「复习当前文档」一键按钮（仅新版思源暴露 addBreadcrumbButton 时生效） */

    _registerBreadcrumbBtn: function () {
        if (this._breadcrumbBtn) { return; }
        if (typeof this.addBreadcrumbButton !== "function") { return; }   // 旧版无此 API，静默跳过
        var self = this;
        this.addBreadcrumbButton({
            id: "review-current-doc",
            icon: "iconRiffCard",   // 与悬浮球 / Dock 同款图标
            title: "复习当前文档闪卡",
            callback: function(event, protyle) {
                // protyle 为该编辑器实例，取其文档 ID 直接复习；PC/移动端分流已在 _onAltF 内处理
                self._onAltF(protyle);
            }
        });
        this._breadcrumbBtn = true;
        this._scheduleMoveBreadcrumbBtn();
        var later = this;
        if (this._bfDelayTimer) { clearTimeout(this._bfDelayTimer); }
        this._bfDelayTimer = setTimeout(function() {
            later._bfDelayTimer = 0;
            later._moveBreadcrumbBtn();
        }, 200);
    },

    /** 移除面包屑「复习当前文档」按钮（幂等） */

    _removeBreadcrumbBtn: function () {
        if (typeof this.removeBreadcrumbButton !== "function") { return; }
        this.removeBreadcrumbButton("review-current-doc");
        this._breadcrumbBtn = false;
    },

    /** 设置开关：切换面包屑按钮显示并持久化 */

    _setShowBreadcrumb: function (on) {
        this._showBreadcrumb = !!on;
        this._applyBreadcrumbBtn();
        this._saveSettings();
    },

    // ==================== 悬浮球 ====================

};

        },
        "./ui": function (module, exports, require) {
/**
 * 闪卡小助手（ZY）v19.0.2 —— 界面：悬浮球、选择复习范围面板（按文档/按标签、置顶、拖动排序）、Dock 栏闪卡筛选面板
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;
var Dialog = require("siyuan").Dialog;
var C = require("./common");
var isMobile = C.isMobile;
var SZ = C.SZ;
var BALL_Z = C.BALL_Z;
var PINNED_PATH = C.PINNED_PATH;

module.exports = {
    _mk: function () {
        if (this._ball || this._hideBall) return;
        var sz = SZ;
        var b = document.createElement("div");
        b.className = "fqa-ball";
        b.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20"><use xlink:href="#iconRiffCard"></use></svg>';

        var rad = Math.max(12, Math.round(sz * 0.36));
        var css = "position:fixed;z-index:" + BALL_Z + ";width:" + sz + "px;height:" + sz + "px;border-radius:" + rad + "px;display:flex;align-items:center;justify-content:center;cursor:pointer;user-select:none;-webkit-user-select:none;background:var(--b3-theme-primary,#4c6ef5);color:#fff;border:none;box-shadow:0 4px 8px 3px color-mix(in srgb, var(--b3-theme-primary,#4c6ef5) 30%, transparent),0 1px 3px rgba(0,0,0,0.24);opacity:1;right:" + this._er + "px;top:" + this._ey + "px";
        b.style.cssText = css;
        b._fqaRad = rad + "px";

        var s = this;

        b.addEventListener("mouseenter", function() {
            if (s._dragActive) return;
            b.style.transform = "scale(1.12)";
            b.style.borderRadius = "50%";
        });
        b.addEventListener("mouseleave", function() {
            if (s._dragActive) return;
            b.style.transform = "scale(1)";
            b.style.borderRadius = b._fqaRad;
        });

        b.addEventListener("click", function(e) {
            if (s._mv) { s._mv = false; return; }
            if (s._longPressed) { s._longPressed = false; return; }   // 长按弹设置后抑制随后的单击
            e.preventDefault();
            e.stopPropagation();
            s._onTap();
        });

        // 悬浮球右键（PC）/ 长按触发的 contextmenu（移动端）→ 弹出插件设置面板
        b.addEventListener("contextmenu", function(e) {
            e.preventDefault();
            e.stopPropagation();
            s.openSettings();
        });

        this._bindDrag(b);
        document.body.appendChild(b);
        this._ball = b;
    },


    _bindDrag: function (b) {
        var s = this;

        function sd(cx, cy) {
            s._mv = false; s._dragActive = false;
            s._sx = cx; s._sy = cy;
            s._er = parseInt(b.style.right) || s._er;
            s._ey = parseInt(b.style.top) || s._ey;
        }
        function md(cx, cy) {
            var dx = s._sx - cx, dy = cy - s._sy;
            s._mv = true;
            if (!s._dragActive && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) {
                s._dragActive = true;
                b.style.transition = "none";
                b.style.opacity = "1";
                b.style.transform = "none";
                b.style.borderRadius = b._fqaRad;
            }
            if (s._dragActive) {
                b.style.top = Math.max(4, Math.min(innerHeight - SZ - 4, s._ey + dy)) + "px";
                b.style.right = Math.max(4, Math.min(innerWidth - SZ - 4, s._er + dx)) + "px";
            }
        }
        function ed() {
            if (s._dragActive) {
                s._er = parseInt(b.style.right);
                s._ey = parseInt(b.style.top);
                b.style.transition = "";
                b.style.opacity = "1";
                b.style.borderRadius = b._fqaRad;
            }
            s._dragActive = false;
        }

        b.addEventListener("mousedown", function(e) {
            if (e.button !== 0) return;
            e.preventDefault();
            sd(e.clientX, e.clientY);
            var mm = function(me) { md(me.clientX, me.clientY); };
            var mu = function() { ed(); document.removeEventListener("mousemove", mm); document.removeEventListener("mouseup", mu); };
            document.addEventListener("mousemove", mm);
            document.addEventListener("mouseup", mu);
        });

        b.addEventListener("touchstart", function(e) {
            if (e.touches.length !== 1) return;
            var t = e.touches[0];
            sd(t.clientX, t.clientY);
            // 长按 500ms → 弹出插件设置面板（移动端）
            s._longPressed = false;
            if (s._longTimer) { clearTimeout(s._longTimer); s._longTimer = null; }
            s._longTimer = setTimeout(function() {
                s._longTimer = null;
                s._longPressed = true;
                s.openSettings();
            }, 500);
            var mm = function(te) {
                if (te.touches.length !== 1) return;
                md(te.touches[0].clientX, te.touches[0].clientY);
                if (s._dragActive) {
                    te.preventDefault();
                    if (s._longTimer) { clearTimeout(s._longTimer); s._longTimer = null; }   // 开始拖动则取消长按
                }
            };
            var mu = function() {
                ed();
                if (s._longTimer) { clearTimeout(s._longTimer); s._longTimer = null; }   // 松手未到长按时长则取消
                b.removeEventListener("touchmove", mm);
                b.removeEventListener("touchend", mu);
            };
            b.addEventListener("touchmove", mm, { passive: false });
            b.addEventListener("touchend", mu);
        }, { passive: true });
    },

    // ==================== 单击交互 ====================

    /** 公开入口：供其他插件（如「胶囊启动器」）调用，切换「选择复习范围」面板（已打开则收起） */

    openReviewPanel: function () {
        if (this._panel) { this._closePanel(); return; }
        this._showFilterPanel(this._defaultTab || "tag");
    },


    _onTap: function () {
        this.openReviewPanel();
    },

    /**
     * 公开入口：打开插件设置面板。
     * 悬浮球右键（PC）/ 长按（移动端）触发；胶囊启动器（siyuan-mobile-launcher）
     * 亦经此方法打开本插件设置——胶囊模式下闪卡原球被其隐藏，不与此处事件冲突。
     */

    openSettings: function () {
        this._closePanel();
        if (typeof this.openSetting === "function") {
            try { this.openSetting(); return; } catch (e) { /* 回退到 Setting.open */ }
        }
        if (this.setting && typeof this.setting.open === "function") {
            this.setting.open();
        }
    },


    _closePanel: function () {
        this._unbindOutsideClick();
        if (this._panel) { this._panel.remove(); this._panel = null; }
    },

    /** 筛选面板「点击外部关闭」（延迟挂载，避免打开面板的这一次点击立刻把它关掉） */

    _bindOutsideClick: function (panel) {
        var self = this;
        this._unbindOutsideClick();
        this._outsideClickTimer = setTimeout(function() {
            self._outsideClickFn = function(e) {
                if (!panel.contains(e.target) && !(self._ball && self._ball.contains(e.target))) {
                    self._closePanel();
                }
            };
            document.addEventListener("click", self._outsideClickFn);
        }, 50);
    },


    _unbindOutsideClick: function () {
        if (this._outsideClickTimer) { clearTimeout(this._outsideClickTimer); this._outsideClickTimer = null; }
        if (this._outsideClickFn) {
            document.removeEventListener("click", this._outsideClickFn);
            this._outsideClickFn = null;
        }
    },


    _bindEsc: function (fn) {
        if (this._escFn) { document.removeEventListener("keydown", this._escFn); }
        this._escFn = function(e) {
            if (e.key === "Escape") fn();
        };
        document.addEventListener("keydown", this._escFn);
    },

    // ==================== Dock 栏：闪卡筛选 ====================

    /** Dock 面板初始化：构建骨架 + 拉取数据 + 渲染默认页签 */

    _initDockPanel: async function (element) {
        var self = this;
        this._dock = {
            element: element,
            nbs: [],
            tags: [],
            pinned: { docs: [], tags: [] },
            currentTab: this._defaultTab || "tag"
        };
        element.classList.add("fqa-dock");
        element.innerHTML =
            '<div class="fqa-dock-head">' +
                '<span class="fqa-dock-title">闪卡筛选</span>' +
                '<button class="fqa-dock-refresh" title="刷新"><svg viewBox="0 0 24 24" width="14" height="14"><use xlink:href="#iconRefresh"></use></svg></button>' +
            '</div>' +
            '<div class="fqa-panel-tabs">' +
                '<button class="fqa-panel-tab" data-tab="doc">📄 按文档</button>' +
                '<button class="fqa-panel-tab" data-tab="tag">🏷️ 按标签</button>' +
            '</div>' +
            '<div class="fqa-tag-list"></div>' +
            '<div class="fqa-panel-foot">加载中…</div>';

        element.querySelector(".fqa-dock-refresh").addEventListener("click", function(e) {
            e.stopPropagation();
            self._refreshDock(true);
        });
        element.querySelectorAll(".fqa-panel-tab").forEach(function(tab) {
            tab.addEventListener("click", function(e) {
                e.stopPropagation();
                var tabName = tab.getAttribute("data-tab");
                self._dock.currentTab = tabName;
                element.querySelectorAll(".fqa-panel-tab").forEach(function(t) {
                    t.classList.toggle("is-active", t === tab);
                });
                // 切页签时重读置顶列表，避免 Dock 内存中的 pinned 与磁盘不同步
                self._loadPinned().then(function(p) {
                    self._dock.pinned = p;
                    self._renderFilterTab(element, tabName, self._dock.nbs, self._dock.tags, p);
                });
            });
        });

        await this._refreshDock(false);
    },

    /** 刷新 Dock 数据（拉笔记本 / 标签 / 置顶，重渲染当前页签） */

    _refreshDock: async function (forceTags) {
        if (!this._dock) return;
        var element = this._dock.element;
        var foot = element.querySelector(".fqa-panel-foot");
        if (foot) foot.textContent = "加载中…";
        var pack = await Promise.all([
            this._fetchFlashcardNotebooks(),
            this._fetchTags(!!forceTags),
            this._loadPinned()
        ]);
        var nbs = pack[0];
        var tags = pack[1];
        var pinned = pack[2];
        this._dock.nbs = nbs;
        this._dock.tags = tags;
        this._dock.pinned = pinned;
        var start = this._dock.currentTab === "tag" ? "tag" : "doc";
        element.querySelectorAll(".fqa-panel-tab").forEach(function(t) {
            t.classList.toggle("is-active", t.getAttribute("data-tab") === start);
        });
        this._renderFilterTab(element, start, nbs, tags, pinned);
    },

    // ==================== 置顶文档 / 置顶标签（持久化到 pinned.json） ====================

    /** 读取置顶列表。返回 { docs: [id...], tags: [name...] } */

    _loadPinned: async function () {
        if (this._pinned && Array.isArray(this._pinned.docs) && Array.isArray(this._pinned.tags)) {
            return { docs: this._pinned.docs.slice(), tags: this._pinned.tags.slice() };
        }
        try {
            // getFile 成功时直接返回文件内容（JSON 文件 → 解析后的对象）；
            // 文件不存在时返回 { code: 404, ... }
            var res = await fetchSyncPost("/api/file/getFile", { path: PINNED_PATH });
            if (res && res.code === 404) {
                this._pinned = { docs: [], tags: [] };
                return { docs: [], tags: [] };
            }
            var obj = res && res.data && typeof res.data === "object" ? res.data : res;
            if (obj && Array.isArray(obj.docs) && Array.isArray(obj.tags)) {
                this._pinned = { docs: obj.docs.slice(), tags: obj.tags.slice() };
                return { docs: this._pinned.docs.slice(), tags: this._pinned.tags.slice() };
            }
        } catch (e) {
            console.warn("[FlashcardPC] 读取置顶列表失败:", e);
        }
        this._pinned = { docs: [], tags: [] };
        return { docs: [], tags: [] };
    },

    /** 保存置顶列表到 pinned.json */

    _savePinned: async function (pinned) {
        this._pinned = {
            docs: (pinned && pinned.docs) ? pinned.docs.slice() : [],
            tags: (pinned && pinned.tags) ? pinned.tags.slice() : []
        };
        try {
            var blob = new Blob([JSON.stringify(this._pinned)], { type: "application/json" });
            var fd = new FormData();
            fd.append("path", PINNED_PATH);
            fd.append("file", new File([blob], "pinned.json"));
            fd.append("isDir", "false");
            await fetch("/api/file/putFile", { method: "POST", body: fd });
        } catch (e) {
            console.warn("[FlashcardPC] 保存置顶列表失败:", e);
        }
    },

    /** 切换文档置顶状态，返回保存后的完整置顶列表（调用方直接用于重渲染） */

    _togglePinDoc: async function (docId) {
        var pinned = await this._loadPinned();
        var idx = pinned.docs.indexOf(docId);
        if (idx >= 0) { pinned.docs.splice(idx, 1); }
        else { pinned.docs.unshift(docId); }
        await this._savePinned(pinned);
        return pinned;
    },

    /** 切换标签置顶状态，返回保存后的完整置顶列表（调用方直接用于重渲染） */

    _togglePinTag: async function (tagName) {
        var pinned = await this._loadPinned();
        var idx = pinned.tags.indexOf(tagName);
        if (idx >= 0) { pinned.tags.splice(idx, 1); }
        else { pinned.tags.unshift(tagName); }
        await this._savePinned(pinned);
        return pinned;
    },

    /**
     * 选择复习范围面板：双页签 ——「按文档」/「按标签」。
     * 默认页签由 defaultTab 决定（"doc" | "tag"）。
     */

    _showFilterPanel: async function (defaultTab) {
        var self = this;
        this._closePanel();
        var start = defaultTab === "tag" ? "tag" : "doc";
        var state = { nbs: null, tags: null, pinned: { docs: [], tags: [] } };

        var panel = document.createElement("div");
        panel.className = "fqa-panel" + (isMobile() ? " fqa-panel--fullscreen" : "");
        panel.innerHTML =
            '<div class="fqa-panel-head">' +
                '<span class="fqa-panel-title">选择复习范围</span>' +
                '<button class="fqa-panel-close">✕</button>' +
            '</div>' +
            '<div class="fqa-panel-tabs">' +
                '<button class="fqa-panel-tab" data-tab="doc">📄 按文档</button>' +
                '<button class="fqa-panel-tab" data-tab="tag">🏷️ 按标签</button>' +
            '</div>' +
            '<div class="fqa-tag-list"></div>' +
            '<div class="fqa-panel-foot">加载中…</div>';

        if (!isMobile()) {
            var br = this._ball ? this._ball.getBoundingClientRect() : null;
            var pw = 360;
            var ph = Math.min(520, 360);
            var l = ((br && br.right) || innerWidth - 20) - pw;
            var t = ((br && br.top) || 150) + SZ + 8;
            if (l < 10) l = 10;
            if (t + ph > innerHeight - 10) t = innerHeight - ph - 10;
            panel.style.cssText = "width:" + pw + "px;max-height:" + ph + "px;left:" + l + "px;top:" + t + "px";
        }

        document.body.appendChild(panel);
        this._panel = panel;

        panel.querySelector(".fqa-panel-close").addEventListener("click", function(e) {
            e.stopPropagation();
            self._closePanel();
        });

        panel.querySelectorAll(".fqa-panel-tab").forEach(function(tab) {
            tab.addEventListener("click", function(e) {
                e.stopPropagation();
                panel.querySelectorAll(".fqa-panel-tab").forEach(function(t) {
                    t.classList.toggle("is-active", t === tab);
                });
                self._renderFilterTab(panel, tab.getAttribute("data-tab"), state.nbs, state.tags, state.pinned);
            });
        });

        panel.querySelectorAll(".fqa-panel-tab").forEach(function(t) {
            t.classList.toggle("is-active", t.getAttribute("data-tab") === start);
        });
        this._renderFilterTab(panel, start, state.nbs, state.tags, state.pinned);
        this._bindOutsideClick(panel);
        this._bindEsc(function() { self._closePanel(); });

        var nbsP = this._fetchFlashcardNotebooks();
        var tagsP = this._fetchTags();
        var pinP = this._loadPinned();

        function paint(tabName) {
            if (self._panel !== panel) return;
            var active = panel.querySelector(".fqa-panel-tab.is-active");
            var cur = (active && active.getAttribute("data-tab")) || start;
            if (!tabName || tabName === cur) {
                self._renderFilterTab(panel, cur, state.nbs, state.tags, state.pinned);
            }
            if (!isMobile() && ((state.nbs && state.nbs.length) || (state.tags && state.tags.length))) {
                var n = Math.max(state.nbs.length + 1, (state.tags && state.tags.length) || 0);
                var ph2 = Math.min(520, Math.max(n * 46 + 140, 360));
                panel.style.maxHeight = ph2 + "px";
            }
        }

        if (start === "doc") {
            Promise.all([nbsP, pinP]).then(function(arr) {
                state.nbs = arr[0] || [];
                state.pinned = arr[1] || state.pinned;
                paint("doc");
            }).catch(function() { /* 保持加载中 */ });
            tagsP.then(function(t) {
                state.tags = t || [];
                paint("tag");
            }).catch(function() { state.tags = []; paint("tag"); });
        } else {
            Promise.all([nbsP, tagsP, pinP]).then(function(arr) {
                state.nbs = arr[0] || [];
                state.tags = arr[1] || [];
                state.pinned = arr[2] || state.pinned;
                paint();
            }).catch(function() {
                state.tags = [];
                paint();
            });
        }
    },

    /** 渲染指定页签的列表 */

    /** 筛选行右侧：卡数 / 到期 / 置顶。固定三列右对齐，短数字往左缩。 */

    _filterMetaHtml: function (subtitle, extra, pinHtml) {
        var count = subtitle
            ? '<span class="fqa-tag-count">' + this._esc(subtitle) + '</span>'
            : '<span class="fqa-tag-count fqa-tag-count--empty"></span>';
        var due = extra
            ? '<span class="fqa-tag-count fqa-tag-extra">' + this._esc(extra) + '</span>'
            : '<span class="fqa-tag-count fqa-tag-extra fqa-tag-count--empty"></span>';
        var pin = pinHtml || '<span class="fqa-pin-btn fqa-pin-btn--spacer" aria-hidden="true"></span>';
        return '<span class="fqa-tag-meta">' + count + due + pin + '</span>';
    },

    _renderFilterTab: function (panel, tabName, nbs, tags, pinned) {
        var self = this;
        var list = panel.querySelector(".fqa-tag-list");
        var foot = panel.querySelector(".fqa-panel-foot");
        list.innerHTML = "";
        pinned = pinned || { docs: [], tags: [] };

        if (tabName === "tag") {
            // tags === null：统计还在拉取（面板已先弹出）
            if (tags == null) {
                foot.textContent = "加载标签统计中…";
                return;
            }
            // 按标签页签：列出全部标签（含卡数/到期数）→ 点选标签直接复习该标签下所有文档的闪卡
            if (!tags.length) {
                foot.textContent = "没有可用的标签";
                return;
            }
            // 置顶的标签排最前（保持置顶顺序），其余按原排序
            var pinnedTags = [];
            var otherTags = [];
            tags.forEach(function(t) {
                if (pinned.tags.indexOf(t.name) >= 0) pinnedTags.push(t);
                else otherTags.push(t);
            });
            pinnedTags.sort(function(a, b) {
                return pinned.tags.indexOf(a.name) - pinned.tags.indexOf(b.name);
            });
            var ordered = pinnedTags.concat(otherTags);
            ordered.forEach(function(t) {
                var isPin = pinned.tags.indexOf(t.name) >= 0;
                var item = document.createElement("div");
                item.className = "fqa-tag-item" + (isPin ? " is-pinned" : "");
                item.dataset.key = t.name;
                var subtitle = (t.count || 0) > 0 ? t.count + " 卡" : "0 卡";
                var extra = (t.due || 0) > 0 ? "到期 " + t.due : "";
                item.innerHTML =
                    '<span class="fqa-tag-icon">🏷️</span>' +
                    '<span class="fqa-tag-name">' + self._esc(t.name) + '</span>' +
                    self._filterMetaHtml(subtitle, extra,
                        '<span class="fqa-pin-btn' + (isPin ? " is-pinned" : "") + '" title="' + (isPin ? "取消置顶" : "置顶") + '">📌</span>');
                item.addEventListener("click", function(e) {
                    e.stopPropagation();
                    self._closePanel();
                    self._openTagReview(t.name);
                });
                item.querySelector(".fqa-pin-btn").addEventListener("click", function(e) {
                    e.stopPropagation();
                    self._togglePinTag(t.name).then(function(p) {
                        self._renderFilterTab(panel, "tag", nbs, tags, p);
                    });
                });
                list.appendChild(item);
            });
            this._bindDragSort(list, pinned.tags, function(ordered) {
                pinned.tags = ordered;
                self._savePinned(pinned).then(function() {
                    self._renderFilterTab(panel, "tag", nbs, tags, pinned);
                });
            });
            foot.textContent = "共 " + tags.length + " 个标签（📌 可置顶，置顶项可拖动排序）";
            return;
        }

        // 按文档页签：全部闪卡 + 各含卡笔记本
        if (nbs == null) {
            foot.textContent = "加载中…";
            return;
        }
        var total = 0, dueTotal = 0;
        nbs.forEach(function(n) {
            total += n.flashcardCount || 0;
            dueTotal += n.dueFlashcardCount || 0;
        });
        // 置顶的笔记本排最前（保持置顶顺序），其余按原排序
        var pinnedNbs = [];
        var otherNbs = [];
        nbs.forEach(function(n) {
            if (pinned.docs.indexOf(n.id) >= 0) pinnedNbs.push(n);
            else otherNbs.push(n);
        });
        pinnedNbs.sort(function(a, b) {
            return pinned.docs.indexOf(a.id) - pinned.docs.indexOf(b.id);
        });
        var orderedNbs = pinnedNbs.concat(otherNbs);
        var items = [{
            _idx: 0,
            icon: "🗂️",
            title: "全部闪卡",
            subtitle: total > 0 ? total + " 卡" : "",
            extra: dueTotal > 0 ? "到期 " + dueTotal : "",
            all: true
        }].concat(orderedNbs.map(function(n, i) {
            var subtitle = n.flashcardCount + " 卡";
            var extra = (n.dueFlashcardCount || 0) > 0 ? "到期 " + n.dueFlashcardCount : "";
            return {
                _idx: i + 1,
                icon: self._nbIcon(n.icon),
                title: n.name,
                subtitle: subtitle,
                extra: extra,
                id: n.id,
                name: n.name,
                pinned: pinned.docs.indexOf(n.id) >= 0
            };
        }));
        items.forEach(function(nb) {
            var item = document.createElement("div");
            item.className = "fqa-tag-item" + (nb.pinned ? " is-pinned" : "");
            item.dataset.idx = nb._idx;
            if (!nb.all) item.dataset.key = nb.id;
            item.innerHTML =
                '<span class="fqa-tag-icon">' + (nb.icon || "📚") + '</span>' +
                '<span class="fqa-tag-name">' + self._esc(nb.title) + '</span>' +
                self._filterMetaHtml(nb.subtitle, nb.extra, !nb.all
                    ? '<span class="fqa-pin-btn' + (nb.pinned ? " is-pinned" : "") + '" title="' + (nb.pinned ? "取消置顶" : "置顶") + '">📌</span>'
                    : '');
            item.addEventListener("click", function(e) {
                e.stopPropagation();
                self._closePanel();
                if (nb.all) {
                    // 全部闪卡复习（PC 页签 / 移动端 Dialog）
                    if (isMobile()) { self._openAllNative(); }
                    else { self._openTabReview("all", "", "全部闪卡"); }
                } else {
                    self._pickNotebook(nb);
                }
            });
            var pinBtn = item.querySelector(".fqa-pin-btn:not(.fqa-pin-btn--spacer)");
            if (pinBtn) {
                pinBtn.addEventListener("click", function(e) {
                    e.stopPropagation();
                    self._togglePinDoc(nb.id).then(function(p) {
                        self._renderFilterTab(panel, "doc", nbs, tags, p);
                    });
                });
            }
            list.appendChild(item);
        });
        this._bindDragSort(list, pinned.docs, function(ordered) {
            pinned.docs = ordered;
            self._savePinned(pinned).then(function() {
                self._renderFilterTab(panel, "doc", nbs, tags, pinned);
            });
        });
        foot.textContent = "共 " + items.length + " 项（📌 可置顶，置顶项可拖动排序）";
    },

    /**
     * 置顶项拖动排序。
     * keyList 为已置顶 key 数组（pinned.docs / pinned.tags，保持置顶顺序）。
     * 仅置顶项可拖；拖到另一置顶项上/下方时，重排该 keyList 并回调 onOrdered(新顺序)。
     */

    _bindDragSort: function (list, keyList, onOrdered) {
        var self = this;
        var draggingKey = null;
        var dragEl = null;

        list.querySelectorAll(".fqa-tag-item.is-pinned").forEach(function(el) {
            el.setAttribute("draggable", "true");
            el.classList.add("is-draggable");
        });

        list.addEventListener("dragstart", function(e) {
            var el = e.target.closest ? e.target.closest(".fqa-tag-item") : null;
            if (!el || !el.dataset.key) return;
            if (keyList.indexOf(el.dataset.key) < 0) return;   // 仅置顶项可拖
            draggingKey = el.dataset.key;
            dragEl = el;
            try { e.dataTransfer.setData("text/plain", draggingKey); } catch (err) {}
            if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
            el.classList.add("is-dragging");
        });

        list.addEventListener("dragover", function(e) {
            if (!draggingKey) return;
            var el = e.target.closest ? e.target.closest(".fqa-tag-item") : null;
            if (!el || !el.dataset.key) return;
            if (keyList.indexOf(el.dataset.key) < 0) return;   // 只能落在置顶项上
            e.preventDefault();
            e.stopPropagation();
            if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
            list.querySelectorAll(".fqa-tag-item.is-drop-target").forEach(function(x) {
                x.classList.remove("is-drop-target");
            });
            el.classList.add("is-drop-target");
        });

        list.addEventListener("drop", function(e) {
            if (!draggingKey || !dragEl) return;
            var el = e.target.closest ? e.target.closest(".fqa-tag-item") : null;
            if (!el || !el.dataset.key) return;
            if (keyList.indexOf(el.dataset.key) < 0) return;
            e.preventDefault();
            e.stopPropagation();
            var fromIdx = keyList.indexOf(draggingKey);
            var toIdx = keyList.indexOf(el.dataset.key);
            if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) {
                self._clearDragHints(list);
                draggingKey = null; dragEl = null;
                return;
            }
            var ordered = keyList.slice();
            ordered.splice(fromIdx, 1);
            var t = ordered.indexOf(el.dataset.key);
            if (t < 0) t = ordered.length;
            var rect = el.getBoundingClientRect();
            var below = e.clientY > rect.top + rect.height / 2;
            var insertIdx = below ? t + 1 : t;
            if (insertIdx < 0) insertIdx = 0;
            if (insertIdx > ordered.length) insertIdx = ordered.length;
            ordered.splice(insertIdx, 0, draggingKey);
            self._clearDragHints(list);
            draggingKey = null; dragEl = null;
            onOrdered(ordered);
        });

        list.addEventListener("dragend", function() {
            self._clearDragHints(list);
            draggingKey = null; dragEl = null;
        });

        list.addEventListener("dragleave", function(e) {
            if (!e.target || !e.target.classList) return;
            e.target.classList.remove("is-drop-target");
        });
    },


    _clearDragHints: function (list) {
        list.querySelectorAll(".fqa-tag-item.is-dragging, .fqa-tag-item.is-drop-target").forEach(function(x) {
            x.classList.remove("is-dragging", "is-drop-target");
        });
    },

    // ==================== 按标签筛选闪卡 ====================

    /**
     * 获取全部标签（SQL 直查 blocks.tag 字段，仅统计文档级标签，扁平化 + 计数）。
     * 每个标签附带：docs(文档ID数组)、count(总卡数)、due(到期卡数)。
     * 卡数统计：文档下闪卡块（blocks.ial 含 custom-riff-decks）总数，含未到期；到期数由全部到期卡映射得出。
     * 结果缓存时长由设置项控制（默认 60 秒）；复习/跳过/删除等操作后由调用方主动失效。
     */
};

        },
    };
    var __cache = {};
    function __require(id) {
        if (id === "siyuan") { return require("siyuan"); }
        if (__cache[id]) { return __cache[id].exports; }
        var fn = __modules[id];
        if (!fn) { throw new Error("[fqa-build] Cannot find module '" + id + "'"); }
        var mod = { exports: {} };
        __cache[id] = mod;
        fn(mod, mod.exports, __require);
        return mod.exports;
    }
    module.exports = __require("./main");
})();
