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
    SQL_IN_CHUNK: SQL_IN_CHUNK
};
