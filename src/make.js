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
