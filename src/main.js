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
        this._defaultTab = "tag";     // 筛选面板默认页签：deck 复习集 / source 来源 / tag 标签
        this._listDensity = "card";   // 列表密度：card 分组卡片（带进度条）/ compact 紧凑卡片（C-lite，压扁去进度条）
        this._hideZeroDue = false;    // 筛选列表只显示"有到期卡"的项（标签多时缩短列表）
        this._tagsCacheMs = 60;       // 标签统计缓存秒数；0 = 禁用缓存
        this._doneAction = "stay";    // 复习完成行为：stay 停留 / close 自动关闭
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
                // this = Custom 页签实例（含 element / data）
                var custom = this;
                custom.element.classList.add("fqa-tab-container");
                custom.element.innerHTML = self._reviewHtml();
                self._markReviewHost(custom.element, (custom.data && custom.data.hostKind) || "tab");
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
        this._wsHideBoot();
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
