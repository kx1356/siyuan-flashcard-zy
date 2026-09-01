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
