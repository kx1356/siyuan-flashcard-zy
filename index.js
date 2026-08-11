/**
 * 闪卡小助手（ZY）v10.0.0
 *
 * 悬浮球交互：
 *   第 1 次单击 → 「选择复习范围」面板（全部闪卡 / 按标签筛选 / 各含卡笔记本，附卡数/到期数）
 *   选择 → 数据驱动复习（PC: 右侧页签；移动端: 官方 Dialog 全屏）
 *   长按悬浮球 0.6 秒 → 显示最近一次操作的逐步诊断结果
 *   双击悬浮球 → 确认后退出思源笔记应用（保存并同步数据）
 *
 * v0.2.8：按标签筛选闪卡——筛选面板新增「按标签筛选」入口，
 *   /api/tag/getTag 列出全部标签 → 选标签后拉全部到期卡 + SQL 查标签块本地过滤
 *   （标签贴块上 → 该块；标签贴文档 → 文档下所有块）。
 * v0.2.7：合并 flashcard-punch-card 打卡统计——复习面板内置统计条
 *   （复习次数 / 遗忘次数 / 上次复习时间 + 文档路径行；PC 点击打开所在文档）。
 *   移除自研 .fqa-card-path 路径条（由统计条内路径行取代）。
 * v0.2.6：文档路径条内置；块级答案模糊遮挡（边缘平直）+ 挖空原生 hidemark。
 * v0.2.5：磨砂玻璃遮挡 / Alt+F 改为当前文档复习（getTreeRiffDueCards）。
 * v0.2.4：像素马赛克遮挡。
 * v0.2.3：马克笔遮挡 + 挖空参照原生 hidemark。
 * v0.2.2：单击面板 / 按钮高度统一 / Alt+F 拦截 / 内容字号 18px。
 * v0.2.1：图片 base64 修复 / 去 1-4 快捷键 / 评分两行 / 页签右侧。
 * v0.2.0：复习界面放入思源页签栏（addTab + openTab custom）。
 * v0.1.0：PC 与移动端一致走「数据驱动 + 自研复习面板」。
 */
var Plugin = require("siyuan").Plugin;
var fetchSyncPost = require("siyuan").fetchSyncPost;
var showMessage = require("siyuan").showMessage;
var openTab = require("siyuan").openTab;
var getAllTabs = require("siyuan").getAllTabs;   // 仅 PC 存在，移动端为 undefined
var getActiveEditor = require("siyuan").getActiveEditor;  // 当前活动编辑器（Alt+F 当前文档复习）
var Dialog = require("siyuan").Dialog;           // 官方 Dialog 组件（插件 SDK 3.7+）
var Menu = require("siyuan").Menu;               // 官方 Menu 组件（更多/筛选菜单）

var MOBILE = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || innerWidth < 768;
var SZ = MOBILE ? 36 : 30;
var BALL_Z = MOBILE ? 1101 : 999;   // 移动端悬浮球浮于自研面板之上（面板 1001~1030 / 复习 1002）
var FQA_CLOZE = "fqa-cloze";
var QUICK_DECK_ID = "20230218211946-2kw8jgx";   // 官方快捷卡包（删除闪卡/重置用）
var PROBE_PATH = "/data/storage/petal/siyuan-flashcard-zy/probe.json";
var PINNED_PATH = "/data/storage/petal/siyuan-flashcard-zy/pinned.json";
var TAB_TYPE = "fqa-review";        // 复习页签类型（实际注册名为 this.name + TAB_TYPE）

class FlashcardPc extends Plugin {

    onload() {
        this._ball = null;
        this._panel = null;
        this._review = null;     // 复习界面：页签 Custom 实例 / Dialog 实例 / 自研 div（极端兜底）
        this._cards = [];
        this._cardsData = null;  // 最近一次拉取的 cardsData（计数显示/更多操作更新用）
        this._cardType = "all";  // 当前复习范围类型：all / doc / notebook / deck
        this._cardID = "";
        this._cardTitle = "";
        this._idx = 0;
        this._dragActive = false;
        this._mv = false;
        this._sx = 0; this._sy = 0;
        this._er = MOBILE ? 8 : 10;
        this._ey = MOBILE ? (innerHeight / 2 - SZ / 2) : 180;
        this._escFn = null;
        this._keysFn = null;     // 键盘快捷键监听（PC）
        this._altFFn = null;     // Alt+F 拦截监听（PC）
        this._tid = 0;
        this._diag = [];         // 逐步诊断记录
        this._pressTimer = null;
        this._lastClickTime = 0; // 双击检测（v9.1.0）
        this._clickLock = false; // 双击期间阻止单击打开面板
        this._rootIdCache = {};  // blockID → 文档 rootID（v0.2.7：统计条点击打开文档）
        this._pathCache = {};    // blockID → 路径文本（v0.2.7：路径行缓存）

        // 注册复习页签模型（PC 端）：type 注册名为 this.name + "fqa-review"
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
                if (titleEl) { titleEl.textContent = t; }
                self._bindReviewEvents(custom.element.querySelector(".fqa-review"));
                self._updateMeta();
                self._renderCard();
            },
            destroy: function() {
                self._unbindKeys();
                if (self._review) { self._review = null; }
                self._cards = [];
                self._cardsData = null;
                self._idx = 0;
            }
        });

        // PC 端：拦截 Alt+F（内置「间隔重复」），改为打开自研复习面板
        this._bindAltF();

        // 加载后自动探测 openCardByData 暴露情况（PC 与移动端同一 bundle，结果通用）
        var s = this;
        setTimeout(function() { s._probeOnce(); }, 1500);
    }

    onLayoutReady() {
        var s = this;
        this._tid = setTimeout(function() { s._mk(); }, 500);
    }

    onunload() { this._cleanup(); }
    uninstall() { this._cleanup(); }

    _cleanup() {
        clearTimeout(this._tid);
        if (this._pressTimer) { clearTimeout(this._pressTimer); this._pressTimer = null; }
        if (this._escFn) { document.removeEventListener("keydown", this._escFn); this._escFn = null; }
        this._unbindKeys();
        this._unbindAltF();
        if (this._review) { this._closeReview(); }
        if (this._panel) { this._panel.remove(); this._panel = null; }
        if (this._ball) { this._ball.remove(); this._ball = null; }
    }

    // ==================== Alt+F 拦截 ====================

    _bindAltF() {
        if (MOBILE) return;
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
        this._log("已拦截 Alt+F → 自研复习", true, "");
    }

    _unbindAltF() {
        if (this._altFFn) {
            document.removeEventListener("keydown", this._altFFn, true);
            this._altFFn = null;
        }
    }

    /** Alt+F 行为（v0.2.5）：对齐原生「间隔重复」——复习当前打开的文档 */
    async _onAltF() {
        this._closePanel();
        // 获取当前活动文档（原生 Alt+F 语义 = 当前文档的间隔复习）
        var editor = typeof getActiveEditor === "function" ? getActiveEditor() : null;
        var rootID = editor && editor.protyle && editor.protyle.block ? editor.protyle.block.rootID : "";
        if (!rootID) {
            showMessage("未检测到当前打开的文档，无法复习", 3000);
            this._log("Alt+F：未获取到当前文档", false, "");
            return;
        }
        this._log("快捷键 Alt+F（当前文档复习）", true, rootID);
        if (MOBILE) {
            await this._openCustomReview("doc", rootID, "当前文档复习");
        } else {
            await this._openTabReview("doc", rootID, "当前文档复习");
        }
    }

    _probeOnce() {
        try {
            var found = this._findOpenCardByData();
            this._log("启动探测 openCardByData", !!found, found ? "window 已暴露" : "未暴露");
            this._saveProbe();
        } catch (e) {
            console.warn("[FlashcardPC] 探测异常:", e);
        }
    }

    // ==================== 诊断 ====================

    _log(step, ok, extra) {
        var rec = { step: step, ok: !!ok, extra: extra || "" };
        this._diag.push(rec);
        if (this._diag.length > 30) { this._diag.shift(); }
        console.log("[FlashcardPC] " + (ok ? "✓" : "✗") + " " + step + (extra ? " | " + extra : ""));
    }

    _showDiag() {
        var rows = this._diag.map(function(d) {
            return '<div class="fqa-diag-row' + (d.ok ? "" : " fqa-diag-row--fail") + '">' +
                (d.ok ? "✅" : "❌") + ' <span class="fqa-diag-step">' + d.step + '</span>' +
                (d.extra ? '<span class="fqa-diag-extra">' + d.extra + '</span>' : '') +
                '</div>';
        }).join("");
        var dlg = document.createElement("div");
        dlg.className = "fqa-diag";
        dlg.innerHTML =
            '<div class="fqa-diag-head">闪卡小助手 · 诊断<button class="fqa-diag-close">✕</button></div>' +
            '<div class="fqa-diag-body">' +
                (rows || '<div class="fqa-diag-empty">暂无记录，请先执行一次「选笔记本」或「开始复习」，再长按悬浮球查看</div>') +
            '</div>' +
            '<div class="fqa-diag-foot">长按悬浮球可再次查看</div>';
        document.body.appendChild(dlg);
        dlg.querySelector(".fqa-diag-close").addEventListener("click", function() {
            dlg.remove();
        });
        var self = this;
        this._bindEsc(function() { if (document.body.contains(dlg)) { dlg.remove(); } });
        setTimeout(function() { if (document.body.contains(dlg)) { dlg.remove(); } }, 20000);
    }

    // ==================== 悬浮球 ====================

    _mk() {
        if (this._ball) return;
        var b = document.createElement("div");
        b.className = "fqa-ball";
        b.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16"><use xlink:href="#iconRiffCard"></use></svg>';

        var css = "position:fixed;z-index:" + BALL_Z + ";width:" + SZ + "px;height:" + SZ + "px;border-radius:50%;display:flex;align-items:center;justify-content:center;cursor:pointer;user-select:none;-webkit-user-select:none;background:var(--b3-theme-primary,#4285f4);color:#fff;border:1.5px solid rgba(255,255,255,0.2);box-shadow:0 2px 8px rgba(66,133,244,0.22),0 1px 3px rgba(0,0,0,0.06);opacity:0.68;right:" + this._er + "px;top:" + this._ey + "px";
        if (MOBILE) css += ";transform:translateY(-50%)";
        b.style.cssText = css;

        var s = this;

        b.addEventListener("mouseenter", function() {
            if (s._dragActive) return;
            b.style.transform = MOBILE ? "translateY(-50%) scale(1.2)" : "scale(1.2)";
            b.style.opacity = "1";
        });
        b.addEventListener("mouseleave", function() {
            if (s._dragActive) return;
            b.style.transform = MOBILE ? "translateY(-50%) scale(1)" : "scale(1)";
            b.style.opacity = "0.68";
        });

        b.addEventListener("click", function(e) {
            if (s._mv) { s._mv = false; return; }
            e.preventDefault();
            e.stopPropagation();
            // 双击检测：350ms 内第二次点击 → 退出应用；否则单击打开面板
            var now = Date.now();
            if (now - s._lastClickTime < 350) {
                s._lastClickTime = 0;
                s._clickLock = true;
                s._confirmExit();
                return;
            }
            s._lastClickTime = now;
            setTimeout(function() {
                if (!s._clickLock) { s._onTap(); }
                s._clickLock = false;
            }, 380);
        });

        // 长按 0.6 秒显示诊断面板（移动端 touch / PC 鼠标均可）
        var startPress = function() {
            if (s._pressTimer) { clearTimeout(s._pressTimer); }
            s._pressTimer = setTimeout(function() { s._showDiag(); }, 600);
        };
        var cancelPress = function() {
            if (s._pressTimer) { clearTimeout(s._pressTimer); s._pressTimer = null; }
        };
        b.addEventListener("touchstart", startPress, { passive: true });
        b.addEventListener("touchmove", cancelPress, { passive: true });
        b.addEventListener("touchend", cancelPress);
        b.addEventListener("mousedown", startPress);
        b.addEventListener("mousemove", cancelPress);
        b.addEventListener("mouseup", cancelPress);

        this._bindDrag(b);
        document.body.appendChild(b);
        this._ball = b;
    }

    _bindDrag(b) {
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
                b.style.opacity = "0.88";
                b.style.transform = "none";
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
                b.style.transition = "all 0.2s";
                b.style.opacity = "0.68";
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
            var mm = function(te) {
                if (te.touches.length !== 1) return;
                md(te.touches[0].clientX, te.touches[0].clientY);
                if (s._dragActive) te.preventDefault();
            };
            var mu = function() { ed(); b.removeEventListener("touchmove", mm); b.removeEventListener("touchend", mu); };
            b.addEventListener("touchmove", mm, { passive: false });
            b.addEventListener("touchend", mu);
        }, { passive: true });
    }

    // ==================== 单击交互 ====================

    _onTap() {
        // 笔记本/范围面板开着 → 关闭
        if (this._panel) { this._closePanel(); return; }
        // 统一交互：第 1 次单击（无论是否已打开闪卡界面）→ 弹出「选择复习范围」面板（双页签，默认展开按标签）
        this._showFilterPanel("tag");
    }

    /** 双击悬浮球 → 确认后退出思源应用（v9.1.0） */
    _confirmExit() {
        var self = this;
        var dlg = new Dialog({
            title: "退出思源笔记",
            content: '<div class="b3-dialog__content"><div class="ft__breakword">确定要退出思源笔记应用吗？<br><span class="b3-label__text">退出前会保存并同步数据。</span></div></div>' +
                '<div class="b3-dialog__action">' +
                '<button class="b3-button b3-button--cancel" id="fqa-exit-cancel">' + (window.siyuan && window.siyuan.languages ? window.siyuan.languages.cancel : "取消") + '</button>' +
                '<div class="fn__space"></div>' +
                '<button class="b3-button b3-button--text" id="fqa-exit-confirm">退出</button>' +
                '</div>',
            width: "420px"
        });
        dlg.element.querySelector("#fqa-exit-cancel").addEventListener("click", function() { dlg.destroy(); });
        dlg.element.querySelector("#fqa-exit-confirm").addEventListener("click", function() {
            dlg.destroy();
            // 保存并退出思源应用
            fetchSyncPost("/api/system/exit", { force: true, execInstallPkg: 1 }).then(function(res) {
                if (res && res.code === 0) {
                    // 正常退出中
                } else if (res && res.code !== 0) {
                    showMessage((res && res.msg) || "退出请求未完成", 6000);
                }
            }).catch(function(err) {
                console.warn("[FlashcardPC] 退出请求异常:", err);
            });
        });
        var esc = function(ev) {
            if (ev.key === "Escape") { dlg.destroy(); document.removeEventListener("keydown", esc); }
        };
        document.addEventListener("keydown", esc);
    }

    _hasFlashcardPanel() {
        return !!document.querySelector(
            '[data-key="dialog-opencard"], [data-key="dialog-viewcards"], .card__main, [data-type="siyuan-card"]'
        );
    }

    // ==================== 原插件 PC 路径（Alt+0/openTab card，本插件不再调用，保留参考） ====================

    async _openNative() {
        if (this._hasFlashcardPanel()) return;

        // 原生闪卡复习：Alt+0 官方快捷键（与手动打开完全一致的数据流）
        // 注：合成键盘事件 isTrusted=false，移动端 3.8.0 已不响应；PC 端仍有效，失败自动降级
        this._log("模拟 Alt+0 打开原生闪卡复习", true, "PC");
        document.dispatchEvent(new KeyboardEvent("keydown", {
            key: "0", code: "Digit0", keyCode: 48,
            altKey: true, bubbles: true, cancelable: true
        }));
        await this._delay(700);
        if (this._hasFlashcardPanel()) return;

        this._log("Alt+0 未打开闪卡界面", false, "尝试 openTab 兜底");
        // 兜底 1：官方 openTab 页签（全部卡，不依赖快捷键）
        try {
            await openTab({ app: this.app, card: { type: "all" } });
            await this._delay(800);
            if (this._hasFlashcardPanel()) return;
            this._log("openTab 全部卡页签未出现", false, "");
        } catch (e) {
            this._log("openTab 异常", false, (e && e.message) || String(e));
        }
        // 兜底 2：数据驱动 + 官方 Dialog
        await this._openCustomReview("all", "", "全部闪卡");
        this._saveProbe();
    }

    // ==================== 移动端：数据驱动 + 官方 Dialog 复习 ====================

    _waitForFn(fn, timeout) {
        return new Promise(function(resolve) {
            var t0 = Date.now();
            (function poll() {
                var v = fn();
                if (v) { resolve(v); return; }
                if (Date.now() - t0 > timeout) { resolve(null); return; }
                setTimeout(poll, 120);
            })();
        });
    }

    _getNativeFilterBtn() {
        return document.querySelector(
            '[data-key="dialog-opencard"] [data-type="filter"],' +
            '[data-key="dialog-viewcards"] [data-type="filter"],' +
            '.card__main [data-type="filter"]'
        );
    }

    /**
     * v6.2 的源码级自动筛选（官方「筛选 → 文件树 → 选中笔记本 → 确定」路径）。
     * 自 v6.3 起弃用：改走数据驱动精确拉卡（_openCustomReview），
     * 不再依赖官方 DOM 结构与合成事件。此函数仅保留作参考。
     */
    async _autoFilterNotebook(nb) {
        // 1. 点击原生筛选按钮，弹出菜单
        var fb = this._getNativeFilterBtn();
        this._log("找到原生筛选按钮", !!fb);
        if (!fb) return false;
        fb.click();

        // 2. 等待菜单中的「文件树」项出现（菜单构建是异步的：getRiffDecks → popup）
        var menuItem = await this._waitForFn(function() {
            return document.querySelector('.b3-menu__item[data-id="fileTree"]');
        }, 3000);
        this._log("筛选菜单「文件树」项出现", !!menuItem);
        if (!menuItem) return false;

        // 3. 点击「文件树」→ movePathTo 对话框打开
        menuItem.click();

        // 4. 等待 movePathTo 对话框 + 笔记本列表渲染完成（setNoteBook 异步）
        var li = await this._waitForFn(function() {
            var dialogEl = document.querySelector('[data-key="dialog-movepathto"]');
            if (!dialogEl) return null;
            return dialogEl.querySelector('#foldTree li[data-box="' + nb.id + '"]');
        }, 4000);
        this._log("文件树对话框 + 目标笔记本出现", !!li, nb.name);
        if (!li) return false;

        // 5. 设置焦点：只操作焦点类（不点击 li，避免触发 getLeaf 展开拖慢时序）
        document.querySelectorAll('#foldTree .b3-list-item--focus, #foldList .b3-list-item--focus').forEach(function(el) {
            el.classList.remove("b3-list-item--focus");
        });
        li.classList.add("b3-list-item--focus");
        await this._delay(100);

        // 6. 点击「确定」→ cb → 设置 filterElement 属性 + fetchNewRound
        var dialogEl = document.querySelector('[data-key="dialog-movepathto"]');
        var confirmBtn = dialogEl ? dialogEl.querySelector(".b3-dialog__action .b3-button--text") : null;
        this._log("找到「确定」按钮", !!confirmBtn);
        if (!confirmBtn) return false;
        confirmBtn.click();

        // 7. 验证：filterElement 的 data-cardtype / data-id 已更新为该笔记本
        var ok = await this._waitForFn(function() {
            var f = document.querySelector(
                '[data-key="dialog-opencard"] [data-type="filter"],' +
                '[data-key="dialog-viewcards"] [data-type="filter"],' +
                '.card__main [data-type="filter"]'
            );
            return f && f.getAttribute("data-cardtype") === "notebook" && f.getAttribute("data-id") === nb.id;
        }, 3000);
        this._log("自动筛选生效验证", !!ok, ok ? nb.name : "属性未更新");
        return !!ok;
    }

    _findOpenCardByData() {
        var found = null;
        // 精确探测：常见暴露位置
        var roots = [
            window,
            (window.siyuan || {}),
            (window.siyuan && window.siyuan.card) || {},
            (window.siyuan && window.siyuan.flashcard) || {}
        ];
        for (var r = 0; r < roots.length && !found; r++) {
            if (typeof roots[r].openCardByData === "function") {
                found = roots[r].openCardByData;
            }
        }
        // 模糊探测：记录疑似暴露的全局函数（只记录不调用，便于排查）
        try {
            var wkeys = Object.keys(window);
            for (var i = 0; i < wkeys.length; i++) {
                var wk = wkeys[i];
                if (/card|flash/i.test(wk) && typeof window[wk] === "function") {
                    this._log("window 疑似闪卡函数", true, "window." + wk + "()");
                }
            }
            if (window.siyuan) {
                var skeys = Object.keys(window.siyuan);
                for (var j = 0; j < skeys.length; j++) {
                    var sk = skeys[j];
                    if (/card|flash|open/i.test(sk) && typeof window.siyuan[sk] === "function") {
                        this._log("window.siyuan 疑似函数", true, "window.siyuan." + sk + "()");
                    }
                }
            }
        } catch (e) { /* 忽略 */ }
        return found;
    }

    /** 打开「全部闪卡」复习（openCardByData 优先，未暴露则数据驱动 Dialog） */
    async _openAllNative() {
        var ocbd = this._findOpenCardByData();
        this._log("探测 openCardByData", !!ocbd, ocbd ? "已暴露" : "未暴露");

        if (ocbd) {
            var cardsData = await this._fetchCards("all", "");
            if (cardsData && cardsData.cards && cardsData.cards.length) {
                try {
                    await ocbd(this.app, cardsData, "all", "", "全部闪卡");
                    await this._delay(500);
                    if (this._hasFlashcardPanel()) {
                        this._log("原生复习已打开", true, "全部卡");
                        return;
                    }
                    this._log("原生对话框未出现", false, "");
                } catch (e) {
                    this._log("openCardByData 异常", false, (e && e.message) || String(e));
                }
            } else {
                showMessage("没有待复习的闪卡", 3000);
                return;
            }
        }

        // 数据驱动 + 官方 Dialog（不再依赖 Alt+0 模拟按键）
        this._log("openCardByData 未暴露，走数据驱动 Dialog", true, "全部卡");
        await this._openCustomReview("all", "", "全部闪卡");
        this._saveProbe();
    }

    /** 选笔记本：数据驱动精确拉该笔记本的卡（替代源码级筛选路径） */
    async _openNativeForNotebook(nb) {
        var ocbd = this._findOpenCardByData();
        this._log("探测 openCardByData", !!ocbd, ocbd ? "已暴露" : "未暴露");

        if (ocbd) {
            var cardsData = await this._fetchCards("notebook", nb.id);
            this._log("拉取笔记本卡", !!cardsData, cardsData ? ((cardsData.cards || []).length + " 张") : "");
            if (cardsData && cardsData.cards && cardsData.cards.length) {
                try {
                    await ocbd(this.app, cardsData, "notebook", nb.id, nb.name);
                    await this._delay(500);
                    if (this._hasFlashcardPanel()) {
                        this._log("原生复习已打开", true, nb.name);
                        showMessage("已打开「" + nb.name + "」复习", 2000);
                        return true;
                    }
                    this._log("原生对话框未出现", false, "");
                } catch (e) {
                    this._log("openCardByData 异常", false, (e && e.message) || String(e));
                }
            } else {
                showMessage("没有待复习的闪卡", 3000);
                return true;
            }
        }

        // 数据驱动直接拉该笔记本的卡
        this._log("openCardByData 未暴露，数据驱动按笔记本复习", true, nb.name);
        await this._openCustomReview("notebook", nb.id, nb.name);
        this._saveProbe();
        return true;
    }

    _saveProbe() {
        try {
            var blob = new Blob([JSON.stringify({ ts: Date.now(), diag: this._diag })], { type: "application/json" });
            var fd = new FormData();
            fd.append("path", PROBE_PATH);
            fd.append("file", new File([blob], "probe.json"));
            fd.append("isDir", "false");
            // 原生 fetch + FormData（SDK 的 fetchSyncPost 会 JSON 序列化 body，无法上传 FormData）
            fetch("/api/file/putFile", { method: "POST", body: fd })
                .then(function(res) { return res.json(); })
                .then(function(j) {
                    if (j && j.code === 0) {
                        console.log("[FlashcardPC] 探测结果已保存 -> " + PROBE_PATH);
                    } else {
                        console.warn("[FlashcardPC] 保存探测结果失败:", j && j.msg);
                    }
                })
                .catch(function(e) {
                    console.warn("[FlashcardPC] 保存探测结果失败:", e);
                });
        } catch (e) {
            console.warn("[FlashcardPC] 保存探测结果失败:", e);
        }
    }

    // ==================== 清理所有闪卡界面（保证单一 .card__main） ====================

    async _purgeFlashcardUI() {
        // 1. 官方 dialogs 数组：销毁闪卡 dialog（含 element.data-key 或内部含 dialog-opencard）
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
                try { d.destroy(); } catch (e) { /* 忽略 */ }
            }
        }
        await this._delay(200);

        // 2. 兜底：移除页面上残留的 .card__main（不在自研复习面板内）
        document.querySelectorAll(".card__main").forEach(function(el) {
            if (!el.closest(".fqa-review")) {
                try { el.remove(); } catch (e) { /* 忽略 */ }
            }
        });

        // 3. 清理 siyuan-card tab 内的闪卡内容（若存在）
        document.querySelectorAll('[data-type="siyuan-card"] .card__main').forEach(function(el) {
            try { el.remove(); } catch (e) { /* 忽略 */ }
        });

        await this._delay(100);
    }

    // ==================== 关闭闪卡页签（PC） ====================

    _closeCardTabs() {
        if (typeof getAllTabs !== "function") return;
        try {
            getAllTabs("siyuan-card").forEach(function(t) {
                if (t && typeof t.close === "function") {
                    try { t.close(); } catch (e) { /* 忽略单个页签异常 */ }
                }
            });
        } catch (e) {
            console.warn("[FlashcardPC] 关闭闪卡页签失败:", e);
        }
    }

    /** 关闭自研复习页签 */
    _closeReviewTabs() {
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
    }

    // ==================== 自研筛选面板 ====================

    _closePanel() {
        if (this._panel) { this._panel.remove(); this._panel = null; }
    }

    _bindEsc(fn) {
        if (this._escFn) { document.removeEventListener("keydown", this._escFn); }
        this._escFn = function(e) {
            if (e.key === "Escape") fn();
        };
        document.addEventListener("keydown", this._escFn);
    }

    _showPanel(title, items, onPick) {
        var self = this;
        this._closePanel();

        if (!items.length) {
            showMessage("没有可选的笔记本", 3000);
            return;
        }

        var panel = document.createElement("div");
        panel.className = "fqa-panel" + (MOBILE ? " fqa-panel--fullscreen" : "");

        var itemsHtml = items.map(function(it) {
            return '<div class="fqa-tag-item" data-idx="' + it._idx + '">' +
                '<span class="fqa-tag-icon">' + (it.icon || "📚") + '</span>' +
                '<span class="fqa-tag-name">' + self._esc(it.title) + '</span>' +
                (it.subtitle ? '<span class="fqa-tag-count">' + self._esc(it.subtitle) + '</span>' : '') +
                (it.extra ? '<span class="fqa-tag-count fqa-tag-extra">' + self._esc(it.extra) + '</span>' : '') +
                '</div>';
        }).join("");

        panel.innerHTML =
            '<div class="fqa-panel-head">' +
                '<span class="fqa-panel-title">' + self._esc(title) + '</span>' +
                '<button class="fqa-panel-close">✕</button>' +
            '</div>' +
            '<div class="fqa-tag-list">' + itemsHtml + '</div>' +
            '<div class="fqa-panel-foot">共 ' + items.length + ' 项</div>';

        // 移动端全屏（CSS 类），PC 端悬浮在悬浮球附近
        if (!MOBILE) {
            var br = this._ball.getBoundingClientRect();
            var pw = 360;
            var ph = Math.min(520, items.length * 46 + 90);
            var l = (br.right || innerWidth - 20) - pw;
            var t = (br.top || 150) + SZ + 8;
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
        panel.querySelectorAll(".fqa-tag-item").forEach(function(item) {
            item.addEventListener("click", function(e) {
                e.stopPropagation();
                var idx = parseInt(item.getAttribute("data-idx"), 10);
                self._closePanel();
                if (items[idx]) onPick(items[idx]);
            });
        });
        setTimeout(function() {
            var h = function(e) {
                if (!panel.contains(e.target) && !self._ball.contains(e.target)) {
                    self._closePanel();
                    document.removeEventListener("click", h);
                }
            };
            document.addEventListener("click", h);
        }, 50);
        this._bindEsc(function() { self._closePanel(); });
    }

    // ==================== 置顶文档 / 置顶标签（持久化到 pinned.json） ====================

    /** 读取置顶列表。返回 { docs: [id...], tags: [name...] } */
    async _loadPinned() {
        try {
            // getFile 成功时直接返回文件内容（JSON 文件 → 解析后的对象）；
            // 文件不存在时返回 { code: 404, ... }
            var res = await fetchSyncPost("/api/file/getFile", { path: PINNED_PATH });
            if (res && res.code === 404) return { docs: [], tags: [] };
            var obj = res && res.data && typeof res.data === "object" ? res.data : res;
            if (obj && Array.isArray(obj.docs) && Array.isArray(obj.tags)) {
                return { docs: obj.docs, tags: obj.tags };
            }
        } catch (e) {
            console.warn("[FlashcardPC] 读取置顶列表失败:", e);
        }
        return { docs: [], tags: [] };
    }

    /** 保存置顶列表到 pinned.json */
    async _savePinned(pinned) {
        try {
            var blob = new Blob([JSON.stringify(pinned)], { type: "application/json" });
            var fd = new FormData();
            fd.append("path", PINNED_PATH);
            fd.append("file", new File([blob], "pinned.json"));
            fd.append("isDir", "false");
            await fetch("/api/file/putFile", { method: "POST", body: fd });
        } catch (e) {
            console.warn("[FlashcardPC] 保存置顶列表失败:", e);
        }
    }

    /** 切换文档置顶状态并返回新状态 */
    async _togglePinDoc(docId) {
        var pinned = await this._loadPinned();
        var idx = pinned.docs.indexOf(docId);
        if (idx >= 0) { pinned.docs.splice(idx, 1); }
        else { pinned.docs.unshift(docId); }
        await this._savePinned(pinned);
        return idx < 0;
    }

    /** 切换标签置顶状态并返回新状态 */
    async _togglePinTag(tagName) {
        var pinned = await this._loadPinned();
        var idx = pinned.tags.indexOf(tagName);
        if (idx >= 0) { pinned.tags.splice(idx, 1); }
        else { pinned.tags.unshift(tagName); }
        await this._savePinned(pinned);
        return idx < 0;
    }

    /**
     * 选择复习范围面板：双页签 ——「按文档」/「按标签」。
     * 默认页签由 defaultTab 决定（"doc" | "tag"）。
     */
    async _showFilterPanel(defaultTab) {
        var self = this;
        this._closePanel();
        var nbs = await this._fetchFlashcardNotebooks();
        var tags = await this._fetchTags();
        var pinned = await this._loadPinned();

        var panel = document.createElement("div");
        panel.className = "fqa-panel" + (MOBILE ? " fqa-panel--fullscreen" : "");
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
            '<div class="fqa-panel-foot"></div>';

        // 移动端全屏（CSS 类），PC 端悬浮在悬浮球附近
        if (!MOBILE) {
            var br = this._ball.getBoundingClientRect();
            var pw = 360;
            var ph = Math.min(520, Math.max(nbs.length + 1, tags.length) * 46 + 140);
            var l = (br.right || innerWidth - 20) - pw;
            var t = (br.top || 150) + SZ + 8;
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

        // 页签切换 → 重渲染列表
        panel.querySelectorAll(".fqa-panel-tab").forEach(function(tab) {
            tab.addEventListener("click", function(e) {
                e.stopPropagation();
                panel.querySelectorAll(".fqa-panel-tab").forEach(function(t) {
                    t.classList.toggle("is-active", t === tab);
                });
                self._renderFilterTab(panel, tab.getAttribute("data-tab"), nbs, tags, pinned);
            });
        });

        // 初始渲染默认页签
        var start = defaultTab === "tag" ? "tag" : "doc";
        panel.querySelectorAll(".fqa-panel-tab").forEach(function(t) {
            t.classList.toggle("is-active", t.getAttribute("data-tab") === start);
        });
        this._renderFilterTab(panel, start, nbs, tags, pinned);

        setTimeout(function() {
            var h = function(e) {
                if (!panel.contains(e.target) && !self._ball.contains(e.target)) {
                    self._closePanel();
                    document.removeEventListener("click", h);
                }
            };
            document.addEventListener("click", h);
        }, 50);
        this._bindEsc(function() { self._closePanel(); });
    }

    /** 渲染指定页签的列表 */
    _renderFilterTab(panel, tabName, nbs, tags, pinned) {
        var self = this;
        var list = panel.querySelector(".fqa-tag-list");
        var foot = panel.querySelector(".fqa-panel-foot");
        list.innerHTML = "";
        pinned = pinned || { docs: [], tags: [] };

        if (tabName === "tag") {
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
                    '<span class="fqa-tag-count">' + self._esc(subtitle) + '</span>' +
                    (extra ? '<span class="fqa-tag-count fqa-tag-extra">' + self._esc(extra) + '</span>' : '') +
                    '<span class="fqa-pin-btn' + (isPin ? " is-pinned" : "") + '" title="' + (isPin ? "取消置顶" : "置顶") + '">📌</span>';
                item.addEventListener("click", function(e) {
                    e.stopPropagation();
                    self._closePanel();
                    self._openTagReview(t.name);
                });
                item.querySelector(".fqa-pin-btn").addEventListener("click", function(e) {
                    e.stopPropagation();
                    self._togglePinTag(t.name).then(function() {
                        self._loadPinned().then(function(p) {
                            self._renderFilterTab(panel, "tag", nbs, tags, p);
                        });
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
                (nb.subtitle ? '<span class="fqa-tag-count">' + self._esc(nb.subtitle) + '</span>' : '') +
                (nb.extra ? '<span class="fqa-tag-count fqa-tag-extra">' + self._esc(nb.extra) + '</span>' : '') +
                (!nb.all ? '<span class="fqa-pin-btn' + (nb.pinned ? " is-pinned" : "") + '" title="' + (nb.pinned ? "取消置顶" : "置顶") + '">📌</span>' : '');
            item.addEventListener("click", function(e) {
                e.stopPropagation();
                self._closePanel();
                if (nb.all) {
                    // 全部闪卡复习（PC 页签 / 移动端 Dialog）
                    if (MOBILE) { self._openAllNative(); }
                    else { self._openTabReview("all", "", "全部闪卡"); }
                } else {
                    self._pickNotebook(nb);
                }
            });
            var pinBtn = item.querySelector(".fqa-pin-btn");
            if (pinBtn) {
                pinBtn.addEventListener("click", function(e) {
                    e.stopPropagation();
                    self._togglePinDoc(nb.id).then(function() {
                        self._loadPinned().then(function(p) {
                            self._renderFilterTab(panel, "doc", nbs, tags, p);
                        });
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
    }

    /**
     * 置顶项拖动排序。
     * keyList 为已置顶 key 数组（pinned.docs / pinned.tags，保持置顶顺序）。
     * 仅置顶项可拖；拖到另一置顶项上/下方时，重排该 keyList 并回调 onOrdered(新顺序)。
     */
    _bindDragSort(list, keyList, onOrdered) {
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
    }

    _clearDragHints(list) {
        list.querySelectorAll(".fqa-tag-item.is-dragging, .fqa-tag-item.is-drop-target").forEach(function(x) {
            x.classList.remove("is-dragging", "is-drop-target");
        });
    }

    // ==================== v0.2.8：按标签筛选闪卡 ====================

    /**
     * 获取全部标签（SQL 直查 blocks.tag 字段，仅统计文档级标签，扁平化 + 计数）。
     * 每个标签附带：docs(文档ID数组)、count(总卡数)、due(到期卡数)。
     * 卡数统计：文档下闪卡块（blocks.ial 含 custom-riff-decks）总数，含未到期；到期数由全部到期卡映射得出。
     */
    async _fetchTags() {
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

            // 收集所有标签下的文档 ID
            var allDocIds = [];
            tags.forEach(function(t) {
                t.docs.forEach(function(d) {
                    if (allDocIds.indexOf(d) < 0) allDocIds.push(d);
                });
            });
            var inClause = allDocIds.map(function(x) { return "'" + x + "'"; }).join(",");

            // 1) 每文档总闪卡数（含未到期）
            var totalMap = {};
            try {
                var rT = await fetchSyncPost("/api/query/sql", {
                    stmt: "SELECT root_id, COUNT(*) AS cnt FROM blocks WHERE root_id IN (" + inClause +
                        ") AND ial LIKE '%custom-riff-decks%' GROUP BY root_id"
                });
                if (rT && rT.code === 0 && rT.data) {
                    rT.data.forEach(function(x) {
                        if (x && x.root_id) totalMap[x.root_id] = x.cnt;
                    });
                }
            } catch (e) {
                console.error("[FlashcardPC] 统计标签文档卡数失败:", e);
            }

            // 2) 每文档到期卡数：逐文档 getTreeRiffDueCards（与按文档复习一致，可靠）
            var dueMap = await this._getDocsDueCount(allDocIds);

            // 3) 聚合到标签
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
            return tags;
        } catch (e) {
            console.error("[FlashcardPC] 获取标签失败:", e);
            return [];
        }
    }

    /**
     * 批量统计每个文档的到期卡数（逐文档调 getTreeRiffDueCards，与按文档复习一致）。
     * 返回 { docId: 到期数 }
     */
    async _getDocsDueCount(docIds) {
        var self = this;
        var dueMap = {};
        var jobs = docIds.map(function(docId) {
            return fetchSyncPost("/api/riff/getTreeRiffDueCards", {
                rootID: docId, reviewedCards: []
            }).then(function(rt) {
                if (rt && rt.code === 0 && rt.data) {
                    dueMap[docId] = (rt.data.cards || []).length;
                } else {
                    dueMap[docId] = 0;
                }
            }).catch(function() {
                dueMap[docId] = 0;
            });
        });
        await Promise.all(jobs);
        return dueMap;
    }

    /**
     * v0.2.8：按标签复习——直接复习该标签下所有文档内的闪卡。
     * 数据驱动：逐文档 getTreeRiffDueCards（与按文档复习一致），合并去重。
     */
    async _openTagReview(tagName) {
        this._log("按标签复习", true, tagName);
        if (MOBILE) {
            await this._openCustomReview("tag", tagName, "标签：" + tagName);
        } else {
            await this._openTabReview("tag", tagName, "标签：" + tagName);
        }
    }

    /** SQL 关键字转义（防注入 + LIKE 通配符转义） */
    _sqlEsc(s) {
        return String(s)
            .replace(/\\/g, "\\\\")
            .replace(/'/g, "''")
            .replace(/%/g, "\\%")
            .replace(/_/g, "\\_");
    }

    /**
     * 获取带指定标签的全部文档（仅文档块，v0.2.8）。
     * 思源标签存储在 blocks.tag 字段（格式 #标签名#，空格分隔多个）：
     *   · 文档块 tag = 文档的标签
     */
    async _getTagDocs(tagName) {
        try {
            var esc = this._sqlEsc(tagName);
            var res = await fetchSyncPost("/api/query/sql", {
                stmt: "SELECT id, content, box, root_id FROM blocks WHERE type='d' AND tag LIKE '%#" + esc + "#%'"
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
    }

    async _fetchFlashcardNotebooks() {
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
    }

    _nbIcon(icon) {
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
    }

    // ==================== 选中笔记本 → 打开复习 ====================

    async _pickNotebook(nb) {
        this._diag = [];
        this._log("选择笔记本", true, nb.name);

        // 1. 彻底清理所有闪卡界面（保证统计插件只看到一个 .card__main）
        await this._purgeFlashcardUI();

        if (MOBILE) {
            // 移动端：数据驱动精确按笔记本复习（官方 Dialog）
            await this._openNativeForNotebook(nb);
            this._saveProbe();
            return;
        }

        // PC 版：数据驱动按笔记本复习（右侧页签栏）
        await this._openTabReview("notebook", nb.id, nb.name);
    }

    // ==================== 复习面板（页签/Dialog 承载，数据驱动） ====================

    async _fetchCards(cardType, id, reviewedCards) {
        // 返回 cardsData {cards, unreviewedCount, unreviewedNewCardCount, unreviewedOldCardCount}
        // reviewedCards: 已复习的卡（用于批次拉取下一批）
        var rc = reviewedCards || [];
        try {
            if (cardType === "notebook") {
                var r = await fetchSyncPost("/api/riff/getNotebookRiffDueCards", {
                    notebook: id, reviewedCards: rc
                });
                if (r && r.code === 0 && r.data) return r.data;
                this._log("按笔记本拉卡失败", false, (r && r.msg) || "code != 0");
                return null;
            }
            if (cardType === "doc") {
                // v0.2.5：当前文档（文档树）的到期闪卡，对齐原生 Alt+F「间隔重复」
                var rt = await fetchSyncPost("/api/riff/getTreeRiffDueCards", {
                    rootID: id, reviewedCards: rc
                });
                if (rt && rt.code === 0 && rt.data) return rt.data;
                this._log("按文档拉卡失败", false, (rt && rt.msg) || "code != 0");
                return null;
            }
            if (cardType === "deck") {
                var rd = await fetchSyncPost("/api/riff/getRiffDueCards", {
                    deckID: id, reviewedCards: rc
                });
                if (rd && rd.code === 0 && rd.data) return rd.data;
                this._log("按卡包拉卡失败", false, (rd && rd.msg) || "code != 0");
                return null;
            }
            if (cardType === "tag") {
                // v0.2.8：按标签复习——逐文档 getTreeRiffDueCards（与按文档复习一致），合并去重
                var tagDocs = await this._getTagDocs(id);
                this._log("标签文档匹配", tagDocs.length > 0, tagDocs.length + " 个文档");
                var docIds = tagDocs.map(function(d) { return d.id; });
                var allCards = [];
                var seenCard = {};
                var jobs = docIds.map(function(docId) {
                    return fetchSyncPost("/api/riff/getTreeRiffDueCards", {
                        rootID: docId, reviewedCards: rc
                    }).then(function(rt) {
                        if (rt && rt.code === 0 && rt.data && rt.data.cards) {
                            rt.data.cards.forEach(function(c) {
                                if (c && c.cardID && !seenCard[c.cardID]) {
                                    seenCard[c.cardID] = 1;
                                    allCards.push(c);
                                }
                            });
                        }
                    }).catch(function() { /* 忽略单文档失败 */ });
                });
                await Promise.all(jobs);
                return {
                    cards: allCards,
                    unreviewedCount: allCards.length,
                    unreviewedNewCardCount: allCards.filter(function(c) { return c.state === 0; }).length,
                    unreviewedOldCardCount: allCards.filter(function(c) { return c.state !== 0; }).length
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
            this._log("全部卡拉取失败", false, (r2 && r2.msg) || "code != 0");
            return null;
        } catch (e) {
            this._log("拉卡 API 异常", false, e && e.message);
            return null;
        }
    }

    /** 复习数据准备：清理旧界面 → 拉卡 → 设置状态。返回是否成功。 */
    async _prepareReviewData(cardType, id, title) {
        this._diag = [];
        this._closeReview();

        // 保证页面上只有一个 .card__main（统计定位准确）
        await this._purgeFlashcardUI();

        // 数据驱动拉卡（官方内核 API，不模拟任何 UI）
        var cardsData = await this._fetchCards(cardType, id);
        this._log("拉取闪卡", !!cardsData, cardsData ? ((cardsData.cards || []).length + " 张") : "");
        if (!cardsData || !cardsData.cards || !cardsData.cards.length) {
            var remain = (cardsData && cardsData.unreviewedCount) ? cardsData.unreviewedCount : 0;
            showMessage("没有待复习的闪卡" + (remain ? "（剩余 " + remain + " 张尚未到期）" : ""), 3000);
            this._log("待复习卡为空", false,
                "新卡 " + (cardsData && cardsData.unreviewedNewCardCount) +
                " / 到期 " + (cardsData && cardsData.unreviewedOldCardCount));
            return false;
        }

        this._cardsData = cardsData;
        this._cards = cardsData.cards || [];
        this._cardType = cardType;
        this._cardID = id;
        this._cardTitle = title || "";
        this._idx = 0;
        return true;
    }

    /** 复习界面 HTML（页签 / Dialog 共用；含打卡统计条 + 文档路径行） */
    _reviewHtml() {
        return '<div class="fqa-review">' +
                '<div class="fqa-review-head">' +
                    '<span class="fqa-review-title"></span>' +
                    '<span class="fqa-review-meta"></span>' +
                    '<span class="fqa-review-progress"></span>' +
                    '<button class="fqa-review-nb" title="筛选">📚</button>' +
                    '<button class="fqa-review-more" title="更多">⋯</button>' +
                    '<button class="fqa-review-close" title="关闭">✕</button>' +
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
                            '<button class="fqa-btn fqa-btn-prev" data-type="-2" title="' + (MOBILE ? "上一步" : "上一步 (p/q)") + '">← 上一步</button>' +
                            '<button class="fqa-btn fqa-btn-reveal">显示答案</button>' +
                            '<button class="fqa-btn fqa-btn-skip" data-type="-3">💤 跳过</button>' +
                        '</div>' +
                        '<div class="fqa-actions-after fn__none">' +
                            '<button class="fqa-btn fqa-btn-prev" data-type="-2" title="' + (MOBILE ? "上一步" : "上一步 (p/q)") + '">← 上一步</button>' +
                            '<button class="fqa-btn fqa-btn-skip" data-type="-3">💤 跳过</button>' +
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
    }

    /** 绑定复习界面事件（页签 / Dialog / 兜底面板共用） */
    _bindReviewEvents(reviewEl) {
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
        // 打卡统计条：点击打开所在文档（仅 PC，v0.2.7）
        if (!MOBILE) {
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
    }

    /** PC 版：打开复习页签（页签栏右侧窗口） */
    async _openTabReview(cardType, id, title) {
        var ok = await this._prepareReviewData(cardType, id, title);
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
            this._log("打开复习页签（右侧）", true, t);
        } catch (e) {
            this._log("复习页签打开失败，降级 Dialog", false, (e && e.message) || String(e));
            await this._openCustomReview(cardType, id, title);
        }
    }

    /**
     * 复习面板（Dialog 承载，数据驱动）：移动端主路径 / PC 页签失败兜底。
     * 功能对齐原生：更多菜单 / 上一步 / 批次拉取 / 筛选菜单 / 挖空规则。
     */
    async _openCustomReview(cardType, id, title) {
        var ok = await this._prepareReviewData(cardType, id, title);
        if (!ok) return;

        var self = this;
        var dlg = null;
        try {
            dlg = new Dialog({
                positionId: "dialog-opencard",
                content: this._reviewHtml(),
                width: MOBILE ? "100vw" : "92vw",
                height: MOBILE ? "100dvh" : "88vh",
                hideCloseIcon: true,
                destroyCallback: function() {
                    self._review = null;
                    self._cards = [];
                    self._cardsData = null;
                    self._idx = 0;
                }
            });
        } catch (e) {
            this._log("官方 Dialog 创建失败", false, (e && e.message) || String(e));
        }

        if (!dlg || !dlg.element) {
            // 极端兜底：自研固定定位面板（Dialog 不可用时的最后手段）
            this._log("降级为自研复习面板", true, "");
            var div = document.createElement("div");
            div.className = "fqa-review" + (MOBILE ? " fqa-review--fullscreen" : "");
            div.innerHTML = this._reviewHtml();
            if (!MOBILE) {
                var w = Math.min(innerWidth - 40, 1200);
                var h = Math.min(innerHeight - 40, 900);
                div.style.cssText = "width:" + w + "px;height:" + h + "px;left:" + ((innerWidth - w) / 2) + "px;top:" + ((innerHeight - h) / 2) + "px";
            }
            document.body.appendChild(div);
            this._review = div;
            this._bindReviewEvents(div.querySelector(".fqa-review"));
            div.querySelector(".fqa-review-title").textContent = title || "闪卡复习";
            this._updateMeta();
            this._renderCard();
            return;
        }

        dlg.element.setAttribute("data-key", "dialog-opencard");
        dlg.element.classList.add("fqa-dialog");
        this._review = dlg;
        this._bindReviewEvents(dlg.element.querySelector(".fqa-review"));
        dlg.element.querySelector(".fqa-review-title").textContent = title || "闪卡复习";
        this._updateMeta();
        this._renderCard();
    }

    /** 头部计数显示（对齐原生：新卡 / 到期卡） */
    _updateMeta() {
        if (!this._review) return;
        var el = this._review.element ? this._review.element : this._review;
        if (!el || !el.querySelector) return;
        var cd = this._cardsData || {};
        var meta = "";
        if (this._cardType === "notebook" || this._cardType === "doc" || this._cardType === "tag") {
            meta = "新 " + (cd.unreviewedNewCardCount || 0) + " · 到期 " + (cd.unreviewedOldCardCount || 0);
        } else {
            meta = "待复习 " + ((cd.unreviewedNewCardCount || 0) + (cd.unreviewedOldCardCount || 0));
        }
        var m = el.querySelector(".fqa-review-meta");
        if (m) m.textContent = meta;
    }

    /** 筛选菜单（对齐原生：全部 / 按笔记本 / 卡包列表） */
    _openFilterMenu() {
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
            if (MOBILE) { menu.fullscreen(); } else { menu.open({ x: rect.left, y: rect.bottom }); }
        }).catch(function() {
            if (MOBILE) { menu.fullscreen(); } else { menu.open({ x: rect.left, y: rect.bottom }); }
        });
    }

    /** 更多菜单（对齐原生：设置到期时间 / 重置 / 删除闪卡 / 卡片信息） */
    _openMoreMenu(card) {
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
                (card.lastReview > 0 ? '<div class="fn__flex"><div class="fn__flex-1 ft__breakword">最后复习时间</div><div class="fn__space"></div><div>' + this._fmtDate(card.lastReview) + '</div></div>' : '')
        });
        if (MOBILE) { menu.fullscreen(); } else { menu.open({ x: rect.left, y: rect.bottom }); }
    }

    /** 设置到期时间（对齐原生：batchSetRiffCardsDueTime，随后移除当前卡） */
    _setDueTime(card) {
        var self = this;
        var dlg;
        try {
            dlg = new Dialog({
                title: "设置到期时间",
                content: '<div class="b3-dialog__content"><div class="b3-label__text">设置该卡片的到期天数</div><div class="fn__hr"></div><input class="b3-text-field fn__block" id="fqa-due-days" type="number" step="1" min="1" value="1"></div><div class="b3-dialog__action"><button class="b3-button b3-button--cancel" id="fqa-due-cancel">取消</button><div class="fn__space"></div><button class="b3-button b3-button--text" id="fqa-due-confirm">确定</button></div>',
                width: MOBILE ? "92vw" : "520px"
            });
        } catch (e) {
            showMessage("无法打开对话框", 2000);
            return;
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
                        self._decCardCount(card);
                        self._cards.splice(self._idx, 1);
                        self._idx--;
                        dlg.destroy();
                        self._updateMeta();
                        self._renderCard();
                        showMessage("已设置到期时间", 1500);
                        self._log("设置到期时间", true, card.blockID);
                    } else {
                        showMessage("设置失败：" + ((res && res.msg) || "未知错误"), 3000);
                    }
                }).catch(function(e) {
                    showMessage("设置失败", 3000);
                    self._log("设置到期时间失败", false, e && e.message);
                });
            });
        }
        if (input) { dlg.bindInput(input, function() { if (confirmBtn) confirmBtn.click(); }); input.focus(); input.select(); }
    }

    /** 重置卡片（对齐原生：resetRiffCards，转为新卡） */
    async _resetCard(card) {
        var self = this;
        try {
            var res = await fetchSyncPost("/api/riff/resetRiffCards", {
                type: this._cardType === "deck" ? "all" : this._cardType,
                id: this._cardID,
                deckID: QUICK_DECK_ID,
                blockIDs: [card.blockID]
            });
            if (res && res.code === 0) {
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
                this._log("重置卡片", true, card.blockID);
            } else {
                showMessage("重置失败：" + ((res && res.msg) || "未知错误"), 3000);
            }
        } catch (e) {
            this._log("重置卡片失败", false, e && e.message);
            showMessage("重置失败", 3000);
        }
    }

    /** 删除闪卡（对齐原生：transaction removeFlashcards，随后移除当前卡） */
    async _removeCard(card) {
        var self = this;
        try {
            var res = await fetchSyncPost("/api/transaction", {
                undo: [{ action: "removeFlashcards", deckID: QUICK_DECK_ID, blockIDs: [card.blockID] }],
                redo: []
            });
            if (res && res.code === 0) {
                this._decCardCount(card);
                this._cards.splice(this._idx, 1);
                this._idx--;
                this._updateMeta();
                this._renderCard();
                showMessage("已删除闪卡", 1500);
                this._log("删除闪卡", true, card.blockID);
            } else {
                showMessage("删除失败：" + ((res && res.msg) || "未知错误"), 3000);
                this._log("删除闪卡失败", false, res && res.msg);
            }
        } catch (e) {
            this._log("删除闪卡失败", false, e && e.message);
            showMessage("删除失败", 3000);
        }
    }

    /** 从计数中扣减一张卡（按 state 区分新卡/复习卡） */
    _decCardCount(card) {
        if (!this._cardsData) return;
        if (card.state === 0) {
            this._cardsData.unreviewedNewCardCount = Math.max(0, (this._cardsData.unreviewedNewCardCount || 0) - 1);
        } else {
            this._cardsData.unreviewedOldCardCount = Math.max(0, (this._cardsData.unreviewedOldCardCount || 0) - 1);
        }
    }

    /** 上一步（对齐原生 -2：回到上一张，重置为未显示答案） */
    _prev() {
        if (this._idx <= 0) return;
        this._idx--;
        this._renderCard();
        this._log("上一步", true, "");
    }

    /** 重新打开复习（切换范围：全部/笔记本/卡包） */
    async _reopenReview(cardType, id, title) {
        if (MOBILE) {
            await this._openCustomReview(cardType, id, title);
        } else {
            await this._openTabReview(cardType, id, title);
        }
    }

    /** 批次拉取：一批复习完后拉下一批（对齐原生 fetchNewRound） */
    async _fetchNextRound() {
        var self = this;
        this._log("拉取下一批", true, "已复习 " + this._cards.length + " 张");
        var cardsData = await this._fetchCards(this._cardType, this._cardID, this._cards);
        if (cardsData && cardsData.cards && cardsData.cards.length) {
            this._cardsData = cardsData;
            this._cards = cardsData.cards || [];
            this._idx = 0;
            this._updateMeta();
            this._renderCard();
            this._log("下一批已加载", true, this._cards.length + " 张");
        } else {
            // 全部完成
            this._cardsData = cardsData;
            this._cards = [];
            this._idx = 0;
            this._renderCard();
        }
    }

    /** 键盘快捷键（PC：空格/回车、0/x 跳过、p/q 上一步；不含 1-4 数字评分） */
    _bindKeys() {
        if (MOBILE) return;
        var self = this;
        this._unbindKeys();
        this._keysFn = function(e) {
            if (!self._review) return;
            var t = e.target;
            if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
            var el = self._review.element ? self._review.element : self._review;
            if (!el || !el.querySelector) return;
            var before = el.querySelector(".fqa-actions-before");
            var revealed = !before || before.classList.contains("fn__none");
            var k = e.key;
            if (k === " " || k === "Enter") {
                e.preventDefault();
                if (!revealed) { self._reveal(); } else { self._rate("3"); }  // 空格：未显示→显示答案；已显示→评分良好
            } else if (k === "0" || k === "x") {
                e.preventDefault();
                self._skip();
            } else if (k === "p" || k === "q") {
                e.preventDefault();
                self._prev();
            }
        };
        document.addEventListener("keydown", this._keysFn);
    }

    _unbindKeys() {
        if (this._keysFn) {
            document.removeEventListener("keydown", this._keysFn);
            this._keysFn = null;
        }
    }

    _closeReview() {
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
    }

    _emitFlashcardAction(type, card) {
        var plugins = this.app && this.app.plugins ? this.app.plugins : [];
        (plugins || []).forEach(function(p) {
            if (p && p.eventBus && typeof p.eventBus.emit === "function") {
                try {
                    p.eventBus.emit("click-flashcard-action", { type: type, card: card });
                } catch (e) { /* 忽略 */ }
            }
        });
    }

    /** 打卡统计条（v0.2.7：合并 flashcard-punch-card）——复习次数 / 遗忘次数 / 上次复习时间 */
    _renderStats(card) {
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
    }

    /** 文档路径行（v0.2.7：合并 flashcard-punch-card 路径显示，缓存 + 防串） */
    _renderStatsPath(blockId) {
        if (!blockId) return;
        var self = this;
        if (this._pathCache[blockId] !== undefined) {
            this._updatePathLine(this._pathCache[blockId]);
            return;
        }
        this._updatePathLine("…");
        fetchSyncPost("/api/block/getBlockBreadcrumb", { id: blockId, excludeTypes: [] }).then(function(res) {
            if (res && res.code === 0 && res.data && res.data.length) {
                // v0.2.7：缓存文档 rootID（统计条点击打开文档用）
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
    }

    /** 更新路径行文本（转义安全） */
    _updatePathLine(text) {
        var el = this._review.element ? this._review.element : this._review;
        var pEl = el ? el.querySelector(".fqa-stats__path-text") : null;
        if (!pEl) return;
        var div = document.createElement("div");
        div.textContent = text || "";
        pEl.innerHTML = div.innerHTML;
    }

    /** 点击统计条 → 打开当前卡片所在文档（仅 PC，v0.2.7） */
    _openStatsDoc() {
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
    }

    async _renderCard() {
        var self = this;
        if (!this._review) return;
        var dlg = this._review.element ? this._review.element : this._review;
        if (!dlg || !dlg.querySelector) return;

        if (this._idx >= this._cards.length) {
            dlg.querySelector(".fqa-review-progress").textContent = "完成";
            var doneEl = dlg.querySelector(".card__block");
            doneEl.innerHTML = '<div class="fqa-done">🎉 本次复习完成<br><small>共 ' + this._cards.length + ' 张闪卡</small></div>';
            dlg.querySelector(".fqa-actions-before").classList.add("fn__none");
            dlg.querySelector(".fqa-actions-after").classList.add("fn__none");
            var sEl = dlg.querySelector(".fqa-stats");
            if (sEl) {
                var ssEl = sEl.querySelector(".fqa-stats__stats");
                if (ssEl) ssEl.innerHTML = '<span class="fqa-stats__empty">本次复习完成</span>';
                var spEl = sEl.querySelector(".fqa-stats__path-text");
                if (spEl) spEl.innerHTML = "";
            }
            this._log("复习完成", true, this._cards.length + " 张");
            return;
        }

        var card = this._cards[this._idx];
        dlg.querySelector(".fqa-review-progress").textContent = (this._idx + 1) + " / " + this._cards.length;

        // 上一步按钮：第一张禁用（对齐原生）
        dlg.querySelectorAll(".fqa-btn-prev").forEach(function(btn) {
            if (self._idx === 0) { btn.setAttribute("disabled", "disabled"); }
            else { btn.removeAttribute("disabled"); }
        });

        var nd = card.nextDues || {};
        var labels = { "1": "遗忘", "2": "困难", "3": "良好", "4": "简单" };
        dlg.querySelectorAll(".fqa-rate").forEach(function(btn) {
            var t = btn.getAttribute("data-type");
            if (MOBILE) {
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

        // 打卡统计条 + 文档路径行（v0.2.7：随卡片渲染）
        this._renderStats(card);

        var res = await fetchSyncPost("/api/block/getBlockDOM", { id: card.blockID });
        var blockEl = dlg.querySelector(".card__block");
        if (res && res.code === 0 && res.data && res.data.dom) {
            blockEl.innerHTML = '<div class="protyle-wysiwyg">' + res.data.dom + '</div>';

            // ===== 图片：getFile 取 base64 → data URL（带认证，API Token / 加密笔记本均可用）=====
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
                    fetchSyncPost("/api/asset/getFile", { path: p }).then(function(r) {
                        if (r && r.code === 0 && r.data && r.data.content) {
                            imgEl.src = "data:" + mimeType + ";base64," + r.data.content;
                        }
                    }).catch(function() { /* 图片加载失败保持占位 */ });
                })(img, path, mime);
            });

            // ===== 挖空遮盖（对齐原生制卡规则，只遮盖「答案」部分）=====
            // 制卡规则（思源用户指南）：
            //   · mark 元素 = 挖空的答案 → 遮盖 mark
            //   · 超级块：第一个子块=问题，其余子块=答案 → 仅遮盖非首个子块
            //   · 列表：非子列表=问题，子列表=答案 → 仅遮盖列表项内的子列表
            //   · 标题：标题本身=问题（不遮盖），标题下方块=答案（单块渲染不涉及）
            var cfg = (window.siyuan && window.siyuan.config && window.siyuan.config.flashcard) || {};

            // 1. mark（行级挖空答案）
            if (cfg.mark !== false) {
                blockEl.querySelectorAll('[data-type~="mark"], mark').forEach(function(m) {
                    m.classList.add(FQA_CLOZE);
                });
            }

            // 2. 列表：子列表 = 答案 → 遮盖列表项内的子列表（非子列表=问题保持显示）
            if (cfg.list) {
                blockEl.querySelectorAll('.li > .list').forEach(function(m) {
                    m.classList.add(FQA_CLOZE);
                });
            }

            // 3. 超级块：第一个子块=问题（保持显示），其余子块=答案 → 遮盖非首个子块
            if (cfg.superBlock) {
                blockEl.querySelectorAll('.sb').forEach(function(sb) {
                    var ch = sb.children;
                    for (var i = 1; i < ch.length; i++) {
                        if (ch[i] && ch[i].classList) { ch[i].classList.add(FQA_CLOZE); }
                    }
                });
            }

            // 4. 标题制卡：标题=问题，不遮盖（原生渲染整篇文档才有「下方块」，
            //    单块渲染 getBlockDOM 只返回标题本身，此处不处理）

            this._log("渲染卡片", true, card.blockID);
        } else {
            blockEl.innerHTML = '<div class="fqa-empty-card">无法加载卡片内容</div>';
            this._log("渲染卡片", false, card.blockID);
        }

        dlg.querySelector(".fqa-actions-before").classList.remove("fn__none");
        dlg.querySelector(".fqa-actions-after").classList.add("fn__none");
    }

    _reveal() {
        if (!this._review) return;
        var dlg = this._review.element ? this._review.element : this._review;
        if (!dlg || !dlg.querySelectorAll) return;
        dlg.querySelectorAll("." + FQA_CLOZE).forEach(function(m) {
            m.classList.remove(FQA_CLOZE);
        });
        dlg.querySelector(".fqa-actions-before").classList.add("fn__none");
        dlg.querySelector(".fqa-actions-after").classList.remove("fn__none");
    }

    async _rate(type) {
        var card = this._cards[this._idx];
        if (!card) return;
        var self = this;

        try {
            await fetchSyncPost("/api/riff/reviewRiffCard", {
                deckID: card.deckID,
                cardID: card.cardID,
                rating: parseInt(type, 10),
                reviewedCards: this._cards.map(function(c) { return { cardID: c.cardID }; })
            });
            this._log("评分", true, type + " " + card.blockID);
        } catch (e) {
            this._log("评分", false, (e && e.message) || String(e));
        }

        this._emitFlashcardAction(type, card);

        this._idx++;
        if (this._idx >= this._cards.length) {
            // 批次末尾：拉下一批（对齐原生 fetchNewRound）
            await this._fetchNextRound();
        } else {
            setTimeout(function() { self._renderCard(); }, 150);
        }
    }

    async _skip() {
        var card = this._cards[this._idx];
        if (!card) return;
        var self = this;

        try {
            await fetchSyncPost("/api/riff/skipReviewRiffCard", {
                deckID: card.deckID, cardID: card.cardID
            });
            this._log("跳过", true, card.blockID);
        } catch (e) { /* 忽略 */ }

        this._emitFlashcardAction("-3", card);

        this._idx++;
        if (this._idx >= this._cards.length) {
            await this._fetchNextRound();
        } else {
            setTimeout(function() { self._renderCard(); }, 150);
        }
    }

    _delay(ms) {
        return new Promise(function(r) { setTimeout(r, ms); });
    }

    _fmtDate(ts) {
        try {
            var d = new Date(ts);
            return d.getFullYear() + "-" + this._pad(d.getMonth() + 1) + "-" + this._pad(d.getDate());
        } catch (e) { return ""; }
    }

    _dueStr(days) {
        var d = new Date(Date.now() + days * 86400000);
        return "" + d.getFullYear() + this._pad(d.getMonth() + 1) + this._pad(d.getDate()) +
            this._pad(d.getHours()) + this._pad(d.getMinutes()) + this._pad(d.getSeconds());
    }

    _pad(n) { return n < 10 ? "0" + n : "" + n; }

    _esc(s) {
        var d = document.createElement("div");
        d.textContent = s;
        return d.innerHTML;
    }
}

module.exports = FlashcardPc;
