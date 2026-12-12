/**
 * 闪卡小助手（ZY）v20.0.3 —— 公共常量与工具
 * 源码模块：由 build.js 打包合并进 index.js，请勿直接修改 index.js。
 */

/** 移动端判定（每次调用时求值，窗口宽度跨阈值后行为自适应；悬浮球尺寸等创建时属性仍取加载时结果） */
function isMobile() {
    return /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || innerWidth < 768;
}

var SZ = isMobile() ? 44 : 36;   // 悬浮球直径（与胶囊启动器球体同径：移动端 44 / PC 36）
var BALL_Z = isMobile() ? 1101 : 999;   // 移动端悬浮球浮于自研面板之上（面板 1001~1030 / 复习 1002）
var QUICK_DECK_ID = "20230218211946-2kw8jgx";   // 官方快捷卡包（删除闪卡/重置用）
var PINNED_PATH = "/data/storage/petal/siyuan-flashcard-zy/pinned.json";
var SETTINGS_PATH = "/data/storage/petal/siyuan-flashcard-zy/settings.json";
var NOTES_PATH = "/data/storage/petal/siyuan-flashcard-zy/notes.json";   // 卡片点评（按 cardID 索引）
var TAB_TYPE = "fqa-review";        // 复习页签类型（实际注册名为 this.name + TAB_TYPE）
var API_CONCURRENCY = isMobile() ? 4 : 8;   // 逐文档拉卡/统计并发上限（PC 本地内核可更高；移动端保守）
var SQL_IN_CHUNK = 400;             // 标签文档卡数 SQL 的 IN 分片，避免超长语句

// ==================== 时间口径（与官方前端逐条对齐）====================
// 官方对应实现：app/src/card/flashcardV2Session.ts 的 nextLocalDay、
// flashcardV2Calendar.ts 的 flashcardV2ReviewDay / flashcardV2DueAfterDays。
// 关键点：凡是「一天」都走日历换算（setHours / setDate），**不用 +86400000**，
// 否则跨月、跨年、夏令时都会偏（86400000 只在不涉及时区边界时成立）。

/** 下一个本地复习日界（本地次日 0 点）——评分时的 buryUntil 用它 */
function nextLocalDay(ts) {
    var d = new Date(ts === undefined ? Date.now() : ts);
    d.setHours(24, 0, 0, 0);
    return d.getTime();
}

/** 本地复习日起点（今日 0 点） */
function localDayStart(ts) {
    var d = new Date(ts === undefined ? Date.now() : ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
}

/**
 * 「N 天后到期」的绝对时刻，官方 flashcardV2DueAfterDays 的移植：
 * 按本地日历加天数并清零秒（保留当前时分），不是 now + N×86400000。
 */
function dueAfterDays(now, days) {
    var d = new Date(now === undefined ? Date.now() : now);
    d.setDate(d.getDate() + Number(days || 0));
    d.setSeconds(0, 0);
    return d.getTime();
}

/**
 * 思源「设置 → 闪卡 → 默认打开方式」。
 * 0 弹窗，1 新页签，2 右侧分屏，3 新窗口。缺省与旧版一样走弹窗。
 */
function reviewHostKind() {
    var n = 0;
    try {
        if (typeof window !== "undefined" && window.siyuan && window.siyuan.config &&
            window.siyuan.config.flashcard && typeof window.siyuan.config.flashcard.openMode === "number") {
            n = window.siyuan.config.flashcard.openMode;
        }
    } catch (e) { /* 配置还没挂上时按弹窗 */ }
    if (n === 1) return "tab";
    if (n === 2) return "split";
    if (n === 3) return "window";
    return "dialog";
}

/**
 * 此刻「可复习的到期卡」——口径对齐内核 CardSearchResult.isStudyEligible + Due <= now：
 * 暂停、埋藏未到期、优先级为 paused、待编辑、卡源已失效，都不算到期。
 * 插件自己的队列与各项计数必须走这一条，否则会列出/统计到内核根本不让评的卡
 * （评分时会报 "flashcard is no longer eligible for normal review"）。
 */
function isDueCard(card, now) {
    if (!card) return false;
    var t = now === undefined ? Date.now() : now;
    if (card.suspended) return false;
    if ((card.buriedUntil || 0) > t) return false;
    if (card.effectivePriority === "paused") return false;
    if (card.editLater) return false;
    if (card.generationStatus && card.generationStatus !== "active") return false;
    return (Number(card.due) || 0) <= t;
}

module.exports = {
    isMobile: isMobile,
    SZ: SZ,
    BALL_Z: BALL_Z,
    QUICK_DECK_ID: QUICK_DECK_ID,
    PINNED_PATH: PINNED_PATH,
    SETTINGS_PATH: SETTINGS_PATH,
    NOTES_PATH: NOTES_PATH,
    TAB_TYPE: TAB_TYPE,
    API_CONCURRENCY: API_CONCURRENCY,
    SQL_IN_CHUNK: SQL_IN_CHUNK,
    nextLocalDay: nextLocalDay,
    localDayStart: localDayStart,
    dueAfterDays: dueAfterDays,
    isDueCard: isDueCard,
    reviewHostKind: reviewHostKind
};
