/**
 * 闪卡小助手（ZY）—— 逾期按重学处理
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 *
 * ## 为什么思源端只能"重置"而不能像 IrReader 那样只改计算
 *
 * IrReader 用的是本地 ts-fsrs：可以在评分那一刻把 S/D 归零再算，卡片的历史
 * （复习次数、遗忘次数）原样保留。思源的评分在**内核**里跑（/api/riff/reviewRiffCard），
 * 前端拿不到下一次的 stability，也无法只改"这一次的算法输入"。能落地的等价手段只有
 * /api/riff/resetRiffCards（原生「重置」菜单用的就是它）—— 把卡变回新卡，复习次数清零。
 *
 * 所以这个功能的语义是**物理重置**，不是"这一次按重学算"。设置项里必须写清代价，
 * 并允许 0（关闭）。
 *
 * ## 怎么判断"逾期了几个周期"
 *
 * 优先用 `storage/riff/*.cards` 里的**真实** `Due` 与 `ScheduledDays`（见 cardstore.js）：
 * `(now - due) > 倍数 × scheduledDays`，和 IrReader 端完全同一口径。
 *
 * 读不到存储时（权限 / 格式变更），退回 `nextDues["3"]`（良好档）近似：
 * FSRS 里 R=90% 的间隔就是 stability，四档里的良好档最接近"上次给的间隔"。
 * ⚠️ 但良好档是**评分后**的值，逾期越久膨胀越多，会系统性抬高阈值、漏判
 * （2026-11-24 实测：真实口径该命中 67 张，近似口径只命中 41 张），所以它只是兜底。
 *
 * nextDues 的文案由内核生成（"5 分钟" / "20 天" / "1 个月 4 天"），解析见 _parseIntervalDays。
 * 内核若换了文案格式，最坏结果是解析成 0 → 该卡不参与重置（安全失败），不会误伤。
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;
var showMessage = require("siyuan").showMessage;
var C = require("./common");
var MODE = require("./core/mode");
var api = require("./core/api");
var CS = require("./cardstore");
var QUICK_DECK_ID = C.QUICK_DECK_ID;

var DAY_MS = 86400000;
/** Go 的零值时间（毫秒）。新卡 / 未复习过的卡 lastReview 就是这个值 */
var GO_ZERO_MS = -62135596800000;

module.exports = {
    /** 把内核的间隔文案换算成天："1 个月 4 天" → 34；"5 分钟" → 0.0035 */
    _parseIntervalDays: function (txt) {
        if (!txt || typeof txt !== "string") return 0;
        var days = 0;
        var m;
        if ((m = /(\d+)\s*年/.exec(txt))) days += parseInt(m[1], 10) * 365;
        // "个月" 与 "月" 都要认（内核文案是「1 个月 4 天」）
        if ((m = /(\d+)\s*个?\s*月/.exec(txt))) days += parseInt(m[1], 10) * 30;
        if ((m = /(\d+)\s*天/.exec(txt))) days += parseInt(m[1], 10);
        if ((m = /(\d+)\s*小时/.exec(txt))) days += parseInt(m[1], 10) / 24;
        if ((m = /(\d+)\s*分钟/.exec(txt))) days += parseInt(m[1], 10) / 1440;
        if ((m = /(\d+)\s*秒/.exec(txt))) days += parseInt(m[1], 10) / 86400;
        return days;
    },

    /**
     * 挑出"逾期超过 cycles 个周期"的复习卡（纯函数，便于单独验证）。
     * 新卡（state 0）与 lastReview 缺失/为零值的卡直接跳过。
     *
     * @param {Object} store cardstore.load() 的结果（blockID → {due, sched, state}）；
     *                       为 null 时退回 nextDues 近似
     */
    _pickOverdueCards: function (cards, cycles, now, store) {
        var hits = [];
        var n = Number(cycles) || 0;
        if (!cards || !cards.length || n <= 0) return hits;
        var t = typeof now === "number" ? now : Date.now();
        for (var i = 0; i < cards.length; i++) {
            var card = cards[i];
            if (!card || !card.blockID || card.state === 0) continue;

            // ① 真实排期：due 与 scheduledDays 都来自 storage/riff 的 .cards
            var rec = store && store[card.blockID];
            if (rec && rec.state !== 0 && rec.due > 0 && rec.sched > 0) {
                var overdueExact = (t - rec.due) / DAY_MS;
                if (overdueExact > n * rec.sched) {
                    hits.push({ card: card, interval: rec.sched, overdue: overdueExact, exact: true });
                }
                continue;   // 有真实数据就以它为准，不再用近似
            }

            // ② 兜底：良好档近似（见文件头说明，会偏松）
            var last = Number(card.lastReview);
            if (!isFinite(last) || last <= 0 || last === GO_ZERO_MS) continue;
            var interval = this._parseIntervalDays(card.nextDues && card.nextDues["3"]);
            if (!(interval > 0)) continue;   // 文案解析不出来 → 安全跳过
            var elapsed = (t - last) / DAY_MS;
            if (elapsed - interval > n * interval) {
                hits.push({ card: card, interval: interval, overdue: elapsed - interval, exact: false });
            }
        }
        return hits;
    },

    /**
     * 对一批刚拉到的到期卡执行"逾期按重学"：命中就调 resetRiffCards，并把本地卡片对象
     * 同步成新卡（否则同一次会话里还会显示旧的复习次数、四档预览也不对）。
     *
     * 返回实际重置的张数；失败只提示、不动本地状态（避免"界面说重置了、库里没重置"）。
     */
    _applyOverdueReset: async function (cardsData) {
        var cycles = Number(this._overdueResetCycles) || 0;
        if (cycles <= 0 || !cardsData || !cardsData.cards || !cardsData.cards.length) return 0;

        // ===== V2：判据直接取 reviewState 的 due / scheduledDays，不再读 .cards =====
        // 迁移后 storage/riff/*.cards 已冻结（内核 Decks 置空、不再回写），
        // 继续读文件会拿到迁移前一刻的旧值——这正是"静默算错"的来源。
        if ((await MODE.get()) === MODE.V2) {
            var nowV2 = Date.now();
            var DAY = 86400000;
            var hitIds = [];
            var byId = {};
            cardsData.cards.forEach(function (c) {
                if (!c || !c._v2 || !c.cardID) return;
                if (!c.scheduledDays || c.scheduledDays <= 0 || !c.due) return;
                var over = (nowV2 - c.due) / DAY;
                if (over > cycles * c.scheduledDays) {
                    hitIds.push(c.cardID);
                    byId[c.cardID] = c;
                }
            });
            if (!hitIds.length) return 0;

            var doneV2 = 0;
            for (var i = 0; i < hitIds.length; i += 200) {
                var chunk = hitIds.slice(i, i + 200);
                try {
                    var r = await api.manage({ action: "reset", cardIDs: chunk });
                    if (r && r.code === 0) {
                        doneV2 += chunk.length;
                        chunk.forEach(function (id) {
                            var c = byId[id];
                            if (!c) return;
                            c.state = 0;
                            c.stateName = "new";
                            c.due = 0;
                            c.scheduledDays = 0;
                            c.reps = 0;
                            c.lapses = 0;
                            c.stateRevisionID = "";
                        });
                    }
                } catch (e) { /* 单批失败不影响其它批 */ }
            }
            if (doneV2) {
                this._invalidateV2Cards();
                this._invalidateTagsCache();
                if (this._v2Render) { this._v2Render = {}; }
            }
            return doneV2;
        }

        // 先读真实排期；读不到时 store 为 null，_pickOverdueCards 自动退回近似
        var store = await CS.load();
        var hits = this._pickOverdueCards(cardsData.cards, cycles, Date.now(), store);
        if (!hits.length) return 0;

        // 按卡包分组：resetRiffCards 以 deckID 定位存储文件，跨卡包的卡必须分开提交
        var byDeck = {};
        var self = this;
        hits.forEach(function (h) {
            var deckID = h.card.deckID || QUICK_DECK_ID;
            if (!byDeck[deckID]) byDeck[deckID] = [];
            byDeck[deckID].push(h.card.blockID);
        });

        var done = {};
        var failed = 0;
        var deckIds = Object.keys(byDeck);
        for (var i = 0; i < deckIds.length; i++) {
            var deckID = deckIds[i];
            try {
                var res = await fetchSyncPost("/api/riff/resetRiffCards", {
                    // type "all" + 明确 deckID：与原生「重置」同一条路径，不受当前复习范围
                    // （全部 / 文档 / 标签 / 卡包）影响
                    type: "all",
                    id: "",
                    deckID: deckID,
                    blockIDs: byDeck[deckID]
                });
                if (res && res.code === 0) {
                    byDeck[deckID].forEach(function (b) { done[b] = 1; });
                } else {
                    failed += byDeck[deckID].length;
                }
            } catch (e) {
                failed += byDeck[deckID].length;
            }
        }

        var n = 0;
        for (var j = 0; j < hits.length; j++) {
            var card = hits[j].card;
            if (!done[card.blockID]) continue;
            card.lapses = 0;
            card.reps = 0;
            card.state = 0;
            card.lastReview = GO_ZERO_MS;
            card.nextDues = { "1": "1 分钟", "2": "5 分钟", "3": "10 分钟", "4": "6 天" };
            n++;
        }

        if (n > 0) {
            CS.invalidate();   // 存储已改，缓存里的 due/scheduledDays 作废
            // 计数同步：复习卡 → 新卡（顶栏「剩余 x 张」与新卡/老卡分布都靠这两个字段）
            cardsData.unreviewedOldCardCount = Math.max(0, (cardsData.unreviewedOldCardCount || 0) - n);
            cardsData.unreviewedNewCardCount = (cardsData.unreviewedNewCardCount || 0) + n;
            if (self._invalidateTagsCache) self._invalidateTagsCache();
            showMessage("已按重学处理 " + n + " 张逾期卡（复习次数已清零）", 3000);
        }
        if (failed > 0) {
            showMessage("有 " + failed + " 张逾期卡重置失败，可在卡片「更多」菜单里手动重置", 4000);
        }
        return n;
    }
};
