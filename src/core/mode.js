/**
 * 闪卡小助手（ZY）v21 —— 内核闪卡模式探测
 *
 * 思源 3.9 起闪卡底层换成 Flashcard V2，旧 /api/riff/* 变成兼容投影层。
 * 判断依据只有 /api/flashcard/getMigrationStatus 的 state，**绝不用版本号**：
 *   · Active / Preparing / LegacyDiverged → V2 是权威存储（内核 isFlashcardV2AuthorityState）
 *   · Legacy（或接口不存在）→ 旧存储
 *
 * 缓存 60s：迁移由内核在启动加载闪卡时自动执行，插件运行期间状态极少变化；
 * 真变了（用户切回旧版）重载插件即可。
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;

var TTL_MS = 60 * 1000;
var V2_STATES = { Active: 1, Preparing: 1, LegacyDiverged: 1 };

var cache = { mode: "", at: 0, inflight: null };

function normalize(state) {
    return V2_STATES[state] ? "v2" : "legacy";
}

module.exports = {
    V2: "v2",
    LEGACY: "legacy",

    /**
     * @param {boolean} force 忽略缓存
     * @return {Promise<string>} "v2" | "legacy"
     */
    get: async function (force) {
        var now = Date.now();
        if (!force && cache.mode && now - cache.at < TTL_MS) return cache.mode;
        if (cache.inflight) return cache.inflight;

        var p = (async function () {
            var mode = "legacy";
            try {
                var res = await fetchSyncPost("/api/flashcard/getMigrationStatus", {});
                if (res && res.code === 0 && res.data) {
                    mode = normalize(res.data.state);
                }
            } catch (e) {
                // 3.9 以前没有该接口：fetchSyncPost 会 reject 或返回 code!==0，按旧存储处理
                mode = "legacy";
            }
            cache = { mode: mode, at: Date.now(), inflight: null };
            return mode;
        })();

        cache.inflight = p;
        return p;
    },

    isV2: async function (force) {
        return (await this.get(force)) === "v2";
    },

    /** 迁移状态原始值，供设置在需要时展示（Active / Legacy / ...） */
    rawState: async function () {
        try {
            var res = await fetchSyncPost("/api/flashcard/getMigrationStatus", {});
            if (res && res.code === 0 && res.data) return res.data.state || "";
        } catch (e) { /* 旧内核无此接口 */ }
        return "";
    },

    invalidate: function () {
        cache = { mode: "", at: 0, inflight: null };
    }
};
