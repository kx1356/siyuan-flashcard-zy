/**
 * 闪卡小助手（ZY）v21 —— V2 卡片渲染层
 *
 * 内核的 getRenderModel **不返回 DOM**：它只给 references（块 ID + fieldID + role）、
 * template.frontSpec / backSpec、contextPolicy，以及各评分档的间隔文案。
 * 所以渲染 = renderModel → 批量 getBlockDOMs → 按 frontSpec/backSpec 挑选 references 拼 HTML。
 * （对齐官方 app/src/card/flashcardV2Session.ts 的 loadFlashcardV2DOMs 思路）
 *
 * 输出与旧渲染保持同形，让 review.js 的卡片区、图片处理、挖空遮盖都能直接复用：
 *   {frontHTML, backHTML, doms, blockIDs, primaryBlockID, intervals, isSingleBlock, model}
 */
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
        var htmlOf = function (list) {
            return list.map(function (r) { return doms[r.entityID] || ""; }).join("");
        };

        var tpl = model.template || {};
        var frontRefs = pickRefs(refs, tpl.frontSpec);
        var backRefs = pickRefs(refs, tpl.backSpec);
        // legacy-quick 的 frontSpec/backSpec 只有 {side,type}，没有 fieldID/role：
        // 此时整块既是正面也是背面（答案在块内部靠挖空/遮挡处理），与旧行为一致。
        if (!frontRefs.length) frontRefs = refs;
        if (!backRefs.length) backRefs = refs;

        return {
            model: model,
            cardID: cardID,
            doms: doms,
            blockIDs: blockIDs,
            primaryBlockID: blockIDs[0] || "",
            frontHTML: htmlOf(frontRefs),
            backHTML: htmlOf(backRefs),
            intervals: toNextDues(model.ratingIntervals),
            isSingleBlock: blockIDs.length <= 1,
            answerMode: (tpl.answerMode || "auto")
        };
    }
};
