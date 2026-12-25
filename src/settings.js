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
