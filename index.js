/**
 * 闪卡小助手（ZY）v28.0.4 —— 本文件由 build.js 从 src/ 模块打包生成，请勿直接修改！
 * 源码结构：src/main.js（入口/生命周期）、src/common.js（公共常量）、
 *           src/core/mode.js（模式探测）、src/core/api.js（Flashcard V2 接口层）、
 *           src/core/render.js（V2 渲染模型 → DOM）、
 *           src/data.js（拉卡统计）、src/review.js（复习面板）、src/manage.js（闪卡管理面板）、
 *           src/settings.js（设置/面包屑）、src/ui.js（悬浮球/筛选/Dock）、src/overdue.js（逾期重学）、
 *           src/conflicts.js（内核实体冲突兜底）、src/workspace.js（工作空间切换：胶囊/Alt+W）、
 *           src/make.js（制卡入口：Alt+K 命令 + 块图标菜单）
 * 改代码：改 src/ 下对应模块 → 在插件目录执行 node build.js → node --check index.js 验证
 *
 * 内核适配：思源 3.9 起闪卡底层换成 Flashcard V2，旧 /api/riff/* 退化为兼容投影层。
 *   探测：/api/flashcard/getMigrationStatus → Active/Preparing/LegacyDiverged 视为 V2。
 *   拉卡：previewReviewSet(returnCards) 全量 + 本地按范围过滤（不再逐文档打内核）。
 *   渲染：getRenderModel → references → getBlockDOMs（批量）→ 拼 HTML。
 *   评分：reviewCard（rating = again/hard/good/easy；不传 sessionID 故不受每日限额）。
 *   撤销：undoReview（真正的排期回滚，比旧版仅回退 UI 更正确）。
 *   旧内核（<3.9）自动走原 /api/riff 路径，行为不变。
 *
 * 悬浮球交互：
 *   单击 → 「选择复习范围」面板（只按标签选，支持置顶与拖动排序），已打开则收起
 *   选择 → 数据驱动复习（PC: 右侧页签；移动端: 自研全屏面板）
 *   Alt+F（PC）→ 复习当前打开的文档
 *   Alt+K（PC）→ 制卡：光标所在块 / 选中块一键做成「块闪卡」（块图标菜单也有一级入口）
 *   编辑器面包屑「复习当前文档」图标按钮（新版思源 3.8.2+ 的 addBreadcrumbButton 插件 API；旧版静默跳过）
 *   Dock 栏（左下，闪卡图标）→ 常驻「闪卡筛选」面板（与悬浮球同款筛选 UI，点选条目直接复习，Dock 保持开启）
 *   其他插件可调用 openReviewPanel() 切换复习面板（如「胶囊启动器」）
 *   插件设置（齿轮）可隐藏悬浮球 / 关闭面包屑复习按钮（只用胶囊启动器 / Alt+F 时开启）
 *
 * 复习数据全部来自官方内核 API（拉卡 / 评分 / 跳过），不模拟按键、不逆向官方 DOM。
 */

(function () {
    // ===== 由 build.js 生成的微型 CommonJS 加载器（模块体逐字嵌入，无任何改写） =====
    var __modules = {};
    __modules["./main"] = function (module, exports, require) {
/**
 * 闪卡小助手（ZY）v20.0.3 —— 插件入口：生命周期 + Alt+F 拦截 + 资源清理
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
        this._mg = null;         // 闪卡管理面板状态（打开时才建）
        this._review = null;     // 复习界面：页签 Custom 实例 / Dialog 实例 / 自研 div（极端兜底）
        this._cards = [];
        this._cardsData = null;  // 最近一次拉取的 cardsData（计数显示/更多操作更新用）
        this._cardType = "all";  // 当前复习范围类型：all / doc / docTree / notebook / deck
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
        this._pathCache = {};    // blockID → { names, text, title, mobileText }
        this._tagRowCache = {};  // blockID → [{ kind, name }]（统计条第三行的所属标签，60 秒过期）
        this._tagRowAt = 0;      // _tagRowCache 的建立时刻（过期时整体丢弃）
        this._flashTagNames = null;  // 闪卡标签 id → name（与 _tagRowCache 同寿命）
        this._tagMap = null;         // blockID → [标签名]（整轮预取的笔记标签）
        this._tagPrefetch = null;    // 进行中的预取 Promise（首卡渲染时懒触发）
        this._curPathEntry = null;  // 当前卡的路径 entry（resize 重算显示几级用）
        this._pathResizeFn = null;  // 路径行 resize 监听（PC）
        this._pathResizeRaf = 0;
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
        this._defaultTab = "tag";     // 筛选面板默认页签：deck 复习集 / source 文档 / tag 标签
        this._listDensity = "card";   // 列表密度：card 分组卡片（带进度条）/ compact 紧凑卡片（C-lite，压扁去进度条）
        this._hideZeroDue = false;    // 筛选列表只显示"有到期卡"的项（标签多时缩短列表）
        this._tagsCacheMs = 60;       // 标签统计缓存秒数；0 = 禁用缓存
        this._doneAction = "stay";    // 复习完成行为：stay 停留 / close 自动关闭
        this._reviewOpen = "split";   // 复习打开方式：split 右侧分屏（默认）/ tab 主区页签 / dialog 弹窗 / window 新窗口 / follow 跟随思源设置
        this._showBreadcrumb = true;  // 编辑器面包屑「复习当前文档」按钮（默认开启）
        this._breadcrumbBtn = false;  // 当前是否已注册面包屑按钮（去重用）
        this._breadcrumbScale = 2;    // 面包屑闪卡按钮放大倍数（1~4，0.5 步进；默认 2 倍）
        // 逾期超过「上次间隔 × N」的复习卡，打开复习时按重学处理（重置为新卡）；0 = 关闭。
        // ⚠️ 思源内核的评分改不了，这里只能物理重置（复习次数清零、不可撤销），
        // 与 IrReader 端「只改这一次的计算」不同。用户 2026-11-24 确认按 3 个周期开。
        this._overdueResetCycles = 3;
        this._collectDeckID = "";      // 复习时「加入复习集」上次用过的集合（记在 settings.json，做一键入口）
        this._adoptGuard = false;      // 「未归属卡一键加入」防递归（补完归属会重走一遍拉卡）
        this._bfPosReady = false;    // 面包屑位置修正是否已挂观察器 / 事件
        this._bfObservers = [];      // 各 .protyle-breadcrumb 的 childList 观察器
        this._bfObservedEls = [];
        this._bfProtyleFn = null;
        this._rateBusy = false;      // 评分/跳过进行中，防连点重复提交
        this._doneTimer = null;      // 复习完成自动关闭定时器
        // ===== 工作空间切换（胶囊 / 弹出列表 / Alt+W 面板）=====
        this._wsBusy = false;        // 切换进行中（重启前置位，防重复点击）
        this._wsMenuEl = null;       // 胶囊弹出层
        this._wsPaletteEl = null;    // Alt+W 命令面板
        this._wsPalItems = null;
        this._wsPalVis = null;
        this._wsPalSel = 0;
        this._wsBootEl = null;       // 「切换中」遮罩
        this._altWFn = null;
        this._wsItems = null;
        this._wsTopbarEl = null;     // 顶栏 ⇄ 入口（插件 addTopBar）
        this._session = { t0: 0, rated: 0, forgot: 0, newRated: 0, skipped: 0 };
        this._history = [];          // 本次复习操作栈（撤销上一步）
        var self = this;
        this.addTab({
            type: TAB_TYPE,
            init: function() {
                // this = Custom 页签实例（含 element / data）；建面板的活统一交给 _mountReviewHost，
                // 这样「换范围时复用同一页签」也能走同一条路径（见 review.js _openTabReview）
                self._mountReviewHost(this);
            },
            destroy: function() {
                if (self._doneTimer) { clearTimeout(self._doneTimer); self._doneTimer = null; }
                self._unbindKeys();
                self._unbindPathResize();
                self._curPathEntry = null;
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

        // PC 端：Alt+W 唤出「工作空间切换」命令面板（桌面端才绑）
        this._bindAltW();

        // 制卡入口：命令「制卡（块闪卡）」默认 Alt+K + 块图标菜单一级入口
        this._bindMakeCard();

        // 内核实体冲突（同步/迁移遗留）兜底：冲突会让所有闪卡 API 报错，这里统一弹窗解决
        this._initConflictWatch();

        // 注：插件设置面板（SDK Setting 组件）改在 onLayoutReady 读取存档后再构建，
        // 这样开面板时各控件回显的是已保存的值，而不是默认值
    }


    async onLayoutReady() {
        await this._loadSettings();   // 先读设置（决定是否建球/面包屑按钮），再排建球
        await this._loadNotes();      // 卡片点评（复习页「点评」右下角工具行用）
        this._initSetting();          // 读档后再构建设置面板，控件回显已保存的值
        this._applyBreadcrumbBtn();   // 依「编辑器面包屑显示复习按钮」开关注册/移除（含位置观察）
        this._applyBreadcrumbScale(); // 应用面包屑闪卡按钮放大倍数
        // 顶栏 ⇄ 入口：挂上后头栏胶囊自动退回普通标题；挂不上则保留胶囊兜底
        this._wsMountTopbar();
        var s0 = this;
        setTimeout(function () { if (s0._wsMountTopbar()) { s0._wsPlaceTopbar(); } }, 1500);
        var s = this;
        this._tid = setTimeout(function() { s._mk(); }, 500);
        // 空闲时预热工作空间列表（胶囊要显示当前空间名，列表里当前项靠 closed 标记兜底判定）
        this._wsWarm();
        // 空闲时预热标签统计，第一次打开筛选面板可走缓存
        this._warmTid = setTimeout(function() { s._fetchTags(); }, 800);
    }


    onunload() { this._cleanup(); }

    uninstall() { this._cleanup(); }

    // ==================== 设置（持久化到 settings.json） ====================

    /** 读取存档。文件不存在或损坏时回退默认值 */

    _cleanup() {
        clearTimeout(this._tid);
        // 悬浮球最优先摘除：后面任一步清理抛错也不会把球留在页面上（移动端会叠出多个球）
        if (this._ball) { this._ball.remove(); this._ball = null; }
        if (this._disposeConflictWatch) { this._disposeConflictWatch(); }
        if (this._warmTid) { clearTimeout(this._warmTid); this._warmTid = 0; }
        if (this._longTimer) { clearTimeout(this._longTimer); this._longTimer = null; }
        this._teardownBreadcrumbPos();
        if (this._doneTimer) { clearTimeout(this._doneTimer); this._doneTimer = null; }
        this._unbindOutsideClick();
        if (this._escFn) { document.removeEventListener("keydown", this._escFn); this._escFn = null; }
        this._unbindKeys();
        this._unbindAltF();
        this._unbindAltW();
        this._unbindMakeCard();
        if (this._wsTopbarEl) {
            try { if (typeof this.removeTopBar === "function") { this.removeTopBar("fqa-ws"); } } catch (e) { /* ignore */ }
            if (this._wsTopbarEl.parentNode) { this._wsTopbarEl.parentNode.removeChild(this._wsTopbarEl); }
            this._wsTopbarEl = null;
        }
        this._wsCloseMenu();
        this._wsClosePalette();
        this._closeDocScopeMenu();
        this._wsHideBoot();
        if (this._review) { this._closeReview(); }
        if (this._panel) { this._panel.remove(); this._panel = null; }
        this._dock = null;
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

// 其余方法（data / review / manage / settings / ui / overdue / workspace 等模块）挂到原型上，行为与类内定义完全一致
Object.assign(FlashcardPc.prototype,
    require("./data"),
    require("./review"),
    require("./manage"),
    require("./settings"),
    require("./overdue"),
    require("./conflicts"),
    require("./workspace"),
    require("./make"),
    require("./ui")
);

module.exports = FlashcardPc;

    };
    __modules["./common"] = function (module, exports, require) {
/**
 * 闪卡小助手（ZY）v20.0.3 —— 公共常量与工具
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
var NOTES_PATH = "/data/storage/petal/siyuan-flashcard-zy/notes.json";   // 卡片点评（按 cardID 索引）
var TAB_TYPE = "fqa-review";        // 复习页签类型（实际注册名为 this.name + TAB_TYPE）
var API_CONCURRENCY = isMobile() ? 4 : 8;   // 逐文档拉卡/统计并发上限（PC 本地内核可更高；移动端保守）
var SQL_IN_CHUNK = 400;             // 标签文档卡数 SQL 的 IN 分片，避免超长语句

// ==================== 时间口径（与官方前端逐条对齐）====================
// 官方对应实现：app/src/card/flashcardV2Session.ts 的 nextLocalDay、
// flashcardV2Calendar.ts 的 flashcardV2ReviewDay / flashcardV2DueAfterDays。
// 关键点：凡是「一天」都走日历换算（setHours / setDate），**不用 +86400000**，
// 否则跨月、跨年、夏令时都会偏（86400000 只在不涉及时区边界时成立）。

/** 下一个本地复习日界（本地次日 0 点）——评分时的 buryUntil 用它 */
function nextLocalDay(ts) {
    var d = new Date(ts === undefined ? Date.now() : ts);
    d.setHours(24, 0, 0, 0);
    return d.getTime();
}

/** 本地复习日起点（今日 0 点） */
function localDayStart(ts) {
    var d = new Date(ts === undefined ? Date.now() : ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
}

/**
 * 「N 天后到期」的绝对时刻，官方 flashcardV2DueAfterDays 的移植：
 * 按本地日历加天数并清零秒（保留当前时分），不是 now + N×86400000。
 */
function dueAfterDays(now, days) {
    var d = new Date(now === undefined ? Date.now() : now);
    d.setDate(d.getDate() + Number(days || 0));
    d.setSeconds(0, 0);
    return d.getTime();
}

/**
 * 思源「设置 → 闪卡 → 默认打开方式」。
 * 0 弹窗，1 新页签，2 右侧分屏，3 新窗口。缺省与旧版一样走弹窗。
 */
function reviewHostKind() {
    var n = 0;
    try {
        if (typeof window !== "undefined" && window.siyuan && window.siyuan.config &&
            window.siyuan.config.flashcard && typeof window.siyuan.config.flashcard.openMode === "number") {
            n = window.siyuan.config.flashcard.openMode;
        }
    } catch (e) { /* 配置还没挂上时按弹窗 */ }
    if (n === 1) return "tab";
    if (n === 2) return "split";
    if (n === 3) return "window";
    return "dialog";
}

/**
 * 此刻「可复习的到期卡」——口径对齐内核 CardSearchResult.isStudyEligible + Due <= now：
 * 暂停、埋藏未到期、优先级为 paused、待编辑、卡源已失效，都不算到期。
 * 插件自己的队列与各项计数必须走这一条，否则会列出/统计到内核根本不让评的卡
 * （评分时会报 "flashcard is no longer eligible for normal review"）。
 */
function isDueCard(card, now) {
    if (!card) return false;
    var t = now === undefined ? Date.now() : now;
    if (card.suspended) return false;
    if ((card.buriedUntil || 0) > t) return false;
    if (card.effectivePriority === "paused") return false;
    if (card.editLater) return false;
    if (card.generationStatus && card.generationStatus !== "active") return false;
    return (Number(card.due) || 0) <= t;
}

module.exports = {
    isMobile: isMobile,
    SZ: SZ,
    BALL_Z: BALL_Z,
    QUICK_DECK_ID: QUICK_DECK_ID,
    PINNED_PATH: PINNED_PATH,
    SETTINGS_PATH: SETTINGS_PATH,
    NOTES_PATH: NOTES_PATH,
    TAB_TYPE: TAB_TYPE,
    API_CONCURRENCY: API_CONCURRENCY,
    SQL_IN_CHUNK: SQL_IN_CHUNK,
    nextLocalDay: nextLocalDay,
    localDayStart: localDayStart,
    dueAfterDays: dueAfterDays,
    isDueCard: isDueCard,
    reviewHostKind: reviewHostKind
};

    };
    __modules["./data"] = function (module, exports, require) {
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

    };
    __modules["./core/mode"] = function (module, exports, require) {
/**
 * 闪卡小助手（ZY）v21 —— 内核闪卡模式探测
 *
 * 思源 3.9 起闪卡底层换成 Flashcard V2，旧 /api/riff/* 变成兼容投影层。
 * 判断依据只有 /api/flashcard/getMigrationStatus 的 state，**绝不用版本号**：
 *   · Active / Preparing / LegacyDiverged → V2 是权威存储（内核 isFlashcardV2AuthorityState）
 *   · Legacy（或接口不存在）→ 旧存储
 *
 * 缓存 60s：迁移由内核在启动加载闪卡时自动执行，插件运行期间状态极少变化；
 * 真变了（用户切回旧版）重载插件即可。
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;

var TTL_MS = 60 * 1000;
var V2_STATES = { Active: 1, Preparing: 1, LegacyDiverged: 1 };

var cache = { mode: "", at: 0, inflight: null };

function normalize(state) {
    return V2_STATES[state] ? "v2" : "legacy";
}

module.exports = {
    V2: "v2",
    LEGACY: "legacy",

    /**
     * @param {boolean} force 忽略缓存
     * @return {Promise<string>} "v2" | "legacy"
     */
    get: async function (force) {
        var now = Date.now();
        if (!force && cache.mode && now - cache.at < TTL_MS) return cache.mode;
        if (cache.inflight) return cache.inflight;

        var p = (async function () {
            var mode = "legacy";
            try {
                var res = await fetchSyncPost("/api/flashcard/getMigrationStatus", {});
                if (res && res.code === 0 && res.data) {
                    mode = normalize(res.data.state);
                }
            } catch (e) {
                // 3.9 以前没有该接口：fetchSyncPost 会 reject 或返回 code!==0，按旧存储处理
                mode = "legacy";
            }
            cache = { mode: mode, at: Date.now(), inflight: null };
            return mode;
        })();

        cache.inflight = p;
        return p;
    },

    isV2: async function (force) {
        return (await this.get(force)) === "v2";
    },

    /** 迁移状态原始值，供设置在需要时展示（Active / Legacy / ...） */
    rawState: async function () {
        try {
            var res = await fetchSyncPost("/api/flashcard/getMigrationStatus", {});
            if (res && res.code === 0 && res.data) return res.data.state || "";
        } catch (e) { /* 旧内核无此接口 */ }
        return "";
    },

    invalidate: function () {
        cache = { mode: "", at: 0, inflight: null };
    }
};

    };
    __modules["./core/api"] = function (module, exports, require) {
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

    };
    __modules["./review"] = function (module, exports, require) {
/**
 * 闪卡小助手（ZY）v20.0.3 —— 复习面板：页签/Dialog/移动端全屏三形态兜底链、卡片渲染与挖空遮盖、评分与卡片管理、打卡统计、原生 openCardByData 探测接管
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;
var showMessage = require("siyuan").showMessage;
var openTab = require("siyuan").openTab;
var openWindow = require("siyuan").openWindow;
var openMobileFileById = require("siyuan").openMobileFileById;   // 移动端块级定位（openTab 在移动端为空操作）
var getAllTabs = require("siyuan").getAllTabs;
var Dialog = require("siyuan").Dialog;
var Menu = require("siyuan").Menu;
var C = require("./common");
var MODE = require("./core/mode");
var api = require("./core/api");
var RENDER = require("./core/render");
var PAINT = require("./core/paint");
var ANSWER = require("./core/answer");
var isMobile = C.isMobile;
var QUICK_DECK_ID = C.QUICK_DECK_ID;
var TAB_TYPE = C.TAB_TYPE;

// 旗标颜色：对齐原生 app/src/card/flashcardV2Flag.ts 的 flashcardV2FlagColors（索引 0 = 无旗标）
var FLAG_COLORS = ["", "#d14343", "#d97706", "#2f9e44", "#3b82f6", "#8b5cf6", "#0891b2", "#db2777"];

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
                // 原生界面路径也要先做逾期按重学：openCardByData 直接用这份 cardsData 渲染，
                // 重置后本地对象与服务端一致，进去看到的就是新卡（漏了这一步 = 该功能对
                // 「全部闪卡 / 选笔记本」入口完全无效，2026-11-24 用户报障即此）
                var resetN = await this._applyOverdueReset(cardsData);
                try {
                    await ocbd(this.app, cardsData, "all", "", "全部闪卡");
                    await this._delay(500);
                    if (this._hasFlashcardPanel()) {
                        // 原生面板会盖住重置时的提示，这里补一条，让用户知道发生了什么
                        if (resetN > 0) { showMessage("已按重学处理 " + resetN + " 张逾期卡（复习次数已清零）", 3000); }
                        return;
                    }
                } catch (e) { /* 打开失败，落入数据驱动路径 */ }
            } else {
                // 空队列：先看有没有「制了卡没挂复习集」的，有就问一句（否则 _openCustomReview 里还会再问一次）
                var adoptedAll = this._adoptGuard ? false : await this._tryAdoptUnassigned("all", "");
                if (!adoptedAll) { showMessage("没有待复习的闪卡", 3000); return; }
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
                // 同 _openAllNative：原生路径先做逾期按重学
                var resetN = await this._applyOverdueReset(cardsData);
                try {
                    await ocbd(this.app, cardsData, "notebook", nb.id, nb.name);
                    await this._delay(500);
                    if (this._hasFlashcardPanel()) {
                        if (resetN > 0) { showMessage("已按重学处理 " + resetN + " 张逾期卡（复习次数已清零）", 3000); }
                        else { showMessage("已打开「" + nb.name + "」复习", 2000); }
                        return true;
                    }
                } catch (e) { /* 打开失败，落入数据驱动路径 */ }
            } else {
                // 同 _openAllNative：空队列先问要不要把未归属卡收进来
                var adoptedNb = this._adoptGuard ? false : await this._tryAdoptUnassigned("notebook", nb.id);
                if (!adoptedNb) { showMessage("没有待复习的闪卡", 3000); return true; }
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

    /**
     * @param presetCards 可选：直接指定要复习的卡（闪卡管理面板「复习选中」用）。
     *   给数组时跳过范围拉取与逾期重学——用户明确点了哪几张就复习哪几张。
     */
    _prepareReviewData: async function (cardType, id, presetCards, opts) {
        // 补归属后重走一遍时不能先 _closeReview()：上一步刚关过，这里再关一次会把
        // 刚弹完「加入并复习」的用户界面状态又清一遍（且对 UI 无意义）。保留原行为，
        // 仅在 _adoptGuard 为真时跳过（那是同一次打开动作的续跑，不是新的一次打开）。
        // opts.keepHost：换范围时复用已有的复习页签（右侧分屏），别把那一栏关掉再开。
        var keepHost = !!(opts && opts.keepHost);
        if (keepHost) {
            this._resetReviewRuntime();      // 只清运行时状态（朗读 / 自动评分 / 定时器 / 键盘），面板留着
            // 拉新数据这段空窗里旧范围的卡还在屏幕上：先压暗并挡住点击，别让人误评上一张旧卡
            var oldRv = (this._review && this._review.element) ? this._review.element.querySelector(".fqa-review") : null;
            if (oldRv) { oldRv.style.pointerEvents = "none"; oldRv.style.opacity = "0.5"; }
        } else if (!this._adoptGuard) {
            this._closeReview();
        }

        // 保证页面上只有一个 .card__main（统计定位准确）
        await this._purgeFlashcardUI();

        if (presetCards && presetCards.length) {
            var list = presetCards.filter(function (c) { return c && c.cardID; });
            if (!list.length) { showMessage("没有可复习的卡片", 2000); return false; }
            var newCnt = 0;
            list.forEach(function (c) { if (c.state === 0) { newCnt++; } });
            this._cardsData = {
                cards: list,
                unreviewedCount: list.length,
                unreviewedNewCardCount: newCnt,
                unreviewedOldCardCount: list.length - newCnt
            };
            this._cards = list;
            this._cardType = cardType;
            this._cardID = id;
            this._idx = 0;
            this._resetSession();
            return true;
        }

        // 数据驱动拉卡（官方内核 API，不模拟任何 UI）
        var cardsData = await this._fetchCards(cardType, id);
        if (!cardsData || !cardsData.cards || !cardsData.cards.length) {
            var susp = (cardsData && cardsData.suspendedCount) ? cardsData.suspendedCount : 0;
            var buriedCnt = (cardsData && cardsData.buriedCount) ? cardsData.buriedCount : 0;
            // 空队列先查「制了卡但没挂复习集」：思源 3.9-beta 的块闪卡只写卡不写归属，
            // 这类卡在任何 previewReviewSet 里都看不到（详见 data.js _v2UnassignedRaw）。
            // 有就直接问一句要不要收进来，别让用户对着空面板猜。
            // _adoptGuard 防递归：补完归属会重走一遍本函数，那一遍不再问。
            var adopted = this._adoptGuard ? false : await this._tryAdoptUnassigned(cardType, id);
            if (adopted) {
                this._adoptGuard = true;
                try { return await this._prepareReviewData(cardType, id, presetCards); }
                finally { this._adoptGuard = false; }
            }
            // 空队列时把「被暂停 / 被埋藏」的张数一并说清，避免用户以为卡丢了
            var aside = [];
            if (susp) { aside.push(susp + " 张已暂停，需在思源原生闪卡面板里恢复"); }
            if (buriedCnt) { aside.push(buriedCnt + " 张已被埋藏，下个复习日自动出现"); }
            showMessage("没有待复习的闪卡" +
                (aside.length ? "（本范围内另有 " + aside.join("；") + "）" : ""), 4200);
            return false;
        }

        // 广播 updateCards：让统计 / 排序类插件拿到与原生一致的数据源（跳过自身，避免递归）
        cardsData = await this._broadcastCardsData(cardsData);
        if (!cardsData || !cardsData.cards || !cardsData.cards.length) {
            showMessage("没有待复习的闪卡", 3000);
            return false;
        }

        // 逾期按重学（设置项，默认 3 个周期；0 = 关闭）。思源内核的评分改不了，
        // 只能在这里把极端逾期的卡重置成新卡，详见 overdue.js 顶部说明。
        await this._applyOverdueReset(cardsData);

        this._cardsData = cardsData;
        this._cards = cardsData.cards || [];
        this._cardType = cardType;
        this._cardID = id;
        this._idx = 0;
        this._resetSession();
        return true;
    },

    /**
     * 队列为空时的兜底：本范围内有「制了卡但没挂复习集」的卡，就问一句要不要收进来。
     *
     * 背景（2026-12-04 实测）：思源 3.9-beta 的「块闪卡 / 快速制卡」只写
     * cardSourceRef / cardSource / card / reviewState，**不写 reviewSetMembership**，
     * 而内核 previewReviewSet 只返回属于该集合的卡 —— 结果卡在库、面板却说没有。
     * 这里主动把差集捞出来，用户点「加入」即补上归属，随后重走一遍拉卡。
     *
     * 只在 all / notebook / doc / docTree / tag 范围生效；deck 走自己的取卡路径
     * （内置「全部」集合的队列已把未归属卡并入，自定义集合与未归属卡无关）。
     * @return {Promise<boolean>} true = 已经补上归属，调用方应重新拉卡
     */
    _tryAdoptUnassigned: async function (cardType, id) {
        // 同一次打开动作里可能连着问两遍（原生路径判空 → 落回自研路径又判空），
        // 20 秒内同一范围只问一次；用户点「暂不」后不会再被追着问。
        var key = cardType + "|" + (id || "");
        var now = Date.now();
        if (this._adoptAsked && this._adoptAsked[key] && now - this._adoptAsked[key] < 20000) {
            return false;
        }
        var list;
        try {
            list = await this._v2UnassignedCards(cardType, id);
        } catch (e) {
            return false;
        }
        if (!list || !list.length) return false;

        var set = await this._defaultReviewSetForAdopt();
        if (!set) return false;   // 一个复习集都没有：无处可挂，保持原提示

        if (!this._adoptAsked) { this._adoptAsked = {}; }
        this._adoptAsked[key] = now;

        var self = this;
        return new Promise(function (resolve) {
            var dlg;
            try {
                dlg = new Dialog({
                    title: "有卡没进复习队列",
                    width: isMobile() ? "92vw" : "440px",
                    content: '<div class="b3-dialog__content"><div class="b3-label__text">' +
                        '本范围内有 <b>' + list.length + '</b> 张闪卡没加入任何复习集（思源新版制卡只写卡、不写归属），' +
                        '所以复习队列里看不到。<br>加入「' + self._esc(set.name || set.id) + '」后即可正常复习。' +
                        '</div></div>' +
                        '<div class="b3-dialog__action">' +
                            '<button class="b3-button b3-button--cancel" id="fqa-adopt-no">暂不</button>' +
                            '<div class="fn__space"></div>' +
                            '<button class="b3-button b3-button--text" id="fqa-adopt-yes">加入并复习</button>' +
                        '</div>'
                });
                dlg.element.classList.add("fqa-dialog");
            } catch (e) {
                resolve(false);
                return;
            }
            dlg.element.querySelector("#fqa-adopt-no").addEventListener("click", function () {
                dlg.destroy();
                resolve(false);
            });
            dlg.element.querySelector("#fqa-adopt-yes").addEventListener("click", async function () {
                dlg.destroy();
                var n = await self._adoptUnassigned(list, set);
                if (n > 0) {
                    showMessage("已加入「" + (set.name || set.id) + "」" + n + " 张，正在打开复习", 2000);
                    resolve(true);
                } else {
                    showMessage("加入失败，可到「闪卡管理」面板手动加入复习集", 3200);
                    resolve(false);
                }
            });
        });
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

    /** 头栏标题：范围用图标；PC 显示图标+名称；移动端由 CSS 隐藏整块（进度区留空间） */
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
        else if (kind === "docTree") icon = "📂";
        else if (kind === "notebook") icon = "📄";
        else if (kind === "deck") icon = "📦";
        else if (kind === "manage") icon = "📋";
        else if (kind === "all") icon = "🗂️";

        var tip = title;
        if (kind === "tag") tip = "标签：" + title;
        else if (kind === "doc") tip = (title && title !== "当前文档") ? ("从当前文档复习：" + title) : "从当前文档复习";
        else if (kind === "docTree") tip = "含子文档复习：" + title;
        else if (kind === "notebook") tip = "文档：" + title;
        else if (kind === "deck") tip = "卡包：" + title;

        if (isMobile()) {
            titleEl.innerHTML = "";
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
                        '<span class="fqa-review-new fn__none">新卡</span>' +
                        '<span class="fqa-review-tags"></span>' +
                        '<span class="fqa-review-flag fn__none"></span>' +
                        '<span class="fqa-review-meta fn__none"></span>' +
                        '<span class="fqa-review-progress"></span>' +
                    '</div>' +
                    '<div class="fqa-review-head-actions">' +
                        '<button class="fqa-review-act fqa-m-act-suspend fn__none" title="暂停复习，直到手动恢复"><svg viewBox="0 0 24 24" width="14" height="14"><use xlink:href="#iconPause"></use></svg></button>' +
                        '<button class="fqa-review-act fqa-m-act-reset" title="重置"><svg viewBox="0 0 24 24" width="14" height="14"><use xlink:href="#iconUndo"></use></svg></button>' +
                        '<button class="fqa-review-act fqa-m-act-due" title="设置到期时间"><svg viewBox="0 0 24 24" width="14" height="14"><use xlink:href="#iconClock"></use></svg></button>' +
                        '<button class="fqa-review-act fqa-review-act--danger fqa-m-act-del" title="删除闪卡"><svg viewBox="0 0 24 24" width="14" height="14"><use xlink:href="#iconTrashcan"></use></svg></button>' +
                        '<button class="fqa-review-nb" title="筛选"><svg viewBox="0 0 24 24" width="14" height="14"><use xlink:href="#iconFilter"></use></svg></button>' +
                        '<button class="fqa-review-collect fn__none" title="加入复习集"><svg viewBox="0 0 24 24" width="14" height="14"><use xlink:href="#iconInbox"></use></svg></button>' +
                        '<button class="fqa-review-refresh" title="刷新（重新拉取当前范围）"><svg viewBox="0 0 24 24" width="14" height="14"><use xlink:href="#iconRefresh"></use></svg></button>' +
                        '<button class="fqa-review-end fn__none" title="结束本次复习（关闭复习面板 / 页签）"><span>结束</span></button>' +
                        '<button class="fqa-review-close" title="关闭">✕</button>' +
                    '</div>' +
                '</div>' +
                // 第二行：卡片操作条（原 ⋯ 菜单摊开）。随当前卡同步显隐，完成页整行收起
                '<div class="fqa-review-ops fn__none">' +
                    '<button class="fqa-op" data-op="edit" title="稍后编辑"><svg viewBox="0 0 24 24" width="13" height="13"><use xlink:href="#iconEdit"></use></svg><span>稍后编辑</span></button>' +
                    '<button class="fqa-op" data-op="suspend" title="暂停复习，直到手动恢复"><svg viewBox="0 0 24 24" width="13" height="13"><use xlink:href="#iconPause"></use></svg><span>暂停</span></button>' +
                    '<button class="fqa-op" data-op="reset" title="重置（不可撤销）"><svg viewBox="0 0 24 24" width="13" height="13"><use xlink:href="#iconUndo"></use></svg><span>重置</span></button>' +
                    '<button class="fqa-op" data-op="flag" title="旗标"><svg viewBox="0 0 24 24" width="13" height="13"><use xlink:href="#iconBookmark"></use></svg><span>旗标</span></button>' +
                    '<button class="fqa-op fqa-op--danger" data-op="del" title="删除闪卡"><svg viewBox="0 0 24 24" width="13" height="13"><use xlink:href="#iconTrashcan"></use></svg><span>删除</span></button>' +
                '</div>' +
                '<div class="fqa-review-body fn__flex-1">' +
                '<div class="card__main fn__flex-1 fqa-card-main">' +
                    '<div class="fqa-stats" title="打卡统计（点击定位到该闪卡所在位置）">' +
                        '<div class="fqa-stats__stats">' +
                            '<span class="fqa-stats__empty">点击「显示答案」查看</span>' +
                        '</div>' +
                        '<div class="fqa-stats__path"><span class="fqa-stats__path-text"></span></div>' +
                        '<div class="fqa-stats__tags"></div>' +
                    '</div>' +
                    '<div class="card__block fn__flex-1" data-type="render"></div>' +
                    '<div class="fqa-review-foot-inner">' +
                        '<div class="fqa-actions-before">' +
                            '<div class="fqa-tool-row">' +
                                '<button class="fqa-mini fqa-tool-bury" title="明天再学（把这张卡埋藏到明天）">' +
                                    '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M20.7 14.3A8.6 8.6 0 0 1 9.7 3.3 8.6 8.6 0 1 0 20.7 14.3z"/></svg>' +
                                    '<span>明天再学</span>' +
                                '</button>' +
                                '<button class="fqa-mini fqa-mini-nav fqa-btn-later" title="放到最后（把这张卡放到本轮最后）">放到最后</button>' +
                                '<button class="fqa-mini fqa-mini-nav fqa-review-outline" type="button" title="大纲" aria-pressed="false">' +
                                    '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M4 6.2h16v1.8H4V6.2zm0 4.9h10.5v1.8H4v-1.8zm0 4.9h16v1.8H4v-1.8z"/></svg>' +
                                    '<span>大纲</span>' +
                                '</button>' +
                                '<button class="fqa-mini fqa-tool-tag" title="标签 - 闪卡">' +
                                    '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" d="M4 5.5A1.5 1.5 0 0 1 5.5 4h5.1c.4 0 .78.16 1.06.44l8.1 8.1c.6.6.6 1.55 0 2.15l-5.07 5.07a1.52 1.52 0 0 1-2.15 0l-8.1-8.1A1.5 1.5 0 0 1 4 10.6V5.5z"/><circle cx="8.1" cy="8.1" r="1.35" fill="currentColor"/></svg>' +
                                    '<span>标签</span>' +
                                '</button>' +
                            '</div>' +
                            '<div class="fqa-reveal-row">' +
                                '<button class="fqa-mini fqa-mini-nav fqa-btn-prev" data-type="-2" title="' + (isMobile() ? "撤销上一步" : "撤销上一步 (p/q)") + '">← 上一步</button>' +
                                '<button class="fqa-btn fqa-btn-reveal">显示答案</button>' +
                                '<button class="fqa-mini fqa-mini-nav fqa-btn-skip" title="本轮不再出现，不评分">本轮跳过</button>' +
                            '</div>' +
                            '<div class="fqa-done-row fn__none">' +
                                '<button class="fqa-btn fqa-btn-prev" data-type="-2" title="撤销上一步">← 上一步</button>' +
                                '<button class="fqa-btn fqa-btn-weak fn__none" type="button">再练薄弱卡片</button>' +
                                '<button class="fqa-btn fqa-btn-finish" title="结束本次复习（关闭复习面板 / 页签）">结束</button>' +
                            '</div>' +
                            '<div class="fqa-wait-row fn__none">' +
                                '<button class="fqa-btn fqa-btn-ahead" type="button">提前作答</button>' +
                                '<button class="fqa-btn fqa-btn-finish" type="button">结束</button>' +
                            '</div>' +
                        '</div>' +
                        '<div class="fqa-actions-after fn__none">' +
                            '<div class="fqa-tool-row">' +
                                '<button class="fqa-mini fqa-tool-bury" title="明天再学（把这张卡埋藏到明天）">' +
                                    '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M20.7 14.3A8.6 8.6 0 0 1 9.7 3.3 8.6 8.6 0 1 0 20.7 14.3z"/></svg>' +
                                    '<span class="fqa-tl">明天<span class="fqa-tl2">再学</span></span>' +
                                '</button>' +
                                '<button class="fqa-mini fqa-mini-nav fqa-btn-later" title="放到最后（把这张卡放到本轮最后）"><span class="fqa-tl">放到<span class="fqa-tl2">最后</span></span></button>' +
                                '<button class="fqa-mini fqa-mini-nav fqa-review-outline" type="button" title="大纲" aria-pressed="false">' +
                                    '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M4 6.2h16v1.8H4V6.2zm0 4.9h10.5v1.8H4v-1.8zm0 4.9h16v1.8H4v-1.8z"/></svg>' +
                                    '<span>大纲</span>' +
                                '</button>' +
                                '<button class="fqa-mini fqa-tool-tag" title="标签 - 闪卡">' +
                                    '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" d="M4 5.5A1.5 1.5 0 0 1 5.5 4h5.1c.4 0 .78.16 1.06.44l8.1 8.1c.6.6.6 1.55 0 2.15l-5.07 5.07a1.52 1.52 0 0 1-2.15 0l-8.1-8.1A1.5 1.5 0 0 1 4 10.6V5.5z"/><circle cx="8.1" cy="8.1" r="1.35" fill="currentColor"/></svg>' +
                                    '<span>标签</span>' +
                                '</button>' +
                                '<button class="fqa-mini fqa-mini-nav fqa-btn-prev fqa-m-only" data-type="-2" title="撤销上一步"><span class="fqa-tl"><span class="fqa-prev-arrow">←</span><span class="fqa-tl2">上一步</span></span></button>' +
                                '<button class="fqa-mini fqa-mini-nav fqa-btn-skip fqa-m-only" title="本轮不再出现，不评分"><span class="fqa-tl">本轮<span class="fqa-tl2">跳过</span></span></button>' +
                                '<button class="fqa-mini fqa-tool-note" title="记下你对这张卡的想法">' +
                                    '<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" d="M4.5 19.5h4L19 9a2.12 2.12 0 0 0-3-3L5.5 16.5v3z"/><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" d="M14.6 6.4l3 3"/></svg>' +
                                    '<span>点评</span>' +
                                '</button>' +
                            '</div>' +
                            '<div class="fqa-rate-row">' +
                                '<button class="fqa-mini fqa-mini-nav fqa-btn-prev" data-type="-2" title="' + (isMobile() ? "撤销上一步" : "撤销上一步 (p/q)") + '">← 上一步</button>' +
                                '<button class="fqa-btn fqa-rate fqa-rate-1" data-type="1"></button>' +
                                '<button class="fqa-btn fqa-rate fqa-rate-2" data-type="2"></button>' +
                                '<button class="fqa-btn fqa-rate fqa-rate-3" data-type="3"></button>' +
                                '<button class="fqa-btn fqa-rate fqa-rate-4" data-type="4"></button>' +
                                '<button class="fqa-mini fqa-mini-nav fqa-btn-skip" title="本轮不再出现，不评分">本轮跳过</button>' +
                            '</div>' +
                        '</div>' +
                    '</div>' +
                '</div>' +
                '<aside class="fqa-outline fn__none">' +
                    '<p class="fqa-outline-h">大纲</p>' +
                    '<div class="fqa-outline-list"></div>' +
                '</aside>' +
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
        reviewEl.querySelectorAll(".fqa-review-outline").forEach(function (outlineBtn) {
            outlineBtn.addEventListener("click", function (e) {
                e.stopPropagation();
                self._toggleOutline(reviewEl);
            });
        });
        reviewEl.querySelector(".fqa-review-nb").addEventListener("click", function(e) {
            e.stopPropagation();
            self._openFilterMenu();
        });
        reviewEl.querySelector(".fqa-review-collect").addEventListener("click", function(e) {
            e.stopPropagation();
            self._openCollectMenu();
        });
        // 工具行（答案前 / 后各一套）：明天再学（埋藏）/ 标签（V2 卡专属）
        reviewEl.querySelectorAll(".fqa-tool-bury").forEach(function(btn) {
            btn.addEventListener("click", function(e) {
                e.stopPropagation();
                var card = self._cards[self._idx];
                if (card && card._v2) { self._v2Bury(card); }
            });
        });
        reviewEl.querySelectorAll(".fqa-tool-tag").forEach(function(btn) {
            btn.addEventListener("click", function(e) {
                e.stopPropagation();
                var card = self._cards[self._idx];
                if (card && card._v2) { self._v2OpenTagPicker(card, "card"); }
            });
        });
        // 点评：答案已显示阶段才出现，点开直接在答案下方展开输入框（不弹 Dialog 遮住卡片）
        var noteToolBtn = reviewEl.querySelector(".fqa-tool-note");
        if (noteToolBtn) {
            noteToolBtn.addEventListener("click", function(e) {
                e.stopPropagation();
                var card = self._cards[self._idx];
                if (card && card._v2) {
                    self._clearAutoRate();
                    self._renderNote(card, reviewEl, true);
                }
            });
        }
        reviewEl.querySelector(".fqa-review-refresh").addEventListener("click", function(e) {
            e.stopPropagation();
            self._refreshReview();
        });
        // 顶栏「结束」（v30.6.9：从第二行操作条挪来，与刷新同组）：直接关掉复习面板 / 页签
        var headEnd = reviewEl.querySelector(".fqa-review-end");
        if (headEnd) {
            headEnd.addEventListener("click", function(e) {
                e.stopPropagation();
                self._closeReview();
            });
        }
        reviewEl.querySelector(".fqa-btn-reveal").addEventListener("click", function() {
            self._reveal();
        });
        // 完成页的「结束」：直接关掉复习面板 / 页签（等价于右上角 ✕）
        reviewEl.querySelectorAll(".fqa-btn-finish").forEach(function (finishBtn) {
            finishBtn.addEventListener("click", function () {
                self._closeReview();
            });
        });
        reviewEl.querySelectorAll(".fqa-btn-skip").forEach(function (btn) {
            btn.addEventListener("click", function () { self._skipRound(); });
        });
        var outlineList = reviewEl.querySelector(".fqa-outline-list");
        if (outlineList) {
            outlineList.addEventListener("click", function (e) {
                var btn = e.target && e.target.closest ? e.target.closest(".fqa-outline-item") : null;
                if (!btn || btn.disabled) return;
                var id = btn.getAttribute("data-bid");
                if (!id || !/^[0-9a-zA-Z\-]+$/.test(id)) return;
                var block = reviewEl.querySelector(".card__block");
                var node = block && block.querySelector('[data-node-id="' + id + '"]');
                if (node && node.getClientRects && node.getClientRects().length && node.scrollIntoView) {
                    node.scrollIntoView({ block: "nearest" });
                    return;
                }
                self._focusBlock(id);
            });
        }
        var aheadBtn = reviewEl.querySelector(".fqa-btn-ahead");
        if (aheadBtn) {
            aheadBtn.addEventListener("click", function () { self._answerAhead(); });
        }
        var weakBtn = reviewEl.querySelector(".fqa-btn-weak");
        if (weakBtn) {
            weakBtn.addEventListener("click", function () { self._startWeakRound(); });
        }
        var curCard = function () { return (self._cards && self._idx < self._cards.length) ? self._cards[self._idx] : null; };

        // 移动端头栏的卡片管理按钮（PC 隐藏，PC 走第二行操作条）：移动端行为保持 v26 原样
        var mSuspend = reviewEl.querySelector(".fqa-m-act-suspend");
        if (mSuspend) {
            mSuspend.addEventListener("click", function (e) {
                e.stopPropagation();
                var c = curCard();
                if (c && c._v2) { self._v2Suspend(c); }
            });
        }
        var mReset = reviewEl.querySelector(".fqa-m-act-reset");
        if (mReset) {
            mReset.addEventListener("click", function (e) {
                e.stopPropagation();
                var c = curCard();
                if (c) { self._resetCard(c); }
            });
        }
        var mDue = reviewEl.querySelector(".fqa-m-act-due");
        if (mDue) {
            mDue.addEventListener("click", function (e) {
                e.stopPropagation();
                var c = curCard();
                if (c) { self._setDueTime(c); }
            });
        }
        var mDel = reviewEl.querySelector(".fqa-m-act-del");
        if (mDel) {
            mDel.addEventListener("click", function (e) {
                e.stopPropagation();
                var c = curCard();
                if (!c) { return; }
                self._confirm("删除闪卡", "删除后这张卡会从卡包里移除，且不可撤销。确定继续？", function () {
                    self._removeCard(c);
                });
            });
        }

        // 顶部第二行操作条（PC）：统一委托，当前卡为空时整行已由 _syncOpsRow 收起
        var ops = reviewEl.querySelector(".fqa-review-ops");
        if (ops) {
            ops.addEventListener("click", function (e) {
                var btn = e.target.closest(".fqa-op");
                if (!btn) return;
                e.stopPropagation();
                var c = curCard();
                if (!c) return;
                var op = btn.getAttribute("data-op");
                if (op === "del") {
                    self._confirm("删除闪卡", "删除后这张卡会从卡包里移除，且不可撤销。确定继续？", function () {
                        self._removeCard(c);
                    });
                } else if (op === "reset") {
                    self._resetCard(c);
                } else if (op === "edit") {
                    self._v2EditLater(c);
                } else if (op === "suspend") {
                    self._v2Suspend(c);
                } else if (op === "flag") {
                    self._openFlagMenu(c);
                }
            });
        }
        reviewEl.querySelectorAll(".fqa-btn-prev").forEach(function(btn) {
            btn.addEventListener("click", function() {
                self._prev();
            });
        });
        reviewEl.querySelectorAll(".fqa-btn-later").forEach(function(btn) {
            btn.addEventListener("click", function() {
                self._studyLater();
            });
        });
        reviewEl.querySelectorAll(".fqa-rate").forEach(function(btn) {
            btn.addEventListener("click", function() {
                self._rate(btn.getAttribute("data-type"));
            });
        });
        // 打卡统计条 / 文档路径行：点击直接定位到该闪卡块在文档中的位置（PC + 移动端）
        var statsEl = reviewEl.querySelector(".fqa-stats");
        if (statsEl) {
            statsEl.addEventListener("click", function(e) {
                // 标签行里点 chip 只是想看清楚它，不该被当成「跳到文档」的热区（+N 自己会拦）
                var t = e.target;
                if (t && t.closest) {
                    if (t.closest(".fqa-stats__tags")) return;
                } else {
                    while (t && t !== statsEl) {
                        if (t.className && String(t.className).indexOf("fqa-stats__tags") >= 0) return;
                        t = t.parentNode;
                    }
                }
                e.stopPropagation();
                self._jumpToCardBlock();
            });
        }
        // 右侧分屏时左边的文档还开着：Esc 常被用来关掉编辑器里的弹层 / 退出块编辑，
        // 只有焦点确实在复习面板里（或刚点过面板、焦点已落回页面）才关掉复习
        this._bindEsc(function (e) {
            if (!self._escClosesReview(e)) return;
            self._closeReview();
        });
        this._bindKeys();
        this._bindPathResize();
    },

    /** Esc 是否该关掉复习：焦点在复习面板内 → 关；焦点在左边编辑器等内容区 → 不动 */
    _escClosesReview: function (e) {
        var el = this._review && (this._review.element || this._review);
        if (!el || !el.contains) return true;     // 拿不到宿主就按旧行为直接关
        if (e && e.target && el.contains(e.target)) return true;
        var a = document.activeElement;
        if (!a || a === document.body || a === document.documentElement) return true;
        return !!el.contains(a);
    },

    /**
     * 窗口/面板尺寸变化后重算路径行显示几级（PC 拉宽能多显示几级）。
     * 同一帧内多次 resize 只算最后一次。
     */
    _bindPathResize: function () {
        var self = this;
        if (!this._pathResizeFn) {
            this._pathResizeFn = function() {
                if (self._pathResizeRaf) return;
                self._pathResizeRaf = requestAnimationFrame(function() {
                    self._pathResizeRaf = 0;
                    if (!isMobile()) { self._refitPathLine(); }
                });
            };
            window.addEventListener("resize", this._pathResizeFn);
        }
        // 右侧分屏拖分隔条不会触发 window resize：盯住面板自身的宽度变化（同一帧只算一次）
        if (isMobile() || typeof ResizeObserver !== "function") return;
        var host = this._review && this._review.element;
        if (!host && this._review && this._review.querySelector) { host = this._review; }
        if (!host) return;
        if (this._pathRO && this._pathROHost === host) return;   // 已在盯这块面板
        if (this._pathRO) {
            try { this._pathRO.disconnect(); } catch (e) { /* 忽略 */ }
            this._pathRO = null;
        }
        this._pathROHost = host;
        this._pathRO = new ResizeObserver(function() { self._pathResizeFn(); });
        try {
            this._pathRO.observe(host);
        } catch (e) {
            this._pathRO = null;
            this._pathROHost = null;
        }
    },

    _unbindPathResize: function () {
        if (this._pathResizeFn) {
            window.removeEventListener("resize", this._pathResizeFn);
            this._pathResizeFn = null;
        }
        if (this._pathRO) {
            try { this._pathRO.disconnect(); } catch (e) { /* 忽略 */ }
            this._pathRO = null;
        }
        this._pathROHost = null;
        if (this._pathResizeRaf) {
            cancelAnimationFrame(this._pathResizeRaf);
            this._pathResizeRaf = 0;
        }
    },

    /** 用当前宽度重算本卡路径行（无 entry 或已关闭面板时静默跳过） */
    _refitPathLine: function () {
        var entry = this._curPathEntry;
        if (!entry || !this._review) return;
        var el = this._review.element ? this._review.element : this._review;
        var pEl = el && el.querySelector ? el.querySelector(".fqa-stats__path-text") : null;
        if (!pEl) return;
        pEl.textContent = (isMobile() ? (entry.mobileText || entry.text) : this._fitPathText(pEl, entry)) || "";
    },

    /**
     * 交给思源原生复习页签。只在「新页签 / 右侧分屏 / 新窗口」时走这条：
     * 弹窗打不开原生对话框，仍用自研窄栏。
     * card 字段是官方 openTab 的闪卡入口（type / id / reviewSetIDs / cardIDs）。
     */
    _nativeCardOptions: function (cardType, id, title) {
        var name = title || "闪卡复习";
        if (cardType === "doc" || cardType === "notebook") {
            if (!id) return null;
            return { type: cardType, id: id, title: name, reviewMode: "normal" };
        }
        if (cardType === "deck") {
            if (!id) return null;
            return { type: "all", title: name, reviewMode: "normal", reviewSetIDs: [id] };
        }
        if (cardType === "all") {
            return { type: "all", title: name, reviewMode: "normal" };
        }
        var ids = (this._cards || []).map(function (c) { return c && c.cardID; }).filter(Boolean);
        if (!ids.length) return null;
        return { type: "all", title: name, reviewMode: "normal", cardIDs: ids };
    },

    _tryNativeReview: async function (cardType, id, title, hostKind) {
        if (isMobile()) return false;
        if ((await MODE.get()) !== MODE.V2) return false;
        var card = this._nativeCardOptions(cardType, id, title);
        if (!card) return false;
        var kind = hostKind || this._reviewOpenKind();
        try {
            var opts = { app: this.app, card: card, keepCursor: true };
            if (kind === "split") opts.position = "right";
            var opened = openTab(opts);
            if (opened && typeof opened.then === "function") opened = await opened;
            if (!opened) return false;
            if (kind === "window" && typeof openWindow === "function") {
                var tab = opened.parent || opened;
                if (tab && tab.headElement) {
                    try { openWindow({ tab: tab, width: 960, height: 720 }); } catch (e2) { /* 页签已经打开 */ }
                }
            }
            return true;
        } catch (e) {
            return false;
        }
    },

    /** 页签 / 分屏 / 新窗口才有大纲按钮（底部工具行上排中间，显隐由 .fqa-review.is-outline 控制）；默认收起，点按钮再展开。弹窗和手机没有。 */
    _markReviewHost: function (root, kind) {
        var review = root && root.classList && root.classList.contains("fqa-review") ? root : (root && root.querySelector ? root.querySelector(".fqa-review") : null);
        if (!review) return;
        var canOutline = kind === "tab" || kind === "split" || kind === "window";
        review.classList.toggle("is-outline", canOutline);
        if (!canOutline) review.classList.remove("is-outline-open");
        this._applyOutlineOpen(review);
    },

    _applyOutlineOpen: function (review) {
        if (!review) return;
        var open = review.classList.contains("is-outline") && review.classList.contains("is-outline-open");
        var aside = review.querySelector(".fqa-outline");
        if (aside) aside.classList.toggle("fn__none", !open);
        review.querySelectorAll(".fqa-review-outline").forEach(function (btn) {
            btn.classList.toggle("is-on", open);
            btn.setAttribute("aria-pressed", open ? "true" : "false");
            btn.title = open ? "收起大纲" : "大纲";
        });
    },

    _toggleOutline: function (review) {
        if (!review || !review.classList.contains("is-outline")) return;
        review.classList.toggle("is-outline-open");
        this._applyOutlineOpen(review);
        if (review.classList.contains("is-outline-open")) this._syncOutline(review);
        if (!isMobile()) this._refitPathLine();
    },

    /** 大纲是当前文档的标题。标题卡还没揭晓时，标题下方的小标题先收成一行占位。 */
    _syncOutline: function (dlg) {
        if (!dlg || !dlg.querySelector) return;
        var aside = dlg.querySelector(".fqa-outline");
        var list = aside && aside.querySelector(".fqa-outline-list");
        if (!list || !aside || aside.classList.contains("fn__none")) return;
        var entry = this._curPathEntry;
        if (!entry || !entry.docID) {
            list.textContent = "";
            var wait = document.createElement("p");
            wait.className = "fqa-outline-empty";
            var pathEl = dlg.querySelector(".fqa-stats__path-text");
            var pathText = pathEl ? (pathEl.textContent || "") : "";
            wait.textContent = pathText === "…" ? "正在读取大纲" : "这篇文档没有标题";
            list.appendChild(wait);
            return;
        }
        var self = this;
        var docID = entry.docID;
        var gen = (this._outlineGen = (this._outlineGen || 0) + 1);
        var apply = function (heads) {
            if (self._outlineGen !== gen) return;
            if (!self._review) return;
            self._paintOutline(list, heads || [], entry);
        };
        this._outlineCache = this._outlineCache || {};
        if (this._outlineCache[docID]) { apply(this._outlineCache[docID]); return; }
        fetchSyncPost("/api/outline/getDocOutline", { id: docID }).then(function (res) {
            var heads = (res && res.code === 0 && Array.isArray(res.data)) ? res.data : [];
            heads = self._flattenOutline(heads, []);
            var keys = Object.keys(self._outlineCache);
            if (keys.length >= 8) delete self._outlineCache[keys[0]];
            self._outlineCache[docID] = heads;
            apply(heads);
        }).catch(function () { apply([]); });
    },

    _outlineLevel: function (item) {
        var sub = String((item && (item.subType || item.subtype)) || "");
        var m = sub.match(/h([1-6])/i);
        if (m) return parseInt(m[1], 10);
        var nodeType = String((item && (item.nodeType || item.type)) || "");
        var m2 = nodeType.match(/h([1-6])/i);
        if (m2) return parseInt(m2[1], 10);
        var depth = Number(item && item.depth);
        if (isFinite(depth) && depth >= 1 && depth <= 6) return depth;
        return 1;
    },

    /** 下级标题在 blocks（块上则是 children）。摊成文档顺序，同一块只留一次。 */
    _flattenOutline: function (nodes, out, seen) {
        var self = this;
        seen = seen || {};
        (nodes || []).forEach(function (n) {
            if (!n || !n.id || seen[n.id]) return;
            seen[n.id] = 1;
            out.push(n);
            var kids = (n.blocks && n.blocks.length) ? n.blocks : (n.children || []);
            if (kids.length) self._flattenOutline(kids, out, seen);
        });
        return out;
    },

    _outlineText: function (item) {
        var raw = (item && (item.name || item.content)) || "";
        if (item && (item.nameIsHTML || String(raw).indexOf("<") >= 0)) {
            var box = document.createElement("div");
            box.innerHTML = raw;
            raw = box.textContent || "";
        }
        raw = this._unescapeBreadcrumb(raw).replace(/\s+/g, " ").trim();
        if (item && item.number) raw = String(item.number) + (raw ? " " + raw : "");
        return raw || "（无标题）";
    },

    _faceRevealed: function () {
        var el = this._review && (this._review.element ? this._review.element : this._review);
        var after = el && el.querySelector ? el.querySelector(".fqa-actions-after") : null;
        return !!(after && !after.classList.contains("fn__none"));
    },

    _paintOutline: function (list, heads, entry) {
        var self = this;
        list.textContent = "";
        if (!heads.length) {
            var empty = document.createElement("p");
            empty.className = "fqa-outline-empty";
            empty.textContent = "这篇文档没有标题";
            list.appendChild(empty);
            return;
        }
        var card = this._cards && this._cards[this._idx];
        var cardID = card && card.blockID;
        var revealed = this._faceRevealed();
        var start = -1;
        heads.forEach(function (h, i) { if (h && h.id === cardID) start = i; });
        var maskTo = -1;
        if (start >= 0 && entry.cardIsHeading && !revealed) {
            var base = this._outlineLevel(heads[start]);
            maskTo = start;
            for (var j = start + 1; j < heads.length; j++) {
                if (this._outlineLevel(heads[j]) <= base) break;
                maskTo = j;
            }
        }
        var currentID = cardID;
        if (start < 0 && entry.headingIDs && entry.headingIDs.length) {
            currentID = entry.headingIDs[entry.headingIDs.length - 1];
        }
        var maskedOnce = false;
        heads.forEach(function (h, i) {
            if (!h || !h.id) return;
            var masked = i > start && i <= maskTo;
            if (masked) {
                if (maskedOnce) return;
                maskedOnce = true;
                var hold = document.createElement("button");
                hold.type = "button";
                hold.className = "fqa-outline-item";
                hold.disabled = true;
                hold.textContent = "…";
                hold.title = "揭晓答案后显示";
                hold.style.paddingLeft = (8 + Math.max(0, self._outlineLevel(h) - 1) * 12) + "px";
                list.appendChild(hold);
                return;
            }
            var btn = document.createElement("button");
            btn.type = "button";
            var lv = Math.max(0, self._outlineLevel(h) - 1);
            var label = self._outlineText(h);
            btn.className = "fqa-outline-item" + (h.id === currentID ? " is-current" : "");
            btn.style.paddingLeft = (8 + lv * 12) + "px";
            btn.textContent = label;
            btn.title = label;
            btn.setAttribute("data-bid", h.id);
            if (h.id === currentID) btn.setAttribute("aria-current", "true");
            list.appendChild(btn);
        });
        var current = list.querySelector(".is-current");
        if (current && current.scrollIntoView) current.scrollIntoView({ block: "nearest" });
    },

    /** 在编辑器里打开指定块。复习页签留着，不关掉当前练习。 */
    _focusBlock: function (blockId) {
        blockId = String(blockId || "").trim();
        if (!blockId) return;
        var fail = function () { showMessage("无法定位到该标题", 2000); };
        try {
            if (isMobile()) {
                if (typeof openMobileFileById === "function") {
                    openMobileFileById(this.app, blockId, ["cb-get-hl", "cb-get-context", "cb-get-rootscroll"]);
                } else {
                    window.open("siyuan://blocks/" + blockId, "_blank");
                }
                return;
            }
            if (typeof openTab === "function") {
                var opened = openTab({
                    app: this.app,
                    doc: { id: blockId, action: ["cb-get-focus", "cb-get-hl", "cb-get-context"] },
                    keepCursor: false,
                    removeCurrentTab: false
                });
                if (opened && typeof opened.then === "function") opened.then(function () {}, fail);
                return;
            }
            window.open("siyuan://blocks/" + blockId, "_blank");
        } catch (e) {
            fail();
        }
    },

    _stopSpeak: function () {
        this._speaking = false;
        this._speakGen = (this._speakGen || 0) + 1;
        try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) { /* 没有语音接口 */ }
    },

    _ttsSpec: function (card, side) {
        var spec = card && (side === "back" ? card._ttsBack : card._ttsFront);
        if (!spec || typeof spec !== "object" || spec.enabled === false) return null;
        return spec;
    },

    /** 复习界面不再朗读，当前没有调用。 */
    _speakCard: function (auto) {
        var host = this._review && (this._review.element ? this._review.element : this._review);
        if (host && host.classList && host.classList.contains("fqa-mobile-review")) return;
        var synth = window.speechSynthesis;
        if (!synth || typeof SpeechSynthesisUtterance === "undefined") {
            if (!auto) showMessage("当前环境不能朗读", 2000);
            return;
        }
        if (!auto && this._speaking) { this._stopSpeak(); return; }
        var card = this._cards && this._cards[this._idx];
        var revealed = this._faceRevealed();
        var spec = this._ttsSpec(card, revealed ? "back" : "front");
        if (auto && (!spec || !spec.autoPlay)) return;
        var el = this._review && (this._review.element ? this._review.element : this._review);
        var block = el && el.querySelector ? el.querySelector(".card__block") : null;
        var text = this._visibleCardText(block);
        if (!text) {
            if (!auto) showMessage("这一面没有可朗读的文字", 1500);
            return;
        }
        this._stopSpeak();
        var gen = this._speakGen;
        var utter = new SpeechSynthesisUtterance(text);
        if (spec && spec.lang) utter.lang = String(spec.lang);
        if (spec && spec.rate) utter.rate = Number(spec.rate) || 1;
        if (spec && spec.pitch) utter.pitch = Number(spec.pitch) || 1;
        var self = this;
        this._speaking = true;
        utter.onend = function () { if (self._speakGen === gen) self._speaking = false; };
        utter.onerror = function () { if (self._speakGen === gen) self._speaking = false; };
        try { synth.speak(utter); } catch (e) { this._speaking = false; }
    },

    /** 题面上还藏着的答案不读出来。 */
    _visibleCardText: function (block) {
        if (!block) return "";
        var clone = block.cloneNode(true);
        clone.querySelectorAll(".fqa-context,.fqa-cloze-hide,.fqa-cloze-block,.fqa-ml-hide,.fn__none,input,button,textarea,script,style,.protyle-attr").forEach(function (n) {
            n.remove();
        });
        if (block.classList.contains("fqa-hide-mark")) {
            clone.querySelectorAll('span[data-type~="mark"], mark').forEach(function (n) { n.remove(); });
        }
        if (block.classList.contains("fqa-hide-h")) {
            clone.querySelectorAll(
                '.protyle-wysiwyg > div[data-type="NodeHeading"][custom-riff-decks] ~ div,' +
                '[data-flashcard-reference] > div[data-type="NodeHeading"] ~ div'
            ).forEach(function (n) { n.remove(); });
        }
        if (block.classList.contains("fqa-hide-list")) {
            clone.querySelectorAll(
                ".li[custom-riff-decks] > .list," +
                "[data-flashcard-reference] > .li > .list," +
                "[data-flashcard-reference] > .list .li > .list"
            ).forEach(function (n) { n.remove(); });
        }
        if (block.classList.contains("fqa-hide-block")) {
            clone.querySelectorAll('[custom-hide="true"]').forEach(function (n) { n.remove(); });
        }
        if (block.classList.contains("fqa-hide-sb")) {
            clone.querySelectorAll(
                "[data-flashcard-reference] > .sb > div:nth-of-type(n+2):not(.protyle-attr)," +
                ".sb[custom-riff-decks] > div:nth-of-type(n+2):not(.protyle-attr)"
            ).forEach(function (n) { n.remove(); });
        }
        if (block.classList.contains("fqa-hide-bq")) {
            clone.querySelectorAll(
                "[data-flashcard-reference] > .bq > [data-node-id] ~ [data-node-id]," +
                ".bq[custom-riff-decks] > [data-node-id] ~ [data-node-id]"
            ).forEach(function (n) { n.remove(); });
        }
        if (block.classList.contains("fqa-hide-callout")) {
            clone.querySelectorAll(
                "[data-flashcard-reference] > .callout > .callout-content," +
                ".callout[custom-riff-decks] > .callout-content"
            ).forEach(function (n) { n.remove(); });
        }
        return (clone.textContent || "").replace(/\s+/g, " ").trim();
    },

    /**
     * 复习打开方式（插件设置「复习打开方式」，不跟思源全局设置走）：
     * split 右侧分屏（默认）/ tab 主区页签 / dialog 弹窗 / window 新窗口 /
     * follow 跟随 思源「设置 → 闪卡 → 默认打开方式」。
     * 默认取右侧分屏：正文留在左边，卡片在右侧那一栏里翻，互不遮挡。
     */
    _reviewOpenKind: function () {
        var m = this._reviewOpen || "split";
        if (m === "follow") { return C.reviewHostKind(); }
        if (m === "tab" || m === "dialog" || m === "window") { return m; }
        return "split";
    },

    /** 页签版复习面板的建面板动作（首次 init 与「换范围复用同一页签」共用同一条路径） */
    _mountReviewHost: function (custom) {
        if (!custom || !custom.element) return;
        custom.element.classList.add("fqa-tab-container");
        custom.element.innerHTML = this._reviewHtml();
        this._markReviewHost(custom.element, (custom.data && custom.data.hostKind) || "tab");
        this._review = custom;
        var t = (custom.data && custom.data.title) || "闪卡复习";
        var titleEl = custom.element.querySelector(".fqa-review-title");
        if (titleEl) { this._setReviewTitle(titleEl, t); }
        this._bindReviewEvents(custom.element.querySelector(".fqa-review"));
        this._updateMeta();
        this._renderCard();
    },

    /** 还活着的复习页签实例（右侧分屏 / 页签区，没被关掉的那个）；没有则 null */
    _liveReviewTab: function () {
        var r = this._review;
        if (!r || !r.element || !r.element.isConnected) return null;
        if (!r.element.classList || !r.element.classList.contains("fqa-tab-container")) return null;
        return r;
    },

    /** 只清运行时状态，不关宿主面板（复用页签换范围时用） */
    _resetReviewRuntime: function () {
        this._clearAutoRate();
        this._stopSpeak();
        if (this._doneTimer) { clearTimeout(this._doneTimer); this._doneTimer = null; }
        this._clearWait();
        this._unbindKeys();
        this._unbindPathResize();
        this._curPathEntry = null;
        this._rateBusy = false;
    },

    /** 复用页签时顺手把页签头上的标题改成新范围（拿不到 Tab 就静默跳过） */
    _setReviewTabTitle: function (custom, title) {
        try {
            var tab = custom && custom.parent;
            if (tab && typeof tab.updateTitle === "function") { tab.updateTitle(title, title); }
        } catch (e) { /* 旧版没有 updateTitle，跳过 */ }
    },

    /** PC 版：按「设置 → 复习打开方式」打开复习 */

    _openTabReview: async function (cardType, id, title, presetCards) {
        var kind = this._reviewOpenKind();
        // 页签 / 分屏：已经有复习页签就复用它（换范围时别把右侧那一栏关掉再开，
        // 否则分屏会塌一下、拖好的宽度也丢了）。只对同一种宿主形态复用。
        var keep = null;
        if (kind === "split" || kind === "tab") {
            var live = this._liveReviewTab();
            if (live && (live.data && live.data.hostKind) === kind) { keep = live; }
        }

        var ok = await this._prepareReviewData(cardType, id, presetCards, keep ? { keepHost: true } : null);
        if (!ok) {
            if (keep) { this._closeReview(); }     // 没拉到现在这一栏会显示旧范围的卡，干脆关掉
            return;
        }

        if (isMobile()) {
            this._openMobilePanelReview(cardType, id, title);
            return;
        }

        // 新窗口仍先打开思源自己的复习。页签和分屏走自研面板。
        if (kind === "window") {
            var nativeOk = await this._tryNativeReview(cardType, id, title, kind);
            if (nativeOk) return;
        }
        var queued = (this._cards || []).slice();
        if (kind === "dialog") {
            await this._openCustomReview(cardType, id, title, queued, "dialog");
            return;
        }

        var t = title || "闪卡复习";
        if (keep) {
            // 复用：换 data 后按同一条建面板路径重画，页签本身和分屏宽度都不动
            try {
                keep.data = { cardType: cardType, id: id, title: t, hostKind: kind };
                this._mountReviewHost(keep);
                this._setReviewTabTitle(keep, t);
                return;
            } catch (e) {
                // 复用失败（旧内核 / DOM 被外部动过）：先把这半截关掉，下面按新页签重开
                try { this._closeReview(); } catch (e2) { /* 忽略 */ }
            }
        }
        var opts = {
            app: this.app,
            custom: {
                id: this.name + TAB_TYPE,
                title: t,
                icon: "iconRiffCard",
                data: { cardType: cardType, id: id, title: t, hostKind: kind }
            }
        };
        if (kind === "split") opts.position = "right";
        try {
            await openTab(opts);
        } catch (e) {
            await this._openCustomReview(cardType, id, title, queued, kind);
        }
    },

    /**
     * 复习面板（Dialog 承载，数据驱动）：移动端主路径 / PC 页签失败兜底。
     * 功能对齐原生：更多菜单 / 上一步 / 批次拉取 / 筛选菜单 / 挖空规则。
     */

    _openCustomReview: async function (cardType, id, title, presetCards, hostKind) {
        var ok = await this._prepareReviewData(cardType, id, presetCards);
        if (!ok) return;

        // 移动端：自研 fixed 全屏面板（与筛选面板同构，绕开官方 Dialog 的
        // max-width:88vw / 容器挤压，保证真全屏无白边）
        if (isMobile()) {
            this._openMobilePanelReview(cardType, id, title);
            return;
        }

        var kind = hostKind || C.reviewHostKind();
        var narrow = kind === "dialog";
        var self = this;
        var dlg = null;
        try {
            dlg = new Dialog({
                positionId: "dialog-opencard",
                content: this._reviewHtml(),
                width: narrow ? "560px" : "92vw",
                height: narrow ? "720px" : "88vh",
                hideCloseIcon: true,
                destroyCallback: function() {
                    self._review = null;
                    self._cards = [];
                    self._cardsData = null;
                    self._idx = 0;
                    self._rateBusy = false;
                    self._unbindPathResize();
                    self._curPathEntry = null;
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
            this._markReviewHost(div, kind);
            this._bindReviewEvents(div.querySelector(".fqa-review"));
            this._setReviewTitle(div.querySelector(".fqa-review-title"), title);
            this._updateMeta();
            this._renderCard();
            return;
        }

        dlg.element.setAttribute("data-key", "dialog-opencard");
        dlg.element.classList.add("fqa-dialog");
        if (narrow) {
            dlg.element.classList.add("fqa-open-dialog");
            this._setDialogWidth(dlg, "min(92vw, 560px)");
        }
        this._markReviewHost(dlg.element, kind);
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
        this._enableKeepAwake();
    },


    _closeMobileReviewPanel: function () {
        var el = document.querySelector(".fqa-mobile-review");
        if (el) el.remove();
    },

    /**
     * 手机复习期间防锁屏：
     * 1) 拦截 window.lockscreenByMode（思源移动端启动时挂上；lockScreenMode===1 时跟随系统锁屏）
     * 2) 拦截 require("siyuan").lockScreen（其它插件经 API 锁屏；思源自身走的是上面的 window 钩子）
     * 3) Screen Wake Lock（能用时保持常亮）
     * 关闭复习后全部还原。
     * Wake Lock 被系统释放时只清引用，不在 release 回调里立刻重申请（否则前台会被打成请求循环）；
     * 回到前台再申请，前台被释放则最多 1 秒后再试一次。
     */
    _enableKeepAwake: function () {
        if (!isMobile() || this._keepAwakeOn) return;
        this._keepAwakeOn = true;
        var self = this;

        if (typeof window.lockscreenByMode === "function" && !window.lockscreenByMode._fqaGuard) {
            this._origLockscreenByMode = window.lockscreenByMode;
            var guarded = function () {
                if (self._keepAwakeOn) return;
                return self._origLockscreenByMode.apply(this, arguments);
            };
            guarded._fqaGuard = true;
            window.lockscreenByMode = guarded;
        }

        try {
            var sy = require("siyuan");
            if (sy && typeof sy.lockScreen === "function" && !sy.lockScreen._fqaGuard) {
                this._origLockScreen = sy.lockScreen;
                var guardedLock = function () {
                    if (self._keepAwakeOn) return;
                    return self._origLockScreen.apply(this, arguments);
                };
                guardedLock._fqaGuard = true;
                sy.lockScreen = guardedLock;
            }
        } catch (e) { /* 忽略 */ }

        if (!this._wakeVisHandler) {
            this._wakeVisHandler = function () {
                if (self._keepAwakeOn && document.visibilityState === "visible") {
                    self._requestWakeLock();
                }
            };
            document.addEventListener("visibilitychange", this._wakeVisHandler);
        }
        this._requestWakeLock();
    },

    _requestWakeLock: function () {
        var self = this;
        if (!this._keepAwakeOn || this._wakeLockPending) return;
        if (this._wakeLock && !this._wakeLock.released) return;
        if (!navigator.wakeLock || typeof navigator.wakeLock.request !== "function") return;
        this._wakeLockPending = true;
        try {
            navigator.wakeLock.request("screen").then(function (lock) {
                self._wakeLockPending = false;
                if (!self._keepAwakeOn) {
                    try { lock.release(); } catch (e) { /* 忽略 */ }
                    return;
                }
                self._wakeLock = lock;
                lock.addEventListener("release", function () {
                    if (self._wakeLock === lock) self._wakeLock = null;
                    if (!self._keepAwakeOn || document.visibilityState !== "visible") return;
                    if (self._wakeRetryTimer) return;
                    self._wakeRetryTimer = setTimeout(function () {
                        self._wakeRetryTimer = null;
                        if (self._keepAwakeOn && document.visibilityState === "visible") {
                            self._requestWakeLock();
                        }
                    }, 1000);
                });
            }).catch(function () {
                self._wakeLockPending = false;
            });
        } catch (e) {
            this._wakeLockPending = false;
        }
    },

    _disableKeepAwake: function () {
        if (!this._keepAwakeOn && !this._origLockscreenByMode && !this._origLockScreen && !this._wakeLock) return;
        this._keepAwakeOn = false;
        if (this._wakeRetryTimer) {
            clearTimeout(this._wakeRetryTimer);
            this._wakeRetryTimer = null;
        }

        if (this._origLockscreenByMode) {
            window.lockscreenByMode = this._origLockscreenByMode;
            this._origLockscreenByMode = null;
        }
        try {
            var sy = require("siyuan");
            if (sy && this._origLockScreen) {
                sy.lockScreen = this._origLockScreen;
                this._origLockScreen = null;
            }
        } catch (e) { /* 忽略 */ }

        if (this._wakeLock) {
            var lock = this._wakeLock;
            this._wakeLock = null;
            try { lock.release(); } catch (e) { /* 忽略 */ }
        }
        this._wakeLockPending = false;
        if (this._wakeVisHandler) {
            document.removeEventListener("visibilitychange", this._wakeVisHandler);
            this._wakeVisHandler = null;
        }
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
            this._paintProgress(p);
        }
        this._syncOpsRow(el);
        this._syncMobileActs(el);
    },

    /**
     * 顶部第二行操作条（原 ⋯ 菜单摊开）：随当前卡同步显隐与文案。
     *   稍后编辑 / 暂停 / 旗标 只对 V2 卡出现；新卡不显示重置；
     *   完成页没有卡，整行收起。
     */
    _syncOpsRow: function (el, card) {
        if (!el || !el.querySelector) return;
        var ops = el.querySelector(".fqa-review-ops");
        if (!ops) return;
        if (card === undefined) {
            card = (this._cards && this._idx < this._cards.length) ? this._cards[this._idx] : null;
        }
        ops.classList.toggle("fn__none", !card);
        // 顶栏的「结束」跟当前卡同显隐（v30.6.9：完成页 / 等待页收起，下方已有自己的结束按钮）
        var headEnd = el.querySelector(".fqa-review-end");
        if (headEnd) { headEnd.classList.toggle("fn__none", !card); }
        if (!card) return;

        var v2 = !!card._v2;
        var show = {
            edit: v2,
            suspend: v2,
            reset: card.state !== 0,
            flag: v2
        };
        Object.keys(show).forEach(function (k) {
            var b = ops.querySelector('[data-op="' + k + '"]');
            if (b) { b.classList.toggle("fn__none", !show[k]); }
        });

        var sus = ops.querySelector('[data-op="suspend"]');
        if (sus) {
            sus.title = card.suspended ? "恢复复习" : "暂停复习，直到手动恢复";
            var use = sus.querySelector("use");
            if (use) {
                use.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", card.suspended ? "#iconPlay" : "#iconPause");
            }
            var label = sus.querySelector("span");
            if (label) { label.textContent = card.suspended ? "恢复" : "暂停"; }
        }

        var flagBtn = ops.querySelector('[data-op="flag"]');
        if (flagBtn && v2) {
            var f = card.flag || 0;
            flagBtn.style.color = (f && FLAG_COLORS[f]) || "";
            flagBtn.title = f
                ? "旗标：" + ["无", "红", "橙", "绿", "蓝", "紫", "青", "粉"][f]
                : "旗标";
        }
    },

    /**
     * 移动端头栏管理按钮随当前卡同步。完成页没有卡时收起（刷新 / ✕ 保留）。
     */
    _syncMobileActs: function (el, card) {
        if (!el || !el.querySelector) return;
        var sus = el.querySelector(".fqa-m-act-suspend");
        if (!sus && !el.querySelector(".fqa-m-act-del")) return;
        if (card === undefined) {
            card = (this._cards && this._idx < this._cards.length) ? this._cards[this._idx] : null;
        }
        ["reset", "due", "del"].forEach(function (k) {
            var b = el.querySelector(".fqa-m-act-" + k);
            if (b) { b.classList.toggle("fn__none", !card); }
        });
        if (!sus) return;
        var canSus = !!(card && card._v2);
        sus.classList.toggle("fn__none", !canSus);
        if (!canSus) return;
        sus.title = card.suspended ? "恢复复习" : "暂停复习，直到手动恢复";
        var use = sus.querySelector("use");
        if (use) {
            use.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", card.suspended ? "#iconPlay" : "#iconPause");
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

    /**
     * 顶栏进度胶囊的结构化版本（v30.6.0）：数字加粗、剩余数加大，
     * 已复习 / 剩余 之间用一道细分隔线。手机端该胶囊在隐藏的 head-main 里，行列无影响。
     */
    _progressHTML: function () {
        var rated = (this._session && this._session.rated) || 0;
        var remain = this._remainingCount();
        var nNew = this._newRemainingCount();
        var forgot = (this._session && this._session.forgot) || 0;
        var mob = isMobile();
        var dv = '<span class="fqa-prog-dv" aria-hidden="true"></span>';
        var html =
            '<span class="fqa-prog-grp">' + (mob ? "已 " : "已复习 ") + '<b>' + rated + '</b></span>' + dv +
            '<span class="fqa-prog-grp fqa-prog-rem">' + (mob ? "剩 " : "剩余 ") + '<b>' + remain + '</b></span>';
        if (nNew) {
            // 额外计数（新 / 遗忘）包一层 .fqa-prog-extra：极窄头栏（≤199px）会先收起它们，保住主进度
            html += '<span class="fqa-prog-extra">' + dv + '<span class="fqa-prog-grp">新 <b>' + nNew + '</b></span></span>';
        }
        if (forgot) {
            html += '<span class="fqa-prog-extra">' + dv + '<span class="fqa-prog-grp">' + (mob ? "忘 " : "遗忘 ") + '<b>' + forgot + '</b></span></span>';
        }
        return html;
    },

    /** 把进度胶囊画成结构化胶囊（等待重学 / 完成这类纯文字状态仍可直接写 textContent） */
    _paintProgress: function (el) {
        if (!el) return;
        el.innerHTML = this._progressHTML();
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

    /**
     * 头栏的两个状态标记：
     *   ① 卡片状态徽章——v30.6.6 起只保留「新卡」；学习中 / 重学 / 复习 不再显示；
     *   ② 旗标色点——只有设了旗标才出现，颜色对齐原生 flashcardV2FlagColors。
     * 两者都只影响观感，不影响评分逻辑。
     */
    _syncCardBadges: function (dlg, card) {
        var el = dlg && dlg.querySelector ? dlg.querySelector(".fqa-review-new") : null;
        if (el) {
            if (!card) {
                el.classList.add("fn__none");
            } else if (!card._v2) {
                // 旧内核只有"新卡/复习卡"两种，保持原行为
                if (card.state === 0) {
                    el.textContent = "新";
                    el.className = "fqa-review-new is-new";
                    el.title = "当前是新卡";
                } else {
                    el.classList.add("fn__none");
                }
            } else {
                // v30.6.6：状态徽章只保留「新卡」；学习中 / 重学 / 复习 不再显示
                var nm = card.stateName || "";
                if (nm === "new" || (!nm && card.state === 0)) {
                    el.textContent = "新卡";
                    el.className = "fqa-review-new is-new";
                    el.title = "当前是新卡";
                } else {
                    el.className = "fqa-review-new fn__none";
                }
            }
        }
        var flagEl = dlg && dlg.querySelector ? dlg.querySelector(".fqa-review-flag") : null;
        if (flagEl) {
            var f = (card && card.flag) || 0;
            if (f > 0) {
                flagEl.classList.remove("fn__none");
                flagEl.style.background = FLAG_COLORS[f] || "";
                flagEl.title = "旗标 " + f;
            } else {
                flagEl.classList.add("fn__none");
            }
        }
        // 只有 V2 卡片才有复习集归属，旧内核别给一个点了没用的按钮
        var colEl = dlg && dlg.querySelector ? dlg.querySelector(".fqa-review-collect") : null;
        if (colEl) {
            colEl.classList.toggle("fn__none", !(card && card._v2));
            if (card && card._v2) { colEl.title = "加入复习集"; }
        }
        // 顶排的第二行操作条（PC）与手机端四枚管理按钮都跟着当前卡走（完成页 card = null → 收起）
        this._syncOpsRow(dlg, card || null);
        this._syncMobileActs(dlg, card || null);
    },

    /**
     * 底部工具行：与评分行同宽的一行小号「块状」按钮
     *   ① 答案未显示 → 明天再学 / 放到最后 / 大纲 / 标签；下一行是「上一步 | 显示答案 | 本轮跳过」，三个按钮不换行；
     *   ② 答案已显示 → 工具行再追加「点评」；最底下一行左端是「上一步」，右端是「本轮跳过」，中间四档评分。
     * 手机揭晓后「上一步」「本轮跳过」改到工具行两端，评分行只留四档；「大纲」仅页签 / 分屏 / 新窗口显示（夹在上排正中）。
     * 明天再学 / 标签 / 点评仅 V2 卡出现；完成页（card = null）工具行与「显示答案」收起，
     * 换成「← 撤销上一步 / 结束」一组。
     */
    /** 设置「上一步」按钮文案。手机端工具行那一枚（.fqa-m-only）拆成两行：箭头在上、文字在下，
     *  其余「上一步」按钮（PC 各处、手机端显示答案行 / 完成页）仍单行。 */
    _setPrevLabel: function (btn, label) {
        if (!btn) return;
        if (btn.classList && btn.classList.contains("fqa-m-only")) {
            var m = /^(\S+)\s+(.+)$/.exec(label || "");
            var arrow = m ? m[1] : "←";
            var rest = m ? m[2] : (label || "上一步");
            btn.innerHTML = '<span class="fqa-tl"><span class="fqa-prev-arrow">' + arrow +
                '</span><span class="fqa-tl2">' + rest + '</span></span>';
            return;
        }
        btn.textContent = label;
    },

    _syncToolButtons: function (card, dlg) {
        if (!dlg || !dlg.querySelectorAll) return;
        var isCard = !!card;
        var isV2 = !!(card && card._v2);
        dlg.querySelectorAll(".fqa-tool-row").forEach(function (r) {
            r.classList.toggle("fn__none", !isCard);
        });
        var revealRow = dlg.querySelector(".fqa-reveal-row");
        if (revealRow) revealRow.classList.toggle("fn__none", !isCard);
        var doneRow = dlg.querySelector(".fqa-done-row");
        if (doneRow) { doneRow.classList.toggle("fn__none", isCard); }
        var waitRow = dlg.querySelector(".fqa-wait-row");
        if (waitRow) { waitRow.classList.add("fn__none"); }

        dlg.querySelectorAll(".fqa-tool-bury").forEach(function (b) {
            b.classList.toggle("fn__none", !isV2);
            b.title = (card && card.buriedUntil || 0) > Date.now() ? "取消埋藏" : "明天再学（把这张卡埋藏到明天）";
        });
        dlg.querySelectorAll(".fqa-tool-tag").forEach(function (b) {
            b.classList.toggle("fn__none", !isV2);
        });
        var noteBtn = dlg.querySelector(".fqa-tool-note");
        if (noteBtn) {
            noteBtn.classList.toggle("fn__none", !isV2);
            if (isV2) {
                var has = !!this._noteOf(card);
                var label = noteBtn.querySelector("span");
                if (label) { label.textContent = has ? "已点评" : "点评"; }
                noteBtn.title = has ? "查看／修改这张卡的点评" : "记下你对这张卡的想法";
            }
        }
    },

    _showCardLoading: function () {
        if (!this._review) return;
        var dlg = this._review.element ? this._review.element : this._review;
        var blockEl = dlg && dlg.querySelector ? dlg.querySelector(".card__block") : null;
        if (!blockEl) return;
        this._removeCloze(blockEl);
        blockEl.classList.remove("fqa-inline-mark-on");
        blockEl.innerHTML = '<div class="fqa-empty-card fqa-card-loading">加载中…</div>';
        this._syncCardShell(blockEl);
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
            id: "tag", iconHTML: "", label: "按标签筛选",
            click: function() { self._showFilterPanel(); }
        });
        // V2 没有"卡包"，对应概念是复习集（reviewSet）；旧内核仍用 getRiffDecks
        var decksReq = (async function () {
            if ((await MODE.get()) === MODE.V2) {
                var sets = await api.reviewSets();
                return { code: 0, data: sets.map(function (s) { return { id: s.id, name: s.name }; }) };
            }
            return fetchSyncPost("/api/riff/getRiffDecks", {});
        })();
        decksReq.then(function(res) {
            var decks = (res && res.code === 0 && res.data) ? res.data : [];
            if (decks && decks.length) {
                menu.addSeparator();
                decks.forEach(function(deck) {
                    menu.addItem({
                        iconHTML: "",
                        label: "复习集：" + self._esc(deck.name),
                        click: function() { self._reopenReview("deck", deck.id, deck.name); }
                    });
                });
            }
            self._openMenuAbove(menu, rect);
        }).catch(function() {
            self._openMenuAbove(menu, rect);
        });
    },

    /**
     * 复习时把当前卡收进复习集，不用退回筛选面板。
     *
     * 「已加入哪些集合」直接看 _v2AllCards 的原始列表：它是逐集合拉取后拼起来的，
     * 同一张卡属于 N 个集合就有 N 条记录，按 cardID 过滤拿到的 reviewSetID 就是真实归属。
     * 上次用过的集合记在 settings.json（collectDeckID），排在菜单第一条，第二次起一次点击就到位。
     */
    _openCollectMenu: function () {
        var self = this;
        var card = this._cards && this._cards[this._idx];
        if (!card || !card._v2) {
            showMessage("旧内核没有复习集，无法归类", 2200);
            return;
        }
        var el = this._review && this._review.element ? this._review.element : this._review;
        var btn = el && el.querySelector ? el.querySelector(".fqa-review-collect") : null;
        var rect = btn ? btn.getBoundingClientRect() : { left: innerWidth - 100, bottom: 0 };

        Promise.all([this._v2ReviewSets(), this._v2AllCards()]).then(function (arr) {
            var sets = arr[0] || [];
            var all = arr[1] || [];
            if (!sets.length) {
                showMessage("还没有复习集，先到筛选面板「复习集」页签新建一个", 2800);
                return;
            }
            var mine = {};
            all.forEach(function (c) {
                if (c && c.cardID === card.cardID && c.reviewSetID) { mine[c.reviewSetID] = 1; }
            });

            var menu = new Menu();
            var last = null;
            sets.forEach(function (s) { if (s.id === self._collectDeckID) { last = s; } });
            if (last) {
                var inLast = !!mine[last.id];
                menu.addItem({
                    id: "collectLast",
                    iconHTML: "",
                    label: inLast ? "已在「" + last.name + "」（点一下移出）" : "加入「" + last.name + "」",
                    click: function () { self._collectTo(last, card, inLast); }
                });
                menu.addSeparator();
            }
            menu.addItem({ id: "collectHead", type: "readonly", label: "加入复习集" });
            sets.forEach(function (s) {
                var has = !!mine[s.id];
                menu.addItem({
                    id: "collect-" + s.id,
                    iconHTML: "",
                    label: (has ? "✓ " : "") + s.name,
                    click: function () { self._collectTo(s, card, has); }
                });
            });
            self._openMenuAbove(menu, rect);
        }).catch(function () {
            showMessage("读取复习集失败", 2500);
        });
    },

    /** 提交归属变更。remove=true 表示从该集合移出 */
    _collectTo: function (set, card, remove) {
        var self = this;
        api.setMemberships({
            reviewSetID: set.id,
            cardIDs: [card.cardID],
            mode: remove ? "exclude" : "include"
        }).then(function (res) {
            if (!res || res.code !== 0) {
                showMessage("操作失败：" + ((res && res.msg) || "未知错误"), 3000);
                return;
            }
            self._collectDeckID = set.id;
            self._saveSettings();
            self._invalidateV2Cards();   // 归属变了，筛选面板的卡数/到期数要重算
            showMessage((remove ? "已从「" : "已加入「") + set.name + "」", 1800);
        }, function () {
            showMessage("操作失败", 3000);
        });
    },

    /** 旗标菜单（贴第二行「旗标」按钮弹出） */
    _openFlagMenu: async function (card) {
        if (!card) return;
        var el = this._review.element ? this._review.element : this._review;
        var btn = null;
        if (el) {
            var cands = el.querySelectorAll('.fqa-op[data-op="flag"]');
            for (var i = 0; i < cands.length; i++) {
                if (cands[i].getClientRects().length) { btn = cands[i]; break; }
            }
        }
        var rect = btn ? btn.getBoundingClientRect() : { left: innerWidth - 60, bottom: 0 };
        var menu = new Menu();
        var items = await this._v2FlagItems(card);
        items.forEach(function (item) { menu.addItem(item); });
        this._openMenuAbove(menu, rect);
    },

    // ==================== V2 卡片管理（对齐原生会话菜单） ====================

    /** 把队列里的卡按条件移除，并保持 _idx 指向"当前这张" */
    _removeFromQueue: function (predicate) {
        var kept = [];
        var newIdx = 0;
        var removed = 0;
        for (var i = 0; i < this._cards.length; i++) {
            var c = this._cards[i];
            if (predicate(c)) { removed++; continue; }
            if (i < this._idx) { newIdx++; }
            kept.push(c);
        }
        this._cards = kept;
        this._idx = newIdx;
        return removed;
    },

    /** 队列变化后重算计数（比逐张 -1 更可靠：同源暂停会一次移除多张） */
    _syncQueueCounts: function () {
        if (!this._cardsData) return;
        var nw = 0;
        this._cards.forEach(function (c) { if (c && c.state === 0) { nw++; } });
        this._cardsData.cards = this._cards;
        this._cardsData.unreviewedCount = this._cards.length;
        this._cardsData.unreviewedNewCardCount = nw;
        this._cardsData.unreviewedOldCardCount = this._cards.length - nw;
    },

    /**
     * 单卡管理动作 + 从本轮移除（对齐原生 manageAndSkip）：
     * 埋藏 / 暂停 / 重置 / 改期后，这张卡不该继续出现在本轮。
     */
    _applyCardManage: async function (card, action, values, okText) {
        var body = { action: action, cardIDs: [card.cardID] };
        if (values) {
            Object.keys(values).forEach(function (k) { body[k] = values[k]; });
        }
        var res = await api.manage(body);
        if (!res || res.code !== 0) {
            showMessage("操作失败：" + this._kernelErrText((res && res.msg) || "未知错误"), 3000);
            return false;
        }
        this._invalidateV2Cards();
        this._invalidateTagsCache();
        if (this._v2Render) { delete this._v2Render["v2:" + card.cardID]; }
        this._removeFromQueue(function (c) { return c && c.cardID === card.cardID; });
        this._syncQueueCounts();
        if (okText) { showMessage(okText, 1800); }
        this._updateMeta();
        this._renderCard();
        return true;
    },

    /** 埋藏 / 取消埋藏（原生：buriedUntil = 明天 0 点，reason = user） */
    _v2Bury: async function (card) {
        this._clearAutoRate();
        var buried = (card.buriedUntil || 0) > Date.now();
        if (buried) {
            await this._applyCardManage(card, "unbury", null, "已取消埋藏");
            return;
        }
        await this._applyCardManage(card, "bury", {
            buriedUntil: C.nextLocalDay(),   // 与官方 nextLocalDay 同一口径
            reason: "user"
        }, "已埋藏，明天再出现");
    },

    /** 暂停 / 恢复（恢复后仍要手动在筛选里找，因为本轮已移除） */
    _v2Suspend: async function (card) {
        if (card.suspended) {
            await this._applyCardManage(card, "resume", null, "已恢复复习");
        } else {
            await this._applyCardManage(card, "suspend", null, "已暂停，可在筛选面板里恢复");
        }
    },

    /**
     * 暂停同源卡片：同一卡源派生出的所有卡一起暂停。
     * 用内核 queryCards 按 sourceID 查（含暂停/埋藏/失效），不能只查本地缓存。
     */
    _v2SuspendSource: async function (card) {
        this._clearAutoRate();
        if (!card || !card.sourceID) { showMessage("拿不到卡源信息", 2000); return; }
        var res = await api.queryCards({
            version: 1,
            root: { operator: "predicate", field: "sourceID", comparator: "equal", value: card.sourceID }
        });
        var ids = [];
        if (res && res.code === 0 && res.data && res.data.cards) {
            res.data.cards.forEach(function (it) {
                if (it && it.card && it.card.id) { ids.push(it.card.id); }
            });
        }
        if (!ids.length) { ids = [card.cardID]; }

        var mg = await api.manage({ action: "suspend", cardIDs: ids });
        if (!mg || mg.code !== 0) {
            showMessage("暂停失败：" + ((mg && mg.msg) || "未知错误"), 3000);
            return;
        }
        this._invalidateV2Cards();
        this._invalidateTagsCache();
        this._removeFromQueue(function (c) { return c && c.sourceID === card.sourceID; });
        this._syncQueueCounts();
        showMessage("已暂停同源的 " + ids.length + " 张卡", 2200);
        this._updateMeta();
        this._renderCard();
    },

    /** 放到最后（原「稍后学」）：只调整本轮出场顺序，不评分、不改排期 */
    _studyLater: function () {
        this._clearAutoRate();
        if (this._rateBusy) return;
        var card = this._cards ? this._cards[this._idx] : null;
        if (!card) return;
        if (this._cards.length <= 1) {
            showMessage("本轮只有这一张卡，无法推后", 1800);
            return;
        }
        var i = this._cards.indexOf(card);
        if (i < 0) return;
        this._cards.splice(i, 1);
        this._cards.push(card);
        if (i < this._idx) { this._idx = Math.max(0, this._idx - 1); }
        this._syncQueueCounts();
        this._updateMeta();
        this._renderCard();
        showMessage("已放到本轮最后", 1500);
    },

    // ==================== 卡片点评（答案下方的小块） ====================
    // 数据独立存 notes.json（{cardID: {text, updatedAt}}）。
    // 不用内核的 editLater.note —— 那个字段在「取消待编辑」时会被清空。

    /** 取当前卡的点评（归一化为 {items:[...]}；无则 null） */
    _noteOf: function (card) {
        if (!card || !this._notes) return null;
        var rec = this._notes[card.cardID];
        if (!rec) return null;
        if (Array.isArray(rec.items) && rec.items.length) return rec;
        if (typeof rec.text === "string" && rec.text.trim()) {
            rec = this._notes[card.cardID] = { items: [{ text: rec.text, updatedAt: rec.updatedAt || 0 }] };
            return rec;
        }
        return null;
    },

    /** 最新一条点评（无则 null） */
    _latestNote: function (card) {
        var rec = this._noteOf(card);
        return rec ? rec.items[rec.items.length - 1] : null;
    },

    /** 点评时间：今天只显示时分，同年显示月日，跨年带年份 */
    _fmtNoteTime: function (ts) {
        if (!ts) return "";
        var d = new Date(ts);
        var now = new Date();
        var hm = this._pad(d.getHours()) + ":" + this._pad(d.getMinutes());
        if (d.toDateString() === now.toDateString()) return "今天 " + hm;
        if (d.getFullYear() === now.getFullYear()) {
            return (d.getMonth() + 1) + " 月 " + d.getDate() + " 日 " + hm;
        }
        return this._fmtDate(ts) + " " + hm;
    },

    /**
     * 在答案内容下方渲染点评块（只读 / 编辑两态）。
     * editing=true 时直接进编辑态（点底部「点评」胶囊进来）。
     * 注意：只该在「答案已显示」之后调用 —— 答案前显示点评等于提前泄题。
     */
    _renderNote: function (card, dlg, editing) {
        var self = this;
        var blockEl = dlg && dlg.querySelector ? dlg.querySelector(".card__block") : null;
        if (!blockEl || !card) return;
        var old = blockEl.querySelector(".fqa-note");
        if (old) { old.remove(); }

        var note = this._noteOf(card);
        if (!note && !editing) return;

        var wrap = document.createElement("div");
        wrap.className = "fqa-note";

        if (editing) {
            wrap.innerHTML =
                '<div class="fqa-note-head">' +
                    '<span class="fqa-note-title">我的点评</span>' +
                    '<span class="fqa-note-tip">Ctrl/Cmd + Enter 保存</span>' +
                '</div>' +
                '<textarea class="fqa-note-input" maxlength="4000" placeholder="写下你自己的理解、易错点、记忆钩子…"></textarea>' +
                '<div class="fqa-note-acts">' +
                    '<button class="fqa-note-sync" title="同时写进卡片所在块的「块备注」，在文档里也能看到">存到块备注</button>' +
                    '<span class="fn__flex-1"></span>' +
                    '<button class="fqa-note-cancel">取消</button>' +
                    '<button class="fqa-note-save">保存</button>' +
                '</div>';
        } else {
            // 时间线：最新一条作为正文；更早的收进「共 N 条」折叠区
            var items = (note && note.items) || [];
            var latest = items.length ? items[items.length - 1] : { text: "", updatedAt: 0 };
            var countBtn = "";
            var histHtml = "";
            if (items.length > 1) {
                countBtn = '<button class="fqa-note-count" title="查看更早的想法">共 ' + items.length + ' 条 ▾</button>';
                var hist = [];
                for (var hi = items.length - 2; hi >= 0; hi--) {
                    hist.push(
                        '<div class="fqa-note-hist-item">' +
                            '<div class="fqa-note-hist-time">' + self._esc(self._fmtNoteTime(items[hi].updatedAt)) +
                                '<button class="fqa-note-hist-del" data-hidx="' + hi + '" title="删除这条">✕</button>' +
                            '</div>' +
                            '<div class="fqa-note-hist-text">' + self._esc(items[hi].text) + '</div>' +
                        '</div>');
                }
                histHtml = '<div class="fqa-note-history">' + hist.join("") + '</div>';
            }
            wrap.innerHTML =
                '<div class="fqa-note-head">' +
                    '<span class="fqa-note-title">我的点评</span>' +
                    countBtn +
                    '<span class="fqa-note-time">' + self._esc(self._fmtNoteTime(latest.updatedAt)) + '</span>' +
                '</div>' +
                '<div class="fqa-note-body">' + self._esc(latest.text) + '</div>' +
                histHtml +
                '<div class="fqa-note-acts fqa-note-acts--read">' +
                    '<button class="fqa-note-edit">编辑</button>' +
                    '<button class="fqa-note-del">删除</button>' +
                '</div>';
        }
        blockEl.appendChild(wrap);

        // ---- 只读态 ----
        var editBtn = wrap.querySelector(".fqa-note-edit");
        if (editBtn) {
            editBtn.addEventListener("click", function(e) {
                e.stopPropagation();
                self._renderNote(card, dlg, true);
            });
        }
        var delBtn = wrap.querySelector(".fqa-note-del");
        if (delBtn) {
            delBtn.addEventListener("click", function(e) {
                e.stopPropagation();
                var n = (note && note.items) ? note.items.length : 0;
                // 只有一条时删了也不心疼，多条历史是真数据：先确认
                if (n > 1) {
                    self._confirm("删除点评",
                        "这张卡有 <b>" + n + "</b> 条点评，删除后整条时间线都不可恢复。",
                        function () { self._saveNote(card, dlg, "", false); });
                } else {
                    self._saveNote(card, dlg, "", false);
                }
            });
        }
        // 「共 N 条」展开 / 收起更早的想法
        var countBtnEl = wrap.querySelector(".fqa-note-count");
        if (countBtnEl) {
            countBtnEl.addEventListener("click", function(e) {
                e.stopPropagation();
                wrap.classList.toggle("is-open");
                countBtnEl.textContent = wrap.classList.contains("is-open")
                    ? "收起 ▴" : "共 " + (note.items.length) + " 条 ▾";
            });
        }
        // 时间线里删单条
        wrap.querySelectorAll(".fqa-note-hist-del").forEach(function (btn) {
            btn.addEventListener("click", function(e) {
                e.stopPropagation();
                self._deleteNoteItem(card, dlg, parseInt(btn.getAttribute("data-hidx"), 10));
            });
        });

        // ---- 编辑态 ----
        var ta = wrap.querySelector(".fqa-note-input");
        if (!ta) return;
        var latestForEdit = note ? note.items[note.items.length - 1] : null;
        ta.value = latestForEdit ? latestForEdit.text : "";
        // 内容变长时自己撑高（最多 220px），省得在小框里滚来滚去
        var autoGrow = function () {
            ta.style.height = "auto";
            ta.style.height = Math.min(ta.scrollHeight + 2, 220) + "px";
        };
        ta.addEventListener("input", autoGrow);
        autoGrow();
        var save = function(syncBlock) {
            self._saveNote(card, dlg, ta.value, syncBlock);
        };
        ta.addEventListener("keydown", function(e) {
            // 复习页的全局快捷键已经排除了 TEXTAREA，这里只处理自己的两个组合键
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                e.stopPropagation();
                save(false);
            } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                self._renderNote(card, dlg);   // 放弃修改，回到只读态
            }
        });
        var saveBtn = wrap.querySelector(".fqa-note-save");
        if (saveBtn) { saveBtn.addEventListener("click", function(e) { e.stopPropagation(); save(false); }); }
        var syncBtn = wrap.querySelector(".fqa-note-sync");
        if (syncBtn) { syncBtn.addEventListener("click", function(e) { e.stopPropagation(); save(true); }); }
        var cancelBtn = wrap.querySelector(".fqa-note-cancel");
        if (cancelBtn) {
            cancelBtn.addEventListener("click", function(e) {
                e.stopPropagation();
                self._renderNote(card, dlg);
            });
        }
        setTimeout(function() {
            try { ta.focus(); } catch (err) { /* 焦点给不上不影响保存 */ }
            try { wrap.scrollIntoView({ block: "nearest" }); } catch (err2) { /* 老浏览器忽略 */ }
        }, 30);
    },

    /**
     * 写点评（空文本 = 删除整张卡的时间线）。
     * 5 分钟内的连续保存视为同一次编辑会话，覆盖最新一条 —— 改错字不会堆出碎历史；
     * 隔了 5 分钟再写（通常是隔天复习）则追加一条，保留想法的演变。
     */
    _saveNote: function (card, dlg, text, syncBlock) {
        var v = String(text == null ? "" : text).trim();
        this._notes = this._notes || {};
        if (!v) {
            delete this._notes[card.cardID];
        } else {
            var rec = this._notes[card.cardID];
            if (!rec || !Array.isArray(rec.items)) { rec = this._notes[card.cardID] = { items: [] }; }
            var last = rec.items[rec.items.length - 1];
            var now = Date.now();
            if (last && now - (last.updatedAt || 0) < 5 * 60000) {
                last.text = v;
                last.updatedAt = now;
            } else {
                rec.items.push({ text: v, updatedAt: now });
            }
        }
        this._saveNotes();
        this._renderNote(card, dlg);
        this._syncToolButtons(card, dlg);
        if (!v) { showMessage("已删除点评", 1400); return; }
        showMessage("已保存点评", 1400);
        if (syncBlock) { this._syncNoteToBlock(card, v); }
    },

    /** 删除时间线里的单条（删到只剩一条时仍是合法状态） */
    _deleteNoteItem: function (card, dlg, idx) {
        var rec = this._noteOf(card);
        if (!rec || !rec.items[idx]) return;
        rec.items.splice(idx, 1);
        if (!rec.items.length) {
            delete this._notes[card.cardID];
        }
        this._saveNotes();
        this._renderNote(card, dlg);
        this._syncToolButtons(card, dlg);
        showMessage("已删除该条", 1400);
    },

    /**
     * 卡片对应的**精确块 ID**（写块备注、定位到卡源都用它）。
     *
     * ⚠️ 千万别用 card.sourceID：V2 下它是 source 实体的 UUID（形如 8f63095a-f277-5b26-...），
     * 不是块 ID。拿它去调 /api/attr/getBlockAttrs / setBlockAttrs，内核直接回
     * "invalid ID argument"——之前的「写入块备注失败」就是这么来的。
     *
     * 数据层给 card.blockID 的初值是 sourceRootID（文档块 ID），真渲染时由
     * renderModel.references[].entityID 回填成精确块；没渲染过（如「我的点评」列表）
     * 就退回文档块，写完备注落在文档块上，至少能成功、也能在文档里看到。
     */
    _cardBlockID: function (card) {
        if (!card) return "";
        var root = card.sourceRootID || "";
        var bid = card.blockID || "";
        if (bid && bid !== root) { return bid; }              // 渲染时已回填的精确块
        var built = this._v2Render && this._v2Render["v2:" + card.cardID];
        if (built && built.primaryBlockID) { return built.primaryBlockID; }
        return bid || root;
    },

    /** 精确块 ID 的异步版：手上只有文档块时现问一次渲染模型（写块备注前调用） */
    _resolveBlockID: async function (card) {
        if (!card) return "";
        var id = this._cardBlockID(card);
        if (id && id !== (card.sourceRootID || "")) { return id; }
        try {
            // 只取 references（不拉 DOM，比 RENDER.build 轻），写完顺手回填 card.blockID
            var res = await api.renderModel(card.cardID, false);
            var refs = (res && res.code === 0 && res.data && res.data.references) || [];
            for (var i = 0; i < refs.length; i++) {
                if (refs[i] && refs[i].entityID) {
                    card.blockID = refs[i].entityID;
                    return refs[i].entityID;
                }
            }
        } catch (e) { /* 取不到就退回文档块兜底 */ }
        return id;
    },

    /**
     * 打开卡片对应的块并高亮（复习面板统计条、「我的点评」列表的「定位」共用）。
     * 块 ID 一律走 _resolveBlockID —— card.sourceID 是 source 实体 UUID，直接给 openTab
     * / openMobileFileById 会定位不到（或落到奇怪的位置）。
     * · PC 用 openTab；移动端用 openMobileFileById（openTab 在移动端是空操作）
     */
    _openCardSource: async function (card) {
        var blockID = await this._resolveBlockID(card);
        if (!blockID) { showMessage("拿不到卡源信息", 2000); return; }
        try {
            if (isMobile()) {
                if (typeof openMobileFileById === "function") {
                    openMobileFileById(this.app, blockID, ["cb-get-hl", "cb-get-context"]);
                } else {
                    window.open("siyuan://blocks/" + blockID, "_blank");
                }
            } else if (typeof openTab === "function") {
                openTab({
                    app: this.app,
                    doc: { id: blockID, action: ["cb-get-focus", "cb-get-hl", "cb-get-context"] },
                    keepCursor: false
                });
            } else {
                window.open("siyuan://blocks/" + blockID, "_blank");
            }
        } catch (e) { showMessage("定位失败", 2000); }
    },

    /**
     * 把点评写进卡片所在块的「块备注」（IAL 的 memo，原生悬浮能看到）。
     * 块已备注时**追加**而不是覆盖，避免抹掉用户自己的内容；同一条不重复追加。
     */
    _syncNoteToBlock: async function (card, text) {
        var blockID = await this._resolveBlockID(card);
        if (!blockID) { showMessage("找不到卡片所在的块", 2000); return; }
        try {
            var res = await fetchSyncPost("/api/attr/getBlockAttrs", { id: blockID });
            if (!res || res.code !== 0) {
                showMessage("写入块备注失败：" + ((res && res.msg) || "取不到块属性"), 3000);
                return;
            }
            var memo = (res.data && res.data.memo) || "";
            var body = "【闪卡点评】" + text;
            if (memo.indexOf(body) >= 0) { showMessage("块备注里已有这条点评", 1800); return; }
            var next = memo ? (memo + "\n" + body) : body;
            var w = await fetchSyncPost("/api/attr/setBlockAttrs", { id: blockID, attrs: { memo: next } });
            if (w && w.code === 0) {
                showMessage(memo ? "已追加到块备注" : "已写入块备注", 1800);
            } else {
                showMessage("写入块备注失败：" + ((w && w.msg) || "未知错误"), 3000);
            }
        } catch (e) {
            showMessage("写入块备注失败：" + ((e && e.message) || "请求异常"), 3000);
        }
    },

    /**
     * 「我的点评」汇总列表（筛选面板入口进来）：
     * 每行 = 卡片（文档名 + 最新点评 + 时间），多想法可展开时间线；
     * 行操作 = 定位到卡源块 / 删除整卡时间线。
     * 增删后只重画列表内容、不重建 Dialog —— 避免对话框闪一下、滚动位置跳回顶部。
     */
    _openNoteList: async function () {
        var self = this;
        var pack = null;
        try {
            pack = await this._v2NoteCards();
        } catch (e) {
            // 卡库读不出来（内核异常 / 旧内核）也要能进列表：退化成「只剩点评、卡信息缺失」，
            // 至少能把过期的点评删掉，不至于卡在门外
            var fallback = [];
            Object.keys(this._notes || {}).forEach(function (id) {
                fallback.push({ cardID: id, sourceID: "", sourceRootID: "", sourcePath: "", _missing: true, _noinfo: true });
            });
            pack = { cards: fallback, titles: {} };
        }
        var cards = (pack && pack.cards) || [];
        var titles = (pack && pack.titles) || {};
        if (!cards.length) { showMessage("还没有写过点评", 1600); return; }

        var openTls = {};          // 展开中的时间线（按 cardID 记，重画后仍保持展开）

        var rowHtml = function (c, i) {
            var rec = self._noteOf(c) || { items: [] };
            var items = rec.items;
            var latest = items.length ? items[items.length - 1] : { text: "", updatedAt: 0 };
            var title = c._missing ? (c._noinfo ? "（卡信息暂不可用）" : "（卡已删除）")
                : (titles[c.sourceRootID] || c.sourcePath || "（未知文档）");
            var when = self._fmtNoteTime(latest.updatedAt);
            var n = items.length;
            var isOpen = !!openTls[c.cardID];
            var tl = "";
            if (n > 1) {
                var parts = [];
                for (var k = n - 1; k >= 0; k--) {
                    parts.push(
                        '<div class="fqa-note-hist-item">' +
                            '<div class="fqa-note-hist-time">' + self._esc(self._fmtNoteTime(items[k].updatedAt)) +
                                '<button class="fqa-note-hist-del" data-idx="' + i + '" data-hidx="' + k + '" title="删除这条">✕</button>' +
                            '</div>' +
                            '<div class="fqa-note-hist-text">' + self._esc(items[k].text) + '</div>' +
                        '</div>');
                }
                tl = '<div class="fqa-note-timeline' + (isOpen ? "" : " fn__none") + '" data-tl="' + i + '">' + parts.join("") + '</div>';
            }
            return '<div class="fqa-managed-row fqa-note-row' + (isOpen ? " is-open" : "") + '">' +
                    '<div class="fqa-managed-main">' +
                        '<div class="fqa-managed-title" title="' + self._esc(title) + '">' + self._esc(title) + '</div>' +
                        '<div class="fqa-managed-sub">' +
                            (when ? '<span class="fqa-note-when">' + self._esc(when) + '</span>' : "") +
                            (c._missing
                                ? (c._noinfo ? '卡片信息暂时读不到，仍可删除这条点评' : '这条点评的卡片已不存在')
                                : self._esc(latest.text)) +
                        '</div>' +
                    '</div>' +
                    (n > 1 ? '<button class="b3-button b3-button--outline fqa-managed-act" data-act="tl" data-idx="' + i + '">' + (isOpen ? "收起" : n + " 条") + '</button>' : "") +
                    (c._missing ? "" : '<button class="b3-button b3-button--outline fqa-managed-act" data-act="open" data-idx="' + i + '">定位</button>') +
                    '<button class="b3-button b3-button--outline fqa-managed-act" data-act="del" data-idx="' + i + '">删除</button>' +
                '</div>' + tl;
        };

        var dlg;
        try {
            dlg = new Dialog({
                title: "我的点评（" + cards.length + "）",
                width: isMobile() ? "92vw" : "560px",
                content: '<div class="b3-dialog__content fqa-managed fqa-note-list"></div>' +
                    '<div class="b3-dialog__action">' +
                        '<button class="b3-button b3-button--cancel" id="fqa-nt-close">关闭</button>' +
                    '</div>'
            });
            dlg.element.classList.add("fqa-dialog");
        } catch (e) {
            showMessage("无法打开列表", 2000);
            return;
        }
        if (dlg.element && this._reviewHostSelfMade()) {
            dlg.element.style.zIndex = String(this._layerAbovePanel());
        }
        dlg.element.querySelector("#fqa-nt-close").addEventListener("click", function () { dlg.destroy(); });

        var listEl = dlg.element.querySelector(".fqa-note-list");
        var headEl = dlg.element.querySelector(".b3-dialog__header");

        /** 数据变了只重画内容；列表空了就关掉对话框 */
        var render = function () {
            if (!cards.length) { dlg.destroy(); showMessage("点评已全部删除", 1600); return; }
            if (headEl) { headEl.textContent = "我的点评（" + cards.length + "）"; }
            listEl.innerHTML = cards.map(rowHtml).join("");
            bind();
        };

        var dropCard = function (cardID) {
            for (var i = cards.length - 1; i >= 0; i--) {
                if (cards[i] && cards[i].cardID === cardID) { cards.splice(i, 1); }
            }
            delete openTls[cardID];
        };

        var bind = function () {
            listEl.querySelectorAll(".fqa-managed-act").forEach(function (btn) {
                btn.addEventListener("click", function () {
                    var act = btn.getAttribute("data-act");
                    var idx = parseInt(btn.getAttribute("data-idx"), 10);
                    var card = cards[idx];
                    if (!card) return;
                    if (act === "tl") {
                        var tl = listEl.querySelector('.fqa-note-timeline[data-tl="' + idx + '"]');
                        if (!tl) return;
                        tl.classList.toggle("fn__none");
                        var open = !tl.classList.contains("fn__none");
                        if (open) { openTls[card.cardID] = 1; } else { delete openTls[card.cardID]; }
                        btn.textContent = open ? "收起" : ((self._noteOf(card) || { items: [] }).items.length + " 条");
                        var row = btn.closest(".fqa-note-row");
                        if (row) { row.classList.toggle("is-open", open); }
                        return;
                    }
                    if (act === "open") {
                        // 定位到卡源块：PC openTab 高亮；移动端 openMobileFileById（openTab 在移动端是空操作）
                        self._openCardSource(card);
                        return;
                    }
                    if (act === "del") {
                        var n = (self._noteOf(card) || { items: [] }).items.length;
                        self._confirm("删除点评",
                            "删除这张卡的 <b>" + n + "</b> 条点评？该操作不可恢复。",
                            function () {
                                delete self._notes[card.cardID];
                                self._saveNotes();
                                dropCard(card.cardID);
                                render();
                            });
                    }
                });
            });

            // 时间线里删单条（删到 0 条时该卡从列表消失）
            listEl.querySelectorAll(".fqa-note-hist-del").forEach(function (btn) {
                btn.addEventListener("click", function (e) {
                    e.stopPropagation();
                    var idx = parseInt(btn.getAttribute("data-idx"), 10);
                    var hi = parseInt(btn.getAttribute("data-hidx"), 10);
                    var card = cards[idx];
                    var rec = card && self._noteOf(card);
                    if (!rec || !rec.items[hi]) return;
                    if (rec.items.length <= 1) {
                        self._confirm("删除点评", "这是这张卡最后一条点评，删除后整条记录都会消失。", function () {
                            delete self._notes[card.cardID];
                            self._saveNotes();
                            dropCard(card.cardID);
                            render();
                        });
                        return;
                    }
                    rec.items.splice(hi, 1);
                    self._saveNotes();
                    showMessage("已删除该条", 1400);
                    render();          // 原地刷新，展开状态保留
                });
            });
        };

        render();
    },

    /** 稍后编辑 / 待编辑：先取当前 revisionID，避免覆盖另一窗口的修改 */
    _v2EditLater: async function (card) {
        var self = this;
        var ent = await api.getEntity("card", card.cardID);
        if (!ent || ent.code !== 0 || !ent.data || !ent.data.found) {
            showMessage("读取卡片失败：" + ((ent && ent.msg) || "未知错误"), 3000);
            return;
        }
        var rev = ent.data.revision || {};
        var pending = (rev.payload && rev.payload.editLater) || null;
        var revID = rev.revisionID || "";
        var dlg;
        try {
            dlg = new Dialog({
                title: pending ? "待编辑" : "稍后编辑",
                width: isMobile() ? "92vw" : "460px",
                content: '<div class="b3-dialog__content">' +
                    '<div class="b3-label__text">' + (pending
                        ? "这张卡已标记为待编辑。可以更新备注，或标记完成。"
                        : "标记后这张卡会进入「待编辑」，方便之后统一处理（不改变复习排期）。") + '</div>' +
                    '<div class="fn__hr"></div>' +
                    '<textarea class="b3-text-field fn__block" id="fqa-el-note" rows="4" maxlength="4000" placeholder="备注（可选）">' +
                        this._esc(pending ? (pending.note || "") : "") + '</textarea>' +
                    '</div><div class="b3-dialog__action">' +
                    '<button class="b3-button b3-button--cancel" id="fqa-el-cancel">取消</button><div class="fn__space"></div>' +
                    (pending ? '<button class="b3-button b3-button--outline" id="fqa-el-done">标记完成</button><div class="fn__space"></div>' : '') +
                    '<button class="b3-button b3-button--text" id="fqa-el-save">' + (pending ? "保存" : "标记待编辑") + '</button>' +
                    '</div>'
            });
            dlg.element.classList.add("fqa-dialog");
        } catch (e) {
            showMessage("无法打开对话框", 2000);
            return;
        }
        this._setDialogWidth(dlg, isMobile() ? "92vw" : "420px");
        if (dlg.element && this._reviewHostSelfMade()) {
            dlg.element.style.zIndex = String(this._layerAbovePanel());
        }
        var noteEl = dlg.element.querySelector("#fqa-el-note");
        var saveBtn = dlg.element.querySelector("#fqa-el-save");
        var doneBtn = dlg.element.querySelector("#fqa-el-done");
        dlg.element.querySelector("#fqa-el-cancel").addEventListener("click", function() { dlg.destroy(); });

        function submit(enabled) {
            var note = enabled ? (noteEl.value || "").trim() : "";
            api.setEditLater({
                cardID: card.cardID,
                enabled: enabled,
                note: note,
                expectedRevisionID: revID
            }).then(function(res) {
                if (!res || res.code !== 0) {
                    showMessage("保存失败：" + ((res && res.msg) || "未知错误"), 3000);
                    return;
                }
                dlg.destroy();
                self._v2Render = self._v2Render || {};
                delete self._v2Render["v2:" + card.cardID];
                showMessage(enabled ? "已标记为待编辑" : "已标记完成", 1600);
                if (enabled) {
                    card.editLater = { note: note };
                    self._removeFromQueue(function (c) { return c && c.cardID === card.cardID; });
                    self._syncQueueCounts();
                    self._updateMeta();
                    self._renderCard();
                }
            }).catch(function() { showMessage("保存失败", 3000); });
        }
        saveBtn.addEventListener("click", function() { submit(true); });
        if (doneBtn) { doneBtn.addEventListener("click", function() { submit(false); }); }
        if (noteEl) { noteEl.focus(); }
    },

    /** 旗标子菜单（7 色 + 无旗标）。名称优先用工作区里改过的旗标定义。 */
    _v2FlagItems: async function (card) {
        var self = this;
        var names = ["无旗标", "红", "橙", "绿", "蓝", "紫", "青", "粉"];
        if (!this._flagNames) {
            this._flagNames = {};
            try {
                var defs = await api.flagDefinitions();
                (defs || []).forEach(function (d) {
                    if (d && d.flag && d.name) self._flagNames[d.flag] = d.name;
                });
            } catch (e) { /* 定义拉不到就用颜色名 */ }
        }
        var custom = this._flagNames;
        return FLAG_COLORS.map(function (color, flag) {
            var item = {
                id: "fqaFlag" + flag,
                icon: flag === 0 ? "iconClose" : "iconBookmark",
                label: flag === 0 ? names[0] : (custom[flag] || names[flag]),
                checked: (card.flag || 0) === flag,
                click: function() { self._v2SetFlag(card, flag); }
            };
            if (color) {
                item.bind = function (element) {
                    var svg = element.querySelector("svg");
                    if (svg) { svg.style.color = color; }
                };
            }
            return item;
        });
    },

    _v2SetFlag: async function (card, flag) {
        var res = await api.manage({ action: "setFlag", cardIDs: [card.cardID], flag: flag });
        if (!res || res.code !== 0) {
            showMessage("设置旗标失败：" + ((res && res.msg) || "未知错误"), 3000);
            return;
        }
        card.flag = flag;
        this._invalidateV2Cards();
        // 头栏旗标色点 + 第二行「旗标」按钮颜色当场刷新，不用等下一张卡
        var el = this._review && (this._review.element ? this._review.element : this._review);
        if (el) { this._syncCardBadges(el, card); }
        showMessage(flag ? "已设置旗标" : "已清除旗标", 1200);
    },

    /**
     * 标签选择（V2 的闪卡标签，不是思源块标签 #xxx#）。
     * 内核 setTagAssignments 是整体替换，所以每次点了就提交当前全量集合。
     */
    _v2OpenTagPicker: async function (card, targetType) {
        var self = this;
        var tags = await api.tags();
        var el = this._review.element ? this._review.element : this._review;
        // 锚点：卡源标签贴第二行「卡源标签」按钮；卡片标签贴当前可见的底部「标签」按钮
        // （答案前 / 后各有一个「标签」，两个都可能在，取实际渲染出来的那个）
        var btn = null;
        if (el) {
            var cands = el.querySelectorAll(targetType === "card" ? ".fqa-tool-tag" : '.fqa-op[data-op="tagSource"]');
            for (var bi = 0; bi < cands.length; bi++) {
                if (cands[bi].getClientRects().length) { btn = cands[bi]; break; }
            }
            if (!btn) { btn = cands[0] || null; }
        }
        var rect = btn ? btn.getBoundingClientRect() : { left: innerWidth - 60, bottom: 0 };
        var current = (targetType === "card" ? (card.cardTagIDs || []) : (card.sourceTagIDs || [])).slice();
        var menu = new Menu();
        if (!tags.length) {
            menu.addItem({
                id: "noTag", type: "readonly",
                label: "还没有闪卡标签<br><span class='ft__on-surface'>闪卡标签与笔记里的 #标签# 是两套体系</span>"
            });
        } else {
            tags.forEach(function (t) {
                menu.addItem({
                    id: t.id,
                    label: t.name,
                    checked: current.indexOf(t.id) >= 0,
                    click: function() { self._v2ToggleTag(card, targetType, t.id); }
                });
            });
        }
        menu.addSeparator();
        menu.addItem({
            id: "createTag", icon: "iconAdd", label: "新建标签…",
            click: function() { self._v2CreateTag(card, targetType); }
        });
        menu.addItem({
            id: "manageTag", icon: "iconEdit", label: "管理标签…",
            click: function() { self._openTagManager(); }
        });
        this._openMenuAbove(menu, rect);
    },

    /**
     * 官方 Dialog 的 `width` 选项在 3.9 上已经不落到 .b3-dialog__container 了：
     * .b3-dialog 是全屏 flex 容器，真正需要宽度的是里面的 container，它默认
     * `flex-grow:0` + `max-width:88vw`，于是内容（grid 的 1fr 两列）会把它顶到 88vw，
     * 表现为"弹窗横穿半个屏幕"。这里统一显式设宽，并锁住不参与 flex 拉伸。
     * @param {Object} dlg Dialog 实例
     * @param {string} w   CSS 宽度，如 "260px"
     */
    _setDialogWidth: function (dlg, w) {
        try {
            var host = dlg && dlg.element && dlg.element.querySelector(".b3-dialog__container");
            if (!host) return;
            host.style.width = w;
            host.style.maxWidth = "calc(100vw - 24px)";
            host.style.flex = "0 0 auto";
        } catch (e) { /* 结构变了就退回默认宽度，不影响功能 */ }
    },

    /**
     * 标签管理（v25.0.0 起：胶囊两列，紧凑且带删除）。
     *
     * 交互：
     *   - 点胶囊本体 → 就地变输入框，回车保存 / Esc 取消 / 失焦也保存
     *   - 点胶囊右侧 ✕ → 胶囊进入待删态（红底划线），再点一次才真删
     *   - 右下「＋ 新建」→ 就地输入，回车创建
     *
     * ⚠️ 内核只有 saveTag（建/改名），**没有删除标签实体的接口**
     *    （3.9.0-alpha.6 的 /api/flashcard/* 里穷举过，deleteTag / deleteEntity 均不存在）。
     *    所以「删除」= 把这个 tagID 从所有卡片、所有卡源上解绑，卡片本身一张不删；
     *    内核里仍残留一个 0 卡的标签实体，只是不再出现在任何列表里。
     *
     * @param {Function} [onChanged] 改名 / 删除 / 新建后回调，面板用它刷新标签列表
     */
    _openTagManager: async function (onChanged) {
        var self = this;
        var tags = await api.tags();
        var state = {
            tags: tags.map(function (t) { return { id: t.id, name: t.name, revisionID: t.revisionID, payload: t.payload }; })
                // 按名字排，避免沿用内核返回顺序（与页面列表的到期排序不同，这里要稳定可找）
                .sort(function (a, b) { return String(a.name).localeCompare(String(b.name), "zh"); }),
            count: null,      // tagID → 卡数；异步补，拿不到就不显示数字
            editIdx: -1,
            armIdx: -1,
            creating: false
        };

        var dlg;
        try {
            dlg = new Dialog({
                title: "闪卡标签",
                width: isMobile() ? "92vw" : "260px",
                content: '<div class="b3-dialog__content fqa-tagmgr">' +
                        '<div class="fqa-tm-head"></div>' +
                        '<div class="fqa-tm-grid"></div>' +
                    '</div>' +
                    '<div class="b3-dialog__action">' +
                        '<button class="b3-button b3-button--cancel" id="fqa-tm-close">关闭</button>' +
                    '</div>'
            });
            dlg.element.classList.add("fqa-dialog");
        } catch (e) {
            showMessage("无法打开标签管理", 2000);
            return;
        }
        this._setDialogWidth(dlg, isMobile() ? "92vw" : "260px");
        // 官方 Dialog 的 z-index 取自全局计数器（通常 < 1000），会被自研复习面板（1002）
        // 和筛选面板（1030）盖住。从「选择复习范围 → 标签 → 管理」进来时面板是开着的，
        // 必须把弹层顶到面板之上，否则弹窗看着"没反应"。
        if (dlg.element && (this._reviewHostSelfMade() || this._panel)) {
            dlg.element.style.zIndex = String(this._layerAbovePanel());
        }
        var grid = dlg.element.querySelector(".fqa-tm-grid");
        var headEl = dlg.element.querySelector(".fqa-tm-head");

        function notify() {
            if (typeof onChanged === "function") { try { onChanged(); } catch (e) { /* 刷新失败不影响对话框 */ } }
        }

        function paint() {
            var html = state.tags.map(function (t, i) {
                if (state.editIdx === i) {
                    return '<div class="fqa-tm-chip is-edit">' +
                        '<input class="fqa-tm-inp" maxlength="60" value="' + self._esc(t.name) + '">' +
                    '</div>';
                }
                var arming = state.armIdx === i;
                var c = state.count ? state.count[t.id] : null;
                return '<div class="fqa-tm-chip' + (arming ? " is-arm" : "") + '" data-idx="' + i + '">' +
                    '<span class="fqa-tm-name" title="' + self._esc(t.name) + '">' + self._esc(t.name) + '</span>' +
                    (c == null ? "" : '<span class="fqa-tm-cnt">' + c + '</span>') +
                    '<button class="fqa-tm-del" data-del="' + i + '" title="' +
                        (arming ? "再点一次删除" : "删除") + '">' + (arming ? "删" : "✕") + '</button>' +
                '</div>';
            }).join("");

            html += state.creating
                ? '<div class="fqa-tm-chip is-edit"><input class="fqa-tm-inp" maxlength="60" value="" placeholder="新标签名"></div>'
                : '<button class="fqa-tm-new" data-new="1">＋ 新建</button>';
            if (!state.tags.length && !state.creating) {
                html = '<div class="fqa-tm-empty">还没有闪卡标签</div>' + html;
            }

            grid.innerHTML = html;
            if (headEl) {
                headEl.innerHTML = '共 <b>' + state.tags.length + '</b> 个 · 点名字改，✕ 两下删除';
            }
            var inp = grid.querySelector(".fqa-tm-inp");
            if (inp && dlg.element.contains(inp) && document.activeElement !== inp) {
                inp.focus();
                if (inp.select) inp.select();
            }
        }

        function readInp() {
            var inp = grid.querySelector(".fqa-tm-inp");
            return inp ? String(inp.value || "").trim() : "";
        }

        function paintLater() {
            // 卡数是异步补的：正在编辑时不要重画，否则输入框会被打断
            if (state.editIdx < 0 && !state.creating) { paint(); }
        }

        function saveRename(tag, name) {
            api.saveTag({
                tagID: tag.id,
                name: name,
                expectedRevisionID: tag.revisionID,
                updatedAt: Date.now()
            }).then(function (res) {
                if (!res || res.code !== 0) {
                    var msg = (res && res.msg) || "未知错误";
                    if (/duplicat/i.test(msg)) { msg = "已有同名标签，换个名字试试"; }
                    showMessage("改名失败：" + msg, 3000);
                    return;
                }
                // 拿新 revisionID：下次改名要用，否则会被并发校验拒掉
                tag.name = name;
                tag.revisionID = (res.data && res.data.revisionID) || tag.revisionID;
                self._invalidateV2Cards();
                self._invalidateTagsCache();
                paint();
                showMessage("已改名为「" + name + "」", 1600);
                notify();
            });
        }

        function commitEdit() {
            var i = state.editIdx;
            if (i < 0) return;
            var tag = state.tags[i];
            var name = readInp();
            state.editIdx = -1;
            paint();
            if (!tag || !name || name === tag.name) return;
            saveRename(tag, name);
        }

        function commitCreate() {
            if (!state.creating) return;
            var name = readInp();
            state.creating = false;
            paint();
            if (!name) return;
            var id = api.uuid();
            api.saveTag({ tagID: id, name: name, updatedAt: Date.now() }).then(function (res) {
                if (!res || res.code !== 0) {
                    var msg = (res && res.msg) || "未知错误";
                    if (/duplicat/i.test(msg)) { msg = "已有同名标签"; }
                    showMessage("新建失败：" + msg, 3000);
                    return;
                }
                state.tags.push({
                    id: id,
                    name: name,
                    revisionID: (res.data && res.data.revisionID) || "",
                    payload: (res.data && res.data.payload) || null
                });
                if (state.count) { state.count[id] = 0; }
                paint();
                showMessage("已创建标签「" + name + "」", 1600);
                notify();
            });
        }

        async function onDeleteChip(i) {
            var tag = state.tags[i];
            if (!tag) return;
            if (state.armIdx !== i) {
                // 第一下只进入待删态，避免误触不可逆
                state.armIdx = i;
                state.editIdx = -1;
                state.creating = false;
                paint();
                return;
            }
            state.armIdx = -1;
            var chip = grid.querySelector('.fqa-tm-chip[data-idx="' + i + '"]');
            if (chip) { chip.classList.add("is-busy"); }
            showMessage("正在删除「" + tag.name + "」…", 1500);
            // ① 先解除所有卡片 / 卡源上的归属：不清引用直接删实体会在原生菜单里留死链
            var r = await self._tagDetachEverywhere(tag.id);
            if (r.fail) {
                paint();
                showMessage("有 " + r.fail + " 处解绑失败" + (r.msg ? "：" + r.msg : "") + "，请重试", 4000);
                return;
            }
            // ② 再删标签实体本身。只解绑是不够的：listEntities 按实体表返回，
            //    0 张卡的标签照样列出来，表现就是「删了又出现」。
            var del = await self._deleteTagEntity(tag);
            if (!del.ok) {
                paint();
                showMessage("标签已从卡片上解绑，但删除失败：" + del.msg, 5000);
                return;
            }
            state.tags.splice(i, 1);
            if (state.count) { delete state.count[tag.id]; }
            if (state.editIdx > i) { state.editIdx--; }
            paint();
            showMessage("已删除「" + tag.name + "」：解除 " + r.cards + " 张卡 · " + r.sources + " 个卡源", 2600);
            notify();
        }

        grid.addEventListener("click", function (e) {
            var t = e.target;
            if (!t || !t.closest) return;

            var del = t.closest("[data-del]");
            if (del) {
                e.stopPropagation();
                onDeleteChip(parseInt(del.getAttribute("data-del"), 10));
                return;
            }
            if (t.closest("[data-new]")) {
                e.stopPropagation();
                state.creating = true;
                state.editIdx = -1;
                state.armIdx = -1;
                paint();
                return;
            }
            var chip = t.closest(".fqa-tm-chip[data-idx]");
            if (!chip) return;
            var idx = parseInt(chip.getAttribute("data-idx"), 10);
            if (state.armIdx >= 0) {
                // 待删态下点别处 = 取消，不进入改名
                state.armIdx = -1;
                state.editIdx = -1;
                paint();
                return;
            }
            if (state.editIdx === idx) return;
            state.editIdx = idx;
            state.creating = false;
            paint();
        });

        grid.addEventListener("keydown", function (e) {
            if (!e.target || !e.target.classList || !e.target.classList.contains("fqa-tm-inp")) return;
            if (e.key === "Enter") {
                e.preventDefault();
                if (state.creating) { commitCreate(); } else { commitEdit(); }
            } else if (e.key === "Escape") {
                e.preventDefault();
                state.editIdx = -1;
                state.creating = false;
                paint();
            }
        });

        // 失焦即存：focusout 在 click 之前同步触发，所以直接提交不会和"点下一行"打架
        grid.addEventListener("focusout", function (e) {
            if (!e.target || !e.target.classList || !e.target.classList.contains("fqa-tm-inp")) return;
            if (state.creating) { commitCreate(); } else { commitEdit(); }
        });

        dlg.element.querySelector("#fqa-tm-close").addEventListener("click", function () { dlg.destroy(); });
        paint();

        // 卡数（与「标签」页签同口径：卡上 + 卡源上挂了都算）异步补齐
        this._fetchFlashTags().then(function (list) {
            var c = {};
            (list || []).forEach(function (x) { c[x.id] = x.cards || 0; });
            state.count = c;
            paintLater();
        }).catch(function () { /* 拿不到卡数就不显示 */ });
    },

    /**
     * 删除标签实体（软删，listEntities 之后不再返回它）。
     * revisionID 可能已被别的窗口改名顶掉（内核报 revision conflict），
     * 冲突时重拉一次标签表、带上新 revision 再试一次。
     * @return {Promise<{ok:boolean, msg:string}>}
     */
    _deleteTagEntity: async function (tag) {
        var cur = tag;
        if (!cur.payload || !cur.revisionID) {
            // 刚在本次会话里新建的标签只有 id/name，删之前先把实体取全（payload 是删的必需项）
            var all = await api.tags();
            for (var k = 0; k < all.length; k++) { if (all[k].id === tag.id) { cur = all[k]; } }
        }
        var res = await api.deleteTag({ id: cur.id, revisionID: cur.revisionID, payload: cur.payload });
        if (res && res.code === 0) {
            this._invalidateTagsCache();
            return { ok: true, msg: "" };
        }
        var msg = (res && res.msg) || "";
        if (/revision/i.test(msg)) {
            var list = await api.tags();
            var fresh = null;
            for (var i = 0; i < list.length; i++) {
                if (list[i].id === tag.id) { fresh = list[i]; }
            }
            if (fresh) {
                res = await api.deleteTag({ id: fresh.id, revisionID: fresh.revisionID, payload: fresh.payload });
                if (res && res.code === 0) {
                    this._invalidateTagsCache();
                    return { ok: true, msg: "" };
                }
                msg = (res && res.msg) || msg;
            }
        }
        return { ok: false, msg: msg || "未知错误" };
    },

    /**
     * 把一个闪卡标签从所有卡片、所有卡源上解绑（不动卡片本身）。
     * setTagAssignments 是「整体替换」，所以必须按「剩余 tagIDs 集合」分组提交：
     * 同一组里的 target 共享同一个剩余集合，才能一次请求带一批 ID。
     * @return {Promise<{cards:number, sources:number, fail:number, msg:string}>}
     */
    _tagDetachEverywhere: async function (tagID) {
        var all = this._uniqCards(await this._v2AllCards());
        var groups = {};

        function addGroup(type, ids, tagIDs) {
            var rest = (tagIDs || []).filter(function (x) { return x !== tagID; }).sort();
            var k = type + "|" + rest.join(",");
            var g = groups[k] || (groups[k] = { type: type, tags: rest, ids: {} });
            (ids || []).forEach(function (id) { if (id) { g.ids[id] = 1; } });
        }

        all.forEach(function (c) {
            if (!c) return;
            if ((c.cardTagIDs || []).indexOf(tagID) >= 0) { addGroup("card", [c.cardID], c.cardTagIDs); }
            if ((c.sourceTagIDs || []).indexOf(tagID) >= 0) { addGroup("source", [c.sourceID], c.sourceTagIDs); }
        });

        var cards = 0, sources = 0, fail = 0, msg = "";
        var keys = Object.keys(groups);
        for (var i = 0; i < keys.length; i++) {
            var g = groups[keys[i]];
            var ids = Object.keys(g.ids);
            for (var k = 0; k < ids.length; k += 200) {
                var chunk = ids.slice(k, k + 200);
                var res = await api.setTags({ targetType: g.type, targetIDs: chunk, tagIDs: g.tags });
                if (!res || res.code !== 0) {
                    fail += chunk.length;
                    if (!msg) { msg = (res && res.msg) || "未知错误"; }
                } else if (g.type === "card") { cards += chunk.length; } else { sources += chunk.length; }
            }
        }
        if (cards || sources) {
            this._invalidateV2Cards();
            this._invalidateTagsCache();
        }
        return { cards: cards, sources: sources, fail: fail, msg: msg };
    },

    /** 新建闪卡标签，建成后直接挂到当前卡/卡源上 */
    _v2CreateTag: function (card, targetType) {
        var self = this;
        var dlg;
        try {
            dlg = new Dialog({
                title: "新建闪卡标签",
                // 单行输入的小表单，宽度给够就行：手机上 92vw，PC 上 440px 封顶
                width: "min(92vw, 440px)",
                content: '<div class="b3-dialog__content">' +
                    '<div class="b3-label__text">闪卡标签只用来组织卡片，和笔记里的 #标签# 是两套体系，不会显示在正文里。</div>' +
                    '<div class="fn__hr"></div>' +
                    '<input class="b3-text-field fn__block" id="fqa-tag-name" placeholder="标签名，例如「易错」「重点」" maxlength="60">' +
                    '</div><div class="b3-dialog__action">' +
                    '<button class="b3-button b3-button--cancel" id="fqa-tag-cancel">取消</button>' +
                    '<div class="fn__space"></div>' +
                    '<button class="b3-button b3-button--text" id="fqa-tag-save">创建并添加</button>' +
                    '</div>'
            });
            dlg.element.classList.add("fqa-dialog");
            // 单行输入的小表单：手机满宽、PC 封顶 440px。
            // 走 _setDialogWidth 显式锁宽（内联压过 .fqa-dialog 的 flex 规则），
            // 否则容器会被拉成 88vw 的一条长带。
            this._setDialogWidth(dlg, "min(92vw, 440px)");
        } catch (e) {
            showMessage("无法打开对话框", 2000);
            return;
        }
        if (dlg.element && this._reviewHostSelfMade()) {
            dlg.element.style.zIndex = String(this._layerAbovePanel());
        }
        var input = dlg.element.querySelector("#fqa-tag-name");
        var saveBtn = dlg.element.querySelector("#fqa-tag-save");
        dlg.element.querySelector("#fqa-tag-cancel").addEventListener("click", function () { dlg.destroy(); });

        function submit() {
            var name = (input.value || "").trim();
            if (!name) { input.focus(); return; }
            saveBtn.disabled = true;
            saveBtn.textContent = "创建中…";
            // 新建标签：tagID 由客户端生成（内核要求必填）
            api.saveTag({ tagID: api.uuid(), name: name, updatedAt: Date.now() }).then(function (res) {
                if (!res || res.code !== 0) {
                    saveBtn.disabled = false;
                    saveBtn.textContent = "创建并添加";
                    var msg = (res && res.msg) || "未知错误";
                    // 内核按"同级同名"去重，原文是 flashcard tag sibling name is duplicated at [xx]
                    if (/duplicated/i.test(msg)) { msg = "已有同名标签，换个名字试试"; }
                    showMessage("创建失败：" + msg, 3000);
                    return;
                }
                var tagID = (res.data && res.data.entityID) || "";
                dlg.destroy();
                if (tagID) {
                    self._v2AddTag(card, targetType, tagID).then(function (added) {
                        showMessage(added ? "已创建并添加标签「" + name + "」" : "已创建标签「" + name + "」", 1800);
                    });
                } else {
                    showMessage("已创建标签「" + name + "」", 1800);
                }
            }).catch(function () {
                saveBtn.disabled = false;
                saveBtn.textContent = "创建并添加";
                showMessage("创建失败", 3000);
            });
        }

        saveBtn.addEventListener("click", submit);
        if (input) {
            input.focus();
            input.addEventListener("keydown", function (e) {
                if (e.key === "Enter") { submit(); }
            });
        }
    },

    /** 确保某个标签挂到卡/卡源上（setTagAssignments 是整体替换，这里提交并集） */
    _v2AddTag: async function (card, targetType, tagID) {
        var key = targetType === "card" ? "cardTagIDs" : "sourceTagIDs";
        var cur = (card[key] || []).slice();
        if (cur.indexOf(tagID) < 0) { cur.push(tagID); }
        var res = await api.setTags({
            targetType: targetType,
            targetIDs: [targetType === "card" ? card.cardID : card.sourceID],
            tagIDs: cur
        });
        if (!res || res.code !== 0) {
            showMessage("添加标签失败：" + ((res && res.msg) || "未知错误"), 3000);
            return false;
        }
        card[key] = cur;
        this._invalidateV2Cards();
        return true;
    },

    _v2ToggleTag: async function (card, targetType, tagID) {
        var key = targetType === "card" ? "cardTagIDs" : "sourceTagIDs";
        var cur = (card[key] || []).slice();
        var at = cur.indexOf(tagID);
        var adding = at < 0;
        if (adding) { cur.push(tagID); } else { cur.splice(at, 1); }
        var res = await api.setTags({
            targetType: targetType,
            targetIDs: [targetType === "card" ? card.cardID : card.sourceID],
            tagIDs: cur
        });
        if (!res || res.code !== 0) {
            showMessage("设置标签失败：" + ((res && res.msg) || "未知错误"), 3000);
            return;
        }
        card[key] = cur;
        this._invalidateV2Cards();
        showMessage((adding ? "已添加" : "已移除") + "标签（" + (targetType === "card" ? "闪卡" : "卡源") + "）", 1600);
    },

    /**
     * 已暂停 / 待编辑两类卡的汇总列表。
     * 这两类卡不会进正常队列，没有独立入口的话用户标记完就再也找不到——
     * 表现就是"我的卡丢了"。列表里可以直接恢复 / 标记完成。
     */
    _openManagedList: async function (kind) {
        var self = this;
        var isSusp = kind === "suspended";
        var pack = await this._v2ManagedCards(isSusp ? "suspended" : "editLater");
        var cards = (pack && pack.cards) || [];
        var titles = (pack && pack.titles) || {};

        var rows = cards.map(function (c, i) {
            var title = titles[c.sourceRootID] || c.sourceRootID || "（未知文档）";
            var sub;
            if (isSusp) {
                sub = c.stateName === "new" ? "新卡 · 未开始"
                    : (c.due ? "到期 " + self._fmtDate(c.due) : "学习中");
            } else {
                sub = (c.editLater && c.editLater.note) ? self._esc(c.editLater.note) : "（无备注）";
            }
            return '<div class="fqa-managed-row">' +
                '<div class="fqa-managed-main">' +
                    '<div class="fqa-managed-title" title="' + self._esc(title) + '">' + self._esc(title) + '</div>' +
                    '<div class="fqa-managed-sub">' + sub + '</div>' +
                '</div>' +
                '<button class="b3-button b3-button--outline fqa-managed-act" data-idx="' + i + '" data-act="' +
                    (isSusp ? "restore" : "done") + '">' + (isSusp ? "恢复" : "完成") + '</button>' +
                (isSusp ? "" : '<button class="b3-button b3-button--outline fqa-managed-act" data-idx="' + i +
                    '" data-act="note">备注</button>') +
            '</div>';
        }).join("");

        if (!rows) {
            rows = '<div class="fqa-managed-empty">' +
                (isSusp ? "没有被暂停的卡片" : "没有待编辑的卡片") + '</div>';
        }

        var dlg;
        try {
            dlg = new Dialog({
                title: (isSusp ? "已暂停的卡片" : "待编辑的卡片") + "（" + cards.length + "）",
                width: isMobile() ? "92vw" : "560px",
                content: '<div class="b3-dialog__content fqa-managed">' + rows + '</div>' +
                    '<div class="b3-dialog__action">' +
                        '<button class="b3-button b3-button--cancel" id="fqa-mg-close">关闭</button>' +
                    '</div>'
            });
            dlg.element.classList.add("fqa-dialog");
        } catch (e) {
            showMessage("无法打开列表", 2000);
            return;
        }
        if (dlg.element && this._reviewHostSelfMade()) {
            dlg.element.style.zIndex = String(this._layerAbovePanel());
        }
        dlg.element.querySelector("#fqa-mg-close").addEventListener("click", function () { dlg.destroy(); });

        dlg.element.querySelectorAll(".fqa-managed-act").forEach(function (btn) {
            btn.addEventListener("click", async function () {
                var card = cards[parseInt(btn.getAttribute("data-idx"), 10)];
                if (!card) return;
                // 「备注」直接复用稍后编辑对话框（能改备注也能标完成），改完回来刷新列表
                if (btn.getAttribute("data-act") === "note") {
                    dlg.destroy();
                    self._v2EditLater(card);
                    return;
                }
                btn.disabled = true;
                btn.textContent = "处理中…";
                var ok = isSusp ? await self._v2RestoreCard(card) : await self._v2CompleteEdit(card);
                if (ok) {
                    dlg.destroy();
                    self._openManagedList(kind);   // 重新拉一次，剩余数量实时更新
                } else {
                    btn.disabled = false;
                    btn.textContent = isSusp ? "恢复" : "完成";
                }
            });
        });
    },

    /** 恢复一张被暂停的卡 */
    _v2RestoreCard: async function (card) {
        var res = await api.manage({ action: "resume", cardIDs: [card.cardID] });
        if (!res || res.code !== 0) {
            showMessage("恢复失败：" + ((res && res.msg) || "未知错误"), 3000);
            return false;
        }
        this._invalidateV2Cards();
        this._invalidateTagsCache();
        showMessage("已恢复复习", 1400);
        return true;
    },

    /** 把一张卡从「待编辑」标记完成（要先取最新 revisionID） */
    _v2CompleteEdit: async function (card) {
        var ent = await api.getEntity("card", card.cardID);
        if (!ent || ent.code !== 0 || !ent.data || !ent.data.found) {
            showMessage("读取卡片失败：" + ((ent && ent.msg) || "未知错误"), 3000);
            return false;
        }
        var revID = (ent.data.revision || {}).revisionID || "";
        var res = await api.setEditLater({ cardID: card.cardID, enabled: false, expectedRevisionID: revID });
        if (!res || res.code !== 0) {
            showMessage("操作失败：" + ((res && res.msg) || "未知错误"), 3000);
            return false;
        }
        this._invalidateV2Cards();
        showMessage("已标记完成", 1400);
        return true;
    },

    /** 设置到期时间（对齐原生：batchSetRiffCardsDueTime，随后移除当前卡） */

    _setDueTime: function (card) {
        this._clearAutoRate();
        var self = this;
        var dlg;
        try {
            dlg = new Dialog({
                title: "设置到期时间",
                content: '<div class="b3-dialog__content"><div class="b3-label__text">按本地日历改期，保留现在的时分。</div><div class="fn__hr"></div><div class="fqa-due-picks" id="fqa-due-picks"><button type="button" class="b3-button" data-days="1">明天</button><button type="button" class="b3-button b3-button--outline" data-days="3">三天后</button><button type="button" class="b3-button b3-button--outline" data-days="7">七天后</button></div><div class="fn__hr"></div><div class="b3-label__text">自选日期时间</div><input class="b3-text-field fn__block" id="fqa-due-at" type="datetime-local"></div><div class="b3-dialog__action"><button class="b3-button b3-button--cancel" id="fqa-due-cancel">取消</button><div class="fn__space"></div><button class="b3-button b3-button--text" id="fqa-due-confirm">确定</button></div>',
                width: isMobile() ? "92vw" : "520px"
            });
            dlg.element.classList.add("fqa-dialog");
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
        var input = dlg.element.querySelector("#fqa-due-at");
        var picks = dlg.element.querySelectorAll("#fqa-due-picks button");
        function stamp(days) {
            var d = new Date(C.dueAfterDays(Date.now(), days));
            return d.getFullYear() + "-" + self._pad(d.getMonth() + 1) + "-" + self._pad(d.getDate()) +
                "T" + self._pad(d.getHours()) + ":" + self._pad(d.getMinutes());
        }
        if (input) input.value = stamp(1);
        picks.forEach(function (btn) {
            btn.addEventListener("click", function () {
                picks.forEach(function (b) { b.classList.toggle("b3-button--outline", b !== btn); });
                if (input) input.value = stamp(parseInt(btn.getAttribute("data-days"), 10) || 1);
            });
        });
        if (cancelBtn) { cancelBtn.addEventListener("click", function() { dlg.destroy(); }); }
        if (confirmBtn) {
            confirmBtn.addEventListener("click", function() {
                var when = input && input.value ? new Date(input.value).getTime() : 0;
                if (!when || isNaN(when)) { showMessage("请选择到期时间", 2000); return; }
                var dueDate = new Date(when);
                var due = "" + dueDate.getFullYear() + self._pad(dueDate.getMonth() + 1) + self._pad(dueDate.getDate()) +
                    self._pad(dueDate.getHours()) + self._pad(dueDate.getMinutes()) + self._pad(dueDate.getSeconds());
                var req;
                if (card._v2) {
                    req = api.manage({
                        action: "setDue",
                        cardIDs: [card.cardID],
                        due: when
                    });
                } else {
                    req = fetchSyncPost("/api/riff/batchSetRiffCardsDueTime", {
                        cardDues: [{ id: card.cardID, due: due }]
                    });
                }
                req.then(function(res) {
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
        if (input && dlg.bindInput) { dlg.bindInput(input, function() { if (confirmBtn) confirmBtn.click(); }); }
    },

    /** 重置卡片（对齐原生：resetRiffCards，转为新卡） */

    /** 轻量确认框：不依赖 SDK 是否导出 confirmDialog，打不开时也不阻塞操作 */
    _confirm: function (title, text, onOk) {
        var dlg;
        try {
            dlg = new Dialog({
                title: title,
                width: isMobile() ? "92vw" : "420px",
                content: '<div class="b3-dialog__content"><div class="b3-label__text">' + text + '</div></div>' +
                    '<div class="b3-dialog__action">' +
                        '<button class="b3-button b3-button--cancel" id="fqa-cf-no">取消</button>' +
                        '<div class="fn__space"></div>' +
                        '<button class="b3-button b3-button--text" id="fqa-cf-yes">确定</button>' +
                    '</div>'
            });
            dlg.element.classList.add("fqa-dialog");
        } catch (e) {
            if (onOk) { onOk(); }
            return;
        }
        if (dlg.element && this._reviewHostSelfMade()) {
            dlg.element.style.zIndex = String(this._layerAbovePanel());
        }
        dlg.element.querySelector("#fqa-cf-no").addEventListener("click", function () { dlg.destroy(); });
        dlg.element.querySelector("#fqa-cf-yes").addEventListener("click", function () {
            dlg.destroy();
            if (onOk) { onOk(); }
        });
    },

    /** 重置是不可逆操作，先确认（对齐原生 confirmDialog + resetCardTip） */
    _resetCard: function (card) {
        var self = this;
        this._confirm("重置", "重置后这张卡会变回新卡，复习次数清零，且不可撤销。确定继续？", function () {
            self._doResetCard(card);
        });
    },

    _doResetCard: async function (card) {
        try {
            var res;
            if (card && card._v2) {
                // V2：reset 会把复习状态整体回到 new（保留暂停/埋藏标记）
                res = await api.manage({ action: "reset", cardIDs: [card.cardID] });
                if (res && res.code === 0) { this._invalidateV2Cards(); }
            } else if (this._cardType === "docTree") {
                // 含子文档范围：子文档卡的归属文档不是根文档，不能按 type:"doc" + rootID 重置；
                // 与逾期重学同一条路径，走 type:"all" + 该卡所在 deckID，不受复习范围限制
                res = await fetchSyncPost("/api/riff/resetRiffCards", {
                    type: "all",
                    id: "",
                    deckID: (card && card.deckID) || QUICK_DECK_ID,
                    blockIDs: [card.blockID]
                });
            } else {
                res = await fetchSyncPost("/api/riff/resetRiffCards", {
                    type: this._cardType === "deck" ? "all" : this._cardType,
                    id: this._cardID,
                    deckID: QUICK_DECK_ID,
                    blockIDs: [card.blockID]
                });
            }
            if (res && res.code === 0) {
                this._invalidateTagsCache();   // 卡片状态已变，标签统计缓存失效
                card.lapses = 0;
                card.reps = 0;
                card.state = 0;
                card.stateName = "new";
                card.due = 0;
                card.scheduledDays = 0;
                card.stateRevisionID = "";
                card.lastReview = -62135596800000;
                card.nextDues = { "1": "1 分钟", "2": "5 分钟", "3": "10 分钟", "4": "6 天" };
                if (this._v2Render) { delete this._v2Render["v2:" + card.cardID]; }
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
            var res;
            if (card && card._v2) {
                // 按卡片 ID 移除。同一块上的正向 / 反向 / 挖空是不同的卡，不能按块一起删。
                res = await api.manage({ action: "remove", cardIDs: [card.cardID] });
                if (res && res.code === 0) { this._invalidateV2Cards(); }
            } else {
                res = await fetchSyncPost("/api/transaction", {
                    undo: [{ action: "removeFlashcards", deckID: QUICK_DECK_ID, blockIDs: [card.blockID] }],
                    redo: []
                });
            }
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

    _decCardCount: function (card, times) {
        var n = times > 0 ? times : 1;
        if (!this._cardsData) return;
        if (card && card.state === 0) {
            this._cardsData.unreviewedNewCardCount = Math.max(0, (this._cardsData.unreviewedNewCardCount || 0) - n);
        } else {
            this._cardsData.unreviewedOldCardCount = Math.max(0, (this._cardsData.unreviewedOldCardCount || 0) - n);
        }
        if (typeof this._cardsData.unreviewedCount === "number") {
            this._cardsData.unreviewedCount = Math.max(0, this._cardsData.unreviewedCount - n);
        }
    },

    _resetSession: function () {
        this._clearWait();
        this._session = { t0: Date.now(), rated: 0, forgot: 0, newRated: 0, skipped: 0, buriedSiblings: 0 };
        this._history = [];
        this._repeats = [];
        this._weak = {};
        this._reinforce = false;
    },

    _clearWait: function () {
        if (this._waitTimer) { clearInterval(this._waitTimer); this._waitTimer = null; }
    },

    /** 重来 / 困难留下，之后良好 / 简单移出。强化练习本身不再记薄弱。 */
    _rebuildWeak: function () {
        var weak = {};
        (this._history || []).forEach(function (h) {
            if (!h || !h.card || !h.card.cardID) return;
            var t = String(h.type);
            if (t === "1" || t === "2") weak[h.card.cardID] = h.card;
            else if (t === "3" || t === "4") delete weak[h.card.cardID];
        });
        this._weak = weak;
    },

    /**
     * 学习 / 重学步骤（通常是几分钟）先离开主队列，到期后再插回来。
     * 超过 12 小时视为已经排进复习日，不再在本轮回队。
     */
    _scheduleRepeat: function (card, after) {
        if (!card || !card._v2 || this._reinforce || !after) return;
        var st = after.state;
        if (st !== "learning" && st !== "relearning") return;
        var due = Number(after.due) || 0;
        if (!due || due - Date.now() > 12 * 3600000) return;
        this._repeats = (this._repeats || []).filter(function (c) { return c && c.cardID !== card.cardID; });
        card._repeatHold = false;
        card._learnAhead = false;
        this._repeats.push(card);
    },

    _soonestRepeat: function () {
        var best = null;
        (this._repeats || []).forEach(function (c) {
            var due = Number(c && c.due) || 0;
            if (!due) return;
            if (!best || due < Number(best.due)) best = c;
        });
        return best;
    },

    /** 把已经到期的回队卡插到当前游标处。游标前面的旧副本不算「还在后面」。 */
    _pullRepeats: function () {
        var now = Date.now();
        var ready = [];
        var later = [];
        (this._repeats || []).forEach(function (c) {
            if ((Number(c && c.due) || 0) <= now) ready.push(c);
            else later.push(c);
        });
        this._repeats = later;
        if (!ready.length || !this._cards) return;
        var insert = [];
        ready.forEach(function (c) {
            var ahead = false;
            for (var i = this._idx; i < this._cards.length; i++) {
                if (this._cards[i] && this._cards[i].cardID === c.cardID) { ahead = true; break; }
            }
            if (!ahead) {
                c._repeatHold = true;
                c._learnAhead = false;
                insert.push(c);
            }
        }, this);
        if (!insert.length) return;
        var head = this._cards.slice(0, this._idx);
        var tail = this._cards.slice(this._idx);
        this._cards = head.concat(insert, tail);
        this._syncQueueCounts();
    },

    _fmtLeft: function (ms) {
        var s = Math.max(0, Math.ceil(ms / 1000));
        var m = Math.floor(s / 60);
        s = s % 60;
        if (m <= 0) return s + " 秒";
        return m + " 分 " + this._pad(s) + " 秒";
    },

    _skipRound: function () {
        this._clearAutoRate();
        if (this._rateBusy) return;
        var card = this._cards && this._cards[this._idx];
        if (!card) return;
        this._pushAction(card, "-3", card.state === 0);
        this._repeats = (this._repeats || []).filter(function (c) { return c && c.cardID !== card.cardID; });
        this._removeFromQueue(function (c) { return c && c.cardID === card.cardID; });
        this._syncQueueCounts();
        this._updateMeta();
        this._renderCard();
        showMessage("本轮不再出现", 1200);
    },

    _answerAhead: function () {
        var card = this._soonestRepeat();
        if (!card) return;
        this._clearWait();
        card._learnAhead = true;
        card._repeatHold = true;
        this._repeats = (this._repeats || []).filter(function (c) { return c && c.cardID !== card.cardID; });
        this._cards = this._cards || [];
        this._cards.push(card);
        this._idx = this._cards.length - 1;
        this._syncQueueCounts();
        this._updateMeta();
        this._renderCard();
    },

    _startWeakRound: async function () {
        var cards = [];
        var seen = {};
        Object.keys(this._weak || {}).forEach(function (id) {
            var c = this._weak[id];
            if (c && c.cardID && !seen[c.cardID]) {
                seen[c.cardID] = 1;
                cards.push(c);
            }
        }, this);
        if (!cards.length) return;
        this._pushAction(null, "-4");
        this._clearWait();
        this._reinforce = true;
        this._repeats = [];
        this._cards = cards;
        this._idx = 0;
        this._syncQueueCounts();
        this._updateMeta();
        await this._renderCard();
        showMessage("薄弱卡片不改变正常排期", 2200);
    },

    _renderWait: function (dlg, card) {
        var self = this;
        this._clearWait();
        var due = Number(card && card.due) || Date.now();
        dlg.querySelector(".fqa-review-progress").textContent = "等待重学";
        this._syncCardBadges(dlg, null);
        var block = dlg.querySelector(".card__block");
        if (block) {
            block.innerHTML = '<div class="fqa-done">' +
                '<div class="fqa-done-title">下一张学习卡还没到期</div>' +
                '<div class="fqa-wait-time" data-wait>' + this._fmtLeft(due - Date.now()) + '</div>' +
                '<div class="fqa-done-time">到期后会自动出现。现在可以提前作答。</div>' +
                '</div>';
        }
        dlg.querySelector(".fqa-actions-before").classList.remove("fn__none");
        dlg.querySelector(".fqa-actions-after").classList.add("fn__none");
        var reveal = dlg.querySelector(".fqa-btn-reveal");
        if (reveal) reveal.classList.add("fn__none");
        var revealRow = dlg.querySelector(".fqa-reveal-row");
        if (revealRow) revealRow.classList.add("fn__none");
        dlg.querySelectorAll(".fqa-tool-row").forEach(function (r) { r.classList.add("fn__none"); });
        var doneRow = dlg.querySelector(".fqa-done-row");
        if (doneRow) doneRow.classList.add("fn__none");
        var waitRow = dlg.querySelector(".fqa-wait-row");
        if (waitRow) waitRow.classList.remove("fn__none");
        var stats = dlg.querySelector(".fqa-stats");
        if (stats) stats.classList.add("fn__none");
        this._waitTimer = setInterval(function () {
            if (!self._review) { self._clearWait(); return; }
            var left = due - Date.now();
            var el = dlg.querySelector("[data-wait]");
            if (el) el.textContent = self._fmtLeft(left);
            if (left <= 0) {
                self._clearWait();
                self._pullRepeats();
                self._renderCard();
            }
        }, 1000);
    },

    _pushAction: function (card, type, wasNewOverride) {
        if (!this._session) { this._resetSession(); }
        // V2 评分会回填 card.state，所以调用方可传入"评前是否新卡"
        var wasNew = (typeof wasNewOverride === "boolean") ? wasNewOverride : !!(card && card.state === 0);
        this._history.push({
            card: card,
            type: String(type),
            wasNew: wasNew,
            v2EventID: card && card._lastEventID ? card._lastEventID : "",
            idx: this._idx,
            cards: (this._cards || []).slice(),
            cardsData: this._cardsData ? Object.assign({}, this._cardsData, { cards: (this._cards || []).slice() }) : null,
            repeats: (this._repeats || []).slice(),
            reinforce: !!this._reinforce
        });
        if (String(type) === "-3") {
            this._session.skipped++;
        } else if (String(type) === "-4") {
            /* 进入薄弱练习：只留队列快照，不计入复习张数 */
        } else {
            this._session.rated++;
            if (String(type) === "1") { this._session.forgot++; }
            if (wasNew) { this._session.newRated++; }
        }
        if (!this._reinforce) this._rebuildWeak();
    },

    _popAction: function () {
        if (!this._history || !this._history.length) return null;
        var last = this._history.pop();
        if (!this._session) { return last; }
        if (String(last.type) === "-3") {
            this._session.skipped = Math.max(0, this._session.skipped - 1);
        } else if (String(last.type) === "-4") {
            /* 退出薄弱练习，不改张数 */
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

    /**
     * 完成页的「今日累计」：本次 chips 只反映这一次，这里补上今天全天。
     * 数据来自 getStatistics（from = 今天 0 点 → series 只有一个点）。
     */
    _fillTodaySummary: async function (dlg) {
        var el = dlg && dlg.querySelector ? dlg.querySelector("[data-today]") : null;
        if (!el) return;
        var now = Date.now();
        var d0 = new Date();
        d0.setHours(0, 0, 0, 0);
        var res;
        try {
            res = await api.statistics({ from: d0.getTime(), to: C.nextLocalDay(now), now: now });
        } catch (e) {
            return;
        }
        // 面板可能已经关掉，异步回来要重新确认节点还在
        if (!el.isConnected) return;
        if (!res || res.code !== 0) { el.textContent = ""; return; }
        var pt = ((res.data || {}).series || [])[0];
        if (!pt || !pt.reviews) { el.textContent = "今天还没有其他复习记录"; return; }
        var acc = pt.reviews > 0 ? Math.round((pt.correct || 0) / pt.reviews * 100) : 0;
        var mins = Math.round((pt.durationTotalMS || 0) / 60000);
        el.innerHTML = "今日累计 <b>" + (pt.uniqueCards || 0) + "</b> 张 · 正确率 <b>" + acc + "%</b>" +
            (mins > 0 ? " · 用时 " + mins + " 分钟" : "");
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
        // 被「埋藏同源兄弟卡」埋掉的卡：本轮不会再出现，完成页给个交代
        if (s.buriedSiblings) { chips.push('<div class="fqa-done-chip"><b>' + s.buriedSiblings + '</b><span>同源埋藏</span></div>'); }
        dlg.querySelector(".fqa-review-progress").textContent = "完成";
        this._syncCardBadges(dlg, null);
        // 完成页没有当前卡：顶栏标签一并清空，不留上一张卡的标签
        this._paintTagRow(dlg.querySelector(".fqa-review-tags"), null);
        var doneEl = dlg.querySelector(".card__block");
        doneEl.innerHTML =
            '<div class="fqa-done">' +
                '<div class="fqa-done-title">' + (this._reinforce ? "薄弱卡片练完" : "本次复习完成") + '</div>' +
                '<div class="fqa-done-stats">' + chips.join("") + '</div>' +
                '<div class="fqa-done-time">用时 ' + this._fmtDuration(sec) + '</div>' +
                '<div class="fqa-done-today" data-today></div>' +
            '</div>';
        this._fillTodaySummary(dlg);
        dlg.querySelector(".fqa-actions-before").classList.remove("fn__none");
        dlg.querySelector(".fqa-actions-after").classList.add("fn__none");
        dlg.querySelector(".fqa-btn-reveal").classList.add("fn__none");
        var finBtn = dlg.querySelector(".fqa-btn-finish");
        if (finBtn) { finBtn.classList.remove("fn__none"); }
        var weakN = this._reinforce ? 0 : Object.keys(this._weak || {}).length;
        var weakBtn = dlg.querySelector(".fqa-btn-weak");
        if (weakBtn) {
            weakBtn.classList.toggle("fn__none", !weakN);
            if (weakN) weakBtn.textContent = "再练薄弱卡片 " + weakN;
        }
        var waitRow = dlg.querySelector(".fqa-wait-row");
        if (waitRow) waitRow.classList.add("fn__none");
        this._syncToolButtons(null, dlg);   // 完成页：工具行收起，换成「撤销上一步 / 结束」一组
        dlg.querySelectorAll(".fqa-btn-prev").forEach(function(btn) {
            self._setPrevLabel(btn, "← 撤销上一步");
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

    /** 上一步：撤销最近一次评分，回到该卡。再次评分时内核按官方 reviewCardCache 恢复原状态再记新分。 */

    _prev: async function () {
        this._clearAutoRate();
        if (this._rateBusy) return;
        if (!this._history || !this._history.length) return;
        if (this._doneTimer) { clearTimeout(this._doneTimer); this._doneTimer = null; }
        this._rateBusy = true;
        try {
            var last = this._popAction();
            if (!last) return;

            // V2：评分已真正提交到内核，必须 undoReview 才能重评，
            // 否则同一个 stateRevisionID 再评一次会二次累加 reps（旧版只是 UI 回退，没有这个问题）。
            if (last.card && last.card._v2 && last.v2EventID) {
                var u = await api.undoReview({
                    // 官方也带 operationID（内核按它做幂等，重试不会重复撤销）
                    operationID: api.uuid(),
                    reviewEventID: last.v2EventID,
                    cardID: last.card.cardID,
                    undoneAt: Date.now()
                });
                if (!u || u.code !== 0) {
                    if (this._session && String(last.type) !== "-3") {
                        this._session.rated = (this._session.rated || 0) + 1;
                        if (String(last.type) === "1") { this._session.forgot = (this._session.forgot || 0) + 1; }
                    }
                    showMessage("撤销失败：" + ((u && u.msg) || "未知错误"), 3000);
                    return;
                }
                var rs = (u.data && u.data.restoredState) || null;
                if (rs) {
                    last.card.stateRevisionID = rs.stateRevisionID || last.card.stateRevisionID;
                    last.card.reps = rs.reps || 0;
                    last.card.lapses = rs.lapses || 0;
                    last.card.lastReview = rs.lastReview || 0;
                    last.card.due = rs.due || 0;
                    last.card.scheduledDays = rs.scheduledDays || 0;
                    last.card.state = rs.state === "new" ? 0 : (rs.state === "review" ? 2 : 1);
                    last.card.stateName = rs.state || last.card.stateName;
                }
                last.card._lastEventID = "";
                last.card._repeatHold = (Number(last.card.due) || 0) > Date.now();
                last.card._learnAhead = !!last.card._repeatHold;
                this._invalidateV2Cards();
                this._v2Render = {};   // 间隔文案随排期回退，缓存作废
            }

            this._cards = last.cards;
            this._cardsData = last.cardsData;
            this._idx = last.idx;
            this._repeats = last.repeats || [];
            this._reinforce = !!last.reinforce;
            this._rebuildWeak();
            // 撤销会把队列还原成评分前的样子（含被兄弟埋藏摘掉的卡），计数按还原后的队列重算，
            // 否则「剩余 N」会和实际队列对不上
            this._syncQueueCounts();
            this._updateMeta();
            this._emitFlashcardAction("-2", last.card);
            if (String(last.type) === "-4") {
                showMessage("已退出薄弱练习", 1200);
            } else if (String(last.type) === "-3") {
                showMessage("已撤销跳过", 1200);
            } else if (last.card && last.card._v2) {
                showMessage("已撤销上一次评分", 1500);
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

    /** 键盘快捷键（PC）：空格/回车显示答案，已显示时按检查结果或「良好」；1-4 评分；0/x 放到最后；p/q 上一步 */

    _bindKeys: function () {
        if (isMobile()) return;
        var self = this;
        this._unbindKeys();
        this._keysFn = function(e) {
            if (!self._review) return;
            // 右边复习、左边照样能编辑：Ctrl/⌘/Alt 组合键（加粗、查找、保存…）交给编辑器，
            // 别被当成「p=上一步 / 1-4=评分」吃掉；输入法组字过程中的键也不管
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            if (e.isComposing) return;
            var t = e.target;
            if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) {
                if (e.key === "Enter" && t.classList && (t.classList.contains("fqa-type-input") || t.classList.contains("fqa-img-answer"))) {
                    e.preventDefault();
                    self._reveal();
                }
                return;
            }
            var el = self._review.element ? self._review.element : self._review;
            if (!el || !el.querySelector) return;
            var k = e.key;
            if (k && k.length === 1) { k = k.toLowerCase(); }
            var waitRow = el.querySelector(".fqa-wait-row");
            var waiting = waitRow && !waitRow.classList.contains("fn__none");
            if (waiting) {
                if (k === " " || k === "Enter") {
                    e.preventDefault();
                    self._answerAhead();
                } else if (k === "p" || k === "q") {
                    e.preventDefault();
                    self._prev();
                }
                return;
            }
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
                if (!revealed) { self._reveal(); }
                else { self._rate((self._answerCtl && self._answerCtl.rating) || "3"); }
            } else if (k === "0" || k === "x") {
                e.preventDefault();
                self._studyLater();
            } else if (revealed && (k === "1" || k === "2" || k === "3" || k === "4")) {
                e.preventDefault();
                self._rate(k);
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
        this._clearAutoRate();
        this._stopSpeak();
        if (this._doneTimer) { clearTimeout(this._doneTimer); this._doneTimer = null; }
        this._clearWait();
        this._unbindKeys();
        this._unbindPathResize();
        this._curPathEntry = null;
        this._disableKeepAwake();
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
            '<span class="fqa-stats__item">上次 <b>' + dateStr + '</b></span>';
        // 文档路径行（异步，切卡防串）
        this._renderStatsPath(card.blockID);
        // 所属标签行（异步，切卡防串）
        this._renderStatsTags(card);
    },

    /**
     * 本卡所属标签（v30.6.0 起电脑端搬到顶栏）：
     *   · 电脑端画在顶栏 .fqa-review-tags（标题 + 状态徽章之后、进度胶囊之前）；
     *   · 手机端保持不变，仍画在统计条第三行 .fqa-stats__tags（CSS 只在手机端显示）。
     * 闪卡标签=主色、笔记标签=琥珀，与 Dock 的「闪卡蓝 / 笔记橙」同一套语义。
     * 异步 + 按 blockID 缓存 60 秒；切卡时先清空再填，避免上一张卡的标签闪留。
     */
    _renderStatsTags: function (card) {
        var el = this._review && (this._review.element || this._review);
        if (!el || !card) return;
        var self = this;
        var hosts = [];
        var headHost = el.querySelector(".fqa-review-tags");
        var statsHost = el.querySelector(".fqa-stats__tags");
        if (headHost) hosts.push(headHost);
        if (statsHost) hosts.push(statsHost);
        if (!hosts.length) return;
        var now = Date.now();
        if (now - (this._tagRowAt || 0) > 60000) {
            this._tagRowCache = {};
            this._flashTagNames = null;
            this._tagMap = null;
            this._tagPrefetch = null;
            this._tagRowAt = now;
        }
        var key = card.blockID || card.cardID || "";
        if (this._tagRowCache[key]) {
            hosts.forEach(function (h) { self._paintTagRow(h, self._tagRowCache[key]); });
            return;
        }
        hosts.forEach(function (h) { self._paintTagRow(h, null); });
        this._cardTags(card).then(function (list) {
            self._tagRowCache[key] = list;
            var cur = self._cards && self._cards[self._idx];
            if (!cur || (cur.blockID || cur.cardID || "") !== key) return;
            var box = self._review && (self._review.element || self._review);
            if (!box) return;
            [".fqa-review-tags", ".fqa-stats__tags"].forEach(function (sel) {
                var h = box.querySelector(sel);
                if (h) { self._paintTagRow(h, list); }
            });
        }).catch(function () { /* 失败就空着，不挡复习 */ });
    },

    /**
     * 画标签胶囊：顶栏最多 2 枚（超出收成 +N，悬停看全部，不展开）；
     * 手机端统计条最多 3 枚，点 +N 展开。
     * 空列表 → innerHTML 清空，CSS :empty 直接隐藏，不留占位。
     */
    _paintTagRow: function (host, list, showAll) {
        if (!host) return;
        if (!list || !list.length) {
            host.innerHTML = "";
            host.removeAttribute("title");
            return;
        }
        var isHead = !!(host.classList && host.classList.contains("fqa-review-tags"));
        var LIMIT = isHead ? 2 : 3;
        var shown = (showAll || list.length <= LIMIT) ? list : list.slice(0, LIMIT);
        var rest = list.length - shown.length;
        var cardIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.4" y="6" width="17.2" height="12" rx="2.6" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3.4 10.2h17.2" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
        var html = shown.map(function (t) {
            var head = t.kind === "flash"
                ? cardIcon
                : '<span class="fqa-tag-chip-hash">#</span>';
            return '<span class="fqa-tag-chip fqa-tag-chip--' + t.kind + '" title="' + this._esc(t.name) + '">' +
                        head + '<span class="fqa-tag-chip-nm">' + this._esc(t.name) + '</span>' +
                    '</span>';
        }, this).join("");
        if (rest > 0) {
            html += '<span class="fqa-tag-chip fqa-tag-chip--more">+' + rest + '</span>';
        }
        host.innerHTML = html;
        // 悬停看全部（名字多的卡不至于只能看到前 2 / 3 个）
        host.title = list.map(function (t) { return t.name; }).join(" · ");
        if (rest > 0 && !isHead) {
            var more = host.querySelector(".fqa-tag-chip--more");
            if (more) {
                var self = this;
                more.addEventListener("click", function (ev) {
                    // 不让冒泡到统计条：否则「展开 +N」会连带触发「跳到文档」
                    if (ev && ev.stopPropagation) { ev.stopPropagation(); }
                    self._paintTagRow(host, list, true);
                });
            }
        }
    },

    /**
     * 文档路径行（路径显示缓存 + 切卡防串）。
     * 内核 getBlockBreadcrumb 已把「当前块」的 name 置空，不能再按数组末项一刀切，
     * 否则会把最近的标题裁掉。仅当末项 id 仍是制卡块时才丢掉。
     * PC：路径行只显示「文档定位段」（笔记本/上级文档/…/本文档），
     * 太长时按 / 逐级收（笔记本/…/本文档 → 本文档），完整链仍放悬停 title。
     * 移动端：NodeDocument 名是「笔记本 + hPath」（笔记本/…/文档），只显示笔记本 > 文档。
     */

    _renderStatsPath: function (blockId) {
        if (!blockId) return;
        var self = this;
        var cached = this._pathCache[blockId];
        if (cached && typeof cached === "object") {
            this._updatePathLine(cached);
            return;
        }
        this._curPathEntry = null;
        this._updatePathLine("…", true);
        fetchSyncPost("/api/block/getBlockBreadcrumb", { id: blockId, excludeTypes: [] }).then(function(res) {
            if (!self._cards[self._idx] || self._cards[self._idx].blockID !== blockId) return;
            if (!(res && res.code === 0 && res.data && res.data.length)) {
                self._updatePathLine("", true);
                return;
            }
            var entry = self._breadcrumbEntry(res.data, blockId);
            self._pathCache[blockId] = entry;
            if (!self._cards[self._idx] || self._cards[self._idx].blockID !== blockId) return;
            self._updatePathLine(entry);
        }).catch(function() {
            if (!self._cards[self._idx] || self._cards[self._idx].blockID !== blockId) return;
            self._updatePathLine("", true);
        });
    },

    /**
     * 把面包屑整理成 { docSeg, headings, names, text, title, mobileText }。
     * name 经内核 EscapeHTML，这里还原。
     * · docSeg  = 「文档定位段」= 内核 NodeDocument 的 name，形如「笔记本/上级文档/…/本文档」（用 / 分隔）
     * · headings= 文档内各级标题（从上层到下层）
     * PC 路径行只显示 docSeg（太长时按 / 逐级收），标题不再进路径行；悬停 title 仍是完整链。
     */
    _breadcrumbEntry: function (data, blockId) {
        var crumbs = [];
        var docName = "";
        var list = data || [];
        for (var i = 0; i < list.length; i++) {
            var item = list[i] || {};
            var name = this._unescapeBreadcrumb(item.name);
            if (item.type === "NodeDocument" && name) docName = name;
            if (name) crumbs.push({ id: item.id, name: name, type: item.type });
        }
        // 内核已把「当前块自己」的 name 置空，这里再兜底丢一次
        if (crumbs.length && String(crumbs[crumbs.length - 1].id) === String(blockId)) {
            crumbs.pop();
        }
        var names = crumbs.map(function (c) { return c.name; });
        if (!names.length && docName) names = [docName];
        // 标题层级：剔除文档定位段那一项
        var headings = crumbs
            .filter(function (c) { return c.type !== "NodeDocument"; })
            .map(function (c) { return c.name; });
        var docID = "";
        var headingIDs = [];
        var cardIsHeading = false;
        for (var d = 0; d < list.length; d++) {
            var raw = list[d] || {};
            if (raw.type === "NodeDocument" && raw.id) docID = raw.id;
            if (raw.type === "NodeHeading" && raw.id && String(raw.id) !== String(blockId)) headingIDs.push(raw.id);
            if (String(raw.id) === String(blockId) && raw.type === "NodeHeading") cardIsHeading = true;
        }
        return {
            docSeg: docName || (names.length ? names[0] : ""),
            docID: docID,
            headingIDs: headingIDs,
            cardIsHeading: cardIsHeading,
            headings: headings,
            names: names,
            text: names.join(" > "),
            title: names.join(" > "),
            mobileText: this._mobileNotebookDocPath(docName, names)
        };
    },

    _unescapeBreadcrumb: function (name) {
        if (name == null || name === "") return "";
        return String(name)
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&quot;|&#34;/g, '"')
            .replace(/&#39;|&apos;/g, "'")
            .replace(/&amp;/g, "&")
            .replace(/\s+/g, " ")
            .trim();
    },

    /** 移动端路径：笔记本名 > 文档名（文档面包屑名常为「笔记本/…/文档」） */
    _mobileNotebookDocPath: function (docName, names) {
        var segs = String(docName || "").split("/").filter(function (s) { return !!s; });
        if (segs.length >= 2) {
            return segs[0] + " > " + segs[segs.length - 1];
        }
        if (segs.length === 1) {
            return segs[0];
        }
        if (names && names.length >= 2) {
            return names[0] + " > " + names[names.length - 1];
        }
        return (names && names[0]) || "";
    },

    /**
     * 更新路径行文本（转义安全）；title 为完整链（文档定位段 + 各级标题），悬停可看。
     * entry 形如 { docSeg, headings, names, text, title } —— PC 只显示 docSeg（文档定位段），
     * 按容器实际宽度决定收到哪一级；移动端用 mobileText。
     */

    _updatePathLine: function (entry, isPlaceholder) {
        var el = this._review.element ? this._review.element : this._review;
        var pEl = el ? el.querySelector(".fqa-stats__path-text") : null;
        if (!pEl) return;
        if (isPlaceholder || !entry) {
            // 加载中占位 / 无路径：只写文本，不动 title。大纲跟着刷新，避免停在「正在读取」。
            pEl.textContent = entry ? String(entry) : "";
            this._syncOutline(el);
            return;
        }
        // 记住本卡的完整层级，供窗口尺寸变化后重算
        this._curPathEntry = entry;
        var text = isMobile() ? (entry.mobileText || entry.text) : this._fitPathText(pEl, entry);
        pEl.textContent = text || "";
        if (entry.title) { pEl.title = entry.title; }
        else { pEl.removeAttribute("title"); }
        this._syncOutline(el);
    },

    /**
     * PC 路径行按可用宽度自适应（只显示「文档定位段」）。候选从长到短：
     *   笔记本/上级文档/…/本文档  →  笔记本/…/本文档  →  本文档
     * 挑第一个放得下的；都放不下就给「本文档」交给 CSS 兜底。
     * 没有文档定位段时退回按标题层级逐级省略（「… > 」前缀）。
     */
    _fitPathText: function (pEl, entry) {
        if (!entry) return "";
        var docSeg = entry.docSeg || "";
        var avail = pEl.clientWidth || 0;
        if (!avail) {
            // 元素此刻是空的：CSS 对 :empty 设了 display:none → 量不到宽度。
            // 先写上候选最长的那条让它恢复可见、可测量，再重读一次宽度（读 clientWidth 会强制同步布局）。
            pEl.textContent = docSeg || entry.text || "";
            avail = pEl.clientWidth || 0;
        }
        if (docSeg) {
            var cands = this._docPathCandidates(docSeg);
            if (!avail) return cands[0];                        // 仍量不到：给最长的，交给 CSS 兜底
            for (var i = 0; i < cands.length; i++) {
                if (this._textFits(pEl, cands[i], avail)) return cands[i];
            }
            return cands[cands.length - 1];
        }
        // 兜底：没有文档定位段（极少见）→ 退回标题层级逐级省略
        var names = entry.names || [];
        if (!names.length) return entry.text || "";
        var full = names.join(" > ");
        if (!avail) return full;
        for (var k = names.length; k >= 1; k--) {
            var candidate = (k === names.length) ? full : "… > " + names.slice(names.length - k).join(" > ");
            if (this._textFits(pEl, candidate, avail)) return candidate;
        }
        return names[names.length - 1];
    },

    /**
     * 文档定位段太长时的收敛候选（从长到短）：
     *   ① 笔记本/上级文档/…/本文档   ② 笔记本/…/本文档   ③ 本文档
     * 保留「笔记本」（来源）与「本文档」（身份）这两头，中间的上级文档层级先丢。
     */
    _docPathCandidates: function (docSeg) {
        var segs = String(docSeg).split("/").filter(function (s) { return s !== ""; });
        if (segs.length <= 1) return [String(docSeg)];
        if (segs.length === 2) return [segs.join("/"), segs[1]];
        var last = segs[segs.length - 1];
        return [segs.join("/"), segs[0] + "/…/" + last, last];
    },

    /** 量一段文本在给定元素里的渲染宽度是否不超过可用宽度（用 canvas 避免反复 reflow） */
    _textFits: function (pEl, text, avail) {
        var w = this._measureText(pEl, text);
        // 量不到宽度时保守放行（交给 CSS 的 text-overflow 兜底），宁可多显示也别把内容截没了
        if (!w) return true;
        return w <= avail + 1;
    },

    /** canvas measureText（按元素当前字体），失败返回 0 */
    _measureText: function (pEl, text) {
        try {
            if (!this._measureCtx) {
                this._measureCtx = document.createElement("canvas").getContext("2d");
            }
            var ctx = this._measureCtx;
            if (!ctx) return 0;
            var cs = window.getComputedStyle(pEl);
            var font = (cs.fontWeight || "400") + " " + (cs.fontSize || "16px") + " " + (cs.fontFamily || "sans-serif");
            ctx.font = font;
            return ctx.measureText(text).width + (parseFloat(cs.letterSpacing) || 0) * text.length;
        } catch (e) {
            return 0;
        }
    },

    /**
     * 点击统计条 / 文档路径行 → 直接跳转到当前卡片在文档中的位置（块级定位 + 高亮）。
     * · doc.id 直接传「制卡块 id」：思源自会打开该块所属文档并聚焦高亮（SDK 语义即块 id）
     * · PC 用 openTab；移动端用 openMobileFileById —— openTab 在移动端是空操作
     * · 跳转前先收起会遮挡目标文档的宿主（Dialog / 自研全屏面板）；
     *   页签宿主不遮挡正文，保持不动以留住复习进度
     */

    _jumpToCardBlock: function () {
        var card = this._cards[this._idx];
        if (!card) return;
        var blockId = String(this._cardBlockID(card) || "").trim();
        if (!blockId) return;

        // 遮挡层先关闭（否则跳转发生在遮罩之后，用户看不到目标文档）
        var hostEl = this._review && this._review.element ? this._review.element : this._review;
        var covering = this._reviewHostSelfMade() ||
            !!(hostEl && hostEl.classList && hostEl.classList.contains("fqa-dialog"));
        if (covering) {
            try { this._closeReview(); } catch (e) { /* 关闭失败不阻断跳转 */ }
        }

        var fail = function () { showMessage("无法定位该闪卡所在块", 2000); };
        try {
            // cb-get-context：长文档按块上下加载，否则只高亮、动态加载窗口里没有该块
            if (isMobile()) {
                if (typeof openMobileFileById === "function") {
                    openMobileFileById(this.app, blockId, ["cb-get-hl", "cb-get-context", "cb-get-rootscroll"]);
                } else {
                    window.open("siyuan://blocks/" + blockId, "_blank");
                }
            } else if (typeof openTab === "function") {
                var opened = openTab({
                    app: this.app,
                    doc: { id: blockId, action: ["cb-get-focus", "cb-get-hl", "cb-get-context"] },
                    keepCursor: false,
                    removeCurrentTab: false
                });
                if (opened && typeof opened.then === "function") {
                    opened.then(function () {}, fail);
                }
            } else {
                window.open("siyuan://blocks/" + blockId, "_blank");
            }
        } catch (e) {
            fail();
        }
    },


    _renderCard: async function () {
        var self = this;
        this._clearAutoRate();
        this._stopSpeak();
        if (!this._review) return;
        var dlg = this._review.element ? this._review.element : this._review;
        if (!dlg || !dlg.querySelector) return;

        // 队列是插件自己缓存的：期间卡可能在别处被埋藏 / 暂停 / 已评过（含被兄弟卡埋藏），
        // 这类卡留在队列里点评必被内核拒（no longer eligible），渲染前先按本地已知状态摘掉。
        this._clearWait();
        this._pruneStaleQueue();
        this._pullRepeats();

        if (this._idx >= this._cards.length) {
            var waiting = this._soonestRepeat();
            if (waiting) { this._renderWait(dlg, waiting); return; }
            this._renderDone(dlg);
            return;
        }

        var card = this._cards[this._idx];
        // Flashcard V2：渲染模型 → 批量块 DOM（一条完全不同的取内容路径）
        if (card && card._v2) {
            await this._renderCardV2(card, dlg);
            return;
        }
        var cachedDom = this._domCache[card.blockID];
        if (!cachedDom) {
            this._showCardLoading();
        }

        this._paintProgress(dlg.querySelector(".fqa-review-progress"));
        this._syncCardBadges(dlg, card);
        var statsBar = dlg.querySelector(".fqa-stats");
        if (statsBar) { statsBar.classList.remove("fn__none"); }

        dlg.querySelector(".fqa-btn-reveal").classList.remove("fn__none");
        dlg.querySelectorAll(".fqa-btn-later").forEach(function(b) { b.classList.remove("fn__none"); });
        var finBtnA = dlg.querySelector(".fqa-btn-finish");
        if (finBtnA) { finBtnA.classList.add("fn__none"); }
        dlg.querySelectorAll(".fqa-btn-prev").forEach(function(btn) {
            self._setPrevLabel(btn, "← 上一步");
            if (self._history && self._history.length) { btn.removeAttribute("disabled"); }
            else { btn.setAttribute("disabled", "disabled"); }
        });

        var nd = card.nextDues || {};
        var labels = { "1": "重来", "2": "困难", "3": "良好", "4": "简单" };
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

        this._resetAnswerFace(dlg);
        var blockEl = dlg.querySelector(".card__block");
        if (!blockEl) return;
        var res = cachedDom
            ? { code: 0, data: { dom: cachedDom } }
            : await fetchSyncPost("/api/block/getBlockDOM", { id: card.blockID });
        if (res && res.code === 0 && res.data && res.data.dom) {
            blockEl.innerHTML = '<div class="protyle-wysiwyg">' + res.data.dom + '</div>';

            // ===== 图片：getFile 取 base64 → data URL（带认证，API Token / 加密笔记本均可用）=====
            this._paintCard(blockEl);

            // ===== 挖空遮盖（对齐原生机制：容器状态类 + CSS）=====
            // 按设置启用的制卡类型给 .card__block 挂 fqa-hide-* 状态类，问题阶段隐藏答案；
            // 显示答案时 _reveal() 统一摘除。CSS 规则以 custom-riff-decks 属性锚定制卡块，
            // 只遮制卡块自身的答案，不误遮嵌套的非制卡块（规则见 index.css「答案隐藏」段）。
            this._applyCloze(blockEl);
            this._syncCardShell(blockEl);

        } else {
            blockEl.innerHTML = '<div class="fqa-empty-card">无法加载卡片内容</div>';
            this._syncCardShell(blockEl);
        }

        dlg.querySelector(".fqa-actions-before").classList.remove("fn__none");
        dlg.querySelector(".fqa-actions-after").classList.add("fn__none");
        this._syncToolButtons(card, dlg);

        // 预取后两张 DOM，翻卡时少等一次 getBlockDOM
        if (this._cards[this._idx + 1]) { this._prefetchCardDom(this._cards[this._idx + 1]); }
        if (this._cards[this._idx + 2]) { this._prefetchCardDom(this._cards[this._idx + 2]); }
        this._syncOutline(dlg);
    },

    /**
     * V2 卡片渲染：getRenderModel → references → getBlockDOMs → 拼 HTML。
     * 与旧路径的差异只有取内容方式；卡片区 DOM、图片处理、挖空遮盖全部复用，
     * 因为 getBlockDOMs 返回的就是块自身元素（自带 data-node-id 与 custom-riff-decks，
     * 实测迁移后的卡属性仍在，所以 index.css 的遮挡锚点无需改动）。
     */
    _renderCardV2: async function (card, dlg) {
        var self = this;
        if (!card || !dlg) return;

        this._paintProgress(dlg.querySelector(".fqa-review-progress"));
        this._syncCardBadges(dlg, card);
        var statsBar = dlg.querySelector(".fqa-stats");
        if (statsBar) { statsBar.classList.remove("fn__none"); }
        dlg.querySelector(".fqa-btn-reveal").classList.remove("fn__none");
        dlg.querySelectorAll(".fqa-btn-later").forEach(function (b) { b.classList.remove("fn__none"); });
        var finBtnB = dlg.querySelector(".fqa-btn-finish");
        if (finBtnB) { finBtnB.classList.add("fn__none"); }
        dlg.querySelectorAll(".fqa-btn-prev").forEach(function (btn) {
            self._setPrevLabel(btn, "← 上一步");
            if (self._history && self._history.length) { btn.removeAttribute("disabled"); }
            else { btn.setAttribute("disabled", "disabled"); }
        });

        var cacheKey = "v2:" + card.cardID;
        this._v2Render = this._v2Render || {};
        var built = this._v2Render[cacheKey];
        if (!built) { this._showCardLoading(); }

        if (!built) {
            built = await RENDER.build(card.cardID, { withIntervals: true });
            if (built) {
                var keys = Object.keys(this._v2Render);
                if (keys.length >= 12) { delete this._v2Render[keys[0]]; }
                this._v2Render[cacheKey] = built;
            }
        }

        var blockEl = dlg.querySelector(".card__block");

        if (!built) {
            if (blockEl) {
                blockEl.innerHTML = '<div class="fqa-empty-card">无法加载卡片内容</div>';
                this._syncCardShell(blockEl);
            }
            this._renderStats(card);
            return;
        }

        // 回填数据层拿不到的两项：精确块 ID（路径行/跳转用）与各档间隔
        card.blockID = built.primaryBlockID || card.blockID;
        card.nextDues = built.intervals || {};
        card._frontHTML = built.frontHTML || "";
        card._backHTML = built.backHTML || "";
        var tpl = (built.model && built.model.template) || {};
        card._ttsFront = tpl.frontSpec && tpl.frontSpec.tts;
        card._ttsBack = tpl.backSpec && tpl.backSpec.tts;

        // 评分按钮的间隔文案（PC 两行 / 移动端只留时间，与旧路径一致）
        var nd = card.nextDues || {};
        var labels = { "1": "重来", "2": "困难", "3": "良好", "4": "简单" };
        dlg.querySelectorAll(".fqa-rate").forEach(function (btn) {
            var t = btn.getAttribute("data-type");
            var due = nd[t] || "";
            if (isMobile()) {
                var parts = due.match(/\d+\s*[^\d\s]+/g);
                btn.innerHTML = (parts && parts.length > 1) ? parts.join("<br>") : due;
            } else {
                btn.innerHTML = '<span class="fqa-rate-label">' + (labels[t] || "") + '</span>' +
                    '<span class="fqa-rate-due">' + due + '</span>';
            }
        });

        // 打卡统计条（blockID 已回填，路径行准确）
        this._renderStats(card);

        if (!blockEl) return;
        this._resetAnswerFace(dlg);
        blockEl.innerHTML = (built.contextHTML ? '<div class="fqa-context">' + built.contextHTML + '</div>' : '') +
            '<div class="protyle-wysiwyg">' + (built.frontHTML || "") + '</div>';
        this._applyCloze(blockEl);
        this._answerCtl = ANSWER.mount(blockEl, built, card, function (el) { self._paintCard(el); });
        await this._paintCard(blockEl);
        this._syncCardShell(blockEl);
        this._syncRevealLabel(dlg);

        dlg.querySelector(".fqa-actions-before").classList.remove("fn__none");
        dlg.querySelector(".fqa-actions-after").classList.add("fn__none");
        this._syncToolButtons(card, dlg);

        // 预取后两张渲染模型（翻卡时少等一次 getRenderModel + getBlockDOMs）
        if (this._cards[this._idx + 1]) { this._prefetchCardV2(this._cards[this._idx + 1]); }
        if (this._cards[this._idx + 2]) { this._prefetchCardV2(this._cards[this._idx + 2]); }
        this._cardShownAt = Date.now();   // 评分时上报 durationMS
        this._syncOutline(dlg);
    },

    _prefetchCardV2: function (card) {
        if (!card || !card.cardID || !card._v2) return;
        this._v2Render = this._v2Render || {};
        var key = "v2:" + card.cardID;
        if (this._v2Render[key] || (this._v2Pending && this._v2Pending[key])) return;
        this._v2Pending = this._v2Pending || {};
        this._v2Pending[key] = 1;
        var self = this;
        RENDER.build(card.cardID, { withIntervals: true }).then(function (built) {
            delete self._v2Pending[key];
            if (!built) return;
            self._v2Render = self._v2Render || {};
            var keys = Object.keys(self._v2Render);
            if (keys.length >= 12) { delete self._v2Render[keys[0]]; }
            self._v2Render[key] = built;
        }).catch(function () {
            delete self._v2Pending[key];
        });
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

    /** 图片走认证拉取；公式、引用块和只读处理走思源同一套后处理。引用块展开完才 resolve。 */
    _paintCard: function (blockEl) {
        if (!blockEl) return Promise.resolve();
        this._fillImages(blockEl);
        var self = this;
        var done = PAINT.finish(blockEl, function (node) { self._fillImages(node); });
        return (done && done.then) ? done : Promise.resolve();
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
            heading: "fqa-hide-h",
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

    /** 手机端外层容器开关（v30.10.8）：卡面内容块自己已带卡片样式时（如用户「卡片式闪卡样式」
     *  CSS 片段给制卡块画了左侧色条 + 白底圆角卡面），给 .card__block 挂 .fqa-bare，
     *  index.css 据此去掉手机端外层白容器（白底 / 圆角 / 阴影），只留滚动区；
     *  没套卡片样式的普通卡不挂该 class，保留原来的白底容器。只对手机端 CSS（.fqa-mobile-review）生效。
     *  判定：最外层内容块里存在「左边框 ≥ 3px 且背景不透明」的块（片段的两个特征）；
     *  引述块只有左边框没底色、代码块只有底色没粗左边框，都不会误判。 */
    _syncCardShell: function (blockEl) {
        if (!blockEl || !blockEl.classList) return;
        // 加载中 / 空卡占位：保持上一张卡的容器状态（v30.10.9）。
        // 占位里没有内容块可判，若照常算成「未套卡片样式」会摘掉 .fqa-bare，
        // 手机端就会先闪一下白底容器、内容出来后白框又消失。
        if (blockEl.querySelector && blockEl.querySelector(".fqa-empty-card")) return;
        var on = false;
        try {
            var wys = blockEl.querySelector(".protyle-wysiwyg");
            if (wys && typeof window !== "undefined" && window.getComputedStyle) {
                var nodes = wys.querySelectorAll("[data-node-id]");
                for (var i = 0; i < nodes.length && !on; i++) {
                    var n = nodes[i];
                    // 只看最外层内容块（跳过列表项 / 超级块 / 引述块里的嵌套子块）
                    var nested = false;
                    for (var a = n.parentElement; a && a !== wys; a = a.parentElement) {
                        if (a.hasAttribute && a.hasAttribute("data-node-id")) { nested = true; break; }
                    }
                    if (nested) continue;
                    var cs = window.getComputedStyle(n);
                    var bw = parseFloat(cs.borderLeftWidth) || 0;
                    var bg = cs.backgroundColor || "";
                    var opaque = !!bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)";
                    if (bw >= 3 && opaque) { on = true; }
                }
            }
        } catch (e) { on = false; }
        blockEl.classList.toggle("fqa-bare", on);
    },


    _resetAnswerFace: function (dlg) {
        this._answerCtl = null;
        var btn = dlg && dlg.querySelector && dlg.querySelector(".fqa-btn-reveal");
        if (btn) btn.textContent = "显示答案";
    },

    _syncRevealLabel: function (dlg) {
        var btn = dlg && dlg.querySelector && dlg.querySelector(".fqa-btn-reveal");
        if (!btn) return;
        btn.textContent = (this._answerCtl && this._answerCtl.label) ? this._answerCtl.label() : "显示答案";
    },

    _reveal: function () {
        if (!this._review) return;
        var dlg = this._review.element ? this._review.element : this._review;
        if (!dlg || !dlg.querySelectorAll) return;
        var self = this;
        var track = function (el) {
            self._paintCard(el);
        };
        var ctl = this._answerCtl;
        var blockEl = dlg.querySelector(".card__block");
        if (ctl && !ctl.finished) {
            var done = true;
            try { done = ctl.reveal() !== false; } catch (e) { done = true; }
            this._syncRevealLabel(dlg);
            if (blockEl) track(blockEl);
            if (!done) return;
            ctl.finished = true;
        }
        if (blockEl) {
            this._removeCloze(blockEl);
            blockEl.classList.add("fqa-inline-mark-on");   // 显示答案：恢复 mark 高亮文字可见
            var cardNow = this._cards && this._cards[this._idx];
            var skipBack = ctl && ctl.suppressBack;
            if (skipBack) { track(blockEl); }
            if (!skipBack && cardNow && cardNow._backHTML && cardNow._backHTML !== cardNow._frontHTML && !blockEl.querySelector(".fqa-back")) {
                var back = document.createElement("div");
                back.className = "fqa-back";
                back.innerHTML = cardNow._backHTML;
                var wys = blockEl.querySelector(".protyle-wysiwyg");
                if (wys) wys.appendChild(back);
                track(back);
            }
            this._syncCardShell(blockEl);
        }
        dlg.querySelector(".fqa-actions-before").classList.add("fn__none");
        dlg.querySelector(".fqa-actions-after").classList.remove("fn__none");
        var card = this._cards && this._cards[this._idx];
        // 答案已显示：埋藏 / 标签这一行换成「点评」，并把已有点评回显到答案下方
        this._syncToolButtons(card, dlg);
        if (card && card._v2) { this._renderNote(card, dlg); }
        this._syncOutline(dlg);
        if (ctl && ctl.finished && (ctl.rating === "1" || ctl.rating === "3")) {
            this._armAutoRate(ctl.rating);
        }
    },

    /** 输入题、选择题、填了答案的图片遮挡：揭晓后高亮对应档，稍等再记分。点其它档或离开这张卡就取消。 */
    _clearAutoRate: function () {
        if (this._autoRateTimer) {
            clearTimeout(this._autoRateTimer);
            this._autoRateTimer = null;
        }
        var host = this._review;
        var el = host && (host.element || host);
        if (!el || !el.querySelectorAll) return;
        el.querySelectorAll(".fqa-rate.is-suggested").forEach(function (btn) {
            btn.classList.remove("is-suggested");
        });
    },

    _armAutoRate: function (rating) {
        var self = this;
        this._clearAutoRate();
        if (rating !== "1" && rating !== "3") return;
        var host = this._review;
        var el = host && (host.element || host);
        var btn = el && el.querySelector('.fqa-rate[data-type="' + rating + '"]');
        if (btn) {
            btn.classList.add("is-suggested");
            btn.title = "即将记为这一档，点其它档可以改";
        }
        var idx = this._idx;
        this._autoRateTimer = setTimeout(function () {
            self._autoRateTimer = null;
            if (!self._review || self._idx !== idx || self._rateBusy) return;
            var active = document.activeElement;
            if (active && active.classList && active.classList.contains("fqa-note-input")) return;
            self._rate(rating);
        }, 1200);
    },


    /** 队列里的 V2 卡按本地已知状态是否已经不可复习（埋藏 / 暂停 / 已评过 / 待编辑） */
    _staleReason: function (card) {
        var now = Date.now();
        if (!card) return "";
        if (card._repeatHold || card._learnAhead) {
            if (card.suspended) return "这张卡已暂停复习";
            if (card.editLater) return "这张卡标了「稍后编辑」";
            return "";
        }
        if (card.suspended) return "这张卡已暂停复习";
        if ((card.buriedUntil || 0) > now) return "这张卡已被埋藏，下次复习日再出现";
        if (card.editLater) return "这张卡标了「稍后编辑」";
        if ((card.due || 0) > now) return "这张卡已排到 " + this._fmtDate(card.due) + "，现在不复习";
        return "";
    },

    /** 摘掉队列里已经不可复习的卡（复用 _removeFromQueue，计数由 _syncQueueCounts 统一重算） */
    _pruneStaleQueue: function () {
        // 薄弱练习允许重来 / 困难（due 已在未来）继续留在这轮里
        if (this._reinforce) return 0;
        if (!this._cards || !this._cards.length) return 0;
        var self = this;
        var dropped = this._removeFromQueue(function (c) {
            return !!(c && c._v2 && self._staleReason(c));
        });
        if (dropped) {
            this._syncQueueCounts();
            this._invalidateV2Cards();
        }
        return dropped;
    },

    /** 评分被内核拒后，重新取这张卡的真值（revision / due / 埋藏 / 暂停都可能变了） */
    _v2RefreshCard: async function (card) {
        if (!card || !card._v2) return null;
        try {
            var r = await api.renderModel(card.cardID, false);
            if (!r || r.code !== 0 || !r.data) return null;
            var st = r.data.reviewState || {};
            if (st.stateRevisionID) { card.stateRevisionID = st.stateRevisionID; }
            card.due = Number(st.due) || 0;
            card.suspended = !!st.suspended;
            card.buriedUntil = Number(st.buriedUntil) || 0;
            card.lastReview = Number(st.lastReview) || 0;
            card.reps = Number(st.reps) || 0;
            card.lapses = Number(st.lapses) || 0;
            card.scheduledDays = Number(st.scheduledDays) || 0;
            card.state = st.state === "new" ? 0 : (st.state === "review" ? 2 : 1);
            card.stateName = st.state || card.stateName;
            this._invalidateV2Cards();
            return st;
        } catch (e) {
            return null;
        }
    },

    /** 内核报错 → 中文短句（不认识的保留原文，方便排查） */
    _kernelErrText: function (msg) {
        var m = String(msg || "");
        if (/daily limit/i.test(m)) { return "今日额度已用完——调度预设里的「新卡/复习上限」已经达到"; }
        if (/no longer eligible/i.test(m)) { return "这张卡当前不可复习（已暂停 / 已埋藏 / 未到时间）"; }
        if (/suspended flashcard/i.test(m)) { return "这张卡已暂停复习"; }
        if (/schedule changed/i.test(m)) { return "这张卡的排期刚被改过"; }
        if (/unresolved conflict/i.test(m)) { return "闪卡数据有未解决的同步冲突，请先在内核里处理冲突"; }
        if (/not found/i.test(m)) { return "内核里找不到这张卡（可能已被删除）"; }
        return m || "未知错误";
    },

    /** 提交一次 V2 评分。若内核回「排期在卡片展示之后被改过」（schedule changed），
     * 说明 stateRevisionID 过期（别处评过 / 改过设置），刷新 revision 后自动重试一次。
     */
    _submitV2Rate: async function (card, type) {
        var durationMS = this._cardShownAt ? Math.max(0, Date.now() - this._cardShownAt) : 0;
        var self = this;
        var body = function () {
            return {
                cardID: card.cardID,
                rating: parseInt(type, 10),
                stateRevisionID: card.stateRevisionID,
                durationMS: durationMS,
                reviewMode: self._reinforce ? "reinforcement" : "normal",
                learnAhead: !!card._learnAhead
            };
        };
        var res = await api.review(body());
        if (res && res.code !== 0 && /schedule changed/i.test(res.msg || "")) {
            var st = await this._v2RefreshCard(card);
            if (st) { res = await api.review(body()); }
        }
        return res;
    },

    _rate: async function (type) {
        this._clearAutoRate();
        var card = this._cards[this._idx];
        if (!card || this._rateBusy) return;
        this._rateBusy = true;
        var wasNewBefore = card.state === 0;   // 评分会回填 state，先把"评前是否新卡"记下来

        try {
            var res;
            if (card._v2) {
                // 不传 sessionID / reviewSetID：不受复习集每日限额约束，队列由插件自己筛
                res = await this._submitV2Rate(card, type);
            } else {
                res = await fetchSyncPost("/api/riff/reviewRiffCard", {
                    deckID: card.deckID,
                    cardID: card.cardID,
                    rating: parseInt(type, 10),
                    reviewedCards: this._cards.map(function(c) { return { cardID: c.cardID }; })
                });
            }
            if (!res || res.code !== 0) {
                var errMsg = (res && res.msg) || "未知错误";
                // 预设的「今日新卡 / 复习上限」用完了：内核会对这个预设下的每张卡都拒评，
                // 继续留在队列里只会一张张撞墙，直接收尾并说清楚原因。
                if (card._v2 && /daily limit/i.test(errMsg)) {
                    this._idx = this._cards.length;
                    this._updateMeta();
                    await this._renderCard();
                    showMessage("今日复习额度已用完（调度预设里的新卡 / 复习上限），明天再继续", 4200);
                    return;
                }
                // 队列是插件自己缓存的：卡可能在别处被埋藏 / 暂停 / 评过。
                // 先向内核要一次真值，能确认不可复习就摘卡跳过，别让复习卡死在一张卡上。
                if (card._v2) {
                    await this._v2RefreshCard(card);
                    var why = this._staleReason(card);
                    if (why && this._cards.length > 1) {
                        this._removeFromQueue(function (c) { return c && c.cardID === card.cardID; });
                        this._syncQueueCounts();
                        showMessage(why + "，已跳过", 2400);
                        if (this._idx >= this._cards.length) {
                            await this._fetchNextRound();
                        } else {
                            await this._renderCard();
                        }
                        return;
                    }
                }
                showMessage("评分失败：" + this._kernelErrText(errMsg), 3200);
                return;
            }
            this._pushAction(card, type, wasNewBefore);

            if (card._v2) {
                var d = res.data || {};
                var ev = d.event || {};
                var after = d.afterState || {};
                this._history[this._history.length - 1].v2EventID = ev.eventID || "";
                card._lastEventID = ev.eventID || "";
                // 回填最新排期与并发版本号（下一次评分必须用新 revision，否则内核判定冲突）
                card.stateRevisionID = after.stateRevisionID || card.stateRevisionID;
                if (typeof after.reps === "number") { card.reps = after.reps; }
                if (typeof after.lapses === "number") { card.lapses = after.lapses; }
                if (after.lastReview) { card.lastReview = after.lastReview; }
                if (after.due) { card.due = after.due; }
                if (typeof after.scheduledDays === "number") { card.scheduledDays = after.scheduledDays; }
                card.state = after.state === "new" ? 0 : (after.state === "review" ? 2 : 1);
                card.stateName = after.state || card.stateName;
                // 预设若开了「埋藏同源兄弟卡」，内核会顺手把同源的其它卡埋到下个复习日。
                // 这些卡还留在本轮队列里，评它们必然报 "no longer eligible"，先摘掉。
                // 摘的是 _idx 之后的元素，_idx 语义不受影响；_pushAction 已 slice 过历史副本，
                // 撤销评分时内核会把兄弟卡一起解埋，队列也随历史快照还原。
                var buriedIDs = (d.buriedSiblingIDs || []);
                if (buriedIDs.length && this._cards) {
                    var dropped = this._removeFromQueue(function (c) {
                        return !!(c && buriedIDs.indexOf(c.cardID) >= 0);
                    });
                    if (dropped) {
                        this._syncQueueCounts();
                        // 卡「凭空消失」最容易让人困惑，明确说一句（埋藏是预设行为，明天再出现）
                        this._session.buriedSiblings = (this._session.buriedSiblings || 0) + dropped;
                        showMessage("已按预设埋藏 " + dropped + " 张同源兄弟卡，明天再出现", 2600);
                    }
                }
                this._invalidateV2Cards();
                if (d.leechTagged) { showMessage("该卡已被标记为高频遗忘（leech）", 2000); }
                this._scheduleRepeat(card, after);
            }

            this._invalidateTagsCache();   // 评分后到期分布已变，标签统计缓存失效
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

    };
    __modules["./core/render"] = function (module, exports, require) {
/**
 * 闪卡小助手（ZY）v21 —— V2 卡片渲染层
 *
 * 内核的 getRenderModel **不返回 DOM**：它只给 references（块 ID + fieldID + role）、
 * template.frontSpec / backSpec、contextPolicy，以及各评分档的间隔文案。
 * 所以渲染 = renderModel → 批量 getBlockDOMs → 按 frontSpec/backSpec 挑选 references 拼 HTML。
 * 块闪卡再对齐官方 loadFlashcardV2DOMs：标题带上下方正文、文档块补标题、查询嵌入展开。
 * contextPolicy 的祖先块 / 相邻块拼进 contextHTML。文档路径只由复习面板的统计条显示，题面上方不再铺面包屑。
 *
 * 输出与旧渲染保持同形，让 review.js 的卡片区、图片处理、挖空遮盖都能直接复用：
 *   {frontHTML, backHTML, contextHTML, doms, blockIDs, primaryBlockID, intervals, isSingleBlock, model}
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;
var api = require("./api");

/** 按 spec（fieldID/fieldIDs/role/roles）挑出属于这一面的 references */
function pickRefs(refs, spec) {
    if (!spec) return [];
    var fieldIDs = {};
    (spec.fieldIDs || []).forEach(function (id) { if (id) fieldIDs[id] = 1; });
    if (spec.fieldID) fieldIDs[spec.fieldID] = 1;
    var roles = {};
    (spec.roles || []).forEach(function (r) { if (r) roles[r] = 1; });
    if (spec.role) roles[spec.role] = 1;
    if (!Object.keys(fieldIDs).length && !Object.keys(roles).length) return [];
    return refs.filter(function (r) {
        return fieldIDs[r.fieldID] || roles[r.role];
    });
}

/** ratingIntervals 的字符串键 → 1/2/3/4（review.js 的按钮 data-type 是数字） */
function toNextDues(intervals) {
    var map = { again: "1", hard: "2", good: "3", easy: "4" };
    var out = {};
    if (!intervals) return out;
    Object.keys(intervals).forEach(function (k) {
        var idx = map[k];
        if (idx && intervals[k]) out[idx] = intervals[k];
    });
    return out;
}

function flashcardCfg() {
    return (typeof window !== "undefined" && window.siyuan && window.siyuan.config && window.siyuan.config.flashcard) || {};
}

/** 取卡片的 variantData（块闪卡没有这个字段，返回 {}）。
 *  内核可能把它序列化成 JSON 字符串返回（官方前端也会先反序列化），这里统一兜底解析，
 *  否则 isReviewMarks / Anki ord 这类判断在字符串形态下会静默失效。 */
function variantOf(model) {
    var v = model && model.card && model.card.variantData;
    if (!v) return {};
    if (typeof v === "string") {
        try { v = JSON.parse(v); } catch (e) { return {}; }
    }
    return (v && typeof v === "object") ? v : {};
}

function isReviewMarks(model) {
    return variantOf(model).mode === "reviewMarks";
}

/** 官方只对块闪卡展开标题下方和查询嵌入。旧内核没有 builtinType 时，按 sourceType=block 认。 */
function isBlockFlashcard(model) {
    var builtin = model.schema && model.schema.builtinType;
    if (builtin) return builtin === "block-flashcard";
    return !!(model.source && model.source.sourceType === "block");
}

function blockRefsOf(refs) {
    return (refs || []).filter(function (r) {
        return r && r.entityID && (!r.entityType || r.entityType === "block");
    });
}

function findNode(html, id) {
    var tpl = document.createElement("template");
    tpl.innerHTML = html || "";
    var nodes = tpl.content.querySelectorAll("[data-node-id]");
    for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].getAttribute("data-node-id") === id) return nodes[i];
    }
    return null;
}

/** 只去掉脚本和行内事件。网页框、挂件、音视频留在题面上，交给 paint 补 src。 */
function stripUnsafe(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll("script").forEach(function (n) { n.remove(); });
    root.querySelectorAll("*").forEach(function (el) {
        Array.prototype.slice.call(el.attributes).forEach(function (attr) {
            if (/^on/i.test(attr.name)) el.removeAttribute(attr.name);
        });
    });
}

function purifyEmbed(html) {
    if (typeof window !== "undefined" && window.DOMPurify && typeof window.DOMPurify.sanitize === "function") {
        return window.DOMPurify.sanitize(html, {
            ADD_TAGS: ["iframe", "object", "embed"],
            ADD_ATTR: ["allow", "allowfullscreen", "frameborder", "framespacing", "sandbox", "scrolling", "src"],
            FORBID_TAGS: ["script"]
        });
    }
    var box = document.createElement("div");
    box.innerHTML = html || "";
    stripUnsafe(box);
    return box.innerHTML;
}

/** 查询嵌入：SQL 走 getBlockDOMsWithEmbed。//!js 和没填上的 SQL 留在 DOM 里，由 paint 展开。 */
async function expandEmbeds(doms) {
    var selector = '[data-type="NodeBlockQueryEmbed"]';
    var templates = {};
    var embeds = {};
    Object.keys(doms).forEach(function (id) {
        var dom = doms[id] || "";
        if (dom.indexOf('data-type="NodeBlockQueryEmbed"') < 0) return;
        var template = document.createElement("template");
        template.innerHTML = dom;
        templates[id] = template;
        template.content.querySelectorAll(selector).forEach(function (item) {
            var statement = (item.getAttribute("data-content") || "").trim();
            var nodeId = item.getAttribute("data-node-id");
            if (!nodeId || !statement || statement.indexOf("//!js") === 0) return;
            if (!embeds[nodeId]) embeds[nodeId] = [];
            embeds[nodeId].push(item);
        });
    });
    var ids = Object.keys(embeds);
    if (!ids.length) return;
    var result;
    try {
        result = await fetchSyncPost("/api/block/getBlockDOMsWithEmbed", { ids: ids });
    } catch (e) { return; }
    if (!result || result.code !== 0 || !result.data) return;
    ids.forEach(function (id) {
        var raw = result.data[id] || "";
        var template = document.createElement("template");
        template.innerHTML = purifyEmbed(raw);
        var source = template.content.querySelector(selector);
        if (!source || source.getAttribute("data-node-id") !== id) return;
        var blocks = [];
        for (var i = 0; i < source.children.length; i++) {
            if (source.children[i].hasAttribute("data-node-id")) blocks.push(source.children[i]);
        }
        if (!blocks.length) return;
        (embeds[id] || []).forEach(function (host) {
            var content = document.createElement("div");
            content.className = "protyle-wysiwyg__embed";
            blocks.forEach(function (block) { content.appendChild(block.cloneNode(true)); });
            if (host.firstChild) host.insertBefore(content, host.firstChild);
            else host.appendChild(content);
        });
    });
    Object.keys(templates).forEach(function (id) {
        doms[id] = templates[id].innerHTML;
    });
}

/**
 * 块闪卡题面补全。返回「标题下方正文」的块 ID，上下文里要避开，避免答案提前露出来。
 */
async function prepareFace(model, refs, doms) {
    var concealed = [];
    if (!isBlockFlashcard(model) || isReviewMarks(model)) return concealed;
    var blocks = blockRefsOf(refs);
    if (blocks.length === 1) {
        var id = blocks[0].entityID;
        var source = findNode(doms[id] || "", id);
        var cfg = flashcardCfg();
        if (source && source.getAttribute("data-type") === "NodeHeading" &&
            (cfg.heading || source.getAttribute("fold") === "1")) {
            try {
                var heading = await fetchSyncPost("/api/block/getHeadingChildrenDOM", { id: id, removeFoldAttr: true });
                if (heading && heading.code === 0 && typeof heading.data === "string" && heading.data) {
                    doms[id] = heading.data;
                    var tpl = document.createElement("template");
                    tpl.innerHTML = heading.data;
                    tpl.content.querySelectorAll("[data-node-id]").forEach(function (n) {
                        var nid = n.getAttribute("data-node-id");
                        if (nid && nid !== id) concealed.push(nid);
                    });
                }
            } catch (e) { /* 接口不可用时仍只显示标题 */ }
        } else if (!source && Object.prototype.hasOwnProperty.call(doms, id)) {
            try {
                var title = await fetchSyncPost("/api/block/getDocTitle", { id: id });
                if (title && title.code === 0 && title.data && !title.data.empty && title.data.blockDOM) {
                    var box = document.createElement("template");
                    box.innerHTML = title.data.blockDOM;
                    var titleEl = box.content.querySelector("[data-document-title]");
                    if (titleEl) {
                        titleEl.removeAttribute("data-node-id");
                        titleEl.classList.add("h1");
                        doms[id] = titleEl.outerHTML + (doms[id] || "");
                    }
                }
            } catch (e2) { /* 没有文档标题就只留正文 */ }
        }
    }
    await expandEmbeds(doms);
    return concealed;
}

function plainText(html) {
    var d = document.createElement("div");
    d.innerHTML = html || "";
    return (d.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function clamp05(n) {
    n = Math.floor(Number(n) || 0);
    if (n < 0) return 0;
    if (n > 5) return 5;
    return n;
}

/**
 * 模板 contextPolicy 里的祖先块 / 相邻块。
 * 文档路径由复习面板统计条负责。题面上方不再重复铺面包屑：
 * 那条链会把上级标题、脚注和块全文拼进来，和统计条、题面正文叠在一起。
 * 祖先块 / 相邻块只在模板写了深度时才取，避免把标题下正文再贴一遍。
 */
async function buildContext(model, refs, doms, frontRefs, backRefs, concealed) {
    var policy = (model.template && model.template.contextPolicy) || {};
    var ancestorDepth = clamp05(policy.ancestorDepth);
    var adjacentBefore = clamp05(policy.adjacentBefore);
    var adjacentAfter = clamp05(policy.adjacentAfter);
    if (!ancestorDepth && !adjacentBefore && !adjacentAfter) return "";

    var source = null;
    var primary = model.source && model.source.primaryRefID;
    for (var i = 0; i < refs.length; i++) {
        if (primary && refs[i] && refs[i].id === primary) { source = refs[i]; break; }
    }
    if (!source) source = refs[0];
    var sourceBlockID = source && source.entityID;
    if (!sourceBlockID) return "";

    var frontIDs = {};
    (frontRefs || []).forEach(function (r) { if (r && r.entityID) frontIDs[r.entityID] = 1; });
    var answerRefs = (backRefs || []).filter(function (r) {
        return r && r.entityID && !frontIDs[r.entityID];
    });
    var sensitiveTexts = [];
    answerRefs.forEach(function (r) {
        var text = plainText(doms[r.entityID] || "");
        if (text.length >= 3) sensitiveTexts.push(text);
    });
    var sensitive = {};
    sensitive[sourceBlockID] = 1;
    answerRefs.forEach(function (r) { sensitive[r.entityID] = 1; });
    (concealed || []).forEach(function (id) { if (id) sensitive[id] = 1; });

    function leaks(html) {
        var text = plainText(html);
        if (text.length < 3) return false;
        for (var k = 0; k < sensitiveTexts.length; k++) {
            var answer = sensitiveTexts[k];
            if (text.indexOf(answer) >= 0 || answer.indexOf(text) >= 0) return true;
        }
        return false;
    }

    var sourceType = (model.source && model.source.sourceType) || "";
    var mode = variantOf(model).mode;
    var exclude = (sourceType === "cloze" || sourceType === "ordered" || mode === "reviewMarks") ? ["NodeTextMark-mark"] : [];
    var bc;
    try {
        bc = await fetchSyncPost("/api/block/getBlockBreadcrumb", { id: sourceBlockID, excludeTypes: exclude });
    } catch (e) { return ""; }
    if (!bc || bc.code !== 0 || !bc.data || !bc.data.length) return "";
    var allPaths = bc.data;

    var ancestorIDs = [];
    if (ancestorDepth) {
        var pool = [];
        allPaths.forEach(function (item, index) {
            if (item && item.id && item.id !== sourceBlockID && index > 0) pool.push(item.id);
        });
        ancestorIDs = pool.slice(-ancestorDepth);
    }

    var adjacentIDs = [];
    if (adjacentBefore || adjacentAfter) {
        var sourceIndex = -1;
        for (var p = 0; p < allPaths.length; p++) {
            if (allPaths[p] && allPaths[p].id === sourceBlockID) { sourceIndex = p; break; }
        }
        var parentID = sourceIndex > 0 && allPaths[sourceIndex - 1] ? allPaths[sourceIndex - 1].id : "";
        if (parentID) {
            try {
                var childrenRes = await fetchSyncPost("/api/block/getChildBlocks", { id: parentID });
                var children = (childrenRes && childrenRes.code === 0 && childrenRes.data) || [];
                var index = -1;
                for (var c = 0; c < children.length; c++) {
                    if (children[c] && children[c].id === sourceBlockID) { index = c; break; }
                }
                if (index >= 0) {
                    children.slice(Math.max(0, index - adjacentBefore), index)
                        .concat(children.slice(index + 1, index + 1 + adjacentAfter))
                        .forEach(function (item) { if (item && item.id) adjacentIDs.push(item.id); });
                }
            } catch (e2) { /* 相邻块缺失时仍显示祖先 */ }
        }
    }

    var ids = [];
    var seenID = {};
    ancestorIDs.concat(adjacentIDs).forEach(function (id) {
        if (!id || sensitive[id] || seenID[id]) return;
        seenID[id] = 1;
        ids.push(id);
    });

    if (!ids.length) return "";
    var ctxDoms = await api.blockDOMs(ids);
    var parts = [];
    ids.forEach(function (id) {
        var html = ctxDoms[id] || "";
        if (!html) return;
        var holder = document.createElement("div");
        holder.innerHTML = html;
        stripUnsafe(holder);
        holder.querySelectorAll("[data-node-id]").forEach(function (n) {
            if (sensitive[n.getAttribute("data-node-id")]) n.remove();
        });
        if (!(holder.textContent || "").trim() || leaks(holder.innerHTML)) return;
        parts.push('<div class="fqa-context-block">' + holder.innerHTML + '</div>');
    });
    return parts.join("");
}

function sanitizeMarkup(markup) {
    if (!markup || markup.length > 512 * 1024) return "";
    var clean = String(markup).replace(/@import\s+[\s\S]*?;/gi, "");
    if (typeof window !== "undefined" && window.DOMPurify && typeof window.DOMPurify.sanitize === "function") {
        return window.DOMPurify.sanitize(clean, {
            FORBID_TAGS: ["script", "style", "iframe", "frame", "frameset", "object", "embed"],
            FORBID_ATTR: ["style"]
        });
    }
    var box = document.createElement("div");
    box.innerHTML = clean;
    stripUnsafe(box);
    box.querySelectorAll("*").forEach(function (el) {
        el.removeAttribute("style");
        Array.prototype.slice.call(el.attributes).forEach(function (attr) {
            if (/^on/i.test(attr.name)) el.removeAttribute(attr.name);
        });
    });
    return box.innerHTML;
}

function ankiFieldToken(value) {
    var parts = String(value || "").split(":").map(function (p) { return p.trim(); }).filter(Boolean);
    return { filter: parts.length > 1 ? parts[0] : "", name: parts[parts.length - 1] || "" };
}

function ankiHasContent(dom) {
    if (/<(?:img|audio|video)\b/i.test(dom || "")) return true;
    return String(dom || "").replace(/<[^>]*>/g, "").replace(/\u00a0|\u200b/g, "").trim() !== "";
}

/** 解析 {{Field}}、{{#Field}}、{{^Field}}、{{FrontSide}}、{{type:Field}}。不是 Anki 模板时返回 null。 */
function renderAnkiTemplate(model, side, doms, frontHTML) {
    var source = model.source || {};
    var spec = model.template && (side === "front" ? model.template.frontSpec : model.template.backSpec);
    if (source.sourceType !== "anki" || !spec || spec.type !== "anki" || typeof spec.markup !== "string") return null;
    var safe = sanitizeMarkup(spec.markup);
    var fields = {};
    ((model.schema && model.schema.fields) || []).forEach(function (field) {
        if (field && field.name && field.id) fields[field.name] = field.id;
    });
    var references = {};
    (model.references || []).forEach(function (ref) {
        if (ref && ref.fieldID) references[ref.fieldID] = ref;
    });
    var root = [];
    var stack = [{ name: "", children: root }];
    var pattern = /\{\{\s*([#^/]?)([^{}]+?)\s*\}\}/g;
    var offset = 0;
    var match;
    while ((match = pattern.exec(safe))) {
        var top = stack[stack.length - 1];
        if (match.index > offset) top.children.push({ type: "text", value: safe.substring(offset, match.index) });
        var marker = match[1];
        var value = match[2].trim();
        if (marker === "#" || marker === "^") {
            var section = { type: "section", value: value, inverse: marker === "^", children: [] };
            top.children.push(section);
            stack.push({ name: value, children: section.children });
        } else if (marker === "/") {
            if (stack.length > 1 && stack[stack.length - 1].name === value) stack.pop();
        } else {
            top.children.push({ type: "field", value: value });
        }
        offset = pattern.lastIndex;
    }
    if (offset < safe.length) stack[stack.length - 1].children.push({ type: "text", value: safe.substring(offset) });

    function renderNodes(nodes) {
        return (nodes || []).map(function (node) {
            if (node.type === "text") return node.value;
            var token = ankiFieldToken(node.value);
            if (node.type === "section") {
                var sectionID = fields[token.name];
                var sectionRef = sectionID ? references[sectionID] : null;
                var has = !!(sectionRef && ankiHasContent(doms[sectionRef.entityID] || ""));
                return has !== node.inverse ? renderNodes(node.children) : "";
            }
            if (token.name === "FrontSide") return frontHTML || "";
            if (token.name.charAt(0) === "!") return "";
            var fieldID = fields[token.name];
            var reference = fieldID ? references[fieldID] : null;
            if (!reference) return "";
            if (token.filter === "type" && side === "front") {
                return '<input class="fqa-type-input" data-anki-type-answer="' +
                    String(fieldID).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;") +
                    '" maxlength="2048" autocomplete="off" aria-label="输入答案">';
            }
            return (doms[reference.entityID] || "");
        }).join("");
    }
    return renderNodes(root);
}

function textBoundary(nodes, offset) {
    var start = 0;
    for (var i = 0; i < nodes.length; i++) {
        var end = start + nodes[i].data.length;
        if (offset <= end) return { node: nodes[i], offset: Math.max(0, offset - start) };
        start = end;
    }
    return null;
}

function applyAnkiCloze(element, target, revealed) {
    if (!element) return;
    var walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    var nodes = [];
    var current = walker.nextNode();
    while (current) {
        nodes.push(current);
        current = walker.nextNode();
    }
    var text = nodes.map(function (node) { return node.data; }).join("");
    var re = /\{\{c(\d+)::([\s\S]*?)(?:::(.*?))?\}\}/gi;
    var matches = [];
    var found;
    while ((found = re.exec(text))) matches.push(found);
    for (var i = matches.length - 1; i >= 0; i--) {
        var match = matches[i];
        var start = textBoundary(nodes, match.index);
        var end = textBoundary(nodes, match.index + match[0].length);
        if (!start || !end) continue;
        var cloze = Number(match[1]);
        var span = document.createElement("span");
        if (cloze === target) span.className = "fqa-anki-cloze";
        span.textContent = !revealed && cloze === target ? (match[3] || "...") : (match[2] || "");
        try {
            var range = document.createRange();
            range.setStart(start.node, start.offset);
            range.setEnd(end.node, end.offset);
            range.deleteContents();
            range.insertNode(span);
        } catch (e) { /* 跨节点对不上时保留原文 */ }
    }
}

function applyAnkiClozeHTML(html, target, revealed) {
    var box = document.createElement("div");
    box.innerHTML = html || "";
    applyAnkiCloze(box, target, revealed);
    return box.innerHTML;
}

module.exports = {
    /**
     * @param {string} cardID
     * @param {object} opts {withIntervals:boolean}
     * @return {Promise<object|null>}
     */
    build: async function (cardID, opts) {
        var o = opts || {};
        var res = await api.renderModel(cardID, o.withIntervals !== false);
        if (!res || res.code !== 0 || !res.data) return null;

        var model = res.data;
        var refs = model.references || [];
        var blockIDs = [];
        var seen = {};
        refs.forEach(function (r) {
            if (r && r.entityID && !seen[r.entityID]) {
                seen[r.entityID] = 1;
                blockIDs.push(r.entityID);
            }
        });

        var doms = blockIDs.length ? await api.blockDOMs(blockIDs) : {};
        var concealed = await prepareFace(model, refs, doms);
        var htmlOf = function (list) {
            return list.map(function (r) {
                var html = (r && doms[r.entityID]) || "";
                if (!html) return "";
                var bid = String((r && r.entityID) || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
                var role = r && r.role ? String(r.role) : "";
                var occ = "";
                if (role.indexOf("occlusion:") === 0) {
                    occ = ' data-flashcard-occlusion-id="' + role.slice("occlusion:".length).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;") + '"';
                }
                return '<div data-flashcard-reference="' + bid + '"' + occ + '>' + html + '</div>';
            }).join("");
        };

        var tpl = model.template || {};
        var sourceType = (model.source && model.source.sourceType) || "";
        var frontRefs = pickRefs(refs, tpl.frontSpec);
        var backRefs = pickRefs(refs, tpl.backSpec);
        // 输入答案的正面只留问题。spec 对不上时也不能把答案块整段铺到题面上。
        if (sourceType === "typed-answer") {
            var questions = refs.filter(function (r) { return r && r.role === "question"; });
            if (questions.length) frontRefs = questions;
        }
        // legacy-quick 的 frontSpec/backSpec 只有 {side,type}，没有 fieldID/role：
        // 此时整块既是正面也是背面（答案在块内部靠挖空/遮挡处理），与旧行为一致。
        // Anki 卡走模板。模板对不上时正面只留第一个字段，避免把背面字段铺到题面上。
        var frontHTML = null;
        var backHTML = null;
        if (sourceType === "anki") {
            var ankiFront = renderAnkiTemplate(model, "front", doms, "");
            if (ankiFront != null) {
                var ankiBack = renderAnkiTemplate(model, "back", doms, ankiFront) || "";
                var variant = variantOf(model);
                var ord = variant.ord;
                if (typeof ord === "number" && isFinite(ord)) {
                    frontHTML = applyAnkiClozeHTML(ankiFront, ord + 1, false);
                    backHTML = applyAnkiClozeHTML(ankiBack, ord + 1, true);
                } else {
                    frontHTML = ankiFront;
                    backHTML = ankiBack;
                }
            }
        }
        if (frontHTML == null) {
            if (!frontRefs.length) frontRefs = sourceType === "anki" ? refs.slice(0, 1) : refs;
            if (!backRefs.length) backRefs = refs;
            frontHTML = htmlOf(frontRefs);
            backHTML = htmlOf(backRefs);
        }
        var contextHTML = await buildContext(model, refs, doms, frontRefs, backRefs, concealed);

        return {
            model: model,
            cardID: cardID,
            doms: doms,
            blockIDs: blockIDs,
            primaryBlockID: blockIDs[0] || "",
            frontHTML: frontHTML,
            backHTML: backHTML,
            contextHTML: contextHTML,
            intervals: toNextDues(model.ratingIntervals),
            isSingleBlock: blockIDs.length <= 1,
            answerMode: (tpl.answerMode || "auto")
        };
    }
};

    };
    __modules["./core/paint"] = function (module, exports, require) {
/**
 * 题面插进页面之后的后处理，对齐官方复习：
 *   · ProtyleMethod 画公式、代码、图表、数据库、页签
 *   · 去掉内容可编辑，避免点进题面就出现光标
 *   · 解开卡源自己的折叠，否则揭晓后编辑器样式仍把答案藏着
 *   · 补上音视频 / 网页框 / 挂件
 *   · 查询嵌入：//!js 按官方 blockRender 执行；还没填上的 SQL 走 searchEmbedBlock，最多 4 层
 *   · 动态块引展开成被引用的块（沿引用链走到环或 8 层）
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;

var STEPS = [
    "mathRender",
    "plantumlRender",
    "mermaidRender",
    "flowchartRender",
    "chartRender",
    "graphvizRender",
    "mindmapRender",
    "abcRender",
    "htmlRender",
    "highlightRender",
    "avRender",
    "tabsRender"
];

function method() {
    try {
        var sy = require("siyuan");
        return sy && sy.ProtyleMethod;
    } catch (e) {
        return null;
    }
}

function renderers(el) {
    var api = method();
    if (!api) return;
    STEPS.forEach(function (name) {
        var fn = api[name];
        if (typeof fn !== "function") return;
        try { fn(el); } catch (e) { /* 单类渲染失败留源码，不挡住整张卡 */ }
    });
}

function freeze(el) {
    el.querySelectorAll('[contenteditable]:not([contenteditable="false"])').forEach(function (n) {
        n.setAttribute("contenteditable", "false");
    });
}

/** 只解开这张卡自己的折叠。标题下正文、列表项里的子列表揭晓后才看得见。 */
function unfoldSource(el) {
    el.querySelectorAll("[data-flashcard-reference]").forEach(function (ref) {
        var id = ref.getAttribute("data-flashcard-reference");
        var kids = ref.children;
        for (var k = 0; k < kids.length; k++) {
            var item = kids[k];
            if (item.getAttribute("data-node-id") !== id) continue;
            var type = item.getAttribute("data-type") || "";
            if (item.getAttribute("fold") === "1" && (type === "NodeListItem" || item.classList.contains("li"))) {
                item.removeAttribute("fold");
            }
            if (type !== "NodeHeading") continue;
            var sib = item.nextElementSibling;
            while (sib) {
                sib.removeAttribute("fold");
                sib.removeAttribute("heading-fold");
                sib.removeAttribute("parent-heading");
                sib = sib.nextElementSibling;
            }
        }
    });
}

var REF_DEPTH = 8;
var EMBED_DEPTH = 4;
var frameListener = false;

function bindMedia(el) {
    el.querySelectorAll("audio, video, source, iframe").forEach(function (node) {
        var src = node.getAttribute("src") || "";
        var raw = node.getAttribute("data-src") || "";
        if (!raw || raw.indexOf("data:") === 0) return;
        if (src && src.indexOf("data:") !== 0) return;
        node.setAttribute("src", raw);
    });
}

function frameSrc(raw) {
    var src = String(raw || "").trim();
    if (!src || /^javascript:/i.test(src)) return "";
    if (/^https?:/i.test(src) || src.charAt(0) === "/" || src.indexOf("data:") === 0) return src;
    return "/" + src.replace(/^\.?\//, "");
}

function listenFrameSize() {
    if (frameListener || typeof window === "undefined") return;
    frameListener = true;
    window.addEventListener("message", function (e) {
        var frames = document.querySelectorAll(".card__block iframe");
        var data = e.data;
        var h = typeof data === "number" ? data : (data && (data.height || (data.data && data.data.height)));
        if (typeof h !== "number" || !(h > 20) || h > 4000) return;
        for (var i = 0; i < frames.length; i++) {
            if (frames[i].contentWindow === e.source) frames[i].style.height = Math.round(h) + "px";
        }
    });
}

function mountFrame(node, src) {
    if (!src || node.querySelector("iframe")) return;
    var box = document.createElement("div");
    box.className = "iframe-content";
    var iframe = document.createElement("iframe");
    iframe.setAttribute("src", src);
    iframe.setAttribute("sandbox", "allow-forms allow-presentation allow-same-origin allow-scripts allow-popups allow-modals");
    iframe.setAttribute("allowfullscreen", "true");
    iframe.setAttribute("frameborder", "0");
    box.appendChild(iframe);
    var attr = node.querySelector(":scope > .protyle-attr");
    if (attr) node.insertBefore(box, attr);
    else node.insertBefore(box, node.firstChild);
}

/** 挂件和网页框：内核 DOM 往往只有 data-src，框要在这里补上。 */
function renderFrames(el) {
    var api = method();
    if (api && typeof api.widgetRender === "function") {
        try { api.widgetRender(el); } catch (e) { /* 官方渲染器要编辑器上下文时，下面自己补 */ }
    }
    el.querySelectorAll('[data-type="NodeWidget"]').forEach(function (node) {
        if (node.getAttribute("data-render") === "true" && node.querySelector("iframe")) return;
        var src = frameSrc(node.getAttribute("data-src") || "");
        if (!src) return;
        node.setAttribute("data-render", "true");
        mountFrame(node, src);
    });
    el.querySelectorAll('[data-type="NodeIFrame"]').forEach(function (node) {
        if (node.querySelector("iframe")) return;
        var src = frameSrc(node.getAttribute("data-src") || "");
        if (!src) return;
        mountFrame(node, src);
    });
    listenFrameSize();
}

function unescapeStmt(raw) {
    var s = String(raw || "");
    try {
        var lute = require("siyuan").Lute;
        if (lute && typeof lute.UnEscapeHTMLStr === "function") return lute.UnEscapeHTMLStr(s);
    } catch (e) { /* 没有 Lute 时用属性里已经解开的文本 */ }
    return s;
}

function jsBlocked() {
    var sys = (typeof window !== "undefined" && window.siyuan && window.siyuan.config && window.siyuan.config.system) || {};
    if (sys.safeMode) return "安全模式下不执行脚本查询嵌入";
    if (sys.remoteKernel) return "远程内核不执行脚本查询嵌入";
    return "";
}

function headingModeOf(item) {
    var attr = item.getAttribute("custom-heading-mode");
    if (attr === "0" || attr === "1" || attr === "2") return parseInt(attr, 10);
    var editor = (typeof window !== "undefined" && window.siyuan && window.siyuan.config && window.siyuan.config.editor) || {};
    var n = Number(editor.headingEmbedMode);
    return n === 1 || n === 2 ? n : 0;
}

function breadcrumbOn(item) {
    var attr = item.getAttribute("breadcrumb");
    if (attr === "true") return true;
    if (attr === "false") return false;
    var editor = (typeof window !== "undefined" && window.siyuan && window.siyuan.config && window.siyuan.config.editor) || {};
    return !!editor.embedBlockBreadcrumb;
}

function embedNote(item, text) {
    if (item.querySelector(".protyle-wysiwyg__embed, .fqa-embed-note")) return;
    var el = document.createElement("div");
    el.className = "fqa-embed-note";
    el.textContent = text;
    var attr = item.querySelector(":scope > .protyle-attr");
    if (attr) item.insertBefore(el, attr);
    else item.appendChild(el);
}

function escText(s) {
    return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function embedHTML(blocks) {
    return (blocks || []).map(function (item) {
        var block = item && (item.block || item);
        if (!block || !block.content) return "";
        var names = [];
        (item.blockPaths || []).forEach(function (p) {
            var name = p && (p.name || "");
            if (!name) return;
            names.push(escText(String(name).replace(/<[^>]*>/g, "")));
        });
        var crumb = names.length
            ? '<div class="protyle-breadcrumb__bar">' + names.join('<span class="protyle-breadcrumb__slash"> / </span>') + "</div>"
            : "";
        return '<div class="fqa-embed-item">' + crumb + block.content + "</div>";
    }).join("");
}

function runJsEmbed(item, content, onNode, depth) {
    var idsPromise;
    try {
        idsPromise = new Function(
            "fetchSyncPost",
            "item",
            "protyle",
            "top",
            "return (async () => {\n" + content + "\n})();"
        )(fetchSyncPost, item, { disabled: true, notebookId: "", block: { rootID: "" } }, 0);
    } catch (e) {
        embedNote(item, "脚本查询嵌入无法执行");
        return Promise.resolve();
    }
    return Promise.resolve(idsPromise).then(function (includeIDs) {
        if (!item.isConnected || !Array.isArray(includeIDs)) return;
        var selfId = item.getAttribute("data-node-id") || "";
        var ids = [];
        var seen = {};
        includeIDs.forEach(function (id) {
            if (typeof id !== "string" || id === selfId || seen[id]) return;
            if (!/^\d{14}-[0-9a-z]{7}$/.test(id)) return;
            seen[id] = 1;
            if (ids.length < 128) ids.push(id);
        });
        if (!ids.length) { embedNote(item, "没有匹配的块"); return; }
        return fetchSyncPost("/api/search/getEmbedBlock", {
            embedBlockID: selfId,
            includeIDs: ids,
            headingMode: headingModeOf(item),
            breadcrumb: breadcrumbOn(item),
            notebook: ""
        }).then(function (res) {
            if (!item.isConnected) return;
            if (!res || res.code !== 0) { embedNote(item, "查询嵌入没有展开"); return; }
            return mountEmbed(item, (res.data && res.data.blocks) || [], onNode, depth);
        });
    }).catch(function () {
        if (item.isConnected) embedNote(item, "脚本查询嵌入没有展开");
    });
}

function mountEmbed(item, blocks, onNode, depth) {
    var html = embedHTML(blocks);
    if (!html) { embedNote(item, "没有匹配的块"); return Promise.resolve(); }
    var box = document.createElement("div");
    box.className = "protyle-wysiwyg__embed";
    box.innerHTML = html;
    var attr = item.querySelector(":scope > .protyle-attr");
    if (attr) item.insertBefore(box, attr);
    else item.appendChild(box);
    if (onNode) onNode(box);
    return finish(box, onNode, 0, null, depth + 1);
}

/** 还没被 render.js 填上的 SQL 嵌入，含脚本查询结果里再套的一层。 */
function runSqlEmbed(item, content, onNode, depth) {
    var selfId = item.getAttribute("data-node-id") || "";
    return fetchSyncPost("/api/search/searchEmbedBlock", {
        embedBlockID: selfId,
        stmt: content,
        headingMode: headingModeOf(item),
        excludeIDs: selfId ? [selfId] : [],
        breadcrumb: breadcrumbOn(item),
        notebook: ""
    }).then(function (res) {
        if (!item.isConnected) return;
        if (!res || res.code !== 0) { embedNote(item, "查询嵌入没有展开"); return; }
        return mountEmbed(item, (res.data && res.data.blocks) || [], onNode, depth);
    }).catch(function () {
        if (item.isConnected) embedNote(item, "查询嵌入没有展开");
    });
}

/**
 * 题面上还空着的查询嵌入。
 * 卡面自己的 SQL 已由 render.js 用 getBlockDOMsWithEmbed 填过，这里看到结果就跳过。
 */
function expandQueryEmbeds(el, onNode, depth) {
    if (!el || !el.querySelectorAll || depth >= EMBED_DEPTH) return Promise.resolve();
    var jobs = [];
    el.querySelectorAll('[data-type="NodeBlockQueryEmbed"]').forEach(function (item) {
        if (item.getAttribute("data-fqa-embed") === "1") return;
        if (item.querySelector(":scope > .protyle-wysiwyg__embed")) return;
        var content = unescapeStmt(item.getAttribute("data-content") || "").replace(/^\uFEFF/, "").trim();
        item.setAttribute("data-fqa-embed", "1");
        if (!content) { embedNote(item, "查询嵌入是空的"); return; }
        if (content.indexOf("//!js") === 0) {
            var blocked = jsBlocked();
            if (blocked) { embedNote(item, blocked); return; }
            jobs.push(runJsEmbed(item, content, onNode, depth));
            return;
        }
        jobs.push(runSqlEmbed(item, content, onNode, depth));
    });
    return Promise.all(jobs);
}

function expandRefs(el, onNode, depth, chain) {
    if (!el || !el.querySelectorAll || depth > REF_DEPTH) return Promise.resolve();
    chain = chain || {};
    var jobs = [];
    var ids = [];
    var seen = {};
    el.querySelectorAll('span[data-type~="block-ref"][data-subtype="d"]').forEach(function (span) {
        if (span.getAttribute("data-fqa-ref") === "1") return;
        var id = span.getAttribute("data-id");
        if (!id) return;
        span.setAttribute("data-fqa-ref", "1");
        if (chain[id]) return;
        jobs.push({ span: span, id: id });
        if (!seen[id]) { seen[id] = 1; ids.push(id); }
    });
    if (!ids.length) return Promise.resolve();
    return fetchSyncPost("/api/block/getBlockDOMs", { ids: ids }).then(function (res) {
        if (!res || res.code !== 0 || !res.data) return;
        var nested = [];
        jobs.forEach(function (job) {
            if (!job.span.isConnected) return;
            var html = res.data[job.id];
            if (!html) return;
            var box = document.createElement("div");
            box.className = "fqa-ref-block";
            box.innerHTML = html;
            job.span.insertAdjacentElement("afterend", box);
            var nextChain = Object.create(chain);
            nextChain[job.id] = 1;
            var next = finish(box, onNode, depth + 1, nextChain, 0);
            if (next && next.then) nested.push(next);
            if (onNode) onNode(box);
        });
        return Promise.all(nested);
    }).catch(function () { /* 引用块拉不到就留锚文本 */ });
}

function finish(el, onNode, refDepth, chain, embedDepth) {
    if (!el || !el.querySelectorAll) return Promise.resolve();
    unfoldSource(el);
    renderFrames(el);
    bindMedia(el);
    renderers(el);
    freeze(el);
    return expandQueryEmbeds(el, onNode, embedDepth || 0).then(function () {
        return expandRefs(el, onNode, refDepth || 0, chain);
    });
}

module.exports = {
    paint: function (el) { return finish(el, null, 0, null, 0); },
    finish: function (el, onNode) { return finish(el, onNode, 0, null, 0); }
};

    };
    __modules["./core/answer"] = function (module, exports, require) {
/**
 * 输入答案、选择题、图片遮挡。
 * 检查后给出「良好 / 重来」，复习面板会按这个结果记分（点其它档可改）。口径对齐内核：
 *   typed-answer + answerMode typed、choice、image-occlusion。
 */
var MAX_LEN = 2048;

function escAttr(s) {
    return String(s || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function asObj(v) {
    if (!v) return {};
    if (typeof v === "string") {
        try { v = JSON.parse(v); } catch (e) { return {}; }
    }
    return (v && typeof v === "object") ? v : {};
}

function textOf(html) {
    var d = document.createElement("div");
    d.innerHTML = html || "";
    return (d.textContent || "").replace(/\u00a0|\u200b/g, " ");
}

function refHTML(built, ref) {
    if (!ref) return "";
    var doms = built.doms || {};
    return doms[ref.entityID] || "";
}

function normalize(value, config) {
    var cfg = config || {};
    var s = String(value == null ? "" : value).normalize("NFKC");
    if (cfg.trimWhitespace !== false) s = s.trim();
    if (cfg.collapseWhitespace !== false) s = s.replace(/\s+/gu, " ");
    if (cfg.ignorePunctuation) s = s.replace(/\p{P}+/gu, "");
    if (cfg.ignoreDiacritics) s = s.normalize("NFD").replace(/\p{M}+/gu, "").normalize("NFC");
    if (!cfg.caseSensitive) s = s.toLowerCase();
    return s;
}

function distance(left, right) {
    if (left.length > MAX_LEN || right.length > MAX_LEN) return MAX_LEN + 1;
    if (left.length > right.length) return distance(right, left);
    var prev = [];
    var i;
    for (i = 0; i <= left.length; i++) prev[i] = i;
    for (var r = 1; r <= right.length; r++) {
        var cur = [r];
        for (var l = 1; l <= left.length; l++) {
            var cost = left[l - 1] === right[r - 1] ? 0 : 1;
            cur[l] = Math.min(cur[l - 1] + 1, prev[l] + 1, prev[l - 1] + cost);
        }
        prev = cur;
    }
    return prev[left.length];
}

/** 与官方 checkFlashcardV2Answer 同一套：折叠空白、忽略大小写、按距离 / 比例给「接近」。 */
function checkAnswer(input, accepted, config) {
    var cfg = config || {};
    var list = [];
    var seen = {};
    (accepted || []).forEach(function (a) {
        var t = String(a == null ? "" : a);
        if (seen[t]) return;
        seen[t] = 1;
        if (list.length < 100) list.push(t);
    });
    if (!list.length) list.push("");
    var normIn = normalize(input, cfg);
    var chars = Array.from(normIn);
    var best = list[0];
    var bestNorm = normalize(best, cfg);
    var bestDist = distance(chars, Array.from(bestNorm));
    list.slice(1).forEach(function (c) {
        var n = normalize(c, cfg);
        var d = distance(chars, Array.from(n));
        if (d < bestDist) { best = c; bestNorm = n; bestDist = d; }
    });
    var len = Math.max(chars.length, Array.from(bestNorm).length, 1);
    var ratio = bestDist / len;
    var fuzzyDist = Number.isInteger(cfg.fuzzyMaxDistance) && cfg.fuzzyMaxDistance > 0 &&
        bestDist <= Math.min(cfg.fuzzyMaxDistance, 64);
    var fuzzyRatio = isFinite(cfg.fuzzyMaxRatio) && cfg.fuzzyMaxRatio > 0 &&
        cfg.fuzzyMaxRatio <= 1 && ratio <= cfg.fuzzyMaxRatio;
    var within = chars.length <= MAX_LEN && Array.from(bestNorm).length <= MAX_LEN;
    var correct = within && (bestDist === 0 || fuzzyDist || fuzzyRatio);
    return {
        correct: correct,
        exact: String(input == null ? "" : input) === best,
        accepted: best,
        distance: bestDist,
        suggested: correct ? "良好" : "重来"
    };
}

function gradeOf(correct) {
    return correct ? "3" : "1";
}

function advice(result) {
    if (result.exact && result.correct) return "完全一致，即将记为「良好」。";
    if (result.correct) return "接近，即将记为「良好」。";
    return "不一致，即将记为「重来」。";
}

function fieldAdvice(result) {
    if (result.exact && result.correct) return "完全一致。";
    if (result.correct) return "接近。";
    return "不一致。";
}

function resultLine(result, text) {
    var el = document.createElement("div");
    el.className = "fqa-check " + (result.correct ? "is-ok" : "is-bad");
    el.textContent = text || advice(result);
    return el;
}

function hashSeed(s) {
    var h = 2166136261;
    s = String(s || "");
    for (var i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function shuffle(ids, seed) {
    var a = ids.slice();
    var h = hashSeed(seed);
    for (var i = a.length - 1; i > 0; i--) {
        h = Math.imul(h ^ (h >>> 16), 2246822507) >>> 0;
        var j = h % (i + 1);
        var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
}

function wys(blockEl) {
    return blockEl.querySelector(".protyle-wysiwyg");
}

function mountTyped(blockEl, built, model) {
    var face = wys(blockEl);
    if (!face) return null;
    var refs = model.references || [];
    var answers = refs.filter(function (r) { return r && String(r.role || "").indexOf("answer:") === 0; });
    var cfg = asObj(model.source && model.source.generationConfig);
    var box = document.createElement("div");
    box.className = "fqa-type";
    var input = document.createElement("input");
    input.type = "text";
    input.className = "fqa-type-input";
    input.maxLength = MAX_LEN;
    input.autocomplete = "off";
    input.placeholder = "输入答案";
    input.setAttribute("aria-label", "输入答案");
    box.appendChild(input);
    face.appendChild(box);
    var checked = false;
    setTimeout(function () { try { input.focus(); } catch (e) { /* 焦点给不上仍可点按钮 */ } }, 30);
    var ctl = {
        suppressBack: true,
        rating: "",
        label: function () { return "检查答案"; },
        reveal: function () {
            if (checked) return true;
            checked = true;
            input.disabled = true;
            var accepted = answers.map(function (r) { return textOf(refHTML(built, r)); });
            var result = checkAnswer(input.value, accepted, cfg);
            input.classList.add(result.correct ? "is-ok" : "is-bad");
            box.appendChild(resultLine(result));
            if (answers.length) {
                var back = document.createElement("div");
                back.className = "fqa-back";
                back.innerHTML = answers.map(function (r) { return refHTML(built, r); }).join("");
                face.appendChild(back);
            }
            ctl.rating = gradeOf(result.correct);
            return true;
        }
    };
    return ctl;
}

function mountChoice(blockEl, built, model, card) {
    var face = wys(blockEl);
    if (!face) return null;
    var cfg = asObj(model.source && model.source.generationConfig);
    if ((cfg.mode !== "single" && cfg.mode !== "multiple") || !Array.isArray(cfg.options)) return null;
    var refs = model.references || [];
    var question = null;
    var options = {};
    refs.forEach(function (r) {
        if (!r) return;
        if (r.role === "question") question = r;
        var role = String(r.role || "");
        if (role.indexOf("option:") === 0) options[role.slice(7)] = r;
    });
    var configured = cfg.options.slice().sort(function (a, b) {
        return (a.displayOrder || 0) - (b.displayOrder || 0);
    }).map(function (o) { return o.id; }).filter(function (id) { return options[id]; });
    Object.keys(options).forEach(function (id) {
        if (configured.indexOf(id) < 0) configured.push(id);
    });
    var order = card && Array.isArray(card._choiceOrder) ? card._choiceOrder : null;
    var same = order && order.length === configured.length &&
        order.every(function (id) { return configured.indexOf(id) >= 0; });
    if (!same) {
        order = cfg.randomize ? shuffle(configured, (card && card.cardID) || "") : configured;
        if (card) card._choiceOrder = order;
    }
    var multi = cfg.mode === "multiple";
    var name = "fqa-ch-" + ((card && card.cardID) || "x");
    var html = question ? refHTML(built, question) : "";
    html += '<div class="fqa-choice">';
    order.forEach(function (id) {
        var body = refHTML(built, options[id]);
        html += '<div class="fqa-choice-opt">' +
            '<input type="' + (multi ? "checkbox" : "radio") + '" name="' + escAttr(name) + '" value="' +
            escAttr(id) + '">' +
            '<div class="fqa-choice-body">' + body + '</div></div>';
    });
    html += '</div><div class="fqa-choice-sum"></div>';
    face.innerHTML = html;
    face.querySelectorAll(".fqa-choice-opt").forEach(function (opt) {
        opt.addEventListener("click", function (e) {
            if (e.target && e.target.tagName === "INPUT") return;
            var input = opt.querySelector("input");
            if (!input || input.disabled) return;
            if (input.type === "radio") input.checked = true;
            else input.checked = !input.checked;
        });
    });
    var checked = false;
    var correctIDs = {};
    (cfg.correctOptionIDs || []).forEach(function (id) { correctIDs[id] = 1; });
    var ctl = {
        suppressBack: true,
        rating: "",
        label: function () { return "检查答案"; },
        reveal: function () {
            if (checked) return true;
            checked = true;
            var selected = [];
            face.querySelectorAll(".fqa-choice-opt").forEach(function (opt) {
                var input = opt.querySelector("input");
                if (!input) return;
                input.disabled = true;
                var id = input.value;
                var on = !!input.checked;
                if (on) selected.push(id);
                opt.classList.toggle("is-correct", !!correctIDs[id]);
                opt.classList.toggle("is-wrong", on && !correctIDs[id]);
            });
            var correctList = Object.keys(correctIDs).sort();
            selected.sort();
            var ok = selected.length === correctList.length &&
                selected.every(function (id, i) { return id === correctList[i]; });
            var sum = face.querySelector(".fqa-choice-sum");
            if (sum) {
                sum.className = "fqa-check " + (ok ? "is-ok" : "is-bad");
                sum.textContent = ok ? "选对了，即将记为「良好」。" : "有选错或漏选，即将记为「重来」。";
            }
            ctl.rating = gradeOf(ok);
            return true;
        }
    };
    return ctl;
}

function shapeBox(shape) {
    if (!shape) return null;
    if (shape.type === "polygon") {
        var pts = shape.points || [];
        if (pts.length < 3) return null;
        var left = 1, top = 1, right = 0, bottom = 0;
        for (var i = 0; i < pts.length; i++) {
            var p = pts[i];
            if (!p || !isFinite(p.x) || !isFinite(p.y)) return null;
            if (p.x < left) left = p.x;
            if (p.y < top) top = p.y;
            if (p.x > right) right = p.x;
            if (p.y > bottom) bottom = p.y;
        }
        if (!(right > left) || !(bottom > top)) return null;
        return { left: left, top: top, right: right, bottom: bottom };
    }
    var x = shape.x == null ? 0 : shape.x;
    var y = shape.y == null ? 0 : shape.y;
    var w = shape.width, h = shape.height;
    if (![x, y, w, h].every(function (n) { return isFinite(n) && n >= 0 && n <= 1; })) return null;
    if (!(w > 0) || !(h > 0)) return null;
    return { left: x, top: y, right: Math.min(1, x + w), bottom: Math.min(1, y + h) };
}

function unionBox(boxes) {
    var box = null;
    (boxes || []).forEach(function (b) {
        if (!b) return;
        if (!box) { box = { left: b.left, top: b.top, right: b.right, bottom: b.bottom }; return; }
        box.left = Math.min(box.left, b.left);
        box.top = Math.min(box.top, b.top);
        box.right = Math.max(box.right, b.right);
        box.bottom = Math.max(box.bottom, b.bottom);
    });
    return box;
}

function imageRegion(raw) {
    if (!raw) return null;
    var x = Number(raw.x), y = Number(raw.y), w = Number(raw.width), h = Number(raw.height);
    if (![x, y, w, h].every(function (n) { return isFinite(n) && n >= 0 && n <= 1; })) return null;
    if (!(w > 0) || !(h > 0) || x + w > 1.001 || y + h > 1.001) return null;
    return { x: x, y: y, width: w, height: h };
}

function readFocusPref() {
    try { return localStorage.getItem("fqa-image-focus") === "1"; } catch (e) { return false; }
}

function writeFocusPref(on) {
    try { localStorage.setItem("fqa-image-focus", on ? "1" : "0"); } catch (e) { /* 隐私模式写不进就只在这一轮生效 */ }
}

/** 图片遮挡的视口：适应整张图，或把当前遮挡放到画面中间。Ctrl+滚轮或双指缩放，按住拖动。 */
function bindImageView(blockEl, wrap, image, getBox, region) {
    var frame = document.createElement("span");
    frame.className = "fqa-occ-frame";
    var scroll = document.createElement("span");
    scroll.className = "fqa-occ-scroll";
    wrap.parentNode.insertBefore(frame, wrap);
    frame.appendChild(scroll);
    scroll.appendChild(wrap);
    image.draggable = false;
    image.style.maxWidth = "none";

    var bar = document.createElement("span");
    bar.className = "fqa-occ-zoom";
    function btn(action, text, title) {
        var el = document.createElement("button");
        el.type = "button";
        el.className = "fqa-occ-zoom-btn";
        el.setAttribute("data-zoom", action);
        el.textContent = text;
        el.title = title;
        bar.appendChild(el);
        return el;
    }
    var zoomOut = btn("out", "－", "缩小");
    var fitBtn = btn("fit", "适应", "看整张图");
    var zoomIn = btn("in", "＋", "放大");
    var focusBtn = btn("focus", "对准", "把当前遮挡放到画面中间");
    frame.appendChild(bar);

    var userZoom = 1;
    var focusOn = readFocusPref();
    var drag = null;

    function viewSize() {
        var viewW = scroll.clientWidth || frame.clientWidth || blockEl.clientWidth || 320;
        var cap = Math.min(420, Math.max(180, Math.round(viewW * 0.7)));
        return { viewW: viewW, cap: cap };
    }

    function paint(mode, anchor) {
        var natW = image.naturalWidth;
        var natH = image.naturalHeight;
        if (!natW || !natH) return;
        var size = viewSize();
        var viewW = size.viewW;
        var cap = size.cap;
        var box = getBox();
        var fracW = region ? region.width : 1;
        var fracH = region ? region.height : 1;
        var fit = Math.min(natW * fracW, viewW, cap * natW / natH * fracW / fracH);
        if (!isFinite(fit) || fit <= 0) fit = viewW;
        var imgPx = fit * userZoom / fracW;
        if (focusOn && box && mode !== "anchor") {
            var tw = Math.max(0.08, box.right - box.left);
            var th = Math.max(0.08, box.bottom - box.top);
            var desired = Math.min(viewW * 0.7 / tw, cap * natW / natH * 0.7 / th);
            imgPx = Math.max(imgPx, Math.min(natW * 4, desired));
        }
        imgPx = Math.max(32, Math.min(natW * 4, imgPx));
        var prevW = wrap.offsetWidth || imgPx;
        var prevH = wrap.offsetHeight || imgPx;
        var center = mode === "center" ? {
            x: (scroll.scrollLeft + scroll.clientWidth / 2) / Math.max(1, prevW),
            y: (scroll.scrollTop + scroll.clientHeight / 2) / Math.max(1, prevH)
        } : null;
        image.style.width = Math.round(imgPx) + "px";
        image.style.height = "auto";
        var imgW = wrap.offsetWidth || imgPx;
        var imgH = wrap.offsetHeight || imgPx * natH / natW;
        scroll.style.height = Math.min(cap, Math.max(96, imgH)) + "px";
        var viewH = scroll.clientHeight || cap;
        if (mode === "anchor" && anchor) {
            scroll.scrollLeft = anchor.x * imgW - anchor.vx;
            scroll.scrollTop = anchor.y * imgH - anchor.vy;
        } else if (focusOn && box) {
            scroll.scrollLeft = (box.left + box.right) / 2 * imgW - viewW / 2;
            scroll.scrollTop = (box.top + box.bottom) / 2 * imgH - viewH / 2;
        } else if (region && userZoom === 1) {
            scroll.scrollLeft = region.x * imgW + (region.width * imgW - viewW) / 2;
            scroll.scrollTop = region.y * imgH + (region.height * imgH - viewH) / 2;
        } else if (center) {
            scroll.scrollLeft = center.x * imgW - viewW / 2;
            scroll.scrollTop = center.y * imgH - viewH / 2;
        } else if (mode === "fit") {
            scroll.scrollLeft = 0;
            scroll.scrollTop = 0;
        }
        zoomIn.disabled = userZoom >= 8;
        zoomOut.disabled = userZoom <= 1 && !focusOn;
        focusBtn.classList.toggle("is-on", focusOn);
        focusBtn.setAttribute("aria-pressed", focusOn ? "true" : "false");
    }

    zoomIn.addEventListener("click", function () {
        userZoom = Math.min(8, userZoom * 1.5);
        paint("center");
    });
    zoomOut.addEventListener("click", function () {
        userZoom = Math.max(1, userZoom / 1.5);
        if (userZoom < 1.05) userZoom = 1;
        paint("center");
    });
    fitBtn.addEventListener("click", function () {
        userZoom = 1;
        focusOn = false;
        writeFocusPref(false);
        paint("fit");
    });
    focusBtn.addEventListener("click", function () {
        focusOn = !focusOn;
        if (focusOn) userZoom = 1;
        writeFocusPref(focusOn);
        paint(focusOn ? "focus" : "fit");
    });
    scroll.addEventListener("wheel", function (e) {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        userZoom = Math.max(1, Math.min(8, userZoom * (e.deltaY < 0 ? 1.25 : 0.8)));
        paint("center");
    }, { passive: false });
    var points = {};
    var pinch = null;
    function pointCount() { return Object.keys(points).length; }
    function pinchFrom(zoom) {
        var ids = Object.keys(points);
        if (ids.length < 2) return null;
        var a = points[ids[0]];
        var b = points[ids[1]];
        var rect = scroll.getBoundingClientRect();
        var mx = (a.x + b.x) / 2;
        var my = (a.y + b.y) / 2;
        var vx = mx - rect.left;
        var vy = my - rect.top;
        return {
            dist: Math.max(12, Math.hypot(a.x - b.x, a.y - b.y)),
            zoom: zoom,
            fx: (scroll.scrollLeft + vx) / Math.max(1, wrap.offsetWidth),
            fy: (scroll.scrollTop + vy) / Math.max(1, wrap.offsetHeight)
        };
    }
    scroll.addEventListener("pointerdown", function (e) {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        points[e.pointerId] = { x: e.clientX, y: e.clientY };
        try { scroll.setPointerCapture(e.pointerId); } catch (err) { /* 捕获不到时仍靠 pointermove */ }
        if (pointCount() >= 2) {
            drag = null;
            focusOn = false;
            pinch = pinchFrom(userZoom);
        } else {
            drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: scroll.scrollLeft, top: scroll.scrollTop };
            pinch = null;
        }
    });
    scroll.addEventListener("pointermove", function (e) {
        if (!points[e.pointerId]) return;
        points[e.pointerId] = { x: e.clientX, y: e.clientY };
        if (pointCount() >= 2 && pinch) {
            e.preventDefault();
            var ids = Object.keys(points);
            var a = points[ids[0]];
            var b = points[ids[1]];
            var dist = Math.max(12, Math.hypot(a.x - b.x, a.y - b.y));
            var rect = scroll.getBoundingClientRect();
            var mx = (a.x + b.x) / 2;
            var my = (a.y + b.y) / 2;
            userZoom = Math.max(1, Math.min(8, pinch.zoom * dist / pinch.dist));
            paint("anchor", {
                x: pinch.fx,
                y: pinch.fy,
                vx: mx - rect.left,
                vy: my - rect.top
            });
            return;
        }
        if (!drag || drag.id !== e.pointerId) return;
        if (Math.hypot(drag.x - e.clientX, drag.y - e.clientY) < 4) return;
        scroll.scrollLeft = drag.left + drag.x - e.clientX;
        scroll.scrollTop = drag.top + drag.y - e.clientY;
    }, { passive: false });
    function endPointer(e) {
        if (!e) { drag = null; pinch = null; points = {}; return; }
        delete points[e.pointerId];
        if (drag && drag.id === e.pointerId) drag = null;
        if (pointCount() < 2) pinch = null;
        if (pointCount() === 1) {
            var id = Object.keys(points)[0];
            var p = points[id];
            drag = { id: id, x: p.x, y: p.y, left: scroll.scrollLeft, top: scroll.scrollTop };
        }
    }
    scroll.addEventListener("pointerup", endPointer);
    scroll.addEventListener("pointercancel", endPointer);
    image.addEventListener("load", function () { paint(focusOn ? "focus" : "fit"); });
    if (typeof ResizeObserver === "function") {
        var lastW = 0;
        var laying = false;
        var observer = new ResizeObserver(function () {
            if (laying) return;
            var w = frame.clientWidth;
            if (w === lastW) return;
            lastW = w;
            paint(focusOn ? "focus" : "fit");
        });
        var rawPaint = paint;
        paint = function (mode, anchor) {
            laying = true;
            try { rawPaint(mode, anchor); } finally { laying = false; lastW = frame.clientWidth; }
        };
        observer.observe(frame);
    }
    paint(focusOn ? "focus" : "fit");
    return { sync: function () { paint(focusOn ? "focus" : "fit"); } };
}

function shapeStyle(shape) {
    if (shape.type === "polygon") {
        var pts = shape.points || [];
        if (pts.length < 3) return "";
        var bad = pts.some(function (p) {
            return !isFinite(p.x) || !isFinite(p.y) || p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1;
        });
        if (bad) return "";
        return "inset:0;width:100%;height:100%;clip-path:polygon(" +
            pts.map(function (p) { return (p.x * 100) + "% " + (p.y * 100) + "%"; }).join(",") + ")";
    }
    var x = shape.x == null ? 0 : shape.x;
    var y = shape.y == null ? 0 : shape.y;
    var w = shape.width;
    var h = shape.height;
    if (![x, y, w, h].every(function (n) { return isFinite(n) && n >= 0 && n <= 1; })) return "";
    if (!(w > 0) || !(h > 0)) return "";
    return "left:" + (x * 100) + "%;top:" + (y * 100) + "%;width:" + (w * 100) + "%;height:" + (h * 100) + "%" +
        (shape.type === "ellipse" ? ";border-radius:50%" : "");
}

function mountImage(blockEl, built, model, onHTML) {
    var cfg = asObj(model.source && model.source.generationConfig);
    var variant = asObj(model.card && model.card.variantData);
    if (!Array.isArray(cfg.shapes) || !cfg.shapes.length) return null;
    var group = null;
    (cfg.groups || []).forEach(function (g) {
        if (g && g.id === variant.groupID) group = g;
    });
    if (!group) {
        group = { id: "", shapeIDs: cfg.shapes.map(function (s) { return s.id; }), stepOrder: [] };
    }
    var imgs = blockEl.querySelectorAll("img");
    var image = null;
    var asset = cfg.assetID || "";
    for (var i = 0; i < imgs.length; i++) {
        var src = (imgs[i].getAttribute("data-src") || "") + (imgs[i].getAttribute("src") || "");
        if (asset && src.indexOf(asset) >= 0) { image = imgs[i]; break; }
    }
    if (!image) image = imgs[0];
    if (!image || image.closest(".fqa-occ")) return null;

    var targetIDs = {};
    (group.shapeIDs || []).forEach(function (id) { targetIDs[id] = 1; });
    var hideAll = cfg.frontMode !== "hideCurrent";
    var shown = hideAll ? cfg.shapes : cfg.shapes.filter(function (s) { return targetIDs[s.id]; });
    if (!shown.length) return null;

    var wrap = document.createElement("span");
    wrap.className = "fqa-occ";
    image.parentNode.insertBefore(wrap, image);
    wrap.appendChild(image);

    var overlays = {};
    shown.forEach(function (raw) {
        var shape = raw;
        if (raw.type === "rectangle" || raw.type === "ellipse") {
            shape = {
                id: raw.id, type: raw.type, label: raw.label, answer: raw.answer,
                explanationBlockID: raw.explanationBlockID, points: raw.points,
                x: raw.x == null ? 0 : raw.x, y: raw.y == null ? 0 : raw.y,
                width: raw.width, height: raw.height
            };
        }
        var style = shapeStyle(shape);
        if (!style) return;
        var el = document.createElement("span");
        el.className = "fqa-occ-shape";
        el.setAttribute("style", style);
        el.setAttribute("aria-hidden", "true");
        wrap.appendChild(el);
        overlays[shape.id] = { el: el, shape: shape };
    });

    var targets = (group.shapeIDs || []).filter(function (id) { return overlays[id]; });
    var order = Array.isArray(group.stepOrder) ? group.stepOrder.filter(function (id) {
        return targets.indexOf(id) >= 0;
    }) : [];
    var steps = (order.length > 1 && order.length === targets.length) ? order.map(function (id) { return [id]; }) : [targets];
    if (!steps.length || !steps[0].length) return null;

    var step = 0;
    var hint = document.createElement("div");
    hint.className = "fqa-occ-hint";
    wrap.insertAdjacentElement("afterend", hint);

    var fields = document.createElement("div");
    fields.className = "fqa-occ-fields";
    var inputs = {};
    steps.forEach(function (ids) {
        ids.forEach(function (id) {
            var shape = overlays[id].shape;
            if (!shape.answer || !String(shape.answer).trim()) return;
            var row = document.createElement("div");
            row.className = "fn__none";
            var lab = document.createElement("div");
            lab.className = "fqa-occ-hint";
            lab.textContent = shape.label ? ("输入：" + shape.label) : "输入这块遮挡的答案";
            var input = document.createElement("input");
            input.type = "text";
            input.className = "fqa-img-answer";
            input.maxLength = MAX_LEN;
            input.autocomplete = "off";
            input.setAttribute("aria-label", lab.textContent);
            row.appendChild(lab);
            row.appendChild(input);
            fields.appendChild(row);
            inputs[id] = { row: row, input: input };
        });
    });
    if (fields.childNodes.length) blockEl.appendChild(fields);

    var view = null;
    function showStep() {
        var n = steps.length;
        hint.textContent = n > 1 ? ("当前遮挡 " + (step + 1) + " / " + n) : "回忆被挡住的部分";
        steps[step].forEach(function (id) {
            overlays[id].el.classList.add("is-target");
            var field = inputs[id];
            if (field) field.row.classList.remove("fn__none");
        });
        if (view) view.sync();
        var first = inputs[steps[step][0]];
        if (first) setTimeout(function () { try { first.input.focus(); } catch (e) { /* 忽略 */ } }, 30);
    }
    view = bindImageView(blockEl, wrap, image, function () {
        return unionBox(steps[step].map(function (id) { return shapeBox(overlays[id] && overlays[id].shape); }));
    }, imageRegion(group.visibleRegion));
    showStep();

    var others = [];
    Object.keys(overlays).forEach(function (id) {
        if (!targetIDs[id]) others.push(overlays[id].el);
    });
    if (others.length) {
        var peek = document.createElement("button");
        peek.type = "button";
        peek.className = "fqa-occ-peek";
        peek.textContent = "看其它遮挡";
        var open = false;
        peek.addEventListener("click", function () {
            open = !open;
            others.forEach(function (el) { el.classList.toggle("fn__none", open); });
            peek.textContent = open ? "盖上其它遮挡" : "看其它遮挡";
        });
        hint.appendChild(peek);
    }

    var checked = [];
    function uncover(id) {
        var item = overlays[id];
        item.el.classList.remove("is-target");
        if (item.shape.type === "polygon" && item.shape.points && item.shape.points.length) {
            item.el.classList.add("is-open");
            var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
            svg.setAttribute("class", "fqa-occ-outline");
            svg.setAttribute("viewBox", "0 0 100 100");
            svg.setAttribute("preserveAspectRatio", "none");
            var poly = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
            poly.setAttribute("points", item.shape.points.map(function (p) {
                return (p.x * 100) + "," + (p.y * 100);
            }).join(" "));
            svg.appendChild(poly);
            wrap.appendChild(svg);
        } else {
            item.el.classList.add("is-revealed");
        }
        var field = inputs[id];
        if (field && !field.done) {
            field.done = true;
            field.input.disabled = true;
            var result = checkAnswer(field.input.value, [item.shape.answer], {});
            field.input.classList.add(result.correct ? "is-ok" : "is-bad");
            field.row.appendChild(resultLine(result, fieldAdvice(result)));
            checked.push(!!result.correct);
        }
        var exp = item.shape.explanationBlockID;
        if (exp && field) {
            var slot = document.createElement("div");
            slot.className = "fqa-back";
            field.row.appendChild(slot);
            var known = (built.doms || {})[exp];
            if (known) { slot.innerHTML = known; }
            else {
                require("./api").blockDOMs([exp]).then(function (doms) {
                    if (doms && doms[exp]) {
                        slot.innerHTML = doms[exp];
                        if (onHTML) onHTML(slot);
                    }
                }).catch(function () { /* 解析块拉不到就留空 */ });
            }
        }
    }

    var ctl = {
        suppressBack: true,
        rating: "",
        label: function () {
            return steps.length > 1 && step < steps.length - 1 ? "揭晓这一处" : "显示答案";
        },
        reveal: function () {
            if (step >= steps.length) return true;
            steps[step].forEach(uncover);
            step++;
            if (step < steps.length) {
                showStep();
                return false;
            }
            if (checked.length) {
                var ok = checked.every(Boolean);
                ctl.rating = gradeOf(ok);
                hint.textContent = ok ? "遮挡已揭晓，即将记为「良好」。" : "遮挡已揭晓，即将记为「重来」。";
            } else {
                hint.textContent = "遮挡已揭晓";
            }
            return true;
        }
    };
    return ctl;
}

function unique(list) {
    var seen = {};
    var out = [];
    (list || []).forEach(function (id) {
        if (!id || seen[id]) return;
        seen[id] = 1;
        out.push(id);
    });
    return out;
}

function buildRevealPlan(model) {
    var source = model.source || {};
    var type = source.sourceType || "";
    var variant = asObj(model.card && model.card.variantData);
    var cfg = asObj(source.generationConfig);
    if (type === "multi-line") return { kind: "multi" };
    if (variant.mode === "reviewMarks" && Array.isArray(variant.occlusionIDs) &&
        (type === "block" || type === "cloze")) {
        var marks = variant.occlusionIDs.filter(function (id) { return typeof id === "string" && id; });
        return marks.length ? { kind: "text", steps: [marks], persistent: [] } : null;
    }
    if (type === "cloze" && Array.isArray(cfg.occlusions) && Array.isArray(variant.groupIDs)) {
        var groups = {};
        variant.groupIDs.forEach(function (id) { if (typeof id === "string") groups[id] = 1; });
        var hideSelected = variant.mode !== "showGroups";
        var ids = unique(cfg.occlusions.filter(function (o) {
            var selected = (o.groupIDs || []).some(function (g) { return groups[g]; });
            return hideSelected ? selected : !selected;
        }).sort(function (a, b) {
            return (a.displayOrder || 0) - (b.displayOrder || 0);
        }).map(function (o) { return o.id; }));
        return ids.length ? { kind: "text", steps: [ids], persistent: [] } : null;
    }
    if (type !== "ordered" || !Array.isArray(cfg.steps)) return null;
    var steps = cfg.steps.slice().sort(function (a, b) {
        return (a.displayOrder || 0) - (b.displayOrder || 0);
    });
    if (variant.mode === "single") {
        var want = {};
        (variant.stepIDs || []).forEach(function (id) { want[id] = 1; });
        var picked = steps.filter(function (s) { return want[s.id]; }).map(function (s) {
            return unique(s.occlusionIDs || []);
        }).filter(function (ids) { return ids.length; });
        return picked.length ? { kind: "text", steps: picked, persistent: [] } : null;
    }
    if (variant.mode === "progressive" && typeof variant.stepID === "string") {
        var at = -1;
        steps.forEach(function (s, i) { if (s.id === variant.stepID) at = i; });
        if (at < 0) return null;
        var current = unique(steps[at].occlusionIDs || []);
        var persistent = [];
        steps.slice(at + 1).forEach(function (s) {
            (s.occlusionIDs || []).forEach(function (id) {
                if (current.indexOf(id) < 0 && persistent.indexOf(id) < 0) persistent.push(id);
            });
        });
        return current.length ? { kind: "text", steps: [current], persistent: persistent } : null;
    }
    return null;
}

function findOcclusion(root, id) {
    var out = [];
    if (!root || !id) return out;
    root.querySelectorAll("[data-flashcard-occlusion-id],[data-occlusion-id],[data-id],[data-node-id]").forEach(function (el) {
        var v = el.getAttribute("data-flashcard-occlusion-id") || el.getAttribute("data-occlusion-id") ||
            el.getAttribute("data-id") || "";
        if (!v && el.getAttribute("data-node-id") === id) v = id;
        if (v === id) out.push(el);
    });
    return out;
}

function hideOcclusion(root, id) {
    var els = findOcclusion(root, id);
    els.forEach(function (el) {
        el.classList.add("fqa-cloze-hide");
        var dtype = el.getAttribute("data-type") || "";
        if (el.tagName !== "SPAN" && dtype.indexOf("mark") < 0) el.classList.add("fqa-cloze-block");
    });
    return els.length > 0;
}

function showOcclusion(root, id) {
    findOcclusion(root, id).forEach(function (el) {
        el.classList.remove("fqa-cloze-hide");
        el.classList.remove("fqa-cloze-block");
    });
}

function mountTextSteps(blockEl, model) {
    var plan = buildRevealPlan(model);
    if (!plan || plan.kind !== "text") return null;
    var wanted = unique(plan.steps.reduce(function (all, step) { return all.concat(step); }, []).concat(plan.persistent || []));
    var found = wanted.filter(function (id) { return hideOcclusion(blockEl, id); });
    if (!found.length) return null;
    if (found.length === wanted.length) blockEl.classList.remove("fqa-hide-mark");
    var pending = {};
    found.forEach(function (id) { pending[id] = 1; });
    var steps = plan.steps.map(function (step) {
        return step.filter(function (id) {
            if (!pending[id]) return false;
            delete pending[id];
            return true;
        });
    }).filter(function (step) { return step.length; });
    if (!steps.length) return null;
    var index = 0;
    var hint = null;
    if (steps.length > 1) {
        hint = document.createElement("div");
        hint.className = "fqa-occ-hint";
        var face = wys(blockEl);
        if (face) face.insertAdjacentElement("afterend", hint);
    }
    function paint() {
        if (hint) hint.textContent = "第 " + (index + 1) + " / " + steps.length + " 处";
    }
    paint();
    return {
        suppressBack: true,
        label: function () {
            return steps.length - index > 1 ? "揭晓这一处" : "显示答案";
        },
        reveal: function () {
            if (index >= steps.length) return true;
            steps[index].forEach(function (id) { showOcclusion(blockEl, id); });
            index++;
            if (hint) {
                hint.textContent = index >= steps.length ? "已全部揭晓" : ("第 " + (index + 1) + " / " + steps.length + " 处");
            }
            return index >= steps.length;
        }
    };
}

function mountAnki(blockEl, built, model) {
    var inputs = [];
    blockEl.querySelectorAll("[data-anki-type-answer]").forEach(function (el) { inputs.push(el); });
    if (!inputs.length) return null;
    var refs = {};
    (model.references || []).forEach(function (r) {
        if (r && r.fieldID) refs[r.fieldID] = r;
    });
    var cfg = asObj(model.template && model.template.frontSpec && model.template.frontSpec.answerCheck);
    var extra = Array.isArray(cfg.acceptedAnswers) ? cfg.acceptedAnswers : [];
    var ctl = {
        suppressBack: false,
        rating: "",
        reveal: function () {
            var allOk = true;
            var any = false;
            inputs.forEach(function (input) {
                if (input.disabled) return;
                var ref = refs[input.getAttribute("data-anki-type-answer") || ""];
                var expected = ref ? textOf(refHTML(built, ref)).replace(/\s+/g, " ").trim() : "";
                var accepted = [expected].concat(extra);
                var result = checkAnswer(input.value, accepted, cfg);
                input.disabled = true;
                input.classList.add(result.correct ? "is-ok" : "is-bad");
                input.insertAdjacentElement("afterend", resultLine(result));
                any = true;
                if (!result.correct) allOk = false;
            });
            if (any) ctl.rating = gradeOf(allOk);
            return true;
        }
    };
    return ctl;
}

function mountMulti(blockEl, built, model) {
    var cfg = asObj(model.source && model.source.generationConfig);
    if (!Array.isArray(cfg.answers) || (cfg.revealMode !== "all" && cfg.revealMode !== "steps")) return null;
    var face = wys(blockEl);
    if (!face) return null;
    var refs = model.references || [];
    var question = null;
    var byID = {};
    refs.forEach(function (r) {
        if (!r) return;
        if (r.role === "question") question = r;
        var role = String(r.role || "");
        if (role.indexOf("answer:") === 0) byID[role.slice(7)] = r;
    });
    var ordered = cfg.answers.slice().sort(function (a, b) {
        return (a.displayOrder || 0) - (b.displayOrder || 0);
    });
    var html = question ? refHTML(built, question) : "";
    var n = 0;
    ordered.forEach(function (a) {
        var ref = byID[a.id];
        if (!ref) return;
        n++;
        html += '<div class="fqa-ml fqa-ml-hide">' + refHTML(built, ref) + '</div>';
    });
    if (!n) return null;
    face.innerHTML = html;
    var nodes = [];
    face.querySelectorAll(".fqa-ml").forEach(function (el) { nodes.push(el); });
    var stepped = cfg.revealMode === "steps" && nodes.length > 1;
    var index = 0;
    return {
        suppressBack: true,
        label: function () {
            return stepped && index < nodes.length - 1 ? "揭晓这一处" : "显示答案";
        },
        reveal: function () {
            if (!stepped) {
                nodes.forEach(function (el) { el.classList.remove("fqa-ml-hide"); });
                return true;
            }
            if (index >= nodes.length) return true;
            nodes[index].classList.remove("fqa-ml-hide");
            index++;
            return index >= nodes.length;
        }
    };
}

module.exports = {
    checkAnswer: checkAnswer,
    /**
     * 在题面 DOM 上挂交互。普通揭示卡返回 null。
     * controller.reveal() 为 false 时还要再揭一步（图片遮挡的多步）。
     */
    mount: function (blockEl, built, card, onHTML) {
        if (!blockEl || !built || !built.model) return null;
        var model = built.model;
        var source = model.source || {};
        var mode = (model.template && model.template.answerMode) || "";
        try {
            if (source.sourceType === "typed-answer" && mode === "typed") return mountTyped(blockEl, built, model);
            if (source.sourceType === "choice") return mountChoice(blockEl, built, model, card);
            if (source.sourceType === "image-occlusion") return mountImage(blockEl, built, model, onHTML);
            if (source.sourceType === "multi-line") return mountMulti(blockEl, built, model);
            if (source.sourceType === "anki") {
                var ankiCtl = mountAnki(blockEl, built, model);
                if (ankiCtl) return ankiCtl;
            }
            return mountTextSteps(blockEl, model);
        } catch (e) { /* 题型数据不完整时退回普通揭示 */ }
        return null;
    }
};

    };
    __modules["./manage"] = function (module, exports, require) {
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

    };
    __modules["./settings"] = function (module, exports, require) {
/**
 * 闪卡小助手（ZY）v20.0.3 —— 设置：settings.json 读写、设置面板（SDK Setting 组件）、编辑器面包屑「复习当前文档」按钮
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;
var Setting = require("siyuan").Setting;
var C = require("./common");
var isMobile = C.isMobile;
var SETTINGS_PATH = C.SETTINGS_PATH;
var NOTES_PATH = C.NOTES_PATH;

module.exports = {
    _loadSettings: async function () {
        try {
            var res = await fetchSyncPost("/api/file/getFile", { path: SETTINGS_PATH });
            if (res && res.code === 404) return;
            var obj = res && res.data && typeof res.data === "object" ? res.data : res;
            if (obj && typeof obj === "object" && !Array.isArray(obj)) {
                if (typeof obj.hideBall === "boolean") { this._hideBall = obj.hideBall; }
                if (obj.defaultTab === "doc" || obj.defaultTab === "source" ||
                    obj.defaultTab === "tag" || obj.defaultTab === "deck") {
                    // "doc" 是 20.x 的旧值；旧「来源」页签现已统一叫「文档」，页签 id 仍为 source
                    this._defaultTab = obj.defaultTab === "doc" ? "source" : obj.defaultTab;
                }
                if (typeof obj.tagsCacheMs === "number") { this._tagsCacheMs = obj.tagsCacheMs; }
                if (obj.listDensity === "compact") { this._listDensity = "compact"; }
                if (typeof obj.hideZeroDue === "boolean") { this._hideZeroDue = obj.hideZeroDue; }
                if (obj.doneAction === "stay" || obj.doneAction === "close") { this._doneAction = obj.doneAction; }
                if (obj.reviewOpen === "split" || obj.reviewOpen === "tab" || obj.reviewOpen === "dialog" ||
                    obj.reviewOpen === "window" || obj.reviewOpen === "follow") {
                    this._reviewOpen = obj.reviewOpen;
                }
                if (typeof obj.showBreadcrumb === "boolean") { this._showBreadcrumb = obj.showBreadcrumb; }
                if (typeof obj.breadcrumbScale === "number") { this._breadcrumbScale = Math.min(4, Math.max(1, obj.breadcrumbScale)); }
                if (typeof obj.overdueResetCycles === "number") { this._overdueResetCycles = Math.min(20, Math.max(0, Math.floor(obj.overdueResetCycles))); }
                if (typeof obj.collectDeckID === "string") { this._collectDeckID = obj.collectDeckID; }
            }
        } catch (e) { console.warn("[FlashcardPC] 读取设置失败:", e); }
    },

    /** 保存设置到 settings.json */

    _saveSettings: async function () {
        try {
            var payload = {
                hideBall: !!this._hideBall,
                defaultTab: this._defaultTab,
                listDensity: this._listDensity,
                hideZeroDue: !!this._hideZeroDue,
                tagsCacheMs: this._tagsCacheMs,
                doneAction: this._doneAction,
                reviewOpen: this._reviewOpen || "split",
                showBreadcrumb: this._showBreadcrumb !== false,
                breadcrumbScale: this._breadcrumbScale,
                overdueResetCycles: this._overdueResetCycles,
                collectDeckID: this._collectDeckID || ""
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

    /**
     * 卡片点评（「点评」功能）：单独存 notes.json，不塞进 settings.json。
     * 结构 { cardID: { items: [{text, updatedAt}...] } }（时间正序，最新在末尾）；
     * 旧格式 { cardID: {text, updatedAt} } 读取时自动迁移成单条 items。
     * 空文本条目在读取时直接丢弃。
     * 与内核的 editLater.note 是两套东西 —— 那个字段会被「取消待编辑」清空，不能拿来存点评。
     */
    _loadNotes: async function () {
        this._notes = {};
        try {
            var res = await fetchSyncPost("/api/file/getFile", { path: NOTES_PATH });
            if (res && res.code === 404) return;
            var obj = res && res.data && typeof res.data === "object" ? res.data : res;
            if (obj && typeof obj === "object" && !Array.isArray(obj)) {
                var self = this;
                Object.keys(obj).forEach(function (k) {
                    var v = obj[k] || {};
                    var items = [];
                    if (Array.isArray(v.items)) {
                        v.items.forEach(function (it) {
                            if (it && typeof it.text === "string" && it.text.trim()) {
                                items.push({ text: it.text, updatedAt: it.updatedAt || 0 });
                            }
                        });
                    } else if (typeof v.text === "string" && v.text.trim()) {
                        items.push({ text: v.text, updatedAt: v.updatedAt || 0 });   // 旧格式 → 单条时间线
                    }
                    if (items.length) { self._notes[k] = { items: items }; }
                });
            }
        } catch (e) { console.warn("[FlashcardPC] 读取点评失败:", e); }
    },

    _saveNotes: async function () {
        try {
            var blob = new Blob([JSON.stringify(this._notes || {})], { type: "application/json" });
            var fd = new FormData();
            fd.append("path", NOTES_PATH);
            fd.append("file", new File([blob], "notes.json"));
            fd.append("isDir", "false");
            await fetch("/api/file/putFile", { method: "POST", body: fd });
        } catch (e) { console.warn("[FlashcardPC] 保存点评失败:", e); }
    },

    /** 切换悬浮球显示（设置对话框调用）；关闭后仍可从 Alt+F / 启动器胶囊进入 */
    _setHideBall: function (hide) {
        this._hideBall = !!hide;
        if (this._hideBall) {
            if (this._ball) { this._ball.remove(); this._ball = null; }
            // 连历史残留的球一起清掉（移动端旧实例可能没走 onunload）
            var stale = document.querySelectorAll(".fqa-ball");
            for (var i = 0; i < stale.length; i++) stale[i].remove();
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

        // 制卡快捷键：只读提示，键位本身在思源「设置 → 快捷键 → 插件」里改（命令是 addCommand 注册的）
        setting.addItem({
            title: "制卡快捷键",
            direction: "row",
            description:
                "在编辑器里按 Alt+K：把光标所在块 / 选中的多个块一键做成「块闪卡」（块图标菜单里也有同名入口），" +
                "对已制卡的块再按一次即取消。键位可在 思源设置 → 快捷键 → 插件 → 制卡（块闪卡） 里修改或清空。",
            createActionElement: function() {
                var el = document.createElement("span");
                el.className = "fqa-kbd-hint";
                el.textContent = "Alt + K";
                return el;
            }
        });

        setting.addItem({
            title: "隐藏悬浮球",
            direction: "row",
            description: "只用「胶囊启动器」或 Alt+F 时开启；关闭后仍可从本设置重新开启",
            createActionElement: function() {
                var el = document.createElement("input");
                el.type = "checkbox";
                el.className = "b3-switch fqa-setting";
                el.checked = !!self._hideBall;
                el.addEventListener("change", function() { self._setHideBall(el.checked); });
                return el;
            }
        });

        setting.addItem({
            title: "筛选面板默认页签",
            direction: "row",
            description: "Dock 栏「闪卡筛选」与悬浮球「选择复习范围」打开时默认展开的页签。悬浮球面板只有「文档 / 标签」两页，设置「按复习集」时悬浮球面板回落到标签页",
            createActionElement: function() {
                var el = document.createElement("select");
                el.className = "b3-select fqa-setting";
                var opts = [
                    { v: "tag", t: "按标签" },
                    { v: "source", t: "按文档（笔记本/文档）" },
                    { v: "deck", t: "按复习集" }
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
            title: "筛选列表密度",
            direction: "row",
            description: "「分组卡片」每项带到期/总量进度条，逐项分明；「紧凑卡片」（C-lite）压扁卡片、去掉进度条，同屏能多放几项。两种都保留卡片边界，层级一样清楚。",
            createActionElement: function() {
                var el = document.createElement("select");
                el.className = "b3-select fqa-setting";
                var opts = [
                    { v: "card", t: "分组卡片（带进度条）" },
                    { v: "compact", t: "紧凑卡片（C-lite）" }
                ];
                for (var i = 0; i < opts.length; i++) {
                    var o = document.createElement("option");
                    o.value = opts[i].v;
                    o.textContent = opts[i].t;
                    if (opts[i].v === (self._listDensity || "card")) { o.selected = true; }
                    el.appendChild(o);
                }
                el.addEventListener("change", function() {
                    self._listDensity = el.value === "compact" ? "compact" : "card";
                    self._saveSettings();
                    // 面板 / Dock 若开着，立刻按新密度重画
                    if (self._panel) { self._closePanel(); }
                    if (self._dock) { self._refreshDock(false); }
                });
                return el;
            }
        });

        setting.addItem({
            title: "筛选列表过滤",
            direction: "row",
            description: "选「只显示有到期的」后，当前没有到期卡的复习集/笔记本/标签不再占位，列表更短。顶部的总卡数与到期数统计不受影响。",
            createActionElement: function() {
                var el = document.createElement("select");
                el.className = "b3-select fqa-setting";
                var opts = [
                    { v: "all", t: "显示全部" },
                    { v: "due", t: "只显示有到期的" }
                ];
                for (var i = 0; i < opts.length; i++) {
                    var o = document.createElement("option");
                    o.value = opts[i].v;
                    o.textContent = opts[i].t;
                    if ((opts[i].v === "due") === !!self._hideZeroDue) { o.selected = true; }
                    el.appendChild(o);
                }
                el.addEventListener("change", function() {
                    self._hideZeroDue = el.value === "due";
                    self._saveSettings();
                    if (self._panel) { self._closePanel(); }
                    if (self._dock) { self._refreshDock(false); }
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
                el.className = "b3-select fqa-setting";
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
            title: "逾期按重学处理",
            direction: "row",
            description:
                "打开复习时，逾期超过「上次间隔 × 这里的倍数」的复习卡会被重置为新卡（复习次数清零，不可撤销），" +
                "之后按内核当前的 FSRS 排期重新学。阈值随每张卡自己的间隔变化：上次排 6 天、选 3 就是逾期满 18 天触发；" +
                "上次排 30 天则要满 90 天。" +
                "⚠️ 闪卡内核无法只改这一次的计算，开启后会真的重置卡片（与 IrReader 端只改计算不同），" +
                "库里逾期卡多时一次可能命中上百张。此功能只对经本插件打开的复习生效（悬浮球 / Dock / Alt+F / 面包屑按钮），" +
                "直接从思源原生闪卡面板复习不会处理。" +
                "（思源 3.9 新版闪卡下，判断依据改为卡片自身的到期时间与上次间隔，重置走批量接口，比旧版更快。）",
            createActionElement: function() {
                var el = document.createElement("select");
                el.className = "b3-select fqa-setting";
                var opts = [
                    { v: "0", t: "关闭" },
                    { v: "2", t: "2 个周期" },
                    { v: "3", t: "3 个周期（默认）" },
                    { v: "5", t: "5 个周期" },
                    { v: "8", t: "8 个周期" }
                ];
                for (var i = 0; i < opts.length; i++) {
                    var o = document.createElement("option");
                    o.value = opts[i].v;
                    o.textContent = opts[i].t;
                    if (parseInt(opts[i].v, 10) === self._overdueResetCycles) { o.selected = true; }
                    el.appendChild(o);
                }
                el.addEventListener("change", function() {
                    self._overdueResetCycles = parseInt(el.value, 10) || 0;
                    self._saveSettings();   // 变更即时落盘
                });
                return el;
            }
        });

        setting.addItem({
            title: "复习打开方式",
            direction: "row",
            description:
                "默认「右侧分屏」：复习时文档留在左边，卡片在右侧一栏里翻，两边互不遮挡。" +
                "「主区新页签」在中间的标签页区打开；「弹窗」用窄栏浮层；" +
                "「新窗口」另开一个窗口走思源原生复习；" +
                "「跟随思源设置」则跟着 思源 设置 → 闪卡 → 默认打开方式 走。" +
                "手机复习仍是全屏面板，不受这项影响。",
            createActionElement: function() {
                var el = document.createElement("select");
                el.className = "b3-select fqa-setting";
                var opts = [
                    { v: "split", t: "右侧分屏（默认）" },
                    { v: "tab", t: "主区新页签" },
                    { v: "dialog", t: "弹窗" },
                    { v: "window", t: "新窗口" },
                    { v: "follow", t: "跟随思源设置" }
                ];
                for (var i = 0; i < opts.length; i++) {
                    var o = document.createElement("option");
                    o.value = opts[i].v;
                    o.textContent = opts[i].t;
                    if (opts[i].v === (self._reviewOpen || "split")) { o.selected = true; }
                    el.appendChild(o);
                }
                el.addEventListener("change", function() {
                    self._reviewOpen = el.value || "split";
                    self._saveSettings();   // 变更即时落盘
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
                el.className = "b3-select fqa-setting";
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
            description: "在编辑器面包屑添加「复习范围」按钮，点击可选当前文档或含子文档（需思源 3.8.2+，旧版自动隐藏）",
            createActionElement: function() {
                var el = document.createElement("input");
                el.type = "checkbox";
                el.className = "b3-switch fqa-setting";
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
                el.className = "b3-slider fqa-setting";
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

    

    /** 注册面包屑「复习范围」按钮（仅新版思源暴露 addBreadcrumbButton 时生效） */

    _registerBreadcrumbBtn: function () {
        if (this._breadcrumbBtn) { return; }
        if (typeof this.addBreadcrumbButton !== "function") { return; }   // 旧版无此 API，静默跳过
        var self = this;
        this.addBreadcrumbButton({
            id: "review-current-doc",
            icon: "iconRiffCard",   // 与悬浮球 / Dock 同款图标
            title: "选择复习范围（当前文档 / 含子文档）",
            callback: function(event, protyle) {
                self._toggleDocScopeMenu(event, protyle);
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

    /** 移除面包屑「复习范围」按钮（幂等） */

    _removeBreadcrumbBtn: function () {
        this._closeDocScopeMenu();
        if (typeof this.removeBreadcrumbButton !== "function") { return; }
        this.removeBreadcrumbButton("review-current-doc");
        this._breadcrumbBtn = false;
    },

    // ==================== 面包屑「复习范围」双卡浮层（选卡即复习） ====================

    /** 从点击事件 / 当前活动面包屑中定位被点的闪卡图标（多分屏编辑器下也能对准） */
    _docScopeAnchor: function (ev) {
        var sel = '[data-plugin-name="siyuan-flashcard-zy"],[data-id^="siyuan-flashcard-zy:"]';
        if (ev && ev.target && ev.target.closest) {
            var hit = ev.target.closest(sel);
            if (hit) return hit;
        }
        var nodes = document.querySelectorAll(sel);
        for (var i = 0; i < nodes.length; i++) {
            var r = nodes[i].getBoundingClientRect();
            if (!r.width || !r.height) continue;
            if (!ev || (ev.clientX >= r.left - 8 && ev.clientX <= r.right + 8 &&
                        ev.clientY >= r.top - 8 && ev.clientY <= r.bottom + 8)) {
                return nodes[i];
            }
        }
        return nodes[0] || null;
    },

    _placeDocScopeMenu: function (el, anchor) {
        if (!el || !anchor) return;
        var r = anchor.getBoundingClientRect();
        var w = el.offsetWidth || 248;
        var h = el.offsetHeight || 130;
        // 右边缘对齐闪电按钮：浮层整体落在闪电左侧，不向右侵入右侧栏
        var left = Math.max(8, Math.min(r.right - w, innerWidth - w - 8));
        var menuTop = r.bottom + 6;
        if (menuTop + h > innerHeight - 8) menuTop = Math.max(8, r.top - h - 6);
        el.style.left = Math.round(left) + "px";
        el.style.top = Math.round(menuTop) + "px";
    },

    _toggleDocScopeMenu: async function (ev, protyle) {
        if (this._scopeMenuEl) { this._closeDocScopeMenu(); return; }
        this._closeDocScopeMenu();
        this._scopeCounts = null;
        var anchor = this._docScopeAnchor(ev);
        var p = (protyle && protyle.block && protyle.block.rootID) ? protyle : null;
        var rootID = p ? p.block.rootID : "";
        if (!rootID) {
            var editor = typeof getActiveEditor === "function" ? getActiveEditor() : null;
            p = editor && editor.protyle ? editor.protyle : null;
            rootID = p && p.block ? p.block.rootID : "";
        }
        if (!rootID) {
            showMessage("未检测到当前打开的文档，无法复习", 3000);
            return;
        }
        var docName = this._docTitleFromProtyle(p) || "当前文档";
        var self = this;
        var el = document.createElement("div");
        el.className = "fqa-scope-menu";
        el.setAttribute("role", "menu");
        el.innerHTML =
            '<div class="fqa-scope-head">选择复习范围' +
                '<span class="fqa-scope-sub" data-sub></span>' +
                '<span class="fqa-scope-x" title="关闭">✕</span></div>' +
            '<div class="fqa-scope-opts">' +
                '<div class="fqa-scope-opt" data-scope="current" role="menuitem">' +
                    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
                        '<path d="M13 3 5 14h6l-1 7 8-11h-6z"/></svg>' +
                    '<span class="fqa-scope-nm">当前文档</span>' +
                    '<small class="fqa-scope-cnt" data-cnt="current">计算中…</small>' +
                '</div>' +
                '<div class="fqa-scope-opt" data-scope="tree" role="menuitem">' +
                    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round">' +
                        '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>' +
                    '<span class="fqa-scope-nm">含子文档</span>' +
                    '<small class="fqa-scope-cnt" data-cnt="tree">计算中…</small>' +
                '</div>' +
            '</div>';
        document.body.appendChild(el);
        this._scopeMenuEl = el;
        this._placeDocScopeMenu(el, anchor);

        el.addEventListener("click", function (e) {
            e.stopPropagation();
            if (e.target.closest && e.target.closest(".fqa-scope-x")) { self._closeDocScopeMenu(); return; }
            var opt = e.target.closest && e.target.closest("[data-scope]");
            if (!opt) return;
            var scope = opt.getAttribute("data-scope");
            self._closeDocScopeMenu();
            self._startDocScopeReview(scope, rootID, docName);
        });

        var outside = function (e) {
            if (!self._scopeMenuEl) return;
            if (self._scopeMenuEl.contains(e.target)) return;
            if (anchor && anchor.contains && anchor.contains(e.target)) return;
            self._closeDocScopeMenu();
        };
        var esc = function (e) { if (e.key === "Escape") self._closeDocScopeMenu(); };
        var t = setTimeout(function () { document.addEventListener("click", outside); }, 0);
        document.addEventListener("keydown", esc);
        this._scopeOutside = { fn: outside, esc: esc, timer: t };

        // 异步填到期张数；若期间浮层已关就直接放弃
        try {
            var counts = await this._docScopeDueCounts(rootID);
            if (this._scopeMenuEl !== el) return;
            this._scopeCounts = counts;
            var cCur = el.querySelector('[data-cnt="current"]');
            var cTree = el.querySelector('[data-cnt="tree"]');
            if (cCur) cCur.textContent = "到期 " + counts.current + " 张";
            if (cTree) cTree.textContent = "到期 " + counts.tree + " 张";
            var sub = el.querySelector("[data-sub]");
            if (sub) sub.textContent = counts.childDocs ? (counts.childDocs + " 个子文档") : "";
            // 无子文档或 SQL 降级：隐藏第二项，避免给出无效/误导选项
            if (!counts.childDocs || counts.degraded) {
                var treeOpt = el.querySelector('[data-scope="tree"]');
                if (treeOpt) treeOpt.remove();
                el.classList.add("is-single");
                if (counts.degraded) {
                    if (sub) sub.textContent = "子文档未加载";
                    showMessage("子文档查询失败或结果被截断，本次仅显示「当前文档」", 3500);
                }
            } else if (anchor) {
                anchor.classList.add("fqa-scope-anchor");
            }
            this._placeDocScopeMenu(el, anchor);
        } catch (e) { /* 统计失败不影响选卡复习 */ }
    },

    /**
     * 新窗口打开方式走内核 startSession，卡片队列受 newLimit + reviewLimit 截断
     * （实机 3.9.1-rc.4 验证：传全量 cardIDs 也会按每日额度截取）。
     * 所选范围超限时明确提示，避免浮层显示「到期 N 张」但实际只复习额度内那部分。
     */
    _warnDocScopeWindowLimit: function (scope, counts) {
        if (!counts || typeof this._reviewOpenKind !== "function" || this._reviewOpenKind() !== "window") return;
        var cfg = (window.siyuan && window.siyuan.config && window.siyuan.config.flashcard) || {};
        var ln = cfg.newCardLimit == null ? 20 : Number(cfg.newCardLimit);
        var rl = cfg.reviewCardLimit == null ? 200 : Number(cfg.reviewCardLimit);
        var total = scope === "tree" ? counts.tree : counts.current;
        var nNew = scope === "tree" ? counts.treeNew : counts.currentNew;
        var nOld = total - nNew;
        if (nNew > ln || nOld > rl) {
            showMessage("新窗口模式受每日额度限制（新卡 " + ln + " / 复习 " + rl +
                "），本次最多复习 " + (ln + rl) + " 张；要复习全部到期卡，可在设置 → 复习打开方式改用「右侧分屏」", 5000);
        }
    },

    _startDocScopeReview: async function (scope, rootID, docName) {
        var counts = this._scopeCounts;
        this._scopeCounts = null;
        this._warnDocScopeWindowLimit(scope, counts);
        var kind = scope === "tree" ? "docTree" : "doc";
        var title = scope === "tree" ? (docName + " · 含子文档") : docName;
        if (isMobile()) {
            await this._openCustomReview(kind, rootID, title);
        } else {
            await this._openTabReview(kind, rootID, title);
        }
    },

    _closeDocScopeMenu: function () {
        var el = this._scopeMenuEl;
        if (!el) return;
        this._scopeMenuEl = null;
        if (this._scopeOutside) {
            document.removeEventListener("click", this._scopeOutside.fn);
            document.removeEventListener("keydown", this._scopeOutside.esc);
            clearTimeout(this._scopeOutside.timer);
            this._scopeOutside = null;
        }
        if (el.parentNode) el.parentNode.removeChild(el);
    },

    /** 设置开关：切换面包屑按钮显示并持久化 */

    _setShowBreadcrumb: function (on) {
        this._showBreadcrumb = !!on;
        this._applyBreadcrumbBtn();
        this._saveSettings();
    },

    // ==================== 悬浮球 ====================

};

    };
    __modules["./overdue"] = function (module, exports, require) {
/**
 * 闪卡小助手（ZY）—— 逾期按重学处理
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 *
 * ## 为什么思源端只能"重置"而不能像 IrReader 那样只改计算
 *
 * IrReader 用的是本地 ts-fsrs：可以在评分那一刻把 S/D 归零再算，卡片的历史
 * （复习次数、遗忘次数）原样保留。思源的评分在**内核**里跑（/api/riff/reviewRiffCard），
 * 前端拿不到下一次的 stability，也无法只改"这一次的算法输入"。能落地的等价手段只有
 * /api/riff/resetRiffCards（原生「重置」菜单用的就是它）—— 把卡变回新卡，复习次数清零。
 *
 * 所以这个功能的语义是**物理重置**，不是"这一次按重学算"。设置项里必须写清代价，
 * 并允许 0（关闭）。
 *
 * ## 怎么判断"逾期了几个周期"
 *
 * 优先用 `storage/riff/*.cards` 里的**真实** `Due` 与 `ScheduledDays`（见 cardstore.js）：
 * `(now - due) > 倍数 × scheduledDays`，和 IrReader 端完全同一口径。
 *
 * 读不到存储时（权限 / 格式变更），退回 `nextDues["3"]`（良好档）近似：
 * FSRS 里 R=90% 的间隔就是 stability，四档里的良好档最接近"上次给的间隔"。
 * ⚠️ 但良好档是**评分后**的值，逾期越久膨胀越多，会系统性抬高阈值、漏判
 * （2026-11-24 实测：真实口径该命中 67 张，近似口径只命中 41 张），所以它只是兜底。
 *
 * nextDues 的文案由内核生成（"5 分钟" / "20 天" / "1 个月 4 天"），解析见 _parseIntervalDays。
 * 内核若换了文案格式，最坏结果是解析成 0 → 该卡不参与重置（安全失败），不会误伤。
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;
var showMessage = require("siyuan").showMessage;
var C = require("./common");
var MODE = require("./core/mode");
var api = require("./core/api");
var CS = require("./cardstore");
var QUICK_DECK_ID = C.QUICK_DECK_ID;

var DAY_MS = 86400000;
/** Go 的零值时间（毫秒）。新卡 / 未复习过的卡 lastReview 就是这个值 */
var GO_ZERO_MS = -62135596800000;

module.exports = {
    /** 把内核的间隔文案换算成天："1 个月 4 天" → 34；"5 分钟" → 0.0035 */
    _parseIntervalDays: function (txt) {
        if (!txt || typeof txt !== "string") return 0;
        var days = 0;
        var m;
        if ((m = /(\d+)\s*年/.exec(txt))) days += parseInt(m[1], 10) * 365;
        // "个月" 与 "月" 都要认（内核文案是「1 个月 4 天」）
        if ((m = /(\d+)\s*个?\s*月/.exec(txt))) days += parseInt(m[1], 10) * 30;
        if ((m = /(\d+)\s*天/.exec(txt))) days += parseInt(m[1], 10);
        if ((m = /(\d+)\s*小时/.exec(txt))) days += parseInt(m[1], 10) / 24;
        if ((m = /(\d+)\s*分钟/.exec(txt))) days += parseInt(m[1], 10) / 1440;
        if ((m = /(\d+)\s*秒/.exec(txt))) days += parseInt(m[1], 10) / 86400;
        return days;
    },

    /**
     * 挑出"逾期超过 cycles 个周期"的复习卡（纯函数，便于单独验证）。
     * 新卡（state 0）与 lastReview 缺失/为零值的卡直接跳过。
     *
     * @param {Object} store cardstore.load() 的结果（blockID → {due, sched, state}）；
     *                       为 null 时退回 nextDues 近似
     */
    _pickOverdueCards: function (cards, cycles, now, store) {
        var hits = [];
        var n = Number(cycles) || 0;
        if (!cards || !cards.length || n <= 0) return hits;
        var t = typeof now === "number" ? now : Date.now();
        for (var i = 0; i < cards.length; i++) {
            var card = cards[i];
            if (!card || !card.blockID || card.state === 0) continue;

            // ① 真实排期：due 与 scheduledDays 都来自 storage/riff 的 .cards
            var rec = store && store[card.blockID];
            if (rec && rec.state !== 0 && rec.due > 0 && rec.sched > 0) {
                var overdueExact = (t - rec.due) / DAY_MS;
                if (overdueExact > n * rec.sched) {
                    hits.push({ card: card, interval: rec.sched, overdue: overdueExact, exact: true });
                }
                continue;   // 有真实数据就以它为准，不再用近似
            }

            // ② 兜底：良好档近似（见文件头说明，会偏松）
            var last = Number(card.lastReview);
            if (!isFinite(last) || last <= 0 || last === GO_ZERO_MS) continue;
            var interval = this._parseIntervalDays(card.nextDues && card.nextDues["3"]);
            if (!(interval > 0)) continue;   // 文案解析不出来 → 安全跳过
            var elapsed = (t - last) / DAY_MS;
            if (elapsed - interval > n * interval) {
                hits.push({ card: card, interval: interval, overdue: elapsed - interval, exact: false });
            }
        }
        return hits;
    },

    /**
     * 对一批刚拉到的到期卡执行"逾期按重学"：命中就调 resetRiffCards，并把本地卡片对象
     * 同步成新卡（否则同一次会话里还会显示旧的复习次数、四档预览也不对）。
     *
     * 返回实际重置的张数；失败只提示、不动本地状态（避免"界面说重置了、库里没重置"）。
     */
    _applyOverdueReset: async function (cardsData) {
        var cycles = Number(this._overdueResetCycles) || 0;
        if (cycles <= 0 || !cardsData || !cardsData.cards || !cardsData.cards.length) return 0;

        // ===== V2：判据直接取 reviewState 的 due / scheduledDays，不再读 .cards =====
        // 迁移后 storage/riff/*.cards 已冻结（内核 Decks 置空、不再回写），
        // 继续读文件会拿到迁移前一刻的旧值——这正是"静默算错"的来源。
        if ((await MODE.get()) === MODE.V2) {
            var nowV2 = Date.now();
            var DAY = 86400000;
            var hitIds = [];
            var byId = {};
            cardsData.cards.forEach(function (c) {
                if (!c || !c._v2 || !c.cardID) return;
                if (!c.scheduledDays || c.scheduledDays <= 0 || !c.due) return;
                var over = (nowV2 - c.due) / DAY;
                if (over > cycles * c.scheduledDays) {
                    hitIds.push(c.cardID);
                    byId[c.cardID] = c;
                }
            });
            if (!hitIds.length) return 0;

            var doneV2 = 0;
            for (var i = 0; i < hitIds.length; i += 200) {
                var chunk = hitIds.slice(i, i + 200);
                try {
                    var r = await api.manage({ action: "reset", cardIDs: chunk });
                    if (r && r.code === 0) {
                        doneV2 += chunk.length;
                        chunk.forEach(function (id) {
                            var c = byId[id];
                            if (!c) return;
                            c.state = 0;
                            c.stateName = "new";
                            c.due = 0;
                            c.scheduledDays = 0;
                            c.reps = 0;
                            c.lapses = 0;
                            c.stateRevisionID = "";
                        });
                    }
                } catch (e) { /* 单批失败不影响其它批 */ }
            }
            if (doneV2) {
                this._invalidateV2Cards();
                this._invalidateTagsCache();
                if (this._v2Render) { this._v2Render = {}; }
            }
            return doneV2;
        }

        // 先读真实排期；读不到时 store 为 null，_pickOverdueCards 自动退回近似
        var store = await CS.load();
        var hits = this._pickOverdueCards(cardsData.cards, cycles, Date.now(), store);
        if (!hits.length) return 0;

        // 按卡包分组：resetRiffCards 以 deckID 定位存储文件，跨卡包的卡必须分开提交
        var byDeck = {};
        var self = this;
        hits.forEach(function (h) {
            var deckID = h.card.deckID || QUICK_DECK_ID;
            if (!byDeck[deckID]) byDeck[deckID] = [];
            byDeck[deckID].push(h.card.blockID);
        });

        var done = {};
        var failed = 0;
        var deckIds = Object.keys(byDeck);
        for (var i = 0; i < deckIds.length; i++) {
            var deckID = deckIds[i];
            try {
                var res = await fetchSyncPost("/api/riff/resetRiffCards", {
                    // type "all" + 明确 deckID：与原生「重置」同一条路径，不受当前复习范围
                    // （全部 / 文档 / 标签 / 卡包）影响
                    type: "all",
                    id: "",
                    deckID: deckID,
                    blockIDs: byDeck[deckID]
                });
                if (res && res.code === 0) {
                    byDeck[deckID].forEach(function (b) { done[b] = 1; });
                } else {
                    failed += byDeck[deckID].length;
                }
            } catch (e) {
                failed += byDeck[deckID].length;
            }
        }

        var n = 0;
        for (var j = 0; j < hits.length; j++) {
            var card = hits[j].card;
            if (!done[card.blockID]) continue;
            card.lapses = 0;
            card.reps = 0;
            card.state = 0;
            card.lastReview = GO_ZERO_MS;
            card.nextDues = { "1": "1 分钟", "2": "5 分钟", "3": "10 分钟", "4": "6 天" };
            n++;
        }

        if (n > 0) {
            CS.invalidate();   // 存储已改，缓存里的 due/scheduledDays 作废
            // 计数同步：复习卡 → 新卡（顶栏「剩余 x 张」与新卡/老卡分布都靠这两个字段）
            cardsData.unreviewedOldCardCount = Math.max(0, (cardsData.unreviewedOldCardCount || 0) - n);
            cardsData.unreviewedNewCardCount = (cardsData.unreviewedNewCardCount || 0) + n;
            if (self._invalidateTagsCache) self._invalidateTagsCache();
            showMessage("已按重学处理 " + n + " 张逾期卡（复习次数已清零）", 3000);
        }
        if (failed > 0) {
            showMessage("有 " + failed + " 张逾期卡重置失败，可在卡片「更多」菜单里手动重置", 4000);
        }
        return n;
    }
};

    };
    __modules["./cardstore"] = function (module, exports, require) {
/**
 * 闪卡小助手（ZY）—— 读取思源闪卡存储（storage/riff/*.cards）
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 *
 * ## 为什么不用 API 而要读文件
 *
 * `/api/riff/getRiffDueCards` 返回的卡片只有 cardID / blockID / deckID / state / reps /
 * lapses / lastReview / nextDues —— **没有 due，也没有 scheduledDays**。而"逾期了几个周期"
 * 恰恰需要这两个值。此前用 `nextDues["3"]`（良好档）近似"上次间隔"，但良好档是**评分后**
 * 的膨胀值，逾期越久膨胀越多，于是阈值被抬高、该重置的卡漏判（实测漏了一半）。
 *
 * 真实数据在 `data/storage/riff/<deckID>.cards`：MessagePack，map<CID, {CID,BID,NDues,C}>，
 * `C` 里才有 Due / ScheduledDays / Reps / State。`/api/file/getFile` 能直接取到这份二进制
 * （POST JSON 拿 arrayBuffer，不是 base64）。
 *
 * ## 失败即降级
 *
 * 目录读不到、文件损坏、内核改了格式 —— 全部返回 null，由 overdue.js 退回
 * nextDues 近似。宁可少判，也不要用错位数据去重置卡片。
 */
var MP = require("./msgpack");

var DIR = "/data/storage/riff";
var CACHE_TTL_MS = 30 * 1000;   // 同一批复习里只读一次；30s 后重读，避免刚重置又用旧值
var cache = { at: 0, map: null };

async function postJSON(url, body) {
    var res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error("[fqa-cardstore] http " + res.status + " " + url);
    return res.json();
}

/** 取二进制文件：思源对二进制直接返回原始内容；文件不存在时返回 JSON（{"code":404}） */
async function readBinary(path) {
    var res = await fetch("/api/file/getFile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: path })
    });
    if (!res.ok) throw new Error("[fqa-cardstore] http " + res.status);
    var ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct.indexOf("json") >= 0) throw new Error("[fqa-cardstore] 不是二进制：" + path);
    return new Uint8Array(await res.arrayBuffer());
}

function mergeDeck(map, root) {
    if (!root || typeof root !== "object") return 0;
    var n = 0;
    for (var cid in root) {
        var item = root[cid];
        if (!item || !item.C || !item.BID) continue;
        var c = item.C;
        var due = Number(c.Due) || 0;
        var rec = {
            due: due > 0 ? due : 0,                 // 毫秒；零值时间视为无
            sched: Number(c.ScheduledDays) || 0,
            reps: Number(c.Reps) || 0,
            state: Number(c.State) || 0,
            stability: Number(c.Stability) || 0
        };
        var prev = map[item.BID];
        // 同一块理论上只有一张卡；真有重复时取"最早到期"的那张（最容易命中重置）
        if (!prev || (rec.due > 0 && (!prev.due || rec.due < prev.due))) map[item.BID] = rec;
        n++;
    }
    return n;
}

module.exports = {
    /**
     * @param {boolean} force 忽略缓存（例如刚重置完要复核时）
     * @return {Promise<Object|null>} blockID → {due, sched, reps, state, stability}；失败为 null
     */
    load: async function (force) {
        var now = Date.now();
        if (!force && cache.map && now - cache.at < CACHE_TTL_MS) return cache.map;
        try {
            var dir = await postJSON("/api/file/readDir", { path: DIR });
            var list = (dir && dir.code === 0 && dir.data) || [];
            if (!list.length) throw new Error("[fqa-cardstore] 目录为空或不可读");
            var map = {};
            var files = 0;
            for (var i = 0; i < list.length; i++) {
                var name = (list[i] && list[i].name) || "";
                if (list[i] && list[i].isDir) continue;
                if (!/\.cards$/.test(name)) continue;   // logs/ 里是审计日志，不参与
                try {
                    var buf = await readBinary(DIR + "/" + name);
                    mergeDeck(map, MP.decode(buf));
                    files++;
                } catch (e) {
                    console.warn("[fqa-cardstore] 跳过", name, e);
                }
            }
            if (!files) throw new Error("[fqa-cardstore] 没有可解析的 .cards");
            cache = { at: now, map: map };
            return map;
        } catch (e) {
            console.warn("[fqa-cardstore] 读取失败，降级为四档近似：", e);
            return null;
        }
    },

    /** 清缓存（重置后强制下次重读） */
    invalidate: function () {
        cache = { at: 0, map: null };
    }
};

    };
    __modules["./msgpack"] = function (module, exports, require) {
/**
 * 闪卡小助手（ZY）—— 极简 MessagePack 解码器
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 *
 * 只服务于 `storage/riff/<deckID>.cards` 这一种输入，不是通用实现：
 * 支持 map / array / str / uint / int / float / bool / nil / bin / ext（含 timestamp），
 * 其余类型直接抛错，由调用方降级（宁可不处理，也不要用错位的数据去重置卡片）。
 *
 * 时间戳按 msgpack 规范解成**毫秒**：ext type -1，长度 4 / 8 / 12。
 * 8 字节格式是 `(nano << 34) | sec`，拆位时用 hi/lo 两个 32 位整数算，
 * 不能拼成 64 位 Number（会超过 2^53 丢精度，秒数会错）。
 */
module.exports = {
    /** Uint8Array → JS 值。map 解成普通对象，二进制解成 Uint8Array */
    decode: function (buf) {
        var dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        var pos = 0;
        var len = buf.byteLength;

        function need(n) {
            if (pos + n > len) throw new Error("[fqa-msgpack] 数据截断 @" + pos);
        }
        function u8() { need(1); return dv.getUint8(pos++); }
        function u16() { need(2); var v = dv.getUint16(pos); pos += 2; return v; }
        function u32() { need(4); var v = dv.getUint32(pos); pos += 4; return v; }
        function str(n) {
            need(n);
            var s = "";
            // 逐段解码，避免大文件一次性构造超长字符串
            var CHUNK = 8192;
            for (var i = 0; i < n; i += CHUNK) {
                var end = Math.min(n, i + CHUNK);
                s += String.fromCharCode.apply(null, buf.subarray(pos + i, pos + end));
            }
            pos += n;
            return decodeURIComponent(escape(s));
        }
        function ts(n) {
            need(n);
            var start = pos;
            pos += n;
            if (n === 4) return dv.getUint32(start) * 1000;                 // 秒
            if (n === 8) {
                var hi = dv.getUint32(start);
                var lo = dv.getUint32(start + 4);
                var sec = ((hi & 3) * 4294967296) + lo;                     // 低 34 位
                var nano = hi >>> 2;                                        // 高 30 位
                return sec * 1000 + Math.floor(nano / 1e6);
            }
            if (n === 12) {
                var nano2 = dv.getUint32(start);
                var hi2 = dv.getInt32(start + 4);
                var lo2 = dv.getUint32(start + 8);
                return (hi2 * 4294967296 + lo2) * 1000 + Math.floor(nano2 / 1e6);
            }
            return 0;
        }
        function value() {
            var c = u8();
            if (c <= 0x7f) return c;
            if (c >= 0xe0) return c - 0x100;
            if (c >= 0x80 && c <= 0x8f) return map(c & 0x0f);
            if (c >= 0x90 && c <= 0x9f) return arr(c & 0x0f);
            if (c >= 0xa0 && c <= 0xbf) return str(c & 0x1f);
            switch (c) {
                case 0xc0: return null;
                case 0xc2: return false;
                case 0xc3: return true;
                case 0xc4: return bin(u8());
                case 0xc5: return bin(u16());
                case 0xc6: return bin(u32());
                case 0xc7: return ext(u8());
                case 0xc8: return ext(u16());
                case 0xc9: return ext(u32());
                case 0xca: need(4); var f32 = dv.getFloat32(pos); pos += 4; return f32;
                case 0xcb: need(8); var f64 = dv.getFloat64(pos); pos += 8; return f64;
                case 0xcc: return u8();
                case 0xcd: return u16();
                case 0xce: return u32();
                case 0xcf: {
                    var h = u32(), l = u32();
                    return h * 4294967296 + l;
                }
                case 0xd0: need(1); var i8 = dv.getInt8(pos); pos += 1; return i8;
                case 0xd1: need(2); var i16 = dv.getInt16(pos); pos += 2; return i16;
                case 0xd2: need(4); var i32 = dv.getInt32(pos); pos += 4; return i32;
                case 0xd3: {
                    var h2 = u32(), l2 = u32();
                    return h2 * 4294967296 + l2;
                }
                case 0xd4: return extData(1);
                case 0xd5: return extData(2);
                case 0xd6: return extData(4);
                case 0xd7: return extData(8);
                case 0xd8: return extData(16);
                case 0xd9: return str(u8());
                case 0xda: return str(u16());
                case 0xdb: return str(u32());
                case 0xdc: return arr(u16());
                case 0xdd: return arr(u32());
                case 0xde: return map(u16());
                case 0xdf: return map(u32());
            }
            throw new Error("[fqa-msgpack] 不支持的字节 0x" + c.toString(16) + " @" + (pos - 1));
        }
        function map(n) {
            var o = {};
            for (var i = 0; i < n; i++) {
                var k = value();
                o[typeof k === "string" ? k : String(k)] = value();
            }
            return o;
        }
        function arr(n) {
            var a = new Array(n);
            for (var i = 0; i < n; i++) a[i] = value();
            return a;
        }
        function bin(n) {
            need(n);
            var b = buf.subarray(pos, pos + n);
            pos += n;
            return b;
        }
        function ext(n) {
            var type = u8();
            return extBody(type, n);
        }
        function extData(n) {
            var type = u8();
            return extBody(type, n);
        }
        function extBody(type, n) {
            // type -1（0xff）是 msgpack 标准 timestamp；其余扩展类型这里用不到
            if (type === 0xff) return ts(n);
            return bin(n);
        }

        var v = value();
        if (pos !== len) throw new Error("[fqa-msgpack] 尾部有 " + (len - pos) + " 字节未消费");
        return v;
    }
};

    };
    __modules["./conflicts"] = function (module, exports, require) {
/**
 * 闪卡小助手（ZY）v22.0.4 —— 内核闪卡冲突兜底
 *
 * 多端同步或旧数据迁移会在内核里留下未解决的实体冲突（"has an unresolved conflict"）。
 * 冲突存在时 summarizeReviewSets / previewReviewSet 直接报错，插件表现为
 * 「复习集 0 张、所有闪卡消失」。检测到该错误后弹窗，按内核建议（或用户选择）
 * 逐条 resolveConflict，再清缓存重载面板。思源 3.9.0-alpha.9 的原生「冲突」按钮
 * 是隐藏的，所以这个入口目前只能由插件提供。
 */
var api = require("./core/api");
var Dialog = require("siyuan").Dialog;
var showMessage = require("siyuan").showMessage;
var isMobile = require("./common").isMobile;

var TYPE_LABEL = {
    reviewSet: "复习集",
    schedulerPreset: "排期预设",
    cardSource: "卡片来源",
    card: "卡片",
    cardSchema: "卡片结构",
    cardTemplate: "卡片模板",
    reviewState: "复习进度",
    tag: "闪卡标签",
    flagDefinition: "旗标"
};

var ROUNDS = 3;          // 解决过程中可能派生新分支，多跑几轮直到干净
var COOLDOWN_MS = 60000; // 关闭后 1 分钟内不再弹，避免刷新风暴

function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
        return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c];
    });
}

function fmtTime(ts) {
    return ts > 0 ? new Date(ts).toLocaleString() : "旧数据（无时间戳）";
}

function conflictName(c) {
    var p = (c.revisions && c.revisions[0] && c.revisions[0].payload) || {};
    return p.name || p.cardID || c.entityID;
}

module.exports = {
    _initConflictWatch: function () {
        var self = this;
        this._cf = { busy: false, coolUntil: 0, dlg: null };
        api.setConflictListener(function () { self._onKernelConflict(); });
    },

    _disposeConflictWatch: function () {
        api.setConflictListener(null);
        if (this._cf && this._cf.dlg) {
            try { this._cf.dlg.destroy(); } catch (e) { /* 面板已销毁 */ }
        }
        this._cf = null;
    },

    _onKernelConflict: function () {
        var st = this._cf;
        if (!st || st.busy || st.dlg || Date.now() < st.coolUntil) return;
        st.busy = true;
        var self = this;
        this._openConflictDialog().catch(function (e) {
            console.error("[FlashcardPC] 冲突处理失败:", e);
        }).then(function () { st.busy = false; });
    },

    _openConflictDialog: async function () {
        var self = this;
        var list = await api.listConflicts();
        var st = this._cf;
        if (!st) return;
        if (!list.length) {
            // 错误可能是上一次请求留下的，冲突已被别处解决
            st.coolUntil = Date.now() + 5000;
            showMessage("内核提示了闪卡冲突，但冲突已自动消失，刷新面板即可", 3000);
            return;
        }

        var html = '<div class="b3-dialog__content fqa-cf">' +
            '<div class="fqa-cf-tip">内核里有 ' + list.length + ' 个未解决的闪卡冲突（多端同步或旧数据迁移产生）。' +
            '冲突未解决时，思源会拒绝返回复习集和卡片，插件里就会看不到闪卡。' +
            '选择要保留的版本后点「解决并刷新」。</div>';
        list.forEach(function (c, i) {
            html += '<div class="fqa-cf-item"><div class="fqa-cf-title">' +
                esc(TYPE_LABEL[c.entityType] || c.entityType) + ' · ' + esc(conflictName(c)) + '</div>';
            (c.revisions || []).forEach(function (r) {
                var checked = r.revisionID === c.selectedRevisionID ? " checked" : "";
                html += '<label class="fqa-cf-rev"><input type="radio" name="fqa-cf-' + i + '" value="' +
                    esc(r.revisionID) + '"' + checked + '>' +
                    '<span class="fqa-cf-rev-time">' + esc(fmtTime(r.updatedAt)) + '</span>' +
                    (r.deleted ? '<span class="ft__error">已删除</span>' : '') + '</label>';
            });
            html += '</div>';
        });
        html += '</div><div class="b3-dialog__action">' +
            '<button class="b3-button b3-button--cancel">稍后</button><div class="fn__space"></div>' +
            '<button class="b3-button b3-button--text">解决并刷新</button></div>';

        var dlg = new Dialog({
            title: "闪卡冲突（" + list.length + "）",
            width: isMobile() ? "96vw" : "560px",
            height: isMobile() ? "78vh" : "70vh",
            content: html,
            destroyCallback: function () { if (st && st.dlg === dlg) { st.dlg = null; } }
        });
        st.dlg = dlg;

        var btns = dlg.element.querySelectorAll(".b3-dialog__action .b3-button");
        var cancelBtn = btns[0];
        var okBtn = btns[1];
        cancelBtn.addEventListener("click", function () {
            st.coolUntil = Date.now() + COOLDOWN_MS;
            dlg.destroy();
        });
        okBtn.addEventListener("click", function () {
            var chosen = {};
            list.forEach(function (c, i) {
                var picked = dlg.element.querySelector('input[name="fqa-cf-' + i + '"]:checked');
                if (picked) { chosen[c.entityType + ":" + c.entityID] = picked.value; }
            });
            okBtn.disabled = true;
            okBtn.textContent = "解决中…";
            self._applyConflictResolution(list, chosen).then(function (r) {
                st.coolUntil = Date.now() + COOLDOWN_MS;
                if (st.dlg === dlg) { st.dlg = null; }
                dlg.destroy();
                if (r.remaining) {
                    showMessage("已解决 " + r.resolved + " 个冲突，仍有 " + r.remaining + " 个待处理，请稍后重试", 4000);
                } else {
                    showMessage("已解决 " + r.resolved + " 个闪卡冲突，数据已恢复", 3000);
                }
            });
        });
    },

    /**
     * 逐条 resolveConflict；一轮结束后重新 listConflicts，
     * 因为解决动作本身可能派生新的冲突分支。
     * @param {Array} list 初次读到的冲突
     * @param {Object} chosen "entityType:entityID" → revisionID（缺省用内核建议值）
     */
    _applyConflictResolution: async function (list, chosen) {
        chosen = chosen || {};
        var resolved = 0;
        var lastErr = "";
        var pending = list;
        for (var round = 0; round < ROUNDS && pending.length; round++) {
            for (var i = 0; i < pending.length; i++) {
                var c = pending[i];
                var sel = chosen[c.entityType + ":" + c.entityID] || c.selectedRevisionID;
                var res = await api.resolveConflict({
                    entityType: c.entityType,
                    entityID: c.entityID,
                    selectedRevisionID: sel
                });
                if (res && res.code === 0) { resolved++; }
                else { lastErr = (res && res.msg) || lastErr; }
            }
            pending = await api.listConflicts();
        }
        if (resolved) {
            this._invalidateV2Cards();
            this._invalidateTagsCache();
            this._v2Sets = null;
            this._v2SetsInflight = null;
            if (this._dock) { this._refreshDock(true); }
        }
        if (pending.length && lastErr) {
            console.warn("[FlashcardPC] 冲突未全部解决:", lastErr);
        }
        return { resolved: resolved, remaining: pending.length };
    }
};

    };
    __modules["./workspace"] = function (module, exports, require) {
/**
 * 工作空间切换（PC 桌面端）：顶栏 ⇄ 入口 + 弹出列表 + Alt+W 命令面板
 *
 * 入口：思源顶栏（原生空间名右侧）的「叠放窗口」按钮，走插件 addTopBar；挂不上时退回面板/Dock 头栏胶囊。
 * 行为：已打开的空间 → 聚焦该窗口（秒切，不重启）；未打开 → 新窗口打开；
 *       行尾 ⇄ 才是在当前窗口重启式切换。
 *
 * 背景：思源的窗口与内核在 Electron 主进程里按 webContents.id 绑死，渲染进程改不了；
 *   原生 ipc「siyuan-open-workspace」只会「聚焦已开窗口」或「新开一个窗口」。
 *   做法：复用思源自己切换内核的那条路 —— 用 @electron/remote 调 app.relaunch({args:[--workspace=目标]})，
 *   再走思源的优雅退出（ipc siyuan-quit），重启后同一窗口几何载入新空间（约 1~3 秒启动遮罩）。
 *
 * ⚠️ 打包器把裸 require 改写成了插件内部的模块加载器，所以 Node 模块一律走 window.require。
 */

var siyuan = require("siyuan");
var C = require("./common");
var isMobile = C.isMobile;

var _mods = {};

/** 取真实的 Node require（打包后的模块内 require 是插件自定义加载器，不能加载裸包名） */
function natRequire(name) {
    try {
        var r = (typeof window !== "undefined" && window.require) ? window.require
            : (typeof globalThis !== "undefined" && globalThis.require) ? globalThis.require
                : null;
        if (typeof r !== "function") return null;
        return r(name);
    } catch (e) {
        return null;
    }
}

function mod(name) {
    if (!(name in _mods)) { _mods[name] = natRequire(name); }
    return _mods[name];
}

function esc(s) {
    return String(s == null ? "" : s)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

var WS_COLORS = ["#4c6ef5", "#12b886", "#f76707", "#9c36b5", "#0b7285", "#e8590c", "#2f9e44", "#4263eb"];

/** 顶栏图标：两扇错开的窗口 = 多工作空间（addTopBar 支持内联 svg；与思源顶栏图标同粗 1.9） */
var ICON_WS_WINDOWS = '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<path d="M8.6 7V5.9a2.2 2.2 0 0 1 2.2-2.2h7.4a2.2 2.2 0 0 1 2.2 2.2v8.1a2.2 2.2 0 0 1-2.2 2.2h-1.3" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<rect x="3.4" y="7" width="12.8" height="13.2" rx="2.4" fill="none" stroke="currentColor" stroke-width="1.9"/>' +
    '</svg>';

function hashColor(dir) {
    var h = 0;
    var s = String(dir || "");
    for (var i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) >>> 0; }
    return WS_COLORS[h % WS_COLORS.length];
}

function initialOf(name) {
    var s = String(name || "?").trim();
    if (!s) return "?";
    var c = s.charAt(0);
    return /[a-z]/.test(c) ? c.toUpperCase() : c;
}

function relTime(ms) {
    if (!ms) return "";
    var d = new Date(ms);
    var now = new Date();
    var startOf = function (x) { return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); };
    var diff = Math.round((startOf(now) - startOf(d)) / 86400000);
    if (diff <= 0) return "今天";
    if (diff === 1) return "昨天";
    if (diff < 7) return diff + " 天前";
    var mm = d.getMonth() + 1, dd = d.getDate();
    var pre = d.getFullYear() === now.getFullYear() ? "" : d.getFullYear() + "-";
    return pre + (mm < 10 ? "0" : "") + mm + "-" + (dd < 10 ? "0" : "") + dd;
}

/** 把路径规整成可用于比较的 key（Windows 不区分大小写） */
function dirKey(d) {
    return String(d || "").replace(/[\\/]+$/, "").toLowerCase();
}

module.exports = {

    // ==================== 环境 ====================

    /** 桌面端可用性：移动端、浏览器端一律不显示入口 */
    _wsAvailable: function () {
        if (isMobile()) return false;
        var el = mod("electron");
        return !!(el && el.ipcRenderer);
    },

    /** 当前工作空间目录：优先取 config（旧版本/桌面端有值），否则用列表里「正在运行」的那个兜底 */
    _wsDir: function () {
        try {
            var sys = window.siyuan && window.siyuan.config && window.siyuan.config.system;
            if (sys && sys.workspaceDir) return sys.workspaceDir;
        } catch (e) { /* ignore */ }
        return this._wsResolvedDir || "";
    },

    _wsName: function (dir) {
        var path = mod("path");
        var d = String(dir || "").replace(/[\\/]+$/, "");
        if (!d) return "工作空间";
        if (path) {
            try { return path.basename(d) || d; } catch (e) { /* fallthrough */ }
        }
        var seg = d.split(/[\\/]/);
        return seg[seg.length - 1] || d;
    },

    /** 读某个空间的「笔记本数 + 最近变更时间」（只读磁盘，不启内核） */
    _wsStat: function (dir) {
        var fs = mod("fs"), path = mod("path");
        if (!fs || !path) return { nbs: -1, mtime: 0 };
        try {
            var dataDir = path.join(dir, "data");
            var ents = fs.readdirSync(dataDir, { withFileTypes: true });
            var nbs = 0;
            for (var i = 0; i < ents.length; i++) {
                var e = ents[i];
                if (!e.isDirectory()) continue;
                if (fs.existsSync(path.join(dataDir, e.name, ".siyuan", "conf.json"))) nbs++;
            }
            return { nbs: nbs, mtime: fs.statSync(dataDir).mtimeMs };
        } catch (e) {
            return { nbs: -1, mtime: 0 };
        }
    },

    // ==================== 数据 ====================

    /**
     * 收集工作空间列表。
     * 来源①内核 /api/system/getWorkspaces；②本地 workspace.json 兜底；③扫当前空间的同级目录自动发现。
     * 返回 [{ dir, name, initial, color, nbs, mtime, current, open }]，当前空间排最前。
     */
    _wsLoad: async function () {
        var self = this;
        var fs = mod("fs"), path = mod("path"), os = mod("os");
        var cur = this._wsDir();
        var map = {};

        function add(dir, open) {
            if (!dir) return;
            var d = String(dir).replace(/[\\/]+$/, "");
            if (!d) return;
            var k = dirKey(d);
            if (!map[k]) {
                map[k] = { dir: d, open: (open === true ? true : (open === false ? false : null)) };
            } else if (open === true) {
                map[k].open = true;
            }
        }

        // ① 内核 API（返回结构在不同版本可能是数组或 {workspaces:[...]}，逐项兼容）
        try {
            var res = await siyuan.fetchSyncPost("/api/system/getWorkspaces", {});
            var data = res && res.code === 0 ? res.data : null;
            var arr = Array.isArray(data) ? data : (data && (data.workspaces || data.workspacesArray)) || [];
            arr.forEach(function (it) {
                if (typeof it === "string") { add(it, null); return; }
                if (!it || typeof it !== "object") return;
                var d = it.path || it.dir || it.workspace || it.workspaceDir || "";
                var o = it.closed === false ? true : (it.closed === true ? false : null);
                add(d, o);
            });
        } catch (e) { /* 内核老版本可能没有这个接口 */ }

        // ② 本地 workspace.json 兜底（老版本接口不可用时）
        if (!Object.keys(map).length && fs && path && os) {
            try {
                var conf = path.join(os.homedir(), ".config", "siyuan", "workspace.json");
                var raw = fs.readFileSync(conf, "utf8");
                var list = JSON.parse(raw);
                if (Array.isArray(list)) {
                    list.forEach(function (it) {
                        if (typeof it === "string") add(it, null);
                        else if (it && typeof it === "object") add(it.path || it.dir || it.workspaceDir, null);
                    });
                }
            } catch (e) { /* 没有就算了 */ }
        }

        // 当前目录：config 没有值时，先用「正在运行（closed:false）」的那个顶上，
        // 否则下面按它扫同级目录会扫不到东西。真正的当前项在最后统一判定。
        if (!cur) {
            var ks0 = Object.keys(map);
            var openKey = null;
            for (var i0 = 0; i0 < ks0.length; i0++) {
                if (map[ks0[i0]].open === true) { openKey = ks0[i0]; break; }
            }
            var pickKey = openKey || ks0[0];
            if (pickKey) cur = map[pickKey].dir;
        }

        // ③ 同级目录自动发现（workspace.json 往往只记了最近一两个）
        if (fs && path && cur) {
            try {
                var parent = path.dirname(cur.replace(/[\\/]+$/, ""));
                var sib = fs.readdirSync(parent, { withFileTypes: true });
                for (var i = 0; i < sib.length; i++) {
                    var e = sib[i];
                    if (!e.isDirectory()) continue;
                    var p = path.join(parent, e.name);
                    try {
                        if (fs.existsSync(path.join(p, "conf", "conf.json"))) add(p, null);
                    } catch (e2) { /* 单个目录不可读就跳过 */ }
                }
            } catch (e) { /* 父目录不可读就算了 */ }
        }

        add(cur, null);

        var out = Object.keys(map).map(function (k) {
            var it = map[k];
            var name = self._wsName(it.dir);
            var st = self._wsStat(it.dir);
            return {
                dir: it.dir,
                name: name,
                initial: initialOf(name),
                color: hashColor(k),
                nbs: st.nbs,
                mtime: st.mtime,
                current: dirKey(it.dir) === dirKey(cur),
                open: it.open
            };
        });

        // config 里拿不到当前目录时，用「正在运行（closed:false）」的那个兜底：
        // 单窗口场景下这就是当前窗口；同时把结果缓存下来给胶囊用。
        if (!cur) {
            var pick = null;
            for (var j = 0; j < out.length; j++) {
                if (out[j].open === true) { pick = out[j]; break; }
            }
            if (!pick) pick = out[0];
            if (pick) { this._wsResolvedDir = pick.dir; cur = pick.dir; }
        }
        out.forEach(function (it) {
            it.current = !!cur && dirKey(it.dir) === dirKey(cur);
        });
        // config 里没有值（新版内核把 workspaceDir 清空了）时，把这个解析结果记下来给胶囊用
        if (cur && !this._wsResolvedDir) { this._wsResolvedDir = cur; }

        // 颜色按「目录名排序」稳定分配：同一个空间每次都是同一个色，且相邻项不会撞色
        out.slice().sort(function (a, b) { return a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0; })
            .forEach(function (it, i) { it.color = WS_COLORS[i % WS_COLORS.length]; });

        out.sort(function (a, b) {
            if (a.current !== b.current) return a.current ? -1 : 1;
            if (a.open !== b.open) return a.open ? -1 : 1;
            return (b.mtime || 0) - (a.mtime || 0);
        });
        this._wsItems = out;
        return out;
    },

    /** 空闲时预热一次（拿到当前目录，供胶囊显示正确的名字），失败静默 */
    _wsWarm: function () {
        var self = this;
        if (!this._wsAvailable()) return;
        Promise.resolve().then(function () { return self._wsLoad(); }).then(function () {
            self._wsRefreshPills();
        }).catch(function () { });
    },

    /** 面板/Dock 已经建出来时，把胶囊文案刷成最新的当前空间 */
    _wsRefreshPills: function () {
        var self = this;
        var dir = this._wsDir();
        var name = this._wsName(dir);
        document.querySelectorAll(".fqa-ws-pill").forEach(function (pill) {
            var nm = pill.querySelector(".fqa-ws-pill-nm");
            var sq = pill.querySelector(".fqa-ws-sq");
            if (nm) nm.textContent = name;
            if (sq) {
                sq.textContent = initialOf(name);
                sq.style.background = self._wsColorFor(dir);
            }
        });
        this._wsPaintTopbar();
    },

    /** 某个目录的配色：优先用列表里已分配的（保证胶囊与菜单行同色），否则按路径哈希兜底 */
    _wsColorFor: function (dir) {
        var list = this._wsItems || [];
        for (var i = 0; i < list.length; i++) {
            if (dirKey(list[i].dir) === dirKey(dir)) return list[i].color;
        }
        return hashColor(dirKey(dir));
    },

    _wsSubText: function (it) {
        var parts = [];
        if (it.nbs > 0) parts.push(it.nbs + " 个笔记本");
        else if (it.nbs === 0) parts.push("空空间");
        if (it.mtime) parts.push(relTime(it.mtime));
        return parts.join(" · ");
    },

    // ==================== 顶栏入口（B 形态：原生空间名右侧的 ⇄） ====================

    /**
     * 在思源顶栏挂一枚 ⇄ 按钮（插件 addTopBar，position=left）。
     * 挂不上（移动端 / 无桌面接口 / addTopBar 异常）时返回 false，由头栏胶囊兜底。
     */
    _wsMountTopbar: function () {
        if (this._wsTopbarEl || isMobile() || !this._wsAvailable()) return false;
        if (typeof this.addTopBar !== "function") return false;
        var self = this;
        var el = null;
        try {
            el = this.addTopBar({
                id: "fqa-ws",
                icon: ICON_WS_WINDOWS,
                title: "工作空间",
                position: "left",
                callback: function () { self._wsToggleMenu(el); }
            });
        } catch (e) { el = null; }
        if (!el) return false;
        el.classList.add("fqa-ws-top");
        el.setAttribute("aria-haspopup", "menu");
        this._wsTopbarEl = el;
        this._wsPaintTopbar();
        this._wsPlaceTopbar();
        return true;
    },

    /** 把按钮挪到原生工作空间名右侧；找不到锚点就保持 addTopBar 的默认位置（#drag 前） */
    _wsPlaceTopbar: function () {
        var el = this._wsTopbarEl;
        if (!el || !el.parentNode) return;
        var bar = document.getElementById("toolbar");
        if (!bar || el.parentNode !== bar) return;
        var name = this._wsName(this._wsDir());
        if (!name) return;
        var anchor = null;
        var kids = bar.children;
        for (var i = 0; i < kids.length; i++) {
            var k = kids[i];
            if (k === el) continue;
            var txt = (k.textContent || "").trim();
            if (!txt) continue;
            // 顶栏上文本恰好是空间名（或名字 + 一个箭头符号）的元素，视为原生空间名
            if (txt === name || (txt.indexOf(name) === 0 && txt.length <= name.length + 2)) {
                anchor = k;
                break;
            }
        }
        if (anchor) anchor.insertAdjacentElement("afterend", el);
    },

    /** 顶栏按钮：只刷提示文案（原空间色圆点已去掉，图标换为「叠放窗口」） */
    _wsPaintTopbar: function () {
        var el = this._wsTopbarEl;
        if (!el) return;
        var dir = this._wsDir();
        var name = this._wsName(dir);
        var label = "工作空间：" + name + "（Alt+W）";
        el.setAttribute("aria-label", label);
        el.setAttribute("title", label);
    },

    /** 头栏标题：顶栏入口已就位（或当前环境没有工作空间功能）时用普通标题，否则退回胶囊 */
    _wsHeaderHtml: function (title, cls) {
        if (this._wsTopbarEl || !this._wsAvailable()) {
            return '<span class="' + cls + '">' + esc(title) + '</span>';
        }
        return this._wsPillHtml(title);
    },

    // ==================== 切换动作 ====================

    /** 聚焦已打开的空间窗口（思源原生行为：已开则聚焦；万一已关，则等同新窗口） */
    _wsFocusWindow: function (dir) {
        this._wsOpenInNewWindow(dir);
    },

    /** 在当前窗口切换（重启式）：app.relaunch(--workspace=目标) + 思源优雅退出 */
    _wsSwitchInPlace: async function (dir) {
        var self = this;
        if (!dir) return;
        if (dirKey(dir) === dirKey(this._wsDir())) return;
        if (this._wsBusy) return;
        this._wsBusy = true;

        var electron = mod("electron");
        var remote = mod("@electron/remote");
        var name = this._wsName(dir);
        try {
            if (!remote || !remote.app || !electron) throw new Error("桌面接口不可用");
            var mainArgv = (remote.process && remote.process.argv) || [];
            // 丢掉会和新空间打架的参数，再补 --workspace（与思源自家 connectionArgs 的做法一致）
            var args = [];
            for (var i = 1; i < mainArgv.length; i++) {
                var a = String(mainArgv[i] || "");
                if (/^--(workspace|port|remote|connection-session|lang)=/.test(a)) continue;
                if (a === "--workspace" || a === "--port" || a === "--remote") { i++; continue; }
                args.push(a);
            }
            args.push("--workspace=" + dir);
            if (typeof remote.app.relaunch !== "function") throw new Error("relaunch 不可用");
            var execPath = (remote.process && remote.process.execPath) || "";
            remote.app.relaunch(execPath ? { execPath: execPath, args: args } : { args: args });
            this._wsCloseMenu();
            this._wsClosePalette();
            this._wsShowBoot(name);
            // 留一拍让遮罩先画出来，再让思源正常退出（它会 flush 内核、关窗口，然后按 relaunch 参数重启）
            setTimeout(function () {
                try {
                    electron.ipcRenderer.send("siyuan-quit", String(location.port || ""));
                } catch (e) {
                    try { remote.app.quit(); } catch (e2) { self._wsBusy = false; }
                }
            }, 280);
        } catch (e) {
            this._wsBusy = false;
            this._wsHideBoot();
            siyuan.showMessage("当前窗口切换不可用（" + (e && e.message ? e.message : e) + "），已改为新窗口打开", 4000, "error");
            this._wsOpenInNewWindow(dir);
        }
    },

    /** 新窗口打开（思源原生行为：已开则聚焦，未开则起内核 + 新窗口） */
    _wsOpenInNewWindow: function (dir) {
        if (!dir) return;
        var electron = mod("electron");
        if (!electron || !electron.ipcRenderer) {
            siyuan.showMessage("当前环境不支持打开工作空间窗口", 3000, "error");
            return;
        }
        try {
            var lang = "";
            try { lang = window.siyuan.config.appearance.lang || ""; } catch (e) { lang = ""; }
            electron.ipcRenderer.send("siyuan-open-workspace", { workspace: dir, lang: lang });
            this._wsCloseMenu();
            this._wsClosePalette();
        } catch (e) {
            siyuan.showMessage("打开新窗口失败：" + (e && e.message ? e.message : e), 3000, "error");
        }
    },

    /** 选一个目录（不要求它在列表里，思源启动后会自己登记） */
    _wsPickDir: function () {
        var self = this;
        var remote = mod("@electron/remote");
        if (!remote || !remote.dialog) {
            siyuan.showMessage("当前环境不支持选择目录", 3000, "error");
            return;
        }
        try {
            var ret = remote.dialog.showOpenDialog({
                title: "选择工作空间目录",
                properties: ["openDirectory"],
                buttonLabel: "切换到此空间"
            });
            var handle = function (r) {
                var p = r && !r.canceled && r.filePaths && r.filePaths[0];
                if (p) self._wsSwitchInPlace(p);
            };
            if (ret && typeof ret.then === "function") { ret.then(handle).catch(function () { }); }
            else { handle(ret); }
        } catch (e) {
            siyuan.showMessage("打开目录选择器失败：" + (e && e.message ? e.message : e), 3000, "error");
        }
    },

    // ==================== 切换中遮罩 ====================

    _wsShowBoot: function (name) {
        this._wsHideBoot();
        var el = document.createElement("div");
        el.className = "fqa-ws-boot";
        el.innerHTML =
            '<div class="fqa-ws-boot-box">' +
                '<div class="fqa-ws-boot-ring"></div>' +
                '<div class="fqa-ws-boot-title">正在切换到 ' + esc(name) + '…</div>' +
                '<div class="fqa-ws-boot-sub">保存当前编辑 → 关闭内核 → 在新空间启动</div>' +
                '<div class="fqa-ws-boot-bar"><i></i></div>' +
            '</div>';
        document.body.appendChild(el);
        this._wsBootEl = el;
    },

    _wsHideBoot: function () {
        if (this._wsBootEl) {
            if (this._wsBootEl.parentNode) this._wsBootEl.parentNode.removeChild(this._wsBootEl);
            this._wsBootEl = null;
        }
    },

    // ==================== 胶囊（面板 / Dock 头栏） ====================

    /** 头栏胶囊 HTML；sub 是副标题（闪卡筛选 / 选择复习范围） */
    _wsPillHtml: function (sub) {
        var cur = this._wsDir();
        var name = this._wsName(cur);
        return '<button class="fqa-ws-pill" title="切换工作空间（Alt+W）" aria-haspopup="menu">' +
            '<span class="fqa-ws-sq" style="background:' + this._wsColorFor(cur) + '">' + esc(initialOf(name)) + '</span>' +
            '<span class="fqa-ws-pill-txt">' +
                '<span class="fqa-ws-pill-nm">' + esc(name) + '</span>' +
                '<span class="fqa-ws-pill-sub">' + esc(sub || "") + '</span>' +
            '</span>' +
            '<svg class="fqa-ws-pill-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>' +
        '</button>';
    },

    /** 绑定头栏胶囊（面板 / Dock 共用） */
    _wsBindPill: function (root) {
        if (!root || !root.querySelector) return;
        var self = this;
        var pill = root.querySelector(".fqa-ws-pill");
        if (!pill) return;
        pill.addEventListener("click", function (e) {
            e.preventDefault();
            e.stopPropagation();
            self._wsToggleMenu(pill);
        });
    },

    // ==================== 弹出列表 ====================

    _wsToggleMenu: function (anchor) {
        if (this._wsMenuEl) { this._wsCloseMenu(); return; }
        this._wsPlaceTopbar();
        this._wsOpenMenu(anchor);
    },

    _wsOpenMenu: async function (anchor) {
        var self = this;
        this._wsCloseMenu();
        var items = await this._wsLoad();
        if (!items.length) return;
        this._wsPaintTopbar();

        var rows = items.map(function (it, i) {
            var chips = it.current ? '<em class="fqa-ws-chip">当前</em>'
                : (it.open ? '<em class="fqa-ws-chip is-open">已打开</em>' : "");
            var acts;
            if (it.current) {
                acts = '<span class="fqa-ws-act is-check" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m5 13 4 4L19 7"/></svg></span>';
            } else if (it.open) {
                // 已打开：⚡ 聚焦窗口（秒切，不重启）+ ⇄ 重启式切换
                acts = '<button class="fqa-ws-act" data-act="focus" data-i="' + i + '" title="聚焦已打开窗口（不重启）">' +
                        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 3 5 14h6l-1 7 8-11h-6z"/></svg>' +
                    '</button>' +
                    '<button class="fqa-ws-act" data-act="switch" data-i="' + i + '" title="在此窗口重启切换">' +
                        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h13M14 5l3 3-3 3"/><path d="M20 16H7M10 13l-3 3 3 3"/></svg>' +
                    '</button>';
            } else {
                // 未打开：⇄ 重启式切换 + ⧉ 新窗口并存
                acts = '<button class="fqa-ws-act" data-act="switch" data-i="' + i + '" title="在此窗口重启切换">' +
                        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h13M14 5l3 3-3 3"/><path d="M20 16H7M10 13l-3 3 3 3"/></svg>' +
                    '</button>' +
                    '<button class="fqa-ws-act" data-act="window" data-i="' + i + '" title="新窗口打开">' +
                        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5H5v14h14v-4"/><path d="M14 4h6v6M20 4l-8 8"/></svg>' +
                    '</button>';
            }
            return '<div class="fqa-ws-row' + (it.current ? " is-current" : "") + '" data-i="' + i + '" data-open="' + (it.open ? 1 : 0) + '" role="menuitem">' +
                '<span class="fqa-ws-sq" style="background:' + it.color + '">' + esc(it.initial) + '</span>' +
                '<span class="fqa-ws-row-main">' +
                    '<span class="fqa-ws-row-nm">' + esc(it.name) + chips + '</span>' +
                    '<span class="fqa-ws-row-sub">' + esc(it.dir) +
                        (self._wsSubText(it) ? ' · ' + esc(self._wsSubText(it)) : '') + '</span>' +
                '</span>' +
                '<span class="fqa-ws-row-acts">' + acts + '</span>' +
            '</div>';
        }).join("");

        var el = document.createElement("div");
        el.className = "fqa-ws-menu";
        el.setAttribute("role", "menu");
        el.innerHTML =
            '<div class="fqa-ws-menu-head">工作空间<span>' + items.length + ' 个</span></div>' +
            '<div class="fqa-ws-menu-list">' + rows + '</div>' +
            '<div class="fqa-ws-menu-foot">' +
                '<button class="fqa-ws-add">+ 打开其他目录…</button>' +
                '<span class="fqa-ws-hint">Alt+W 快速切换</span>' +
            '</div>';
        document.body.appendChild(el);
        this._wsMenuEl = el;

        // 定位：优先贴在胶囊下方，空间不够就翻到上方，左右夹在视口内
        var r = anchor.getBoundingClientRect();
        var w = el.offsetWidth || 300;
        var h = el.offsetHeight || 320;
        var left = Math.max(8, Math.min(r.left, innerWidth - w - 8));
        var top = r.bottom + 6;
        if (top + h > innerHeight - 8) {
            top = Math.max(8, r.top - h - 6);
        }
        el.style.left = Math.round(left) + "px";
        el.style.top = Math.round(top) + "px";

        el.addEventListener("click", function (e) {
            var addBtn = e.target.closest && e.target.closest(".fqa-ws-add");
            if (addBtn) { e.stopPropagation(); self._wsPickDir(); return; }
            var hit = e.target.closest && e.target.closest("[data-act]");
            if (hit) {
                e.stopPropagation();
                var idx = parseInt(hit.getAttribute("data-i"), 10);
                var it = items[idx];
                if (!it) return;
                var act = hit.getAttribute("data-act");
                if (act === "focus") { self._wsFocusWindow(it.dir); return; }
                if (act === "window") { self._wsOpenInNewWindow(it.dir); return; }
                if (it.current) return;
                self._wsSwitchInPlace(it.dir);
                return;
            }
            // 点整行 = 主操作：已打开 → 聚焦窗口（秒切）；未打开 → 新窗口并存
            var row = e.target.closest && e.target.closest(".fqa-ws-row");
            if (!row) return;
            e.stopPropagation();
            var rit = items[parseInt(row.getAttribute("data-i"), 10)];
            if (!rit || rit.current) return;
            if (rit.open) self._wsFocusWindow(rit.dir);
            else self._wsOpenInNewWindow(rit.dir);
        });

        this._wsBindMenuOutside();
    },

    _wsBindMenuOutside: function () {
        var self = this;
        this._wsUnbindMenuOutside();
        var fn = function (e) {
            if (!self._wsMenuEl) return;
            if (self._wsMenuEl.contains(e.target)) return;
            if (e.target.closest && e.target.closest(".fqa-ws-pill")) return;
            self._wsCloseMenu();
        };
        var esc2 = function (e) { if (e.key === "Escape") self._wsCloseMenu(); };
        var t = setTimeout(function () { document.addEventListener("click", fn); }, 0);
        document.addEventListener("keydown", esc2);
        this._wsMenuOutside = { fn: fn, esc: esc2, timer: t };
    },

    _wsUnbindMenuOutside: function () {
        if (!this._wsMenuOutside) return;
        clearTimeout(this._wsMenuOutside.timer);
        document.removeEventListener("click", this._wsMenuOutside.fn);
        document.removeEventListener("keydown", this._wsMenuOutside.esc);
        this._wsMenuOutside = null;
    },

    _wsCloseMenu: function () {
        this._wsUnbindMenuOutside();
        if (this._wsMenuEl) {
            if (this._wsMenuEl.parentNode) this._wsMenuEl.parentNode.removeChild(this._wsMenuEl);
            this._wsMenuEl = null;
        }
    },

    // ==================== Alt+W 命令面板 ====================

    _wsBindAltW: function () {
        if (!this._wsAvailable()) return;
        var self = this;
        this._wsUnbindAltW();
        this._altWFn = function (e) {
            if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === "w" || e.key === "W")) {
                e.preventDefault();
                e.stopPropagation();
                self._wsTogglePalette();
            }
        };
        document.addEventListener("keydown", this._altWFn, true);
    },

    _wsUnbindAltW: function () {
        if (this._altWFn) {
            document.removeEventListener("keydown", this._altWFn, true);
            this._altWFn = null;
        }
    },

    _wsTogglePalette: function () {
        if (this._wsPaletteEl) { this._wsClosePalette(); return; }
        this._wsOpenPalette();
    },

    _wsOpenPalette: async function () {
        var self = this;
        this._wsCloseMenu();
        this._wsClosePalette();
        var items = await this._wsLoad();
        if (!items.length) { siyuan.showMessage("没有找到工作空间", 3000); return; }

        var mask = document.createElement("div");
        mask.className = "fqa-ws-palette-mask";
        mask.innerHTML =
            '<div class="fqa-ws-palette" role="dialog" aria-label="切换工作空间">' +
                '<div class="fqa-ws-pal-input">' +
                    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
                    '<input class="fqa-ws-pal-field" placeholder="搜索工作空间，或输入路径…" autocomplete="off" spellcheck="false">' +
                    '<span class="fqa-ws-kbd">Esc</span>' +
                '</div>' +
                '<div class="fqa-ws-pal-list"></div>' +
                '<div class="fqa-ws-pal-foot">' +
                    '<span class="fqa-ws-k"><b>↑</b><b>↓</b> 选择</span>' +
                    '<span class="fqa-ws-k"><b>Enter</b> 聚焦 / 切换</span>' +
                    '<span class="fqa-ws-k"><b>Ctrl</b>+<b>Enter</b> 新窗口</span>' +
                '</div>' +
            '</div>';
        document.body.appendChild(mask);
        this._wsPaletteEl = mask;
        this._wsPalItems = items;
        this._wsPalSel = 1; // 0 是当前空间，默认落在第二个（最可能是要切的那个）

        this._wsRenderPalette("");
        var field = mask.querySelector(".fqa-ws-pal-field");
        if (field) {
            setTimeout(function () { try { field.focus(); } catch (e) { } }, 30);
            field.addEventListener("input", function () { self._wsRenderPalette(field.value); });
            field.addEventListener("keydown", function (e) { self._wsPalKey(e); });
        }
        mask.addEventListener("mousedown", function (e) {
            if (e.target === mask) self._wsClosePalette();
        });
        mask.addEventListener("click", function (e) {
            var row = e.target.closest && e.target.closest(".fqa-ws-pal-row");
            if (!row) return;
            e.stopPropagation();
            var idx = parseInt(row.getAttribute("data-i"), 10);
            var it = items[idx];
            if (!it || it.current) return;
            if (e.ctrlKey || e.metaKey) { self._wsOpenInNewWindow(it.dir); return; }
            if (it.open) { self._wsFocusWindow(it.dir); return; }
            self._wsSwitchInPlace(it.dir);
        });
        document.addEventListener("keydown", this._wsPalEscFn = function (e) {
            if (e.key === "Escape" && self._wsPaletteEl) { e.preventDefault(); self._wsClosePalette(); }
        });
    },

    _wsRenderPalette: function (q) {
        var self = this;
        var list = this._wsPaletteEl && this._wsPaletteEl.querySelector(".fqa-ws-pal-list");
        if (!list) return;
        var items = this._wsPalItems || [];
        var kw = String(q || "").trim().toLowerCase();
        var rows = [];
        var vis = [];
        items.forEach(function (it, i) {
            if (kw && (it.name + " " + it.dir).toLowerCase().indexOf(kw) < 0) return;
            vis.push(i);
            var chips = it.current ? '<em class="fqa-ws-chip">当前</em>'
                : (it.open ? '<em class="fqa-ws-chip is-open">已打开</em>' : "");
            rows.push('<div class="fqa-ws-pal-row" data-i="' + i + '">' +
                '<span class="fqa-ws-sq" style="background:' + it.color + '">' + esc(it.initial) + '</span>' +
                '<span class="fqa-ws-row-main">' +
                    '<span class="fqa-ws-row-nm">' + esc(it.name) + chips + '</span>' +
                    '<span class="fqa-ws-row-sub">' + esc(it.dir) +
                        (self._wsSubText(it) ? ' · ' + esc(self._wsSubText(it)) : '') + '</span>' +
                '</span>' +
                '<span class="fqa-ws-pal-go">' + (it.current ? "" : (it.open ? "Enter 聚焦 →" : "Enter 切换 →")) + '</span>' +
            '</div>');
        });
        if (!rows.length) {
            rows.push('<div class="fqa-ws-pal-empty">没有匹配的工作空间</div>');
        }
        rows.push('<div class="fqa-ws-pal-row is-add" data-i="-1">' +
            '<span class="fqa-ws-sq is-plus">+</span>' +
            '<span class="fqa-ws-row-main"><span class="fqa-ws-row-nm">打开其他目录…</span>' +
            '<span class="fqa-ws-row-sub">从磁盘选一个工作空间文件夹</span></span>' +
        '</div>');
        list.innerHTML = rows.join("");
        this._wsPalVis = vis;
        if (!this._wsPalVis.length) this._wsPalSel = 0;
        else if (this._wsPalSel >= this._wsPalVis.length) this._wsPalSel = this._wsPalVis.length - 1;
        this._wsPalPaint();
    },

    _wsPalPaint: function () {
        if (!this._wsPaletteEl) return;
        var self = this;
        var vis = this._wsPalVis || [];
        var sel = this._wsPalSel;
        this._wsPaletteEl.querySelectorAll(".fqa-ws-pal-row").forEach(function (row) {
            var i = parseInt(row.getAttribute("data-i"), 10);
            var on = i >= 0 && vis[sel] === i;
            row.classList.toggle("is-sel", on);
            if (on && row.scrollIntoView) {
                try { row.scrollIntoView({ block: "nearest" }); } catch (e) { }
            }
        });
    },

    _wsPalKey: function (e) {
        var self = this;
        var vis = this._wsPalVis || [];
        if (e.key === "ArrowDown") {
            e.preventDefault();
            if (vis.length) { this._wsPalSel = Math.min(this._wsPalSel + 1, vis.length - 1); this._wsPalPaint(); }
            return;
        }
        if (e.key === "ArrowUp") {
            e.preventDefault();
            if (vis.length) { this._wsPalSel = Math.max(this._wsPalSel - 1, 0); this._wsPalPaint(); }
            return;
        }
        if (e.key === "Enter") {
            e.preventDefault();
            var idx = vis[this._wsPalSel];
            var it = (this._wsPalItems || [])[idx];
            if (!it) return;
            if (e.ctrlKey || e.metaKey) { this._wsOpenInNewWindow(it.dir); return; }
            if (it.current) return;
            if (it.open) { this._wsFocusWindow(it.dir); return; }
            this._wsSwitchInPlace(it.dir);
            return;
        }
    },

    _wsClosePalette: function () {
        if (this._wsPalEscFn) {
            document.removeEventListener("keydown", this._wsPalEscFn);
            this._wsPalEscFn = null;
        }
        if (this._wsPaletteEl) {
            if (this._wsPaletteEl.parentNode) this._wsPaletteEl.parentNode.removeChild(this._wsPaletteEl);
            this._wsPaletteEl = null;
        }
        this._wsPalItems = null;
        this._wsPalVis = null;
    }
};

    };
    __modules["./make"] = function (module, exports, require) {
/**
 * 闪卡小助手（ZY）v28.0.0 —— 制卡入口：快捷键 + 块图标菜单（块闪卡）
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 *
 * 原生路径是「块图标菜单 → 制卡 → 块闪卡」两级；这里补两条更顺手的入口：
 *   ① 命令「制卡（块闪卡）」，默认 ⌥K（= Alt+K），可在「设置 → 快捷键 → 插件」里改键或清空；
 *      光标所在块、多块选中（Shift 点选 / 拖选）都支持；对已制卡的块再按一次即取消（toggle）。
 *   ② 块图标菜单里加一条一级入口，带快捷键提示（原生要进二级菜单）。
 *
 * 内核端点与原生完全同源（3.9 实测）：
 *   POST /api/flashcard/createQuickSources
 *        { operationID, blockIDs, createdAt, toggle: true }
 *   → data.markedBlockIDs  当前已制卡的块（其余为被取消）
 *     data.cardIDs         新建出来的卡
 *     data.action          "removed" 表示这次是取消
 * 拿到 markedBlockIDs 后必须给块补 data-flashcard-source 属性：块左侧那道竖线标记
 * 是纯 CSS 按属性渲染的，不补就要重新载入文档才看得见（原生也是这么补的）。
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;
var showMessage = require("siyuan").showMessage;
var getActiveEditor = require("siyuan").getActiveEditor;
var api = require("./core/api");

/** 默认快捷键：⌥K（K = 卡）。SiYuan 默认键位里 ⌥C 是「居中对齐」，不能用 */
var MAKE_CARD_HOTKEY = "⌥K";

module.exports = {

    /** 注册制卡入口（onload 调用）：命令 + 块图标菜单 */
    _bindMakeCard: function () {
        var self = this;
        // ① 命令：注册后可在「设置 → 快捷键 → 插件」里改键 / 清空
        try {
            if (typeof this.addCommand === "function") {
                this.addCommand({
                    langKey: "makeBlockCard",
                    langText: "制卡（块闪卡）",
                    hotkey: MAKE_CARD_HOTKEY,
                    // editorCallback 只在编辑器有焦点时触发，正好符合「给块制卡」的语义
                    editorCallback: function (protyle) { self._makeBlockCards(protyle); }
                });
            }
        } catch (e) { /* 老版本 SDK 没有 addCommand：块图标菜单那条仍然可用 */ }

        // ② 块图标菜单（右键块图标 / 悬停块图标菜单）
        this._blockIconFn = function (e) {
            var detail = e && e.detail;
            if (!detail || !detail.menu || typeof detail.menu.addItem !== "function") { return; }
            var ids = self._menuBlockIDs(detail);
            if (!ids.length) { return; }
            detail.menu.addItem({
                icon: "iconRiffCard",
                label: "制卡（块闪卡）",
                accelerator: MAKE_CARD_HOTKEY,
                click: function () { self._makeBlockCards(null, ids); }
            });
        };
        if (this.eventBus && typeof this.eventBus.on === "function") {
            this.eventBus.on("click-blockicon", this._blockIconFn);
        }
    },

    /** 注销块图标菜单监听（onunload / uninstall 调用） */
    _unbindMakeCard: function () {
        if (this._blockIconFn && this.eventBus && typeof this.eventBus.off === "function") {
            this.eventBus.off("click-blockicon", this._blockIconFn);
        }
        this._blockIconFn = null;
    },

    /**
     * 制卡主流程。
     * @param {Object} protyle  编辑器实例（命令回调给到；为空时回退当前活动编辑器）
     * @param {Array}  blockIDs 显式指定的块（块图标菜单用；为空则从光标 / 选区取）
     */
    _makeBlockCards: async function (protyle, blockIDs) {
        var ids = (blockIDs && blockIDs.length) ? blockIDs.slice() : this._makeCardBlockIDs(protyle);
        if (!ids.length) {
            showMessage("请先把光标放进要制卡的块里，或先选中若干块", 2600);
            return;
        }
        var res = await fetchSyncPost("/api/flashcard/createQuickSources", {
            operationID: api.uuid(),
            blockIDs: ids,
            createdAt: Date.now(),
            toggle: true          // 与原生「块闪卡」一致：已有卡的块再点一次即取消
        });
        if (!res || res.code !== 0) {
            showMessage("制卡失败：" + ((res && res.msg) || "未知错误"), 3000);
            return;
        }
        var d = res.data || {};
        var marked = Array.isArray(d.markedBlockIDs) ? d.markedBlockIDs : [];
        this._markFlashcardSource(ids, marked);

        var newIDs = Array.isArray(d.cardIDs) ? d.cardIDs.filter(function (x) { return !!x; }) : [];
        var cards = newIDs.length;
        var made = cards || marked.length;      // cardIDs 偶有缺省，退一步用「已制卡的块数」
        if (d.action === "removed") {
            showMessage(ids.length > 1 ? "已取消 " + ids.length + " 个块的制卡" : "已取消这张卡", 1800);
        } else if (!made) {
            // 空块 / 纯图片等没有可抽取内容的块，内核会回空数组
            showMessage("这些块里没有可用于制卡的内容", 2600);
        } else {
            showMessage("已制卡 " + made + " 张（对同一块再按一次即取消）", 2000);
        }

        // 新卡要立刻出现在筛选面板 / 统计里，不能等 30 秒缓存过期
        if (typeof this._invalidateV2Cards === "function") { this._invalidateV2Cards(); }
        if (typeof this._invalidateTagsCache === "function") { this._invalidateTagsCache(); }
        // V2 快速制卡只写卡、不写 reviewSetMembership：新建的卡立刻挂进默认复习集，
        // 否则原生复习集与自定义集合都看不到它们（只能算「未归属」）。
        if (d.action !== "removed" && newIDs.length) { this._autoJoinNewCards(newIDs); }
    },

    /**
     * 把刚制出来的卡自动加入默认复习集（上次用过 → 内置「全部」→ 第一个）。
     * 失败静默忽略：不影响制卡本身，管理面板「未归属」仍可手动加入。
     */
    _autoJoinNewCards: async function (cardIDs) {
        try {
            var set = await this._defaultReviewSetForAdopt();
            if (!set || !set.id) return;
            var list = (cardIDs || []).map(function (id) { return { cardID: id }; });
            await this._adoptUnassigned(list, set);
        } catch (e) { /* 归属补挂失败不打扰用户 */ }
    },

    /**
     * 取要制卡的块 ID：
     *   ① 多块选中优先（思源给选中的块加 .protyle-wysiwyg--select）
     *   ② 否则取光标所在的最内层块（列表项 / 引述块里的小块才是真正的卡源）
     * 文档标题栏的 data-node-id 是文档 ID，不能制卡，这里排除掉。
     */
    _makeCardBlockIDs: function (protyle) {
        var p = protyle;
        if (!p || !p.wysiwyg) {
            var ed = typeof getActiveEditor === "function" ? getActiveEditor() : null;
            p = ed && ed.protyle ? ed.protyle : null;
        }
        var out = [];
        var root = p && p.wysiwyg && p.wysiwyg.element;

        if (root && root.querySelectorAll) {
            var sel = root.querySelectorAll(".protyle-wysiwyg--select[data-node-id]");
            for (var i = 0; i < sel.length; i++) {
                var sid = sel[i].getAttribute("data-node-id");
                if (sid && out.indexOf(sid) < 0) { out.push(sid); }
            }
        }
        if (out.length) { return out; }

        var node = null;
        var s = typeof window.getSelection === "function" ? window.getSelection() : null;
        if (s && s.rangeCount) { node = s.getRangeAt(0).startContainer; }
        if (!node && p && p.toolbar && p.toolbar.range) { node = p.toolbar.range.startContainer; }
        var el = node ? (node.nodeType === 1 ? node : node.parentElement) : null;
        var blk = el && el.closest ? el.closest("[data-node-id]") : null;
        if (blk) {
            var bid = blk.getAttribute("data-node-id");
            var rootID = (p && p.block && p.block.rootID) || "";
            var isTitle = blk.classList && blk.classList.contains("protyle-title");
            if (bid && bid !== rootID && !isTitle) { out.push(bid); }
        }
        return out;
    },

    /**
     * 给块补 / 摘 data-flashcard-source 属性（块左侧的竖线标记是纯 CSS 按属性渲染的）。
     * marked 是内核回的「当前已制卡」块；不在里面的就是这次被取消的。
     */
    _markFlashcardSource: function (ids, marked) {
        var on = {};
        (marked || []).forEach(function (id) { on[id] = 1; });
        var esc = function (v) {
            if (typeof CSS !== "undefined" && CSS && typeof CSS.escape === "function") { return CSS.escape(v); }
            return String(v).replace(/["\\]/g, "\\$&");
        };
        (ids || []).forEach(function (id) {
            if (!id) { return; }
            var q = '[data-node-id="' + esc(id) + '"]';
            var els;
            try { els = document.querySelectorAll(".protyle-title" + q + ", .protyle-wysiwyg " + q); } catch (e) { return; }
            for (var i = 0; i < els.length; i++) {
                var el = els[i];
                if (on[id]) {
                    el.setAttribute("data-flashcard-source", "true");
                } else if (el.hasAttribute("custom-riff-decks")) {
                    // 旧版卡包遗留的块：标成 false 而不是删掉，避免退回旧标记
                    el.setAttribute("data-flashcard-source", "false");
                } else {
                    el.removeAttribute("data-flashcard-source");
                }
            }
        });
    },

    /** 块图标菜单回调里的块 ID 列表 */
    _menuBlockIDs: function (detail) {
        var out = [];
        var els = (detail && detail.blockElements) || [];
        for (var i = 0; i < els.length; i++) {
            var id = els[i] && els[i].getAttribute ? els[i].getAttribute("data-node-id") : "";
            if (id && out.indexOf(id) < 0) { out.push(id); }
        }
        return out;
    }
};

    };
    __modules["./ui"] = function (module, exports, require) {
/**
 * 闪卡小助手（ZY）v20.0.3 —— 界面：悬浮球、选择复习范围面板（按文档/按标签、置顶、拖动排序）、Dock 栏闪卡筛选面板
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;
var Dialog = require("siyuan").Dialog;
var showMessage = require("siyuan").showMessage;
var api = require("./core/api");
var C = require("./common");
var isMobile = C.isMobile;
var SZ = C.SZ;
var BALL_Z = C.BALL_Z;
var PINNED_PATH = C.PINNED_PATH;

module.exports = {
    _mk: function () {
        // 幂等：页面里只保留一个悬浮球。移动端插件重载 / 页面重绘时旧实例可能没走 onunload，
        // 旧球会残留在 body 里（新实例再建就会叠出多个球），先清掉所有不属于本实例的 .fqa-ball
        var stale = document.querySelectorAll(".fqa-ball");
        for (var i = 0; i < stale.length; i++) {
            if (stale[i] !== this._ball) stale[i].remove();
        }
        if (this._ball && this._ball.isConnected) return;
        if (this._ball) { this._ball.remove(); this._ball = null; }   // 引用还在但已脱离文档（body 重绘）→ 重建
        if (this._hideBall) return;
        var sz = SZ;
        var b = document.createElement("div");
        b.className = "fqa-ball";
        b.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20"><use xlink:href="#iconRiffCard"></use></svg>';

        var rad = Math.max(12, Math.round(sz * 0.36));
        var css = "position:fixed;z-index:" + BALL_Z + ";width:" + sz + "px;height:" + sz + "px;border-radius:" + rad + "px;display:flex;align-items:center;justify-content:center;cursor:default;user-select:none;-webkit-user-select:none;background:var(--b3-theme-primary,#4c6ef5);color:#fff;border:none;box-shadow:0 4px 8px 3px color-mix(in srgb, var(--b3-theme-primary,#4c6ef5) 30%, transparent),0 1px 3px rgba(0,0,0,0.24);opacity:1;right:" + this._er + "px;top:" + this._ey + "px";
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

        // 拖动中让面板按 rAF 实时跟随（翻边 / 换侧），松手后再精确落位
        function followPanel() {
            s._panelRaf = 0;
            if (s._panel && s._placeFilterPanel && !isMobile()) s._placeFilterPanel(s._panel);
        }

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
                if (s._panel && !s._panelRaf && !isMobile()) s._panelRaf = requestAnimationFrame(followPanel);
            }
        }
        function ed() {
            if (s._panelRaf) { cancelAnimationFrame(s._panelRaf); s._panelRaf = 0; }
            if (s._dragActive) {
                s._er = parseInt(b.style.right);
                s._ey = parseInt(b.style.top);
                b.style.transition = "";
                b.style.opacity = "1";
                b.style.borderRadius = b._fqaRad;
            }
            s._dragActive = false;
            // 面板开着时拖动悬浮球：松手后按新位置重排（上下翻转 / 左右避让）
            if (s._panel && s._placeFilterPanel && !isMobile()) s._placeFilterPanel(s._panel);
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
        this._showFilterPanel();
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
        if (this._panelRaf) { cancelAnimationFrame(this._panelRaf); this._panelRaf = 0; }
        if (this._panelResizeFn) {
            window.removeEventListener("resize", this._panelResizeFn);
            this._panelResizeFn = null;
        }
        if (this._panel) { this._panel.remove(); this._panel = null; }
        // 恢复悬浮球常规层级（打开面板时曾临时提到面板之上）
        if (this._ball && !isMobile()) this._ball.style.zIndex = String(BALL_Z);
    },

    /** 筛选面板「点击外部关闭」（延迟挂载，避免打开面板的这一次点击立刻把它关掉） */

    _bindOutsideClick: function (panel) {
        var self = this;
        this._unbindOutsideClick();
        this._outsideClickTimer = setTimeout(function() {
            self._outsideClickFn = function(e) {
                // 用派发时的 composedPath 判断是否点在面板内：列表点击后可能已重渲染，
                // e.target 被移出 DOM，此时 panel.contains(e.target) 会误判为「点了外面」而关面板
                //（弹窗里点笔记本箭头展不开就是这条导致的）
                var path = e.composedPath ? e.composedPath() : null;
                var inPanel, inBall;
                if (path && path.length) {
                    inPanel = path.indexOf(panel) >= 0;
                    inBall = !!(self._ball && path.indexOf(self._ball) >= 0);
                } else {
                    inPanel = panel.contains(e.target);
                    inBall = !!(self._ball && self._ball.contains(e.target));
                }
                if (!inPanel && !inBall) self._closePanel();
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
        // 把事件一并交给 fn：调用方要按「焦点在谁那边」决定 Esc 该不该关（右侧分屏时左边文档正开着）
        this._escFn = function(e) {
            if (e.key === "Escape") fn(e);
        };
        document.addEventListener("keydown", this._escFn);
    },

    /** 「我的点评」按钮的提示文案带上数量（点评存在内存 _notes 里，随插件启动加载） */
    _syncNotesBtn: function (root) {
        if (!root || !root.querySelector) return;
        var btn = root.querySelector(".fqa-panel-notes, .fqa-dock-notes");
        if (!btn) return;
        var n = Object.keys(this._notes || {}).length;
        btn.title = n > 0 ? ("我的点评（" + n + " 张）") : "我的点评";
    },

    // ==================== Dock 栏：闪卡筛选 ====================

    /** Dock 面板初始化：构建骨架 + 拉取数据 + 渲染默认页签 */

    _initDockPanel: async function (element) {
        var self = this;
        this._dock = {
            element: element,
            sets: [],
            sources: [],
            tags: [],
            flashTags: null,
            managed: null,
            pinned: { decks: [], docs: [], tags: [] },
            currentTab: this._filterTabOf(this._defaultTab)
        };
        element.classList.add("fqa-dock");
        element.innerHTML =
            '<div class="fqa-dock-head">' +
                this._wsHeaderHtml("闪卡筛选", "fqa-dock-title") +
                '<span class="fqa-dock-tools">' +
                    '<button class="fqa-dock-notes" title="我的点评">' +
                        '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>' +
                    '</button>' +
                    '<button class="fqa-dock-manage" title="闪卡管理"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M4 6h16v2H4zm0 5h16v2H4zm0 5h10v2H4z"/></svg></button>' +
                    '<button class="fqa-dock-refresh" title="刷新"><svg viewBox="0 0 24 24" width="14" height="14"><use xlink:href="#iconRefresh"></use></svg></button>' +
                '</span>' +
            '</div>' +
            '<div class="fqa-panel-tabs">' +
                '<button class="fqa-panel-tab" data-tab="deck">🗃️ 复习集</button>' +
                '<button class="fqa-panel-tab" data-tab="source">📄 文档</button>' +
                '<button class="fqa-panel-tab" data-tab="tag">🏷️ 标签</button>' +
            '</div>' +
            '<div class="fqa-tag-list"></div>' +
            '<div class="fqa-panel-foot">加载中…</div>';

        element.querySelector(".fqa-dock-refresh").addEventListener("click", function(e) {
            e.stopPropagation();
            self._refreshDock(true);
        });
        this._wsBindPill(element);

        var dockMg = element.querySelector(".fqa-dock-manage");
        if (dockMg) {
            dockMg.addEventListener("click", function(e) {
                e.stopPropagation();
                self.openManagePanel();
            });
        }

        // 「我的点评」按钮：与「闪卡管理」并列放在头栏（入口从列表里挪上来）
        var dockNotes = element.querySelector(".fqa-dock-notes");
        if (dockNotes) {
            dockNotes.addEventListener("click", function(e) {
                e.stopPropagation();
                self._openNoteList();
            });
        }
        this._syncNotesBtn(element);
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
                    self._renderFilterTab(element, tabName, self._dock, p);
                });
            });
        });

        await this._refreshDock(false);
    },

    /** 页签名归一化：兼容旧配置里的 "doc" 与旧称呼「来源」（= 现在的「文档」） */
    _filterTabOf: function (tab) {
        if (tab === "tag" || tab === "deck") return tab;
        return "source";
    },

    /** 刷新 Dock 数据（拉复习集 / 文档 / 标签 / 置顶，重渲染当前页签） */

    _refreshDock: async function (forceTags) {
        if (!this._dock) return;
        var element = this._dock.element;
        var foot = element.querySelector(".fqa-panel-foot");
        if (foot) foot.textContent = "加载中…";
        var pack;
        try {
            pack = await Promise.all([
                this._fetchReviewSets(!!forceTags),
                this._fetchSources(),
                this._fetchTags(!!forceTags),
                this._loadPinned(),
                this._v2ManagedCounts(),
                this._fetchFlashTags()
            ]);
        } catch (e) {
            // 数据层任何一环抛错都不能让 Dock 整块初始化失败（骨架先留着，让用户能点刷新）
            console.error("[FlashcardPC] Dock 数据加载失败:", e);
            if (foot) foot.textContent = "加载失败，点右上角刷新重试";
            return;
        }
        this._dock.sets = pack[0] || [];
        this._dock.sources = pack[1] || [];
        this._dock.tags = pack[2] || [];
        this._dock.pinned = pack[3] || { decks: [], docs: [], tags: [] };
        this._dock.managed = pack[4] || { suspended: 0, editLater: 0 };
        this._dock.flashTags = pack[5] || [];
        var start = this._filterTabOf(this._dock.currentTab);
        this._dock.currentTab = start;
        element.querySelectorAll(".fqa-panel-tab").forEach(function(t) {
            t.classList.toggle("is-active", t.getAttribute("data-tab") === start);
        });
        this._syncNotesBtn(element);
        this._renderFilterTab(element, start, this._dock, this._dock.pinned);
    },

    // ==================== 置顶文档 / 置顶标签（持久化到 pinned.json） ====================

    /** 读取置顶列表。返回 { decks: [id...], docs: [id...], tags: [name...] }（缺字段按空处理，兼容旧 pinned.json） */

    _loadPinned: async function () {
        function norm(o) {
            return {
                decks: (o && Array.isArray(o.decks)) ? o.decks.slice() : [],
                docs: (o && Array.isArray(o.docs)) ? o.docs.slice() : [],
                tags: (o && Array.isArray(o.tags)) ? o.tags.slice() : []
            };
        }
        if (this._pinned) { return norm(this._pinned); }
        try {
            // getFile 成功时直接返回文件内容（JSON 文件 → 解析后的对象）；
            // 文件不存在时返回 { code: 404, ... }
            var res = await fetchSyncPost("/api/file/getFile", { path: PINNED_PATH });
            if (res && res.code === 404) {
                this._pinned = { decks: [], docs: [], tags: [] };
                return norm(this._pinned);
            }
            var obj = res && res.data && typeof res.data === "object" ? res.data : res;
            if (obj && (Array.isArray(obj.docs) || Array.isArray(obj.tags) || Array.isArray(obj.decks))) {
                this._pinned = norm(obj);
                return norm(this._pinned);
            }
        } catch (e) {
            console.warn("[FlashcardPC] 读取置顶列表失败:", e);
        }
        this._pinned = { decks: [], docs: [], tags: [] };
        return norm(this._pinned);
    },

    /** 保存置顶列表到 pinned.json */

    _savePinned: async function (pinned) {
        this._pinned = {
            decks: (pinned && Array.isArray(pinned.decks)) ? pinned.decks.slice() : [],
            docs: (pinned && Array.isArray(pinned.docs)) ? pinned.docs.slice() : [],
            tags: (pinned && Array.isArray(pinned.tags)) ? pinned.tags.slice() : []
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

    /** 切换复习集置顶状态，返回保存后的完整置顶列表（调用方直接用于重渲染） */

    _togglePinDeck: async function (deckId) {
        var pinned = await this._loadPinned();
        var idx = pinned.decks.indexOf(deckId);
        if (idx >= 0) { pinned.decks.splice(idx, 1); }
        else { pinned.decks.unshift(deckId); }
        await this._savePinned(pinned);
        return pinned;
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
     * 「选择复习范围」面板定位（A+B 组合）：以悬浮球为锚点四向避让。
     * 1) 安全区：先扣除思源顶栏（#toolbar / 窗口标题栏覆盖区）与底栏（#status，含浮动状态栏），
     *    面板永远不会压到顶栏或底栏，上下左右至少留 10px。
     * 2) 左右并排（B）：球不在上下边缘、左右放得下且并排能明显多拿到高度（差额 ≥80px）时优先并排，
     *    垂直方向与球居中对齐并夹在内容区内，把窗口高度用满，不在球下方留一大截空白；
     * 3) 上下展开（A）：球靠上 / 靠下（并排多不出多少高度）或左右放不下时，放球正上方 / 正下方，
     *    右缘与球对齐，与球留 10px 间隙；四边都紧张时选空间大的一侧。
     * 高度策略（A 方案：内容自适应，长内容撑满）：去掉固定 520px 上限，
     * maxHeight = 当前方向的可用空间（离安全区边 10px、离球 10px）；内容少时自然收紧，
     * 内容多时撑满可用空间，仍超出则在列表内滚动。窗口缩放 / 重绘后重新计算。
     * 内容重绘（paint）、窗口缩放、拖动悬浮球后都会重新调用。
     */
    _placeFilterPanel: function (panel) {
        if (!panel) return;
        var GAP = 10, MARGIN = 10, MAXW = 360, V_FIT = 460;
        // 用布局视口（不含滚动条），避免 Windows 滚动条让面板多出几像素
        var de = typeof document !== "undefined" && document.documentElement;
        var vw = (de && de.clientWidth) || innerWidth;
        var vh = (de && de.clientHeight) || innerHeight;

        // 可用安全区：扣除思源顶栏与底栏（存在才扣，找不到元素时退回整个视口）
        var safeTop = 0, safeBottom = vh;
        try {
            var tb = document.getElementById ? document.getElementById("toolbar") : null;
            var tr = tb && tb.getBoundingClientRect ? tb.getBoundingClientRect() : null;
            if (tr && tr.height > 0 && tr.bottom > safeTop && tr.bottom < vh) safeTop = tr.bottom;
            var wco = typeof navigator !== "undefined" && navigator.windowControlsOverlay;
            if (wco && wco.visible && typeof wco.getTitlebarAreaRect === "function") {
                var wr = wco.getTitlebarAreaRect();
                if (wr && wr.height > 0 && wr.bottom > safeTop && wr.bottom < vh) safeTop = Math.max(safeTop, wr.bottom);
            }
            var sb = document.getElementById ? document.getElementById("status") : null;
            var sr = sb && sb.getBoundingClientRect ? sb.getBoundingClientRect() : null;
            // 底栏不论固定还是浮动（status--floating）都预留高度；隐藏（fn__none）时高度为 0 自动跳过
            if (sr && sr.height > 0 && sr.top > 0 && sr.top < safeBottom) safeBottom = sr.top;
        } catch (e) {}
        var topMin = safeTop + MARGIN, bottomMax = safeBottom - MARGIN;
        if (bottomMax - topMin < 40) { topMin = MARGIN; bottomMax = vh - MARGIN; }

        // 窗口比 380px 还窄时面板跟着收窄，保证左右各留 10px
        var PW = Math.max(160, Math.min(MAXW, vw - 2 * MARGIN));
        panel.style.width = Math.round(PW) + "px";

        // 先还原成自然高度量一次完整内容高度（同步读写，不触发绘制，不会闪）
        panel.style.maxHeight = "none";
        panel.style.top = "0px";
        panel.style.bottom = "auto";
        panel.style.left = "0px";
        panel.style.right = "auto";
        var natural = panel.offsetHeight || 0;

        var ball = this._ball;
        var raw = ball ? ball.getBoundingClientRect() : null;
        if (!raw || (!raw.width && !raw.height)) {
            // 兜底：没有球时贴右下（在底栏上方）
            panel.style.left = Math.max(MARGIN, vw - PW - MARGIN) + "px";
            panel.style.bottom = Math.max(MARGIN, vh - bottomMax) + "px";
            panel.style.top = "auto";
            panel.style.maxHeight = Math.max(0, bottomMax - topMin) + "px";
            if (panel.dataset) panel.dataset.anchor = "corner";
            return;
        }
        // 悬浮球悬停 / 按下会缩放（1.12 / 0.92），用「中心点 + 未缩放尺寸」还原真实占位框，
        // 否则会按放大后的 rect 算间距，鼠标移开后面板与球错位 2~3px
        var bw = ball.offsetWidth || SZ;
        var bh = ball.offsetHeight || SZ;
        var cx = raw.left + raw.width / 2, cy = raw.top + raw.height / 2;
        var br = { left: cx - bw / 2, right: cx + bw / 2, top: cy - bh / 2, bottom: cy + bh / 2 };

        var spaceUp = Math.max(0, br.top - GAP - topMin);            // 面板向上可用高度
        var spaceDown = Math.max(0, bottomMax - br.bottom - GAP);    // 向下
        var spaceLeft = Math.max(0, br.left - GAP - MARGIN);         // 向左可用宽度
        var spaceRight = Math.max(0, vw - br.right - GAP - MARGIN);  // 向右
        var vEx = Math.max(spaceUp, spaceDown);
        var vDir = spaceUp >= spaceDown ? "up" : "down";
        var hEx = Math.max(spaceLeft, spaceRight);
        var hDir = spaceLeft >= spaceRight ? "left" : "right";
        var canH = hEx >= PW;
        var sideAvail = Math.max(0, bottomMax - topMin);             // 并排时的满内容区高度

        // 方向只看球的位置与窗口尺寸（不随标签数量变化，加载前后不会来回跳边）：
        // 球不在上下边缘时，并排能比上下多拿 ≥80px 高度 → B（把内容窗口高度用满，避免下方留大片空白）；
        // 球靠上 / 靠下（并排多不了多少）→ A 上下展开；其余按可用空间择优。
        var dir;
        if (canH && sideAvail - vEx >= 80) dir = hDir;
        else if (vEx >= V_FIT) dir = vDir;
        else if (canH && sideAvail > vEx) dir = hDir;
        else if (vEx >= 260) dir = vDir;
        else if (canH) dir = hDir;
        else dir = vEx >= 0 ? vDir : hDir;
        if (panel.dataset) panel.dataset.anchor = dir;

        if (dir === "up" || dir === "down") {
            // A：右缘对齐球右缘，再夹进窗口内
            var left = br.right - PW;
            if (left + PW > vw - MARGIN) left = vw - MARGIN - PW;
            if (left < MARGIN) left = MARGIN;
            panel.style.left = Math.round(left) + "px";
            panel.style.right = "auto";
            if (dir === "up") {
                panel.style.bottom = Math.round(vh - (br.top - GAP)) + "px";
                panel.style.top = "auto";
                panel.style.maxHeight = Math.max(0, spaceUp) + "px";
            } else {
                panel.style.top = Math.round(br.bottom + GAP) + "px";
                panel.style.bottom = "auto";
                panel.style.maxHeight = Math.max(0, spaceDown) + "px";
            }
        } else {
            // B：放在球左侧 / 右侧，垂直方向与球居中对齐（并夹在安全区内）
            var lft = dir === "left" ? (br.left - GAP - PW) : (br.right + GAP);
            if (lft < MARGIN) lft = MARGIN;
            if (lft + PW > vw - MARGIN) lft = vw - MARGIN - PW;
            if (lft < MARGIN) lft = MARGIN;
            var availH = sideAvail;
            var h = Math.min(availH, Math.max(0, natural || availH));
            var top = cy - h / 2;
            if (top + h > bottomMax) top = bottomMax - h;
            if (top < topMin) top = topMin;
            panel.style.left = Math.round(lft) + "px";
            panel.style.right = "auto";
            panel.style.top = Math.round(top) + "px";
            panel.style.bottom = "auto";
            panel.style.maxHeight = Math.round(h) + "px";
        }
    },

    /**
     * 选择复习范围面板：可在「文档」与「标签」两页之间切换。
     * 文档页按笔记本 → 文档两级展示（支持整本复习、展开文档、置顶排序）；
     * 标签页分闪卡标签 / 笔记标签，点一项即复习该范围。复习集仍只在 Dock「闪卡筛选」里选。
     */

    _showFilterPanel: async function () {
        var self = this;
        this._closePanel();
        var startTab = this._defaultTab === "source" ? "source" : "tag";
        this._panelTab = startTab;
        var data = { tags: null, flashTags: null, sources: null };
        this._srcExpanded = {};   // 展开状态只在本面板生命周期内有效

        var panel = document.createElement("div");
        panel.className = "fqa-panel" + (isMobile() ? " fqa-panel--fullscreen" : "");
        panel.innerHTML =
            '<div class="fqa-panel-head">' +
                this._wsHeaderHtml("选择复习范围", "fqa-panel-title") +
                '<div class="fqa-panel-tools">' +
                    '<button class="fqa-panel-notes" title="我的点评">' +
                        '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>' +
                    '</button>' +
                    '<button class="fqa-panel-manage" title="闪卡管理">' +
                        '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M3 3h18v3H3zm0 7.5h18v3H3zm0 7.5h12v3H3z"/></svg>' +
                    '</button>' +
                    '<button class="fqa-panel-close" title="关闭" aria-label="关闭">' +
                        '<svg viewBox="2.7 2.7 18.6 18.6" width="24" height="24" aria-hidden="true"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>' +
                    '</button>' +
                '</div>' +
            '</div>' +
            '<div class="fqa-panel-tabs">' +
                '<button class="fqa-panel-tab' + (startTab === "source" ? " is-active" : "") + '" data-tab="source">📄 文档</button>' +
                '<button class="fqa-panel-tab' + (startTab === "tag" ? " is-active" : "") + '" data-tab="tag">🏷️ 标签</button>' +
            '</div>' +
            '<div class="fqa-tag-list"></div>' +
            '<div class="fqa-panel-foot">加载中…</div>';

        document.body.appendChild(panel);
        this._panel = panel;
        if (!isMobile()) {
            this._placeFilterPanel(panel);
            if (this._ball) this._ball.style.zIndex = "1031";   // 面板打开期间：球浮在面板（1030）之上
            var selfPanel = panel;
            this._panelResizeFn = function () {
                if (self._panel === selfPanel) self._placeFilterPanel(selfPanel);
            };
            window.addEventListener("resize", this._panelResizeFn);
        }
        this._syncNotesBtn(panel);
        this._wsBindPill(panel);

        panel.querySelector(".fqa-panel-close").addEventListener("click", function(e) {
            e.stopPropagation();
            self._closePanel();
        });

        var mgBtn = panel.querySelector(".fqa-panel-manage");
        if (mgBtn) {
            mgBtn.addEventListener("click", function(e) {
                e.stopPropagation();
                self._closePanel();
                self.openManagePanel();
            });
        }

        // 「我的点评」按钮：头栏里与「闪卡管理」并列（原列表入口已移除）
        var notesBtn = panel.querySelector(".fqa-panel-notes");
        if (notesBtn) {
            notesBtn.addEventListener("click", function(e) {
                e.stopPropagation();
                self._closePanel();
                self._openNoteList();
            });
        }

        panel.querySelectorAll(".fqa-panel-tab").forEach(function(tabBtn) {
            tabBtn.addEventListener("click", function(e) {
                e.stopPropagation();
                var tn = tabBtn.getAttribute("data-tab");
                if (!tn || tn === self._panelTab) return;
                self._panelTab = tn;
                panel.querySelectorAll(".fqa-panel-tab").forEach(function(t) {
                    t.classList.toggle("is-active", t === tabBtn);
                });
                var tabList = panel.querySelector(".fqa-tag-list");
                if (tabList) tabList.scrollTop = 0;   // 切页签回到列表顶部
                self._renderFilterTab(panel, tn, data, self._panelPinned || null);
            });
        });

        this._renderFilterTab(panel, startTab, data, null);
        this._bindOutsideClick(panel);
        this._bindEsc(function() { self._closePanel(); });

        var tagsP = this._fetchTags();
        var srcP = this._fetchSources();
        var pinP = this._loadPinned();
        var mgP = this._v2ManagedCounts();
        var flashP = this._fetchFlashTags();

        // 谁先回来先画，避免一个慢接口卡住整个面板（按当前激活页签绘制）
        function paint() {
            if (self._panel !== panel) return;
            self._renderFilterTab(panel, self._panelTab || startTab, data, self._panelPinned || null);
            // _renderFilterTab 内部会对悬浮面板重新定位（内容到位后按真实高度重排）
        }

        pinP.then(function (p) { self._panelPinned = p; paint(); }).catch(function () { /* 用空置顶 */ });
        mgP.then(function (v) { data.managed = v; paint(); }).catch(function () { /* 入口不显示 */ });
        srcP.then(function (v) { data.sources = v || []; paint(); }).catch(function () { data.sources = []; paint(); });
        flashP.then(function (v) { data.flashTags = v || []; paint(); })
            .catch(function () { data.flashTags = []; paint(); });
        tagsP.then(function (v) { data.tags = v || []; paint(); }).catch(function () { data.tags = []; paint(); });
    },

    /** 渲染指定页签的列表（data = {sets, sources, tags}） */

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

    _renderFilterTab: function (panel, tabName, data, pinned) {
        var self = this;
        var list = panel.querySelector(".fqa-tag-list");
        var foot = panel.querySelector(".fqa-panel-foot");
        if (!list) return;

        // 密度变体：card = 分组卡片（带进度条）/ compact = C-lite（压扁、去进度条）
        if (panel.classList) {
            panel.classList.toggle("fqa-density-compact", (this._listDensity || "card") === "compact");
        }

        data = data || {};
        pinned = pinned || { decks: [], docs: [], tags: [] };
        this._srcExpanded = this._srcExpanded || {};

        var pack = this._filterBodyHtml(tabName, data, pinned);
        var managedHtml = this._managedEntryHtml(data.managed);
        var allHtml = "";
        // 悬浮面板「全部闪卡复习」只在标签页补在顶部；文档页的「全部闪卡」卡片由 _sourceBody 自带，避免重复
        if (panel.classList && panel.classList.contains("fqa-panel") && tabName === "tag") {
            allHtml = '<div class="fqa-card is-plain fqa-all-review" data-kind="all" data-name="全部闪卡复习">' +
                '<div class="fqa-card-head"><span class="fqa-card-name">全部闪卡复习</span></div></div>';
        }
        // 同一页签内重绘（展开 / 收起 / 置顶）保持滚动位置；换页签回到顶部
        var tabChanged = panel._fqaLastTab && panel._fqaLastTab !== tabName;
        panel._fqaLastTab = tabName;
        var keepScroll = tabChanged ? 0 : list.scrollTop;
        list.innerHTML = allHtml + managedHtml + pack.html;
        list.scrollTop = keepScroll;
        foot.textContent = pack.foot;
        // 悬浮面板的每一次重绘（置顶 / 展开 / 排序 / 刷新）都按新高度重新定位，避免停在旧位置
        if (panel === this._panel && !isMobile()) this._placeFilterPanel(panel);
        if (!pack.bind) return;

        // 统一事件委托：列表元素是复用的，逐个 addEventListener 会在每次重渲染后累积
        list.onclick = function (e) {
            // 长按拖动结束后浏览器还会补一次 click，吃掉以免松手就打开复习
            if (list._fqaEatClick) {
                list._fqaEatClick = false;
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            var t = e.target;
            if (!t || !t.closest) return;

            // 「已暂停 / 待编辑」入口（也是 .fqa-card，所以要排在卡片判定之前）
            var mgEl = t.closest(".fqa-managed-entry");
            if (mgEl) {
                e.stopPropagation();
                self._openManagedList(mgEl.dataset.managed);
                return;
            }

            // 「＋ 新建复习集」操作条
            var newEl = t.closest("[data-deck-act='new']");
            if (newEl) {
                e.stopPropagation();
                self._openDeckCreate(panel, tabName, data, pinned);
                return;
            }

            // 标签分组标题右侧的「管理」：改名 / 删除 / 新建闪卡标签。
            // 面板不关，删完就地刷新当前页签，关掉对话框还能接着选复习范围。
            var mgrEl = t.closest("[data-ftag-mgr]");
            if (mgrEl) {
                e.stopPropagation();
                self._openTagManager(function () {
                    self._fetchFlashTags().then(function (v) {
                        data.flashTags = v || [];
                        if (self._panel === panel) {
                            self._renderFilterTab(panel, tabName, data, self._panelPinned || null);
                        }
                    }).catch(function () { /* 刷新失败保留旧列表 */ });
                });
                return;
            }

            // 复习集卡片的 ⋯（改名 / 加卡 / 删除）——必须在卡片判定之前
            var moreEl = t.closest(".fqa-card-more");
            if (moreEl) {
                e.stopPropagation();
                var setId = moreEl.getAttribute("data-deck-more");
                var hitSet = null;
                (data.sets || []).forEach(function (s) { if (s.id === setId) hitSet = s; });
                if (hitSet) self._openDeckManage(hitSet, panel, tabName, data, pinned);
                return;
            }

            var pinEl = t.closest(".fqa-pin-btn");
            if (pinEl && pinEl.dataset.key) {
                e.stopPropagation();
                var key = pinEl.dataset.key;
                var kind = pinEl.dataset.pin;
                var job = kind === "deck" ? self._togglePinDeck(key)
                    : (kind === "tag" ? self._togglePinTag(key) : self._togglePinDoc(key));
                job.then(function (p) {
                    if (self._panel === panel) { self._panelPinned = p; }
                    else if (self._dock) { self._dock.pinned = p; }
                    self._renderFilterTab(panel, tabName, data, p);
                });
                return;
            }

            var subEl = t.closest(".fqa-card-item");
            if (subEl) {
                e.stopPropagation();
                if (subEl.dataset.doc) {
                    self._closePanel();
                    self._reopenReview("doc", subEl.dataset.doc, subEl.dataset.name || subEl.dataset.doc);
                }
                return;
            }

            // 笔记本卡片的「整本复习」悬停胶囊：整本复习（以前是展开层里的第一行）
            // 必须排在 .fqa-card 判定之前，否则会顺带触发"展开/收起"
            var rvEl = t.closest(".fqa-card-rv");
            if (rvEl) {
                e.stopPropagation();
                var rvCard = rvEl.closest(".fqa-card");
                if (rvCard && rvCard.dataset.id) {
                    self._closePanel();
                    self._pickNotebook({ id: rvCard.dataset.id, name: rvCard.dataset.name });
                }
                return;
            }

            var cardEl = t.closest(".fqa-card");
            if (!cardEl) return;
            var k = cardEl.dataset.kind;
            if (k === "all") {
                self._closePanel();
                if (isMobile()) { self._openAllNative(); }
                else { self._openTabReview("all", "", "全部闪卡"); }
            } else if (k === "set") {
                self._closePanel();
                self._reopenReview("deck", cardEl.dataset.id, cardEl.dataset.name);
            } else if (k === "tag") {
                self._closePanel();
                self._openTagReview(cardEl.dataset.name);
            } else if (k === "ftag") {
                // 闪卡标签：按 tagID 直接筛卡（卡上或卡源上挂了都算）
                self._closePanel();
                self._reopenReview("ftag", cardEl.dataset.id, cardEl.dataset.name);
            } else if (k === "nb") {
                if (cardEl.dataset.drill === "1") {
                    e.stopPropagation();
                    self._srcExpanded[cardEl.dataset.id] = !self._srcExpanded[cardEl.dataset.id];
                    self._renderFilterTab(panel, tabName, data, pinned);
                } else {
                    // 旧内核没有文档层：点卡片直接复习整本
                    self._closePanel();
                    self._pickNotebook({ id: cardEl.dataset.id, name: cardEl.dataset.name });
                }
            }
        };

        var keys = tabName === "tag" ? pinned.tags : (tabName === "deck" ? pinned.decks : pinned.docs);
        this._bindDragSort(list, keys, function (orderedKeys) {
            if (tabName === "tag") { pinned.tags = orderedKeys; }
            else if (tabName === "deck") { pinned.decks = orderedKeys; }
            else { pinned.docs = orderedKeys; }
            self._savePinned(pinned).then(function () {
                self._renderFilterTab(panel, tabName, data, pinned);
            });
        });
    },

    /** 「已暂停 / 待编辑」入口（有数量才出现）：这两类内容不进复习队列，必须单独给入口
     *  （「我的点评」已挪到面板头栏做成按钮，不再占列表行） */
    _managedEntryHtml: function (managed) {
        var out = "";
        if (managed) {
            if (managed.suspended > 0) {
                out += '<div class="fqa-card is-plain fqa-managed-entry" data-managed="suspended">' +
                    '<div class="fqa-card-head">' +
                        '<span class="fqa-card-ico">⏸</span>' +
                        '<span class="fqa-card-name">已暂停的卡片</span>' +
                        '<span class="fqa-card-num"><b>' + managed.suspended + '</b> 张</span>' +
                    '</div></div>';
            }
            if (managed.editLater > 0) {
                out += '<div class="fqa-card is-plain fqa-managed-entry" data-managed="editLater">' +
                    '<div class="fqa-card-head">' +
                        '<span class="fqa-card-ico">✎</span>' +
                        '<span class="fqa-card-name">待编辑的卡片</span>' +
                        '<span class="fqa-card-num"><b>' + managed.editLater + '</b> 张</span>' +
                    '</div></div>';
            }
        }
        return out;
    },

    /** 页签 → {html, foot, bind}。html 为空且 bind=false 表示还在加载或确实没内容 */
    _filterBodyHtml: function (tabName, data, pinned) {
        if (tabName === "tag") return this._tagBody(data, pinned);
        if (tabName === "deck") return this._deckBody(data, pinned);
        return this._sourceBody(data, pinned);
    },

    /** 置顶项排前并保持置顶顺序，其余保持原序 */
    _orderByPin: function (arr, field, pinArr) {
        var head = [], rest = [];
        (arr || []).forEach(function (x) {
            if (pinArr.indexOf(x[field]) >= 0) { head.push(x); } else { rest.push(x); }
        });
        head.sort(function (a, b) { return pinArr.indexOf(a[field]) - pinArr.indexOf(b[field]); });
        return head.concat(rest);
    },

    /**
     * 一张卡片（方案 C）。o:
     *   kind=all|set|tag|nb；id/name/icon
     *   cards/due → 「到期 / 总量」+ 进度条宽度
     *   plain     → 轻卡片（全部闪卡、标签：无进度条、无底色区分）
     *   frame     → 色框卡（笔记本 / 复习集）：2px 主色边 + 铺满主色的顶栏，
     *               不带进度条，展开层是框内的扁平行（与「标签」页签的组卡同一种样式）
     *   bar       → 是否画进度条
     *   key/pinKind/isPin → 置顶与拖动排序
     *   open/drill/items  → 展开层（items: {icon,name,due,doc?}）
     *   rv        → 头栏挂「整本复习」悬停胶囊（笔记本卡片用，点它 = 复习整本）
     */
    _cardHtml: function (o) {
        var cards = o.cards || 0;
        var due = o.due || 0;
        var pct = cards > 0 ? Math.round(Math.min(1, due / cards) * 100) : 0;
        var cls = "fqa-card";
        if (o.plain) cls += " is-plain";
        if (o.frame) cls += " is-frame";
        if (o.isPin) cls += " is-pinned";
        if (o.open) cls += " is-open";
        if (o.rv) cls += " has-rv";

        var attrs = ' data-kind="' + o.kind + '"';
        // 色框卡：每张卡按名字取一个颜色（--fc-base），亮色直接用，暗色在 CSS 里压暗
        if (o.frame) {
            attrs += ' style="--fc-base:' + (o.tone || this._cardColor(o.name)) + '"';
        }
        if (o.id) attrs += ' data-id="' + this._esc(o.id) + '"';
        attrs += ' data-name="' + this._esc(o.name) + '"';
        if (o.drill) attrs += ' data-drill="1"';
        if (o.key) attrs += ' data-key="' + this._esc(o.key) + '"';

        var num = cards > 0 ? '<b>' + due + '</b> / ' + cards : (due > 0 ? '<b>' + due + '</b>' : "");
        var badgeHtml = o.badge
            ? '<span class="fqa-card-badge">' + this._esc(o.badge) + '</span>'
            : "";
        var moreHtml = o.more
            ? '<span class="fqa-card-more" data-deck-more="' + this._esc(o.key) + '" title="' +
              this._esc(o.moreTitle || "改名 / 加卡 / 删除") + '">⋯</span>'
            : "";
        // 「整本复习」悬停胶囊：平时藏起来，鼠标移到卡片上才顶替数字出现（触屏常显为纯图标）
        var rvHtml = o.rv
            ? '<span class="fqa-card-rv" data-rv="1" title="' +
              this._esc("整本复习 · " + due + " 张到期") + '">' +
                '<svg viewBox="0 0 24 24" width="14" height="14"><use xlink:href="#iconRiffCard"></use></svg>' +
                '<span class="fqa-card-rv-tx">整本复习</span>' +
                (due > 0 ? '<em>' + due + '</em>' : "") +
              '</span>'
            : "";
        var pinHtml = o.pinKind
            ? '<span class="fqa-pin-btn' + (o.isPin ? " is-pinned" : "") + '" data-pin="' + o.pinKind +
              '" data-key="' + this._esc(o.key) + '" title="' + (o.isPin ? "取消置顶" : "置顶") + '">📌</span>'
            : "";

        var html = '<div class="' + cls + '"' + attrs + '>' +
            '<div class="fqa-card-head">' +
                '<span class="fqa-card-ico"' + (o.drill ? ' title="' + (o.open ? "收起文档" : "展开文档") + '"' : '') + '>' + (o.icon || "") + '</span>' +
                '<span class="fqa-card-name" title="' + this._esc(o.name) + '">' + this._esc(o.name) + '</span>' +
                badgeHtml + '<span class="fqa-card-num">' + num + '</span>' + rvHtml + moreHtml + pinHtml +
            '</div>';

        if (o.bar && !o.plain && !o.frame && cards > 0) {
            html += '<div class="fqa-card-bar"><i style="width:' + pct + '%"></i></div>';
        }
        // 复习集的每日上限（只读展示）；注意它对插件自身不生效，所以带悬停说明避免误导。
        // 色框卡（frame）折叠时顶栏只有一行，这段小字挪到展开层末尾，免得撑高折叠态。
        var policyHtml = "";
        if (o.policy) {
            var hint = o.policyHint || "";
            policyHtml = '<div class="fqa-card-policy"' + (hint ? ' title="' + this._esc(hint) + '"' : "") + '>' +
                this._esc(o.policy) + '</div>';
        }
        if (policyHtml && !o.frame) html += policyHtml;

        if (o.open && o.items && o.items.length) {
            html += '<div class="fqa-card-items">' + o.items.map(function (it) {
                var a = ' data-name="' + this._esc(it.name) + '"';
                if (it.doc) { a += ' data-doc="' + this._esc(it.doc) + '"'; }
                return '<div class="fqa-card-item"' + a + '>' +
                    '<span class="fqa-card-item-ico">' + (it.icon || "") + '</span>' +
                    '<span class="fqa-card-item-nm" title="' + this._esc(it.name) + '">' + this._esc(it.name) + '</span>' +
                    '<em>' + (it.due || 0) + '</em></div>';
            }, this).join("") + '</div>';
        }
        if (o.frame && o.open && policyHtml) html += policyHtml;
        return html + '</div>';
    },

    /**
     * 标签页签的一组：整组一张色框卡片，顶栏铺满该组的颜色，数字在右侧。
     * tone = "flash"（主色）| "note"（琥珀）。行仍是 .fqa-card，样式由 .fqa-gcard 收成扁平行。
     */
    _tagGroup: function (tone, label, count, body, hint, action) {
        return '<section class="fqa-gcard fqa-gcard--' + tone + '">' +
            '<div class="fqa-gcard-head">' +
                '<i class="fqa-gcard-dot" aria-hidden="true"></i>' +
                '<span class="fqa-gcard-name">' + label + '</span>' +
                (action || "") +
                (hint ? '<span class="fqa-gcard-hint">' + hint + '</span>' : "") +
                '<span class="fqa-gcard-count">' + count + '</span>' +
            '</div>' +
            '<div class="fqa-gcard-body">' + (body || "") + '</div>' +
        '</section>';
    },

    /** 「闪卡标签」顶栏上的入口：打开闪卡标签管理（改名 / 删除 / 新建） */
    _tagMgrBtn: function () {
        return '<button class="fqa-group-mgr" data-ftag-mgr="1" title="管理闪卡标签（改名 / 删除 / 新建）">管理</button>';
    },

    /** 闪卡标签配色盘：按名字取色，同一个标签每次打开都是同一个颜色。
     *  刻意不放正红——正红在本插件里是「遗忘 / 危险」的语义（评分键、删除键）。 */
    _TAG_COLORS: ["#4c6ef5", "#f2994a", "#4a9d5f", "#9b6bdf", "#3f9fb5", "#c86aa8"],

    _tagColor: function (name) {
        var s = String(name || "");
        var h = 0;
        for (var i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) % 100003; }
        return this._TAG_COLORS[h % this._TAG_COLORS.length];
    },

    /** 笔记本 / 复习集的卡片色盘：按名字取色，同一本每次打开都是同一个颜色。
     *  八个色相彼此拉开（靛蓝 / 橙 / 绿 / 紫 / 青 / 玫红 / 橄榄 / 陶土），都压到 700 级亮度，
     *  白字压得住；刻意避开正红——正红在插件里是「遗忘 / 危险」的语义。 */
    _CARD_COLORS: ["#3b5bdb", "#c2610a", "#2f7d4a", "#8a3fa8",
                   "#1f7484", "#b04a72", "#37474f", "#a1502f"],

    _cardColor: function (name) {
        var s = String(name || "");
        var h = 0;
        for (var i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) % 100003; }
        return this._CARD_COLORS[h % this._CARD_COLORS.length];
    },

    /** 同一个列表里挑一个还没被用掉的卡片色：先按名字取，撞色就顺着色盘往后挪一格。
     *  used 由调用方的渲染循环带着，每次重渲染重置，所以「顺序不变 = 颜色不变」。 */
    _pickCardColor: function (name, used) {
        var base = this._cardColor(name);
        var i = this._CARD_COLORS.indexOf(base);
        for (var k = 0; k < this._CARD_COLORS.length; k++) {
            var c = this._CARD_COLORS[(i + k) % this._CARD_COLORS.length];
            if (!used[c]) { used[c] = 1; return c; }
        }
        return base;
    },

    /** 闪卡标签的行图标：思源 iconTag 轮廓 + 按名字取色（16px，落在 .fqa-card-ico 的 22px 槽里） */
    _tagGlyph: function (name) {
        return '<svg class="fqa-tag-glyph" viewBox="0 0 24 24" width="16" height="16" ' +
            'style="color:' + this._tagColor(name) + '" aria-hidden="true">' +
            '<use xlink:href="#iconTag"></use></svg>';
    },

    /**
     * 标签页签 = 两个色框分组：
     *   ① 闪卡标签（挂在卡/卡源上，只在闪卡体系内，主色）
     *   ② 笔记标签（文档上的 #标签#，思源全局可见，琥珀）
     * 行首图标仍按标签名取色；分组色固定，不跟单个标签走。
     */
    _tagBody: function (data, pinned) {
        var self = this;
        var note = data.tags;
        var flash = data.flashTags;
        if (note == null && flash == null) {
            // 加载中也要先给「管理」入口：标签为 0 时唯一的出路就是从这儿新建
            return {
                html: this._tagGroup("flash", "闪卡标签", 0,
                    '<div class="fqa-group-empty">加载中…</div>', "", this._tagMgrBtn()),
                foot: "加载标签统计中…",
                bind: true
            };
        }
        if ((!note || !note.length) && (!flash || !flash.length)) {
            return {
                html: this._tagGroup("flash", "闪卡标签", 0,
                    '<div class="fqa-group-empty">还没有闪卡标签 · 点标题上的「管理」新建</div>',
                    "", this._tagMgrBtn()),
                foot: "没有可用的标签",
                bind: true
            };
        }

        var flashBody = "";
        if (flash == null) {
            flashBody = '<div class="fqa-group-empty">加载中…</div>';
        } else if (!flash.length) {
            flashBody = '<div class="fqa-group-empty">还没有闪卡标签 · 复习页「更多 → 标签」里新建</div>';
        } else {
            var ordFAll = this._orderByPin(flash, "key", pinned.tags);
            var ordF = ordFAll.filter(function (t) { return !self._hideZeroDue || (t.due || 0) > 0; });
            if (!ordF.length) {
                flashBody = '<div class="fqa-group-empty">' + ordFAll.length + ' 个闪卡标签都没有到期卡（已按设置隐藏）</div>';
            } else {
                flashBody = ordF.map(function (t) {
                    return self._cardHtml({
                        kind: "ftag", id: t.id, name: t.name, icon: self._tagGlyph(t.name),
                        cards: t.cards || 0, due: t.due || 0, plain: true,
                        key: t.key, pinKind: "tag", isPin: pinned.tags.indexOf(t.key) >= 0
                    });
                }).join("");
            }
        }

        var noteBody = "";
        if (note == null) {
            noteBody = '<div class="fqa-group-empty">加载中…</div>';
        } else if (!note.length) {
            noteBody = '<div class="fqa-group-empty">文档里还没有 #标签#</div>';
        } else {
            var ordNAll = this._orderByPin(note, "name", pinned.tags);
            var ordN = ordNAll.filter(function (t) { return !self._hideZeroDue || (t.due || 0) > 0; });
            if (!ordN.length) {
                noteBody = '<div class="fqa-group-empty">' + ordNAll.length + ' 个笔记标签都没有到期卡（已按设置隐藏）</div>';
            } else {
                noteBody = ordN.map(function (t) {
                    return self._cardHtml({
                        kind: "tag", id: t.name, name: t.name, icon: "🏷️",
                        cards: t.count || 0, due: t.due || 0, plain: true,
                        key: t.name, pinKind: "tag", isPin: pinned.tags.indexOf(t.name) >= 0
                    });
                }).join("");
            }
        }

        var html = this._tagGroup("flash", "闪卡标签", flash ? flash.length : 0, flashBody, "", this._tagMgrBtn()) +
            this._tagGroup("note", "笔记标签", note ? note.length : 0, noteBody, "文档里的 #标签#");

        return {
            html: html,
            foot: "闪卡 " + (flash ? flash.length : 0) + " 个 · 笔记 " + (note ? note.length : 0) +
                " 个（📌 可置顶，" + (isMobile() ? "长按置顶项拖动排序" : "置顶项可拖动排序") + "）",
            bind: true
        };
    },

    /** 复习集页签。sets 里带 legacy:true 的是旧内核卡包（只读，不能建也不能改） */
    _deckBody: function (data, pinned) {
        var self = this;
        var sets = data.sets;
        if (sets == null) return { html: "", foot: "加载复习集…", bind: false };
        var sumCards = 0, sumDue = 0;
        (sets || []).forEach(function (s) { sumCards += s.cards || 0; sumDue += s.due || 0; });
        // 「全部闪卡」要去重：一张卡可以同时属于多个集合，直接累加会把同一张卡算两次。
        // 去重口径由来源页签顺带算出（data.sources.__unique / 各项 due 之和），没到就先用集合之和顶着。
        var hasUnique = !!(data.sources && typeof data.sources.__unique === "number");
        var total = hasUnique ? data.sources.__unique : sumCards;
        var dueTotal = hasUnique
            ? data.sources.reduce(function (a, x) { return a + (x.due || 0); }, 0)
            : sumDue;
        var canManage = !(sets[0] && sets[0].legacy);

        var html = this._cardHtml({
            kind: "all", icon: "🗂️", name: "全部闪卡", cards: total, due: dueTotal, plain: true
        });
        if (canManage) {
            html += '<div class="fqa-deck-actions">' +
                '<button class="fqa-deck-new" data-deck-act="new">＋ 新建复习集</button>' +
            '</div>';
        }
        var ordered = this._orderByPin(sets || [], "id", pinned.decks);
        // 空集合始终显示：刚从「新建」出来的集合 due=0，若被"隐藏无到期"规则吃掉就找不到入口了
        var shown = ordered.filter(function (s) {
            return !self._hideZeroDue || (s.due || 0) > 0 || !(s.cards > 0);
        });
        var usedTone = {};
        shown.forEach(function (s) {
            // 色框卡的顶栏只有一行，每日上限不再占位置：挂到 ⋯ 的悬停提示里，改它仍在 ⋯ 的管理框
            var policy = "";
            if (s.newLimit || s.reviewLimit) {
                policy = "每日上限：新卡 " + (s.newLimit || 0) + " · 复习 " + (s.reviewLimit || 0);
            }
            html += self._cardHtml({
                kind: "set", id: s.id, name: s.name, icon: "🗃️",
                cards: s.cards || 0, due: s.due || 0, frame: true,
                tone: self._pickCardColor(s.name, usedTone),
                badge: s.legacy ? "只读" : "",
                more: canManage && !s.legacy,
                moreTitle: policy ? ("改名 / 加卡 / 删除 · " + policy) : "",
                key: s.id, pinKind: "deck", isPin: pinned.decks.indexOf(s.id) >= 0
            });
        });
        if (!shown.length && ordered.length) {
            html += '<div class="fqa-group-empty">' + ordered.length + ' 个复习集都没有到期卡（已按设置隐藏）</div>';
        }
        return {
            html: html,
            foot: "共 " + (sets || []).length + " 个复习集" +
                (canManage ? " · 点 ⋯ 可改名 / 加卡" : "") +
                (this._hideZeroDue ? "，仅显示有到期的" : " · 📌 " + (isMobile() ? "长按置顶项拖动排序" : "置顶可拖动排序")),
            bind: true
        };
    },

    /**
     * 复习集增删改之后重画当前页签。
     * 必须清 V2 卡缓存：_v2AllCards 有 30s 缓存，不清的话来源/标签页签仍按旧归属算卡数。
     */
    _reloadDeck: function (panel, tabName, data, pinned) {
        var self = this;
        this._invalidateV2Cards();
        return this._fetchReviewSets(true).then(function (sets) {
            data.sets = sets || [];
            return Promise.all([self._fetchSources(), self._fetchTags(true)]);
        }).then(function (arr) {
            data.sources = arr[0] || [];
            data.tags = arr[1] || [];
            if (panel === self._panel) { self._panelPinned = pinned; }
            else if (self._dock && panel === self._dock.element) { self._dock.pinned = pinned; }
            self._renderFilterTab(panel, tabName, data, pinned);
        }, function () {
            showMessage("刷新复习集失败", 3000);
        });
    },

    /** 新建复习集 */
    _openDeckCreate: function (panel, tabName, data, pinned) {
        var self = this;
        var dlg;
        try {
            dlg = new Dialog({
                title: "新建复习集",
                width: isMobile() ? "92vw" : "420px",
                content: '<div class="b3-dialog__content">' +
                    '<label class="b3-label"><div class="b3-label__text">名称</div>' +
                    '<input class="b3-text-field fn__block" id="fqa-set-name" maxlength="60" placeholder="如：英语语料 / 专业课 / 工作复盘"></label>' +
                    '<div class="fqa-deck-tip">建好后点这个集合的 ⋯ →「添加卡片」，把卡按文档 / 笔记本 / 标签批量放进来。</div>' +
                    '</div><div class="b3-dialog__action">' +
                    '<button class="b3-button b3-button--cancel" id="fqa-set-cancel">取消</button><div class="fn__space"></div>' +
                    '<button class="b3-button b3-button--text" id="fqa-set-ok">新建</button>' +
                    '</div>'
            });
            dlg.element.classList.add("fqa-dialog");
        } catch (e) { showMessage("无法打开对话框", 2000); return; }

        var nameEl = dlg.element.querySelector("#fqa-set-name");
        var okBtn = dlg.element.querySelector("#fqa-set-ok");
        dlg.element.querySelector("#fqa-set-cancel").addEventListener("click", function () { dlg.destroy(); });

        function submit() {
            var name = (nameEl.value || "").trim();
            if (!name) { nameEl.focus(); return; }
            okBtn.disabled = true;
            api.createReviewSet({ name: name }).then(function (res) {
                okBtn.disabled = false;
                if (!res || res.code !== 0) {
                    showMessage("新建失败：" + ((res && res.msg) || "未知错误"), 3000);
                    return;
                }
                dlg.destroy();
                showMessage("已新建「" + name + "」", 1800);
                self._reloadDeck(panel, tabName, data, pinned);
            }, function () {
                okBtn.disabled = false;
                showMessage("新建失败", 3000);
            });
        }
        okBtn.addEventListener("click", submit);
        nameEl.addEventListener("keydown", function (e) {
            if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); submit(); }
        });
        nameEl.focus();
    },

    /**
     * 管理一个复习集：改名 / 每日限额 / 批量加卡 / 删除。
     * 改名走内核的"整实体覆盖"，所以 payload 必须基于 listEntities 原样复制再改，
     * 只传 {name} 会把 queryAST、排序、限额一并清空。
     */
    _openDeckManage: function (set, panel, tabName, data, pinned) {
        var self = this;
        var p = set.payload || {};
        var isBuiltin = !!set.legacyDeckID;   // 迁移后的默认归属集合，删掉卡片就无处可去
        var dlg;
        try {
            dlg = new Dialog({
                title: "复习集 · " + set.name,
                width: isMobile() ? "92vw" : "440px",
                content: '<div class="b3-dialog__content">' +
                    '<label class="b3-label"><div class="b3-label__text">名称</div>' +
                    '<input class="b3-text-field fn__block" id="fqa-dset-name" maxlength="60"></label>' +
                    '<div class="fqa-dset-row">' +
                        '<label class="fqa-dset-col"><div class="b3-label__text">每日新卡</div>' +
                        '<input class="b3-text-field fn__block" id="fqa-dset-new" type="number" min="0" max="999"></label>' +
                        '<label class="fqa-dset-col"><div class="b3-label__text">每日复习</div>' +
                        '<input class="b3-text-field fn__block" id="fqa-dset-rev" type="number" min="0" max="9999"></label>' +
                    '</div>' +
                    '<div class="fqa-deck-tip">这两个上限只在思源原生「间隔重复」界面生效；本插件按自己的队列复习，不受它约束。</div>' +
                    '</div><div class="b3-dialog__action">' +
                    (isBuiltin ? '' : '<button class="b3-button b3-button--outline" id="fqa-dset-del">删除</button>') +
                    '<span class="fn__flex-1"></span>' +
                    '<button class="b3-button b3-button--outline" id="fqa-dset-add">添加卡片…</button><div class="fn__space"></div>' +
                    '<button class="b3-button b3-button--cancel" id="fqa-dset-cancel">取消</button><div class="fn__space"></div>' +
                    '<button class="b3-button b3-button--text" id="fqa-dset-save">保存</button>' +
                    '</div>'
            });
            dlg.element.classList.add("fqa-dialog");
        } catch (e) { showMessage("无法打开对话框", 2000); return; }

        var nameEl = dlg.element.querySelector("#fqa-dset-name");
        var newEl = dlg.element.querySelector("#fqa-dset-new");
        var revEl = dlg.element.querySelector("#fqa-dset-rev");
        var saveBtn = dlg.element.querySelector("#fqa-dset-save");
        nameEl.value = set.name || "";
        newEl.value = String(typeof p.newLimit === "number" ? p.newLimit : 20);
        revEl.value = String(typeof p.reviewLimit === "number" ? p.reviewLimit : 200);
        dlg.element.querySelector("#fqa-dset-cancel").addEventListener("click", function () { dlg.destroy(); });

        saveBtn.addEventListener("click", function () {
            var name = (nameEl.value || "").trim();
            if (!name) { nameEl.focus(); return; }
            var payload = {};
            // 显式浅拷贝：内核会用 payload 整体替换实体，漏掉的键就丢了
            Object.keys(p).forEach(function (k) { payload[k] = p[k]; });
            payload.name = name;
            payload.newLimit = Math.max(0, parseInt(newEl.value, 10) || 0);
            payload.reviewLimit = Math.max(0, parseInt(revEl.value, 10) || 0);
            saveBtn.disabled = true;
            api.updateReviewSet({ id: set.id, expectedRevisionID: set.revisionID, payload: payload })
                .then(function (res) {
                    saveBtn.disabled = false;
                    if (!res || res.code !== 0) {
                        showMessage("保存失败：" + ((res && res.msg) || "未知错误"), 3000);
                        return;
                    }
                    dlg.destroy();
                    showMessage("已保存", 1500);
                    self._reloadDeck(panel, tabName, data, pinned);
                }, function () {
                    saveBtn.disabled = false;
                    showMessage("保存失败", 3000);
                });
        });

        dlg.element.querySelector("#fqa-dset-add").addEventListener("click", function () {
            self._openDeckPickCards(set, data.sets, function () {
                dlg.destroy();
                self._reloadDeck(panel, tabName, data, pinned);
            });
        });

        var delBtn = dlg.element.querySelector("#fqa-dset-del");
        if (delBtn) {
            delBtn.addEventListener("click", function () {
                var confirmDlg;
                try {
                    confirmDlg = new Dialog({
                        title: "删除复习集",
                        width: isMobile() ? "92vw" : "400px",
                        content: '<div class="b3-dialog__content"><div class="b3-label__text">' +
                            '删除「' + self._esc(set.name) + '」？卡片本身不会被删，只是这个集合没了，' +
                            '里面的卡仍留在「全部闪卡」里。</div></div>' +
                            '<div class="b3-dialog__action">' +
                            '<button class="b3-button b3-button--cancel" id="fqa-set-del-cancel">取消</button><div class="fn__space"></div>' +
                            '<button class="b3-button b3-button--text" id="fqa-set-del-ok">删除</button></div>'
                    });
                    confirmDlg.element.classList.add("fqa-dialog");
                } catch (e) { return; }
                confirmDlg.element.querySelector("#fqa-set-del-cancel").addEventListener("click", function () { confirmDlg.destroy(); });
                confirmDlg.element.querySelector("#fqa-set-del-ok").addEventListener("click", function () {
                    api.deleteReviewSet({ id: set.id, expectedRevisionID: set.revisionID }).then(function (res) {
                        if (!res || res.code !== 0) {
                            showMessage("删除失败：" + ((res && res.msg) || "未知错误"), 3000);
                            return;
                        }
                        confirmDlg.destroy();
                        dlg.destroy();
                        showMessage("已删除复习集", 1600);
                        self._reloadDeck(panel, tabName, data, pinned);
                    }, function () { showMessage("删除失败", 3000); });
                });
            });
        }
    },

    /**
     * 批量把卡片放进某个复习集。
     * 选卡只提供「文档 / 笔记本 / 标签」三种现成聚合（插件已有这些数据），不做全量卡片多选器。
     * 勾上「同时从 Built-in Deck 移出」才是真正的"移动"——内核侧是 include + exclude 两次提交。
     */
    _openDeckPickCards: function (set, sets, onDone) {
        var self = this;
        var builtin = null;
        (sets || []).forEach(function (s) {
            if (!builtin && s.legacyDeckID && s.id !== set.id) builtin = s;
        });

        showMessage("正在读取卡片…", 1200);
        Promise.all([this._v2AllCards(), this._fetchSources(), this._fetchFlashTags()]).then(function (arr) {
            // 同一张卡可能属于多个复习集，_v2AllCards 会重复返回；不去重会让"文档 N 张"虚高
            var all = self._uniqCards(arr[0] || []);
            var sources = arr[1] || [];
            var ftags = arr[2] || [];
            if (!all.length) { showMessage("没有卡片可添加", 2500); return; }

            var docMap = {}, nbMap = {}, tagMap = {};
            all.forEach(function (c) {
                if (c.sourceRootID) { (docMap[c.sourceRootID] = docMap[c.sourceRootID] || []).push(c.cardID); }
                if (c.sourceNotebookID) { (nbMap[c.sourceNotebookID] = nbMap[c.sourceNotebookID] || []).push(c.cardID); }
                var ids = {};
                (c.cardTagIDs || []).forEach(function (x) { ids[x] = 1; });
                (c.sourceTagIDs || []).forEach(function (x) { ids[x] = 1; });
                Object.keys(ids).forEach(function (x) { (tagMap[x] = tagMap[x] || []).push(c.cardID); });
            });

            var nbName = {};
            sources.forEach(function (s) { nbName[s.id] = s.name; });
            var tagName = {};
            ftags.forEach(function (t) { tagName[t.id] = t.name; });

            self._docTitles(Object.keys(docMap)).then(function (titles) {
                var buckets = {
                    doc: Object.keys(docMap).map(function (id) {
                        return { id: id, name: titles[id] || id, cardIDs: docMap[id] };
                    }),
                    nb: Object.keys(nbMap).map(function (id) {
                        return { id: id, name: nbName[id] || id, cardIDs: nbMap[id] };
                    }),
                    tag: Object.keys(tagMap).map(function (id) {
                        return { id: id, name: tagName[id] || id, cardIDs: tagMap[id] };
                    })
                };
                ["doc", "nb", "tag"].forEach(function (k) {
                    buckets[k].sort(function (a, b) { return b.cardIDs.length - a.cardIDs.length; });
                });
                self._deckPickDialog(set, builtin, buckets, onDone);
            });
        }, function () {
            showMessage("读取卡片失败", 3000);
        });
    },

    /** 批量加卡的实际对话框（数据已备好，这里只管交互） */
    _deckPickDialog: function (set, builtin, buckets, onDone) {
        var self = this;
        var cur = "doc";
        var sel = {};       // 当前维度已勾选：id → cardIDs
        var dlg;
        try {
            dlg = new Dialog({
                title: "添加卡片到「" + set.name + "」",
                width: isMobile() ? "92vw" : "500px",
                content: '<div class="b3-dialog__content fqa-pick">' +
                    '<div class="fqa-pick-tabs">' +
                        '<button class="fqa-pick-tab is-active" data-pick-tab="doc">文档</button>' +
                        '<button class="fqa-pick-tab" data-pick-tab="nb">笔记本</button>' +
                        '<button class="fqa-pick-tab" data-pick-tab="tag">标签</button>' +
                    '</div>' +
                    '<input class="b3-text-field fn__block" id="fqa-pick-q" placeholder="搜索名称…">' +
                    '<div class="fqa-pick-list" id="fqa-pick-list"></div>' +
                    (builtin
                        ? '<label class="fqa-pick-opt"><input type="checkbox" id="fqa-pick-move" checked>' +
                          '<span>同时从「' + self._esc(builtin.name) + '」移出（真正的移动）</span></label>'
                        : '') +
                    '</div><div class="b3-dialog__action">' +
                    '<span class="fqa-pick-count" id="fqa-pick-count">已选 0 张</span>' +
                    '<span class="fn__flex-1"></span>' +
                    '<button class="b3-button b3-button--cancel" id="fqa-pick-cancel">取消</button><div class="fn__space"></div>' +
                    '<button class="b3-button b3-button--text" id="fqa-pick-ok">添加</button>' +
                    '</div>'
            });
            dlg.element.classList.add("fqa-dialog");
        } catch (e) { showMessage("无法打开对话框", 2000); return; }

        var listEl = dlg.element.querySelector("#fqa-pick-list");
        var qEl = dlg.element.querySelector("#fqa-pick-q");
        var countEl = dlg.element.querySelector("#fqa-pick-count");
        var okBtn = dlg.element.querySelector("#fqa-pick-ok");
        var moveEl = dlg.element.querySelector("#fqa-pick-move");

        function pickedIDs() {
            var seen = {}, out = [];
            Object.keys(sel).forEach(function (k) {
                (sel[k] || []).forEach(function (id) {
                    if (!seen[id]) { seen[id] = 1; out.push(id); }
                });
            });
            return out;
        }

        function refreshCount() {
            var n = pickedIDs().length;
            countEl.textContent = "已选 " + n + " 张";
            okBtn.disabled = n === 0;
            return n;
        }

        function renderList() {
            var q = (qEl.value || "").trim().toLowerCase();
            var arr = (buckets[cur] || []).filter(function (x) {
                return !q || String(x.name || "").toLowerCase().indexOf(q) >= 0;
            });
            if (!arr.length) {
                listEl.innerHTML = '<div class="fqa-pick-empty">' +
                    (buckets[cur] && buckets[cur].length ? "没有匹配项" : "这个维度下没有卡片") + '</div>';
                return;
            }
            listEl.innerHTML = arr.map(function (x) {
                var on = sel[x.id] ? " checked" : "";
                return '<label class="fqa-pick-item">' +
                    '<input type="checkbox" data-pick-id="' + self._esc(x.id) + '"' + on + '>' +
                    '<span class="fqa-pick-name" title="' + self._esc(x.name) + '">' + self._esc(x.name) + '</span>' +
                    '<em>' + x.cardIDs.length + '</em>' +
                '</label>';
            }).join("");
        }

        dlg.element.querySelectorAll(".fqa-pick-tab").forEach(function (tab) {
            tab.addEventListener("click", function (e) {
                e.stopPropagation();
                cur = tab.getAttribute("data-pick-tab");
                sel = {};   // 切维度清空：跨维度混选容易算错张数，也让"移动"语义变模糊
                dlg.element.querySelectorAll(".fqa-pick-tab").forEach(function (t) {
                    t.classList.toggle("is-active", t === tab);
                });
                qEl.value = "";
                renderList();
                refreshCount();
            });
        });

        qEl.addEventListener("input", renderList);

        listEl.addEventListener("change", function (e) {
            var cb = e.target;
            if (!cb || cb.type !== "checkbox") return;
            var id = cb.getAttribute("data-pick-id");
            var hit = (buckets[cur] || []).filter(function (x) { return x.id === id; })[0];
            if (!hit) return;
            if (cb.checked) { sel[id] = hit.cardIDs; } else { delete sel[id]; }
            refreshCount();
        });

        dlg.element.querySelector("#fqa-pick-cancel").addEventListener("click", function () { dlg.destroy(); });

        okBtn.addEventListener("click", function () {
            var ids = pickedIDs();
            if (!ids.length) return;
            var move = !!(moveEl && moveEl.checked && builtin);
            okBtn.disabled = true;
            okBtn.textContent = "处理中…";

            function stepExclude() {
                if (!move) { return Promise.resolve({ code: 0 }); }
                return api.setMemberships({ reviewSetID: builtin.id, cardIDs: ids, mode: "exclude" });
            }
            // 先 include 后 exclude：万一第二步失败，卡至少进了新集合，不会凭空消失
            api.setMemberships({ reviewSetID: set.id, cardIDs: ids, mode: "include" })
                .then(function (res) {
                    if (!res || res.code !== 0) { throw (res && res.msg) || "未知错误"; }
                    return stepExclude();
                })
                .then(function (res2) {
                    if (res2 && res2.code !== 0) {
                        showMessage("已加入，但移出原集合失败：" + (res2.msg || "未知错误"), 3500);
                    } else {
                        showMessage("已" + (move ? "移入" : "加入") + " " + ids.length + " 张卡", 2000);
                    }
                    dlg.destroy();
                    if (onDone) onDone();
                }, function (err) {
                    okBtn.disabled = false;
                    okBtn.textContent = "添加";
                    showMessage("操作失败：" + (typeof err === "string" ? err : "未知错误"), 3000);
                });
        });

        renderList();
        refreshCount();
    },

    /** 文档页签：笔记本卡片可展开到文档 */
    _sourceBody: function (data, pinned) {
        var self = this;
        var sources = data.sources;
        if (sources == null) return { html: "", foot: "加载文档…", bind: false };
        var total = 0, dueTotal = 0;
        (sources || []).forEach(function (s) { total += s.cards || 0; dueTotal += s.due || 0; });

        var html = this._cardHtml({
            kind: "all", icon: "🗂️", name: "全部闪卡", cards: total, due: dueTotal, plain: true
        });
        var ordered = this._orderByPin(sources || [], "id", pinned.docs);
        var shown = ordered.filter(function (nb) { return !self._hideZeroDue || (nb.due || 0) > 0; });
        var usedTone = {};
        shown.forEach(function (nb) {
            var canDrill = !!(nb.docs && nb.docs.length);
            var open = !!self._srcExpanded[nb.id];
            var items = null;
            if (open && canDrill) {
                // 展开层只剩文档；「整本复习」改成卡片悬停浮出的胶囊（.fqa-card-rv），不再占一行
                items = nb.docs.map(function (d) {
                    return { icon: "📄", name: d.name || d.id, due: d.due, doc: d.id };
                });
            }
            html += self._cardHtml({
                kind: "nb", id: nb.id, name: nb.name,
                icon: canDrill ? (open ? "▼" : "▶") : self._nbIcon(nb.icon),
                cards: nb.cards || 0, due: nb.due || 0, frame: true,
                tone: self._pickCardColor(nb.name, usedTone),
                key: nb.id, pinKind: "doc", isPin: pinned.docs.indexOf(nb.id) >= 0,
                open: open, drill: canDrill, items: items,
                rv: canDrill
            });
        });
        if (!shown.length && ordered.length) {
            html += '<div class="fqa-group-empty">' + ordered.length + ' 个笔记本都没有到期卡（已按设置隐藏）</div>';
        }
        return {
            html: html,
            foot: "共 " + (sources || []).length + " 个笔记本" +
                (this._hideZeroDue ? "，仅显示有到期的" : "（点卡片展开文档）"),
            bind: true
        };
    },

    /**
     * 置顶项拖动排序。
     * keyList 为已置顶 key 数组（pinned.docs / pinned.tags / pinned.decks，保持置顶顺序）。
     * 仅置顶项可拖；拖到另一置顶项上/下方时，重排该 keyList 并回调 onOrdered(新顺序)。
     * 桌面：按住即可拖。手机：不设 draggable（划动会被系统当成拖拽），须长按 500ms 后再拖。
     */

    _bindDragSort: function (list, keyList, onOrdered) {
        var self = this;
        var draggingKey = null;
        var dragEl = null;
        var armed = false;
        var pressEl = null;
        var pressX = 0;
        var pressY = 0;
        var grabDY = 0;
        var lastY = 0;
        var laneBefore = null;
        var HOLD_MS = 500;
        var SLOP = 8;
        var mobile = isMobile();

        if (list._fqaDragTimer) {
            clearTimeout(list._fqaDragTimer);
            list._fqaDragTimer = null;
        }
        if (list._fqaDragRaf) {
            cancelAnimationFrame(list._fqaDragRaf);
            list._fqaDragRaf = 0;
        }
        if (list._fqaDragGhost && list._fqaDragGhost.parentNode) {
            list._fqaDragGhost.parentNode.removeChild(list._fqaDragGhost);
        }
        list._fqaDragGhost = null;
        list._fqaDragGen = (list._fqaDragGen || 0) + 1;
        var gen = list._fqaDragGen;
        self._unbindTouchSort(list);

        function pinnedOf(node) {
            if (!node || !node.closest) return null;
            var el = node.closest("[data-key].is-pinned");
            if (!el || !list.contains(el)) return null;
            if (keyList.indexOf(el.dataset.key) < 0) return null;
            return el;
        }

        function markDrop(el) {
            list.querySelectorAll("[data-key].is-drop-target").forEach(function (x) {
                x.classList.remove("is-drop-target");
            });
            if (el) el.classList.add("is-drop-target");
        }

        function laneKeys(kind) {
            var out = [];
            list.querySelectorAll("[data-key].is-pinned").forEach(function (el) {
                if (el.dataset.kind !== kind) return;
                if (keyList.indexOf(el.dataset.key) < 0) return;
                out.push(el.dataset.key);
            });
            return out;
        }

        function mergeLane(all, before, after) {
            var set = {};
            before.forEach(function (k) { set[k] = 1; });
            var q = after.slice();
            return all.map(function (k) {
                if (!set[k]) return k;
                var n = q.shift();
                return n == null ? k : n;
            });
        }

        function removeGhost() {
            if (list._fqaDragRaf) {
                cancelAnimationFrame(list._fqaDragRaf);
                list._fqaDragRaf = 0;
            }
            if (list._fqaDragGhost && list._fqaDragGhost.parentNode) {
                list._fqaDragGhost.parentNode.removeChild(list._fqaDragGhost);
            }
            list._fqaDragGhost = null;
        }

        function placeGhost(clientY) {
            var ghost = list._fqaDragGhost;
            if (!ghost || !dragEl) return;
            var rect = dragEl.getBoundingClientRect();
            var top = clientY - grabDY;
            var min = 8;
            var max = innerHeight - Math.min(rect.height, 72) - 8;
            if (top < min) top = min;
            if (top > max) top = max;
            ghost.style.top = top + "px";
            ghost.style.left = rect.left + "px";
            ghost.style.width = rect.width + "px";
        }

        // 只在同一分组的置顶行之间挪位，闪卡标签不会被拖进笔记标签
        function shiftRow(clientY) {
            if (!dragEl || !dragEl.parentNode) return;
            var kind = dragEl.dataset.kind;
            var nodes = [];
            list.querySelectorAll("[data-key].is-pinned").forEach(function (el) {
                if (el.dataset.kind === kind && el.parentNode === dragEl.parentNode) nodes.push(el);
            });
            var best = null;
            var bestDist = 1e9;
            for (var i = 0; i < nodes.length; i++) {
                if (nodes[i] === dragEl) continue;
                var r = nodes[i].getBoundingClientRect();
                var d = Math.abs(clientY - (r.top + r.height / 2));
                if (d < bestDist) { bestDist = d; best = nodes[i]; }
            }
            if (!best) return;
            var br = best.getBoundingClientRect();
            var after = clientY > br.top + br.height / 2;
            if (after) {
                if (dragEl !== best.nextElementSibling) best.parentNode.insertBefore(dragEl, best.nextSibling);
            } else if (dragEl !== best) {
                best.parentNode.insertBefore(dragEl, best);
            }
        }

        function scrollLoop() {
            if (!armed || list._fqaDragGen !== gen) return;
            var lr = list.getBoundingClientRect();
            var edge = 52;
            var dy = 0;
            if (lastY && lastY < lr.top + edge) dy = -Math.max(4, Math.round((lr.top + edge - lastY) / 6));
            else if (lastY > lr.bottom - edge) dy = Math.max(4, Math.round((lastY - (lr.bottom - edge)) / 6));
            if (dy) {
                var prev = list.scrollTop;
                list.scrollTop += dy;
                if (list.scrollTop !== prev) shiftRow(lastY);
            }
            list._fqaDragRaf = requestAnimationFrame(scrollLoop);
        }

        function armTouch(el, clientY) {
            var rect = el.getBoundingClientRect();
            armed = true;
            draggingKey = el.dataset.key;
            dragEl = el;
            laneBefore = laneKeys(el.dataset.kind);
            grabDY = clientY - rect.top;
            lastY = clientY;
            list.classList.add("is-hold-drag");
            el.classList.add("is-drag-placeholder");
            var ghost = el.cloneNode(true);
            ghost.classList.remove("is-drag-placeholder");
            ghost.classList.add("fqa-drag-ghost");
            var host = list.closest(".fqa-panel, .fqa-dock");
            var surface = host ? getComputedStyle(host).getPropertyValue("--fqa-surface") : "";
            ghost.style.width = rect.width + "px";
            ghost.style.left = rect.left + "px";
            ghost.style.top = rect.top + "px";
            if (surface && surface.trim()) ghost.style.background = surface.trim();
            document.body.appendChild(ghost);
            list._fqaDragGhost = ghost;
            try { if (navigator.vibrate) navigator.vibrate(12); } catch (err) {}
            list._fqaDragRaf = requestAnimationFrame(scrollLoop);
        }

        function finish(eatClick) {
            if (list._fqaDragTimer) {
                clearTimeout(list._fqaDragTimer);
                list._fqaDragTimer = null;
            }
            armed = false;
            removeGhost();
            self._clearDragHints(list);
            draggingKey = null;
            dragEl = null;
            pressEl = null;
            laneBefore = null;
            if (eatClick) {
                list._fqaEatClick = true;
                setTimeout(function () { list._fqaEatClick = false; }, 700);
            }
        }

        function commit(targetEl, clientY) {
            if (!draggingKey || !targetEl) {
                finish(armed);
                return;
            }
            var fromIdx = keyList.indexOf(draggingKey);
            var toIdx = keyList.indexOf(targetEl.dataset.key);
            if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) {
                finish(armed);
                return;
            }
            var ordered = keyList.slice();
            ordered.splice(fromIdx, 1);
            var t = ordered.indexOf(targetEl.dataset.key);
            if (t < 0) t = ordered.length;
            var rect = targetEl.getBoundingClientRect();
            var below = clientY > rect.top + rect.height / 2;
            var insertIdx = below ? t + 1 : t;
            if (insertIdx < 0) insertIdx = 0;
            if (insertIdx > ordered.length) insertIdx = ordered.length;
            ordered.splice(insertIdx, 0, draggingKey);
            var eat = armed;
            finish(eat);
            onOrdered(ordered);
        }

        list.classList.toggle("fqa-sort-hold", mobile);
        list.querySelectorAll("[data-key].is-pinned").forEach(function (el) {
            if (mobile) {
                el.removeAttribute("draggable");
                el.classList.remove("is-draggable");
            } else {
                el.setAttribute("draggable", "true");
                el.classList.add("is-draggable");
            }
        });

        // 用 on* 属性而不是 addEventListener：list 元素在重渲染时复用，addEventListener
        // 会不断累积旧闭包（每次都捕获当时的 keyList），展开/收起笔记本后尤其明显。
        // on* 赋值天然覆盖，只保留最新一份。触屏监听要 non-passive 才能拦住滚动，单独挂上再卸。
        list.ondragstart = function (e) {
            if (mobile) { e.preventDefault(); return; }
            var el = pinnedOf(e.target);
            if (!el) return;
            draggingKey = el.dataset.key;
            dragEl = el;
            try { e.dataTransfer.setData("text/plain", draggingKey); } catch (err) {}
            if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
            el.classList.add("is-dragging");
        };

        list.ondragover = function (e) {
            if (!draggingKey || mobile) return;
            var el = pinnedOf(e.target);
            if (!el) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
            markDrop(el);
        };

        list.ondrop = function (e) {
            if (!draggingKey || !dragEl || mobile) return;
            var el = pinnedOf(e.target);
            if (!el) return;
            e.preventDefault();
            e.stopPropagation();
            commit(el, e.clientY);
        };

        list.ondragend = function () {
            if (mobile) return;
            self._clearDragHints(list);
            draggingKey = null;
            dragEl = null;
        };

        list.ondragleave = function (e) {
            if (!e.target || !e.target.classList) return;
            e.target.classList.remove("is-drop-target");
        };

        if (!mobile) {
            list.oncontextmenu = null;
            return;
        }

        list.oncontextmenu = function (e) {
            if (pinnedOf(e.target)) e.preventDefault();
        };

        list._fqaTouchStart = function (e) {
            if (list._fqaDragGen !== gen) return;
            if (!e.touches || e.touches.length !== 1) {
                finish(armed);
                return;
            }
            if (armed) return;
            if (list._fqaDragTimer) {
                clearTimeout(list._fqaDragTimer);
                list._fqaDragTimer = null;
            }
            pressEl = null;
            var raw = e.target;
            if (raw && raw.closest && raw.closest(".fqa-pin-btn, .fqa-card-more, .fqa-card-rv, .fqa-card-item, .fqa-group-mgr, button, a")) {
                return;
            }
            var el = pinnedOf(raw);
            if (!el) return;
            var t = e.touches[0];
            pressEl = el;
            pressX = t.clientX;
            pressY = t.clientY;
            list._fqaDragTimer = setTimeout(function () {
                list._fqaDragTimer = null;
                if (list._fqaDragGen !== gen || !pressEl) return;
                armTouch(pressEl, pressY);
            }, HOLD_MS);
        };

        list._fqaTouchMove = function (e) {
            if (list._fqaDragGen !== gen) return;
            var t = e.touches && e.touches[0];
            if (!t) return;
            if (!armed) {
                if (!pressEl) return;
                if (Math.abs(t.clientX - pressX) > SLOP || Math.abs(t.clientY - pressY) > SLOP) {
                    if (list._fqaDragTimer) {
                        clearTimeout(list._fqaDragTimer);
                        list._fqaDragTimer = null;
                    }
                    pressEl = null;
                }
                return;
            }
            if (e.cancelable) e.preventDefault();
            lastY = t.clientY;
            placeGhost(t.clientY);
            shiftRow(t.clientY);
        };

        list._fqaTouchEnd = function (e) {
            if (list._fqaDragTimer) {
                clearTimeout(list._fqaDragTimer);
                list._fqaDragTimer = null;
            }
            if (!armed || !dragEl) {
                pressEl = null;
                return;
            }
            if (e.cancelable) e.preventDefault();
            var after = laneKeys(dragEl.dataset.kind);
            var ordered = null;
            if (laneBefore && after.join("\n") !== laneBefore.join("\n")) {
                ordered = mergeLane(keyList, laneBefore, after);
            }
            finish(true);
            if (ordered) onOrdered(ordered);
        };

        list._fqaTouchCancel = function () {
            finish(armed);
        };

        list.addEventListener("touchstart", list._fqaTouchStart, { passive: true });
        list.addEventListener("touchmove", list._fqaTouchMove, { passive: false });
        list.addEventListener("touchend", list._fqaTouchEnd, { passive: false });
        list.addEventListener("touchcancel", list._fqaTouchCancel, { passive: true });
    },

    _unbindTouchSort: function (list) {
        if (!list) return;
        if (list._fqaTouchStart) list.removeEventListener("touchstart", list._fqaTouchStart);
        if (list._fqaTouchMove) list.removeEventListener("touchmove", list._fqaTouchMove);
        if (list._fqaTouchEnd) list.removeEventListener("touchend", list._fqaTouchEnd);
        if (list._fqaTouchCancel) list.removeEventListener("touchcancel", list._fqaTouchCancel);
        list._fqaTouchStart = null;
        list._fqaTouchMove = null;
        list._fqaTouchEnd = null;
        list._fqaTouchCancel = null;
    },


    _clearDragHints: function (list) {
        if (!list) return;
        list.classList.remove("is-hold-drag");
        list.querySelectorAll("[data-key].is-dragging, [data-key].is-drop-target, [data-key].is-touch-drag, [data-key].is-drag-placeholder").forEach(function (x) {
            x.classList.remove("is-dragging", "is-drop-target", "is-touch-drag", "is-drag-placeholder");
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

    };
    var __cache = {};
    // 相对依赖按调用方所在目录解析："./core/api" 里的 require("./render") → "./core/render"，
    // "./core/api" 里的 require("../common") → "./common"（与 Node 侧 resolveDep 同一套规则）
    function __norm(fromId, dep) {
        if (dep.slice(0, 1) !== ".") { return dep; }
        var slash = fromId.lastIndexOf("/");
        var dir = slash > 0 ? fromId.slice(0, slash) : "";
        var parts = ((dir ? dir + "/" : "") + dep).split("/");
        var out = [];
        for (var i = 0; i < parts.length; i++) {
            var p = parts[i];
            if (!p || p === ".") { continue; }
            if (p === "..") { out.pop(); continue; }
            out.push(p);
        }
        return "./" + out.join("/");
    }
    function __mkRequire(fromId) {
        return function (dep) {
            if (dep === "siyuan") { return require("siyuan"); }
            return __require(__norm(fromId, dep));
        };
    }
    function __require(id) {
        if (__cache[id]) { return __cache[id].exports; }
        var fn = __modules[id];
        if (!fn) { throw new Error("[fqa-build] Cannot find module '" + id + "'"); }
        var mod = { exports: {} };
        __cache[id] = mod;
        fn(mod, mod.exports, __mkRequire(id));
        return mod.exports;
    }
    module.exports = __require("./main");
})();
