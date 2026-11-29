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
