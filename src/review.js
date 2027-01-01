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
