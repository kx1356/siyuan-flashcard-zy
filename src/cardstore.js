/**
 * 闪卡小助手（ZY）—— 读取思源闪卡存储（storage/riff/*.cards）
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 *
 * ## 为什么不用 API 而要读文件
 *
 * `/api/riff/getRiffDueCards` 返回的卡片只有 cardID / blockID / deckID / state / reps /
 * lapses / lastReview / nextDues —— **没有 due，也没有 scheduledDays**。而"逾期了几个周期"
 * 恰恰需要这两个值。此前用 `nextDues["3"]`（良好档）近似"上次间隔"，但良好档是**评分后**
 * 的膨胀值，逾期越久膨胀越多，于是阈值被抬高、该重置的卡漏判（实测漏了一半）。
 *
 * 真实数据在 `data/storage/riff/<deckID>.cards`：MessagePack，map<CID, {CID,BID,NDues,C}>，
 * `C` 里才有 Due / ScheduledDays / Reps / State。`/api/file/getFile` 能直接取到这份二进制
 * （POST JSON 拿 arrayBuffer，不是 base64）。
 *
 * ## 失败即降级
 *
 * 目录读不到、文件损坏、内核改了格式 —— 全部返回 null，由 overdue.js 退回
 * nextDues 近似。宁可少判，也不要用错位数据去重置卡片。
 */
var MP = require("./msgpack");

var DIR = "/data/storage/riff";
var CACHE_TTL_MS = 30 * 1000;   // 同一批复习里只读一次；30s 后重读，避免刚重置又用旧值
var cache = { at: 0, map: null };

async function postJSON(url, body) {
    var res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error("[fqa-cardstore] http " + res.status + " " + url);
    return res.json();
}

/** 取二进制文件：思源对二进制直接返回原始内容；文件不存在时返回 JSON（{"code":404}） */
async function readBinary(path) {
    var res = await fetch("/api/file/getFile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: path })
    });
    if (!res.ok) throw new Error("[fqa-cardstore] http " + res.status);
    var ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct.indexOf("json") >= 0) throw new Error("[fqa-cardstore] 不是二进制：" + path);
    return new Uint8Array(await res.arrayBuffer());
}

function mergeDeck(map, root) {
    if (!root || typeof root !== "object") return 0;
    var n = 0;
    for (var cid in root) {
        var item = root[cid];
        if (!item || !item.C || !item.BID) continue;
        var c = item.C;
        var due = Number(c.Due) || 0;
        var rec = {
            due: due > 0 ? due : 0,                 // 毫秒；零值时间视为无
            sched: Number(c.ScheduledDays) || 0,
            reps: Number(c.Reps) || 0,
            state: Number(c.State) || 0,
            stability: Number(c.Stability) || 0
        };
        var prev = map[item.BID];
        // 同一块理论上只有一张卡；真有重复时取"最早到期"的那张（最容易命中重置）
        if (!prev || (rec.due > 0 && (!prev.due || rec.due < prev.due))) map[item.BID] = rec;
        n++;
    }
    return n;
}

module.exports = {
    /**
     * @param {boolean} force 忽略缓存（例如刚重置完要复核时）
     * @return {Promise<Object|null>} blockID → {due, sched, reps, state, stability}；失败为 null
     */
    load: async function (force) {
        var now = Date.now();
        if (!force && cache.map && now - cache.at < CACHE_TTL_MS) return cache.map;
        try {
            var dir = await postJSON("/api/file/readDir", { path: DIR });
            var list = (dir && dir.code === 0 && dir.data) || [];
            if (!list.length) throw new Error("[fqa-cardstore] 目录为空或不可读");
            var map = {};
            var files = 0;
            for (var i = 0; i < list.length; i++) {
                var name = (list[i] && list[i].name) || "";
                if (list[i] && list[i].isDir) continue;
                if (!/\.cards$/.test(name)) continue;   // logs/ 里是审计日志，不参与
                try {
                    var buf = await readBinary(DIR + "/" + name);
                    mergeDeck(map, MP.decode(buf));
                    files++;
                } catch (e) {
                    console.warn("[fqa-cardstore] 跳过", name, e);
                }
            }
            if (!files) throw new Error("[fqa-cardstore] 没有可解析的 .cards");
            cache = { at: now, map: map };
            return map;
        } catch (e) {
            console.warn("[fqa-cardstore] 读取失败，降级为四档近似：", e);
            return null;
        }
    },

    /** 清缓存（重置后强制下次重读） */
    invalidate: function () {
        cache = { at: 0, map: null };
    }
};
