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
