/**
 * 闪卡小助手（ZY）v22 —— 闪卡管理面板
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 *
 * 定位：原生「管理」弹窗只有一张表 + 一排按钮，找卡靠翻、改卡要逐张点。
 * 这里做成「驾驶舱」：统计数据既是概览也是筛选器，一行一张卡，屏幕能读的正文直接铺开，
 * 选中即可批量处理，单卡操作在行尾就能点。
 *
 * 数据来源（重要，别再逐卡打接口）：
 *   api.queryCards 一次请求就返回**全部卡片**，并且比 previewReviewSet 多两个关键字段：
 *     sourceBlockID —— 精确块 ID（定位原文 / 删卡都要它，previewReviewSet 只给文档块）
 *     sourceTitle   —— 卡源块的纯文本（最长约 160 字，够铺满两行）
 *   reviewState 里还带 stability / difficulty（FSRS 的 S、D），原生表格的「稳定度/难度」两列就是这么来的。
 *   早先的实现是「每张卡 getRenderModel + getBlockDOMs」，300 张卡要 600 次请求；
 *   而全库卡片正文都来自同一个块（variantKey = legacy-quick，正反面是同一块），
 *   所以一次 queryCards 足够，切筛选项/翻页零请求。
 *
 * 动作全部走内核：manageCards(suspend/resume/bury/unbury/reset/setDue/remove)、
 * setReviewSetMemberships（加入复习集）。删除按卡片 ID，不连带同源的其它变体。
 */
var api = require("./core/api");
var C = require("./common");
var MODE = require("./core/mode");
var showMessage = require("siyuan").showMessage;
var Menu = require("siyuan").Menu;
var Dialog = require("siyuan").Dialog;
var fetchSyncPost = require("siyuan").fetchSyncPost;

var isMobile = C.isMobile;
var PAGE = 60;              // 每次追加渲染的行数
var MAX_CARDS = 20000;      // queryCards 上限，与内核保护值一致

/** 状态筛选项（顺序即按钮顺序） */
var STATUS_DEF = [
    { id: "all", name: "全部" },
    { id: "due", name: "待复习" },
    { id: "new", name: "新卡" },
    { id: "learning", name: "学习中" },
    { id: "suspended", name: "已暂停" },
    { id: "flag", name: "疑难" },
    { id: "noset", name: "未归属" }
];

var SORTS = [
    { id: "due", name: "到期" },
    { id: "reps", name: "复习次数" },
    { id: "interval", name: "间隔" },
    { id: "difficulty", name: "难度" },
    { id: "created", name: "创建时间" }
];

var ICO_SEARCH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 2a8 8 0 1 1-4.9 14.3l-3.4 3.4-1.4-1.4 3.4-3.4A8 8 0 0 1 10 2zm0 2a6 6 0 1 0 0 12 6 6 0 0 0 0-12z"/></svg>';
var ICO_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
var ICO_LOCATE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 17l5-5-5-5v10z"/></svg>';
var ICO_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>';
var ICO_MORE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm6 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm6 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4z"/></svg>';

// ==================== 小工具 ====================

function dayStart(ts) {
    var d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
}

function fmtMD(ts) {
    var d = new Date(ts);
    return (d.getMonth() + 1) + "/" + d.getDate();
}

/** 到期文案：逾期 N 天 / 今天 / 明天 / N 天后 / 11/27，比裸日期好读 */
function dueInfo(row, now) {
    if (row.suspended) { return { text: "已暂停", cls: "is-susp" }; }
    if (row.stateName === "new") { return { text: "新卡 · 未开始", cls: "is-new" }; }
    if (!row.due) { return { text: "—", cls: "is-muted" }; }
    var diff = Math.round((dayStart(row.due) - dayStart(now)) / 86400000);
    if (diff < 0) { return { text: "逾期 " + (-diff) + " 天", cls: "is-over" }; }
    if (diff === 0) { return { text: "今天", cls: "is-today" }; }
    if (diff === 1) { return { text: "明天", cls: "is-today" }; }
    if (diff <= 7) { return { text: diff + " 天后", cls: "is-future" }; }
    return { text: fmtMD(row.due), cls: "is-future" };
}

/** 卡片状态 → 色条 class（对齐原生：新卡蓝 / 学习中橙 / 旧卡绿 / 暂停灰） */
function barClass(row) {
    if (row.suspended) { return "is-susp"; }
    if (row.stateName === "new") { return "is-new"; }
    if (row.stateName === "review") { return "is-review"; }
    return "is-learn";
}

/** sourceTitle / 块内容 → 单行可读文本（去掉多余空白，兜底空内容） */
function cleanText(s) {
    var t = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
    return t;
}

module.exports = {

    // ==================== 打开 / 关闭 ====================

    /** 入口：悬浮球筛选面板 / Dock 头部「管理」按钮；已打开则关闭 */
    openManagePanel: async function () {
        if (this._mg && this._mg.el) {
            this._mgClose();
            return;
        }
        // 只有 Flashcard V2（思源 3.9+ 且已迁移）才有 queryCards / 这批字段
        var mode = await MODE.get();
        if (mode !== MODE.V2) {
            showMessage("闪卡管理只支持思源 3.9 新版闪卡（Flashcard V2）", 3600);
            return;
        }
        if (this._mg && this._mg.el) { return; }   // 等待期间又被点开
        var self = this;
        this._mg = {
            el: null,
            rows: [],
            view: [],
            sel: {},
            status: "all",
            q: "",
            sort: "due",
            dir: 1,
            group: true,
            page: 1,
            docNames: {},
            built: false,
            loading: false,
            anchor: -1
        };

        var wrap = document.createElement("div");
        wrap.className = "fqa-manage-mask";
        wrap.innerHTML = this._mgHtml();
        document.body.appendChild(wrap);
        this._mg.el = wrap;

        var dlg = wrap.querySelector(".fqa-manage");
        this._mgBind(dlg);
        this._mgLoad(false);
    },

    _mgClose: function () {
        var st = this._mg;
        if (!st) { return; }
        if (st._escFn) { document.removeEventListener("keydown", st._escFn, true); }
        if (st.el && st.el.parentNode) { st.el.parentNode.removeChild(st.el); }
        this._mg = null;
    },

    // ==================== 骨架 HTML ====================

    _mgHtml: function () {
        var chips = STATUS_DEF.map(function (s) {
            return '<button class="fqa-mg-chip" data-st="' + s.id + '">' + s.name +
                '<b data-cnt="' + s.id + '">0</b></button>';
        }).join("");

        var kpis = [
            { id: "due", name: "今日到期" },
            { id: "new", name: "新卡积压" },
            { id: "learning", name: "学习中" },
            { id: "suspended", name: "已暂停" },
            { id: "noset", name: "未归属" }
        ].map(function (k) {
            return '<button class="fqa-mg-kpi" data-st="' + k.id + '">' +
                '<span>' + k.name + '</span>' +
                '<strong data-kpi="' + k.id + '">–</strong>' +
                '</button>';
        }).join("");

        return '<div class="fqa-mg-scrim" data-act="close"></div>' +
            '<div class="fqa-manage' + (isMobile() ? " fqa-manage--full" : "") + '" role="dialog" aria-label="闪卡管理">' +
                '<div class="fqa-mg-head">' +
                    '<div class="fqa-mg-title">闪卡管理<small class="fqa-mg-sub">加载中…</small></div>' +
                    '<span class="fqa-mg-sp"></span>' +
                    '<button class="fqa-mg-btn fqa-mg-btn--ghost" data-act="reviewDue">开始复习</button>' +
                    '<button class="fqa-mg-icon" data-act="reload" title="重新拉取卡片">' +
                        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5V2L8 6l4 4V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7z"/></svg>' +
                    '</button>' +
                    '<button class="fqa-mg-icon" data-act="close" title="关闭">' +
                        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18.3 5.7 12 12l6.3 6.3-1.4 1.4L10.6 13.4 5.7 18.3 4.3 16.9 10.6 10.6 4.3 4.3 5.7 2.9 12 9.2l4.9-4.9z"/></svg>' +
                    '</button>' +
                '</div>' +
                '<div class="fqa-mg-tools">' +
                    '<label class="fqa-mg-search">' + ICO_SEARCH +
                        '<input class="fqa-mg-input" type="search" placeholder="搜索卡片内容 / 文档" spellcheck="false">' +
                    '</label>' +
                    '<div class="fqa-mg-chips">' + chips + '</div>' +
                    '<span class="fqa-mg-sp"></span>' +
                    '<button class="fqa-mg-sort" data-act="group">按卡源分组</button>' +
                    '<button class="fqa-mg-sort" data-act="sort">排序：到期 ↑</button>' +
                '</div>' +
                '<div class="fqa-mg-kpis">' + kpis + '</div>' +
                '<div class="fqa-mg-list"><div class="fqa-mg-empty">加载中…</div></div>' +
                '<div class="fqa-mg-bottom">' +
                    '<span class="fqa-mg-count">共 <b data-total>0</b> 张</span>' +
                    '<span class="fqa-mg-sp"></span>' +
                    '<button class="fqa-mg-btn" data-batch="review">开始复习</button>' +
                    '<button class="fqa-mg-btn fqa-mg-btn--line" data-batch="collect">加入复习集</button>' +
                    '<button class="fqa-mg-btn fqa-mg-btn--line" data-batch="suspend">暂停</button>' +
                    '<button class="fqa-mg-btn fqa-mg-btn--line" data-batch="bury">埋藏</button>' +
                    '<button class="fqa-mg-btn fqa-mg-btn--danger" data-batch="delete">删除</button>' +
                '</div>' +
            '</div>';
    },

    // ==================== 数据 ====================

    /**
     * 拉全量卡片（一次 queryCards）。
     * 查询用「suspended = true 或 false」拼成恒真条件——内核没有 all 操作符，
     * 空 root 会回 unsupported operator，实测这是最省事的全量写法。
     */
    _mgFetch: async function () {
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
            limit: MAX_CARDS,
            includeInactive: true,
            includeSuspended: true,
            includeBuried: true,
            includePaused: true
        });
        if (!res || res.code !== 0 || !res.data) {
            return { error: (res && res.msg) || "拉取卡片失败" };
        }
        // 归属索引：判断哪些卡没进任何复习集（思源 3.9-beta 的块闪卡不写归属，
        // 这批卡在复习队列里永远不可见，管理面板必须给它们一个入口）。
        // memOk=false 表示归属表没拿到（接口报错）：此时一律视为「已归属」，
        // 宁可漏报也不能把整个卡库都标成「未归属」。
        var memIdx = {};
        var memOk = false;
        try {
            memIdx = api.membershipIndex(await api.memberships());
            memOk = true;
        } catch (e) { memIdx = {}; memOk = false; }
        return { list: res.data.cards || [], memIdx: memIdx, memOk: memOk };
    },

    /** 内核条目 → 面板行（同时保持 review 面板能直接吃的卡片结构） */
    _mgToRow: function (it, memIdx, memOk) {
        var c = (it && it.card) || {};
        var st = (it && it.reviewState) || {};
        var sched = Number(st.scheduledDays) || 0;
        var due = Number(st.due) || 0;
        var mem = (memIdx && c.id && memIdx[c.id]) || null;
        // 未归属 = 归属表里连一条记录都没有（真正的漏卡，思源 3.9-beta 的制卡缺陷）。
        // 有记录的一律不算：include 是在队列里；只有 exclude 是用户主动排除了该集合，
        // 属于「用户的意思」，不能当漏卡再塞回去（与 data.js _v2UnassignedRaw 同口径）。
        // 另两类一律不算：源块已删（generationStatus / sourceStatus = orphaned）与已删卡
        // （deleted）——它们本来就没内容可复习，标出来只会诱导用户去「赎回」收不回的卡。
        // memOk === false（归属表没拉到）时按「已归属」处理，避免整库误报未归属。
        var gen = c.generationStatus || "";
        var deadSource = gen === "orphaned" || gen === "deleted" ||
            (it && it.sourceStatus && it.sourceStatus !== "active") || it.sourceAvailable === false;
        var noSet = memOk === false ? false : (!mem && !deadSource);
        return {
            cardID: c.id,
            blockID: it.sourceBlockID || "",     // 精确块：queryCards 直接给，不用再问渲染模型
            deckID: "",
            reviewSetID: "",
            state: st.state === "new" ? 0 : (st.state === "review" ? 2 : 1),
            stateName: st.state || "new",
            reps: Number(st.reps) || 0,
            lapses: Number(st.lapses) || 0,
            lastReview: Number(st.lastReview) || 0,   // 内核直接给 lastReview，不再按 due-间隔 反推
            due: due,
            scheduledDays: sched,
            stability: Number(st.stability) || 0,
            difficulty: Number(st.difficulty) || 0,
            nextDues: {},
            suspended: !!st.suspended,
            buriedUntil: Number(st.buriedUntil) || 0,
            // isDueCard 要用：paused 优先级的卡不可复习
            effectivePriority: it.effectivePriority || "unset",
            generationStatus: c.generationStatus || "active",
            flag: Number(c.flag) || 0,
            editLater: c.editLater || null,
            createdAt: Number(c.createdAt) || 0,
            sourceID: c.sourceID || "",
            sourceRootID: it.sourceRootID || "",
            sourceNotebookID: it.sourceNotebookID || "",
            sourcePath: it.sourcePath || "",
            effectiveTagIDs: it.effectiveTagIDs || [],
            cardTagIDs: it.cardTagIDs || [],
            sourceTagIDs: it.sourceTagIDs || [],
            stateRevisionID: st.stateRevisionID || "",
            variantKey: c.variantKey || "",
            _v2: true,
            _title: cleanText(it.sourceTitle),
            _gone: it.sourceAvailable === false,
            _noSet: noSet
        };
    },

    /** 全量 → 去重（同一张卡可能在多个复习集里重复出现）→ 补文档名 */
    _mgLoad: async function (force) {
        var st = this._mg;
        if (!st || st.loading) { return; }
        st.loading = true;
        var self = this;
        if (force) { this._invalidateV2Cards(); }

        var listEl = st.el && st.el.querySelector(".fqa-mg-list");
        if (listEl && !st.built) { listEl.innerHTML = '<div class="fqa-mg-empty">正在拉取卡片…</div>'; }

        var got = await this._mgFetch();
        st.loading = false;
        if (this._mg !== st || !st.el) { return; }   // 拉取期间面板被关了

        if (got.error) {
            if (listEl) {
                listEl.innerHTML = '<div class="fqa-mg-empty">' + this._esc(got.error) + '</div>';
            }
            showMessage("闪卡管理：" + got.error, 3000);
            return;
        }

        var seen = {};
        var rows = [];
        got.list.forEach(function (it) {
            var row = self._mgToRow(it, got.memIdx, got.memOk);
            if (!row.cardID || seen[row.cardID]) { return; }
            seen[row.cardID] = 1;
            rows.push(row);
        });
        st.rows = rows;
        st.built = true;

        // 发现未归属卡就提一句，别让用户以为卡丢了
        var noSet = rows.filter(function (r) { return r._noSet; }).length;
        if (noSet > 0) {
            showMessage("有 " + noSet + " 张卡没加入任何复习集（只在「全部闪卡」与内置「全部」集合里可见），可在「未归属」里批量加入", 3600);
        }

        // 文档名（来源行要显示人话，而不是 /xxx/yyy.sy）
        var ids = {};
        rows.forEach(function (r) { if (r.sourceRootID) { ids[r.sourceRootID] = 1; } });
        var idList = Object.keys(ids);
        if (idList.length) {
            try {
                st.docNames = (await this._docTitles(idList)) || {};
            } catch (e) { st.docNames = {}; }
        }

        st.page = 1;
        this._mgRender();
    },

    /** 正向 / 反向 / 挖空。旧的块闪卡 variantKey 是 legacy-quick，不额外标。 */
    _mgVariant: function (row) {
        var k = String((row && row.variantKey) || "").toLowerCase();
        if (!k || k === "legacy-quick") return "";
        if (k.indexOf("reverse") >= 0) return "反向";
        if (k.indexOf("forward") >= 0) return "正向";
        if (k.indexOf("cloze") >= 0 || k.indexOf("occlusion") >= 0 || k.indexOf("group") >= 0) return "挖空";
        return "";
    },

    _mgDocName: function (row) {
        var st = this._mg;
        var name = (st && st.docNames && st.docNames[row.sourceRootID]) || "";
        if (name) { return name; }
        var p = row.sourcePath || "";
        var seg = p.split("/").filter(Boolean).pop() || "";
        return seg.replace(/\.sy$/, "") || "未命名文档";
    },

    // ==================== 筛选 / 排序 ====================

    _mgMatchStatus: function (row, now) {
        switch (this._mg.status) {
        case "due": return !row._gone && C.isDueCard(row, now);
        case "new": return row.stateName === "new";
        case "learning": return row.stateName === "learning" || row.stateName === "relearning";
        case "suspended": return row.suspended;
        case "flag": return row.flag > 0;
        case "noset": return !!row._noSet;
        default: return true;
        }
    },

    _mgCounts: function () {
        var now = Date.now();
        var out = { all: 0, due: 0, new: 0, learning: 0, suspended: 0, flag: 0, noset: 0 };
        var st = this._mg;
        (st.rows || []).forEach(function (row) {
            out.all++;
            if (row.suspended) { out.suspended++; }
            if (row.stateName === "new") { out.new++; }
            if (row.stateName === "learning" || row.stateName === "relearning") { out.learning++; }
            if (row.flag > 0) { out.flag++; }
            if (row._noSet) { out.noset++; }
            if (!row._gone && C.isDueCard(row, now)) { out.due++; }
        });
        return out;
    },

    /** 过滤 + 排序 → 视图行（每次重算，300 张量级，成本可忽略） */
    _mgCompute: function () {
        var st = this._mg;
        var now = Date.now();
        var q = (st.q || "").trim().toLowerCase();
        var self = this;
        var view = (st.rows || []).filter(function (row) {
            if (!self._mgMatchStatus(row, now)) { return false; }
            if (!q) { return true; }
            var hay = (row._title + " " + self._mgDocName(row)).toLowerCase();
            return hay.indexOf(q) >= 0;
        });

        var dir = st.dir;
        var by = st.sort;
        view.sort(function (a, b) {
            // 卡源已失效的卡（原文块被删）永远排最后：它们既不能复习，也不该占着最逾期的位置
            if (!!a._gone !== !!b._gone) { return a._gone ? 1 : -1; }
            var av, bv;
            if (by === "due") {
                av = (a.stateName === "new" || !a.due) ? Number.MAX_SAFE_INTEGER : a.due;
                bv = (b.stateName === "new" || !b.due) ? Number.MAX_SAFE_INTEGER : b.due;
            } else if (by === "reps") { av = a.reps; bv = b.reps; }
            else if (by === "interval") { av = a.scheduledDays; bv = b.scheduledDays; }
            else if (by === "difficulty") { av = a.difficulty; bv = b.difficulty; }
            else { av = a.createdAt; bv = b.createdAt; }
            if (av === bv) { return dir > 0 ? (a.cardID > b.cardID ? 1 : -1) : (a.cardID < b.cardID ? 1 : -1); }
            return dir > 0 ? (av > bv ? 1 : -1) : (av < bv ? 1 : -1);
        });

        st.view = view;
        return view;
    },

    // ==================== 渲染 ====================

    /**
     * 渲染（统计数据 + 列表）。
     * keepScroll=true 时保留列表滚动位置：翻页/加载更多时不能跳回顶部，
     * 否则滚动自动加载会变成"加载完弹回第一行"。
     */
    _mgRender: function (keepScroll) {
        var st = this._mg;
        if (!st || !st.el) { return; }
        var dlg = st.el.querySelector(".fqa-manage");
        var counts = this._mgCounts();
        var view = this._mgCompute();
        var now = Date.now();

        // 头部数字
        var sub = dlg.querySelector(".fqa-mg-sub");
        if (sub) {
            sub.textContent = "共 " + counts.all + " 张 · " + counts.due + " 张到期";
        }
        dlg.querySelectorAll("[data-cnt]").forEach(function (el) {
            var k = el.getAttribute("data-cnt");
            el.textContent = counts[k] === undefined ? "" : counts[k];
        });
        dlg.querySelectorAll(".fqa-mg-chip").forEach(function (el) {
            el.classList.toggle("is-on", el.getAttribute("data-st") === st.status);
        });
        dlg.querySelectorAll(".fqa-mg-kpi").forEach(function (el) {
            el.classList.toggle("is-on", el.getAttribute("data-st") === st.status);
        });
        ["due", "new", "learning", "suspended", "noset"].forEach(function (k) {
            var el = dlg.querySelector('[data-kpi="' + k + '"]');
            if (el) { el.textContent = counts[k]; }
        });
        var totalEl = dlg.querySelector("[data-total]");
        if (totalEl) { totalEl.textContent = view.length; }

        var sortBtn = dlg.querySelector('[data-act="sort"]');
        if (sortBtn) {
            var sName = "到期";
            SORTS.forEach(function (s) { if (s.id === st.sort) { sName = s.name; } });
            sortBtn.textContent = "排序：" + sName + (st.dir > 0 ? " ↑" : " ↓");
        }
        var groupBtn = dlg.querySelector('[data-act="group"]');
        if (groupBtn) { groupBtn.classList.toggle("is-on", !!st.group); }

        // 列表
        var listEl = dlg.querySelector(".fqa-mg-list");
        if (!listEl) { return; }
        var keepTop = listEl.scrollTop;
        if (!keepScroll) { listEl.scrollTop = 0; }
        if (!view.length) {
            listEl.innerHTML = '<div class="fqa-mg-empty">' +
                (st.rows.length ? "没有符合条件的卡片" : "还没有闪卡") + '</div>';
            this._mgSyncBar();
            return;
        }

        var flat = [];
        if (st.group) {
            var groups = {};
            var order = [];
            view.forEach(function (row) {
                var key = row.sourceID || row.cardID || "?";
                if (!groups[key]) {
                    var title = row._title || this._mgDocName(row);
                    groups[key] = { name: title, doc: this._mgDocName(row), rows: [] };
                    order.push(key);
                }
                groups[key].rows.push(row);
            }, this);
            order.sort(function (a, b) { return groups[a].name > groups[b].name ? 1 : -1; });
            order.forEach(function (key) {
                var g = groups[key];
                flat.push({ group: g.name, doc: g.doc, count: g.rows.length });
                g.rows.forEach(function (r) { flat.push({ row: r }); });
            });
        } else {
            view.forEach(function (r) { flat.push({ row: r }); });
        }

        var limit = st.page * PAGE;
        var html = [];
        for (var i = 0; i < flat.length && i < limit; i++) {
            var item = flat[i];
            if (item.row) { html.push(this._mgRowHtml(item.row, now, i)); }
            else {
                html.push('<div class="fqa-mg-group"><span class="fqa-mg-gname">' + this._esc(item.group) + '</span>' +
                    (item.doc && item.doc !== item.group ? '<em>' + this._esc(item.doc) + '</em>' : '') +
                    '<b>' + item.count + ' 张</b></div>');
            }
        }
        var rest = flat.length - Math.min(flat.length, limit);
        if (rest > 0) {
            html.push('<button class="fqa-mg-more" data-act="more">加载更多（还有 ' + rest + ' 行）</button>');
        }
        listEl.innerHTML = html.join("");
        if (keepScroll) { listEl.scrollTop = keepTop; }
        this._mgSyncBar();
    },

    _mgRowHtml: function (row, now, index) {
        var st = this._mg;
        var esc = this._esc;
        var due = dueInfo(row, now);
        var title = row._title || (row._gone ? "（原文块已删除，只剩这张卡）" : "（卡源内容为空）");
        var doc = this._mgDocName(row);

        var met = [];
        if (row.scheduledDays > 0) { met.push("间隔 <b>" + Math.round(row.scheduledDays) + "</b> 天"); }
        met.push("复习 <b>" + row.reps + "</b>");
        if (row.lapses > 0) { met.push("遗忘 <b>" + row.lapses + "</b>"); }

        var sel = !!st.sel[row.cardID];
        var acts =
            '<button class="fqa-mg-rb" data-act="review" title="复习这一张">' + ICO_PLAY + '</button>' +
            '<button class="fqa-mg-rb" data-act="locate" title="定位原文">' + ICO_LOCATE + '</button>' +
            '<button class="fqa-mg-rb" data-act="' + (row.suspended ? "resume" : "suspend") + '" title="' +
                (row.suspended ? "恢复复习" : "暂停复习") + '">' + ICO_PAUSE + '</button>' +
            '<button class="fqa-mg-rb" data-act="more" title="更多">' + ICO_MORE + '</button>';

        return '<div class="fqa-mg-row' + (sel ? " is-sel" : "") + (row.suspended ? " is-susp" : "") +
                '" data-cid="' + esc(row.cardID) + '" data-i="' + index + '">' +
                '<span class="fqa-mg-chk' + (sel ? " is-on" : "") + '" role="checkbox" aria-checked="' + (sel ? "true" : "false") + '"></span>' +
                '<span class="fqa-mg-bar ' + barClass(row) + '"></span>' +
                '<div class="fqa-mg-main">' +
                    '<div class="fqa-mg-src">' +
                        (this._mgVariant(row) ? '<span class="fqa-mg-variant">' + esc(this._mgVariant(row)) + '</span>' : '') +
                        '<span class="fqa-mg-doc">📄 ' + esc(doc) + '</span>' +
                        (row._gone ? '<span class="fqa-mg-gone">卡源已失效</span>' : '') +
                        (row._noSet ? '<span class="fqa-mg-gone">未归属</span>' : '') +
                    '</div>' +
                    '<div class="fqa-mg-text">' + esc(title) + '</div>' +
                '</div>' +
                '<span class="fqa-mg-due ' + due.cls + '">' + esc(due.text) + '</span>' +
                '<span class="fqa-mg-met">' + met.join('<i>·</i>') + '</span>' +
                '<span class="fqa-mg-acts">' + acts + '</span>' +
            '</div>';
    },

    /** 批量条：选中数 / 按钮可用性 */
    _mgSyncBar: function () {
        var st = this._mg;
        if (!st || !st.el) { return; }
        var n = Object.keys(st.sel).length;
        var counts = this._mgCounts();
        var cntEl = st.el.querySelector(".fqa-mg-count");
        if (cntEl) {
            cntEl.innerHTML = n
                ? "已选 <b>" + n + "</b> 张 <i>· 共 " + counts.all + " 张</i>"
                : "共 <b>" + counts.all + "</b> 张 <i>· 点行选择，可批量处理</i>";
        }
        st.el.querySelectorAll("[data-batch]").forEach(function (btn) {
            if (n === 0) { btn.setAttribute("disabled", "disabled"); }
            else { btn.removeAttribute("disabled"); }
        });
    },

    // ==================== 事件 ====================

    _mgBind: function (dlg) {
        var self = this;
        var st = this._mg;

        dlg.addEventListener("click", function (e) {
            var t = e.target;
            var stEl = t.closest("[data-st]");
            if (stEl && (stEl.classList.contains("fqa-mg-chip") || stEl.classList.contains("fqa-mg-kpi"))) {
                var s = stEl.getAttribute("data-st");
                st.status = (st.status === s) ? "all" : s;
                st.page = 1;
                self._mgRender();
                return;
            }
            var actEl = t.closest("[data-act]");
            if (actEl && !actEl.closest(".fqa-mg-row")) {
                var a = actEl.getAttribute("data-act");
                if (a === "close") { self._mgClose(); return; }
                if (a === "reload") { self._mgLoad(true); return; }
                if (a === "reviewDue") { self._mgReviewDue(); return; }
                if (a === "more") { st.page++; self._mgRender(true); return; }
                if (a === "sort") { self._mgSortMenu(actEl); return; }
                if (a === "group") {
                    st.group = !st.group;
                    st.page = 1;
                    self._mgRender();
                    return;
                }
            }
            var batch = t.closest("[data-batch]");
            if (batch) {
                self._mgBatch(batch.getAttribute("data-batch"));
                return;
            }
            var rb = t.closest(".fqa-mg-rb");
            var rowEl = t.closest(".fqa-mg-row");
            if (rb && rowEl) {
                e.stopPropagation();
                var row0 = self._mgRowByCID(rowEl.getAttribute("data-cid"));
                if (row0) { self._mgRowAct(rb.getAttribute("data-act"), row0, rb); }
                return;
            }
            if (rowEl) {
                var cid = rowEl.getAttribute("data-cid");
                var row = self._mgRowByCID(cid);
                if (!row) { return; }
                // 移动端行内不放操作按钮（宽度不够），点行直接弹「更多」菜单，
                // 勾选用左侧复选框——比双击更可发现
                if (isMobile() && !t.closest(".fqa-mg-chk")) {
                    self._mgMore(row, rowEl.querySelector(".fqa-mg-due"));
                    return;
                }
                if (e.shiftKey) { self._mgSelectRange(row); }
                else { self._mgToggleSel(row); }
            }
        });

        dlg.addEventListener("dblclick", function (e) {
            var rowEl = e.target.closest(".fqa-mg-row");
            if (!rowEl) { return; }
            var row = self._mgRowByCID(rowEl.getAttribute("data-cid"));
            if (row) { self._mgReview([row], "复习 1 张"); }
        });

        var input = dlg.querySelector(".fqa-mg-input");
        var timer = 0;
        input.addEventListener("input", function () {
            clearTimeout(timer);
            var v = input.value;
            timer = setTimeout(function () {
                if (!self._mg) { return; }
                self._mg.q = v;
                self._mg.page = 1;
                self._mgRender();
            }, 160);
        });
        input.addEventListener("keydown", function (e) {
            if (e.key === "Escape") {
                e.stopPropagation();
                if (!self._mg) { return; }
                if (input.value) { input.value = ""; self._mg.q = ""; self._mgRender(); }
                else { self._mgClose(); }
            }
        });

        // 滚到底部自动续页（保留滚动位置，避免加载后弹回顶部）
        var listEl = dlg.querySelector(".fqa-mg-list");
        listEl.addEventListener("scroll", function () {
            if (!self._mg) { return; }
            var rest = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
            if (rest > 320) { return; }
            if (!listEl.querySelector('[data-act="more"]')) { return; }
            self._mg.page++;
            self._mgRender(true);
        });

        st._escFn = function (e) {
            if (e.key === "Escape" && self._mg) {
                e.stopPropagation();
                self._mgClose();
            }
        };
        document.addEventListener("keydown", st._escFn, true);
    },

    _mgRowByCID: function (cid) {
        var st = this._mg;
        if (!st) { return null; }
        for (var i = 0; i < st.view.length; i++) {
            if (st.view[i].cardID === cid) { return st.view[i]; }
        }
        return null;
    },

    _mgToggleSel: function (row) {
        var st = this._mg;
        if (st.sel[row.cardID]) { delete st.sel[row.cardID]; }
        else { st.sel[row.cardID] = 1; }
        var idx = st.view.indexOf(row);
        st.anchor = idx;
        this._mgPaintSel();
    },

    /** shift 连选：从锚点到当前行 */
    _mgSelectRange: function (row) {
        var st = this._mg;
        var to = st.view.indexOf(row);
        var from = st.anchor < 0 ? to : st.anchor;
        var a = Math.min(from, to), b = Math.max(from, to);
        for (var i = a; i <= b; i++) {
            if (st.view[i]) { st.sel[st.view[i].cardID] = 1; }
        }
        this._mgPaintSel();
    },

    /** 只更新选中态，不重排 DOM（避免长列表整块重绘） */
    _mgPaintSel: function () {
        var st = this._mg;
        if (!st || !st.el) { return; }
        st.el.querySelectorAll(".fqa-mg-row").forEach(function (el) {
            var on = !!st.sel[el.getAttribute("data-cid")];
            el.classList.toggle("is-sel", on);
            var chk = el.querySelector(".fqa-mg-chk");
            if (chk) {
                chk.classList.toggle("is-on", on);
                chk.setAttribute("aria-checked", on ? "true" : "false");
            }
        });
        this._mgSyncBar();
    },

    _mgSelRows: function () {
        var st = this._mg;
        if (!st) { return []; }
        return Object.keys(st.sel).map(function (cid) {
            for (var i = 0; i < st.rows.length; i++) {
                if (st.rows[i].cardID === cid) { return st.rows[i]; }
            }
            return null;
        }).filter(Boolean);
    },

    // ==================== 单卡动作 ====================

    _mgRowAct: function (act, row, btn) {
        if (act === "review") { this._mgReview([row], "复习 1 张"); return; }
        if (act === "locate") { this._openCardSource(row); return; }
        if (act === "suspend") { this._mgManage([row.cardID], "suspend", null, "已暂停，可在「已暂停」里恢复"); return; }
        if (act === "resume") { this._mgManage([row.cardID], "resume", null, "已恢复复习"); return; }
        if (act === "more") { this._mgMore(row, btn); return; }
    },

    _mgMore: function (row, btn) {
        var self = this;
        var rect = btn ? btn.getBoundingClientRect() : { left: innerWidth - 80, bottom: 80 };
        var menu = new Menu();

        menu.addItem({ id: "review", icon: "iconRiffCard", label: "复习这一张", click: function () { self._mgReview([row], "复习 1 张"); } });
        menu.addItem({ id: "locate", icon: "iconOpen", label: "打开原文并定位", click: function () { self._openCardSource(row); } });
        menu.addSeparator();
        menu.addItem({
            id: "suspend", icon: "iconPause",
            label: row.suspended ? "恢复复习" : "暂停复习",
            click: function () {
                self._mgManage([row.cardID], row.suspended ? "resume" : "suspend", null,
                    row.suspended ? "已恢复复习" : "已暂停");
            }
        });
        menu.addItem({
            id: "suspendSource", icon: "iconPause", label: "暂停同源卡片",
            click: function () { self._mgSuspendSource(row); }
        });
        menu.addItem({
            id: "reset", icon: "iconRefresh", label: "重置学习进度",
            click: function () { self._mgManage([row.cardID], "reset", null, "已重置为新卡"); }
        });
        menu.addItem({
            id: "setDue", icon: "iconClock", label: "设置到期时间…",
            click: function () { self._mgSetDue(row); }
        });
        menu.addSeparator();
        menu.addItem({ id: "collect", icon: "iconInbox", label: "加入复习集", click: function () { self._mgCollectMenu([row.cardID]); } });
        menu.addItem({
            id: "remove", icon: "iconTrashcan", label: "删除闪卡",
            click: function () { self._mgDelete([row]); }
        });
        menu.addSeparator();
        menu.addItem({
            id: "info", type: "readonly", label:
                '<div class="fn__flex"><div class="fn__flex-1">状态</div><div>' +
                    (row.suspended ? "已暂停" : (row.stateName === "new" ? "新卡" : (row.stateName === "review" ? "旧卡" : "学习中"))) +
                '</div></div>' +
                '<div class="fn__flex"><div class="fn__flex-1">复习 / 遗忘</div><div>' + row.reps + " / " + row.lapses + '</div></div>' +
                '<div class="fn__flex"><div class="fn__flex-1">间隔</div><div>' + (row.scheduledDays ? Math.round(row.scheduledDays) + " 天" : "—") + '</div></div>' +
                '<div class="fn__flex"><div class="fn__flex-1">稳定度 / 难度</div><div>' +
                    (row.stability ? row.stability.toFixed(2) : "—") + " / " + (row.difficulty ? row.difficulty.toFixed(2) : "—") +
                '</div></div>'
        });

        if (isMobile()) { menu.fullscreen(); } else { menu.open({ x: rect.left, y: rect.bottom }); }
        try {
            if (menu.element) { menu.element.style.zIndex = "2200"; }
            var scrim = document.getElementById("commonMenuScrim");
            if (scrim) { scrim.style.zIndex = "2199"; }
        } catch (e) { /* 层级失败不影响菜单 */ }
    },

    /** 排序菜单：选字段，重复选同一字段则翻方向 */
    _mgSortMenu: function (btn) {
        var self = this;
        var st = this._mg;
        var menu = new Menu();
        SORTS.forEach(function (s) {
            menu.addItem({
                id: s.id,
                label: s.name + (st.sort === s.id ? (st.dir > 0 ? " ↑" : " ↓") : ""),
                click: function () {
                    if (st.sort === s.id) { st.dir = -st.dir; }
                    else { st.sort = s.id; st.dir = (s.id === "due" || s.id === "created") ? 1 : -1; }
                    st.page = 1;
                    self._mgRender();
                }
            });
        });
        var rect = btn.getBoundingClientRect();
        if (isMobile()) { menu.fullscreen(); } else { menu.open({ x: rect.left, y: rect.bottom }); }
        try { if (menu.element) { menu.element.style.zIndex = "2200"; } } catch (e) { /* 忽略 */ }
    },

    /** 设置到期时间（内核 setDue 用毫秒时间戳）。明天 / 三天后 / 七天后保留现在的时分。 */
    _mgSetDue: function (row) {
        var self = this;
        function pad(n) { return n < 10 ? "0" + n : "" + n; }
        function stamp(days) {
            var d = new Date(C.dueAfterDays(Date.now(), days));
            return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
                "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
        }
        var html = '<div class="b3-dialog__content"><div class="b3-label__text">按本地日历改期，保留现在的时分。</div>' +
            '<div class="fn__hr"></div><div class="fqa-due-picks" id="fqa-mg-due-picks">' +
            '<button type="button" class="b3-button" data-days="1">明天</button>' +
            '<button type="button" class="b3-button b3-button--outline" data-days="3">三天后</button>' +
            '<button type="button" class="b3-button b3-button--outline" data-days="7">七天后</button></div>' +
            '<div class="fn__hr"></div><div class="b3-label__text">自选日期时间</div>' +
            '<input class="b3-text-field fn__block" id="fqa-mg-due" type="datetime-local"></div>' +
            '<div class="b3-dialog__action">' +
            '<button class="b3-button b3-button--cancel" id="fqa-mg-due-cancel">取消</button><div class="fn__space"></div>' +
            '<button class="b3-button b3-button--text" id="fqa-mg-due-ok">确定</button></div>';
        var dlg = new Dialog({ title: "设置到期时间", content: html, width: isMobile() ? "92vw" : "520px" });
        dlg.element.classList.add("fqa-dialog");
        dlg.element.style.zIndex = "2300";
        var input = dlg.element.querySelector("#fqa-mg-due");
        var picks = dlg.element.querySelectorAll("#fqa-mg-due-picks button");
        if (input) input.value = stamp(1);
        picks.forEach(function (btn) {
            btn.addEventListener("click", function () {
                picks.forEach(function (b) { b.classList.toggle("b3-button--outline", b !== btn); });
                if (input) input.value = stamp(parseInt(btn.getAttribute("data-days"), 10) || 1);
            });
        });
        dlg.element.querySelector("#fqa-mg-due-cancel").addEventListener("click", function () { dlg.destroy(); });
        dlg.element.querySelector("#fqa-mg-due-ok").addEventListener("click", function () {
            var when = input && input.value ? new Date(input.value).getTime() : 0;
            if (!when || isNaN(when)) { showMessage("请选择到期时间", 2000); return; }
            dlg.destroy();
            self._mgManage([row.cardID], "setDue", { due: when }, "已设置到期时间");
        });
    },

    /** 暂停同一卡源派生出的所有卡（本地按 sourceID 归并，不再多打一次接口） */
    _mgSuspendSource: function (row) {
        var st = this._mg;
        if (!row.sourceID || !st) { return; }
        var ids = st.rows.filter(function (r) { return r.sourceID === row.sourceID; }).map(function (r) { return r.cardID; });
        if (ids.length <= 1) { showMessage("这一源只有这一张卡", 1800); return; }
        this._mgManage(ids, "suspend", null, "已暂停同源的 " + ids.length + " 张卡");
    },

    // ==================== 批量动作 ====================

    _mgBatch: function (kind) {
        var sel = this._mgSelRows();
        if (!sel.length) { showMessage("先选几张卡", 1800); return; }
        var ids = sel.map(function (r) { return r.cardID; });
        if (kind === "review") { this._mgReview(sel, "复习 " + sel.length + " 张"); return; }
        if (kind === "collect") { this._mgCollectMenu(ids); return; }
        if (kind === "suspend") {
            var allSusp = sel.every(function (r) { return r.suspended; });
            this._mgManage(ids, allSusp ? "resume" : "suspend", null,
                allSusp ? ("已恢复 " + ids.length + " 张卡") : ("已暂停 " + ids.length + " 张卡"));
            return;
        }
        if (kind === "bury") {
            this._mgManage(ids, "bury", { buriedUntil: C.nextLocalDay(), reason: "user" },
                "已埋藏 " + ids.length + " 张，明天再出现");
            return;
        }
        if (kind === "delete") { this._mgDelete(sel); }
    },

    /** 执行 manageCards 并刷新列表 */
    _mgManage: async function (cardIDs, action, values, okText) {
        var body = { action: action, cardIDs: cardIDs };
        if (values) {
            Object.keys(values).forEach(function (k) { body[k] = values[k]; });
        }
        var res = await api.manage(body);
        if (!res || res.code !== 0) {
            showMessage("操作失败：" + ((res && res.msg) || "未知错误"), 3000);
            return false;
        }
        this._invalidateV2Cards();
        this._invalidateTagsCache();
        if (okText) { showMessage(okText, 1800); }
        // 本地就地更新，避免整表重拉（拉一次要打全量 queryCards）
        this._mgPatch(cardIDs, action);
        return true;
    },

    /** 本地状态就地同步：暂停/恢复/重置/改到期，避免再发一次全量请求 */
    _mgPatch: function (ids, action) {
        var st = this._mg;
        if (!st) { return; }
        var map = {};
        ids.forEach(function (id) { map[id] = 1; });
        st.rows.forEach(function (row) {
            if (!map[row.cardID]) { return; }
            if (action === "suspend") { row.suspended = true; }
            else if (action === "resume") { row.suspended = false; }
            else if (action === "reset") {
                row.state = 0; row.stateName = "new"; row.due = 0;
                row.scheduledDays = 0; row.lapses = 0; row.reps = 0;
                row.stability = 0; row.difficulty = 0;
            }
        });
        // 改到期 / 埋藏 / 删除：值不在本地推算，直接重拉一次（这几类操作频率低）
        if (action === "setDue" || action === "bury" || action === "unbury") {
            this._mgLoad(true);
            return;
        }
        Object.keys(map).forEach(function (id) { delete st.sel[id]; });
        this._mgRender();
    },

    /** 删除确认。按卡片 ID 移除，同一卡源上的其它变体留着。 */
    _mgDelete: function (rows) {
        var self = this;
        var cards = rows.filter(function (r) { return r && r.cardID; });
        if (!cards.length) { showMessage("这些卡没有卡片 ID，无法删除", 2400); return; }
        var html = '<div class="b3-dialog__content"><div class="b3-label__text">' +
            "确定删除选中的 " + cards.length + " 张闪卡？<br><span class='ft__on-surface'>只删这几张卡，原文和同一卡源上的其它卡都还在。</span></div></div>" +
            '<div class="b3-dialog__action">' +
            '<button class="b3-button b3-button--cancel" id="fqa-mg-del-cancel">取消</button><div class="fn__space"></div>' +
            '<button class="b3-button b3-button--text" id="fqa-mg-del-ok">删除</button></div>';
        var dlg = new Dialog({ title: "删除闪卡", content: html, width: isMobile() ? "92vw" : "460px" });
        dlg.element.classList.add("fqa-dialog");
        dlg.element.style.zIndex = "2300";
        dlg.element.querySelector("#fqa-mg-del-cancel").addEventListener("click", function () { dlg.destroy(); });
        dlg.element.querySelector("#fqa-mg-del-ok").addEventListener("click", async function () {
            dlg.destroy();
            var cardIDs = cards.map(function (r) { return r.cardID; });
            var res = await api.manage({ action: "remove", cardIDs: cardIDs });
            if (!res || res.code !== 0) {
                showMessage("删除失败：" + ((res && res.msg) || "未知错误"), 3000);
                return;
            }
            self._invalidateV2Cards();
            self._invalidateTagsCache();
            var gone = {};
            cards.forEach(function (r) { gone[r.cardID] = 1; });
            var st = self._mg;
            if (st) {
                Object.keys(gone).forEach(function (id) { delete st.sel[id]; });
            }
            showMessage("已删除 " + cards.length + " 张闪卡", 1800);
            self._mgLoad(true);
        });
    },

    /** 加入复习集：列出所有集合，选中即 include 到该集合 */
    _mgCollectMenu: async function (cardIDs) {
        var self = this;
        var sets = await this._v2ReviewSets();
        sets = (sets || []).filter(function (s) { return s.id; });
        if (!sets.length) { showMessage("还没有复习集", 2000); return; }
        var menu = new Menu();
        sets.forEach(function (s) {
            menu.addItem({
                id: s.id,
                icon: "iconInbox",
                label: (s.name || s.id) + (s.legacyDeckID ? "（内置）" : ""),
                click: async function () {
                    var res = await api.setMemberships({ reviewSetID: s.id, cardIDs: cardIDs, mode: "include" });
                    if (!res || res.code !== 0) {
                        showMessage("加入失败：" + ((res && res.msg) || "未知错误"), 3000);
                        return;
                    }
                    self._invalidateV2Cards();
                    showMessage("已加入「" + (s.name || s.id) + "」" + cardIDs.length + " 张", 1800);
                    self._mgLoad(true);
                }
            });
        });
        if (isMobile()) { menu.fullscreen(); } else { menu.open({ x: innerWidth / 2 - 90, y: 120 }); }
        try { if (menu.element) { menu.element.style.zIndex = "2200"; } } catch (e) { /* 忽略 */ }
    },

    // ==================== 复习 ====================

    /** 复习指定卡片：把卡片列表直接塞进复习面板，不再走范围拉取 */
    _mgReview: async function (cards, title) {
        cards = (cards || []).filter(function (c) { return c && c.cardID; });
        if (!cards.length) { showMessage("没有可复习的卡片", 1800); return; }
        this._mgClose();
        if (isMobile()) {
            await this._openCustomReview("manage", "", title || "闪卡复习", cards);
        } else {
            await this._openTabReview("manage", "", title || "闪卡复习", cards);
        }
    },

    /** 「开始复习」：优先复习选中的，没选就复习当前筛选里到期的 */
    _mgReviewDue: function () {
        var sel = this._mgSelRows();
        if (sel.length) { this._mgReview(sel, "复习 " + sel.length + " 张"); return; }
        var now = Date.now();
        var st = this._mg;
        var due = (st.view.length ? st.view : st.rows).filter(function (r) {
            return !r._gone && C.isDueCard(r, now);
        });
        if (!due.length) { showMessage("当前范围没有到期卡片", 2000); return; }
        this._mgReview(due, "复习到期 " + due.length + " 张");
    }
};
