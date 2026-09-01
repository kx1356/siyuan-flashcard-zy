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
