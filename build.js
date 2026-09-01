#!/usr/bin/env node
/**
 * 闪卡小助手（ZY）打包脚本（零依赖，Node 自带 fs/path 即可）
 * 把 src/ 下的 CommonJS 模块合并为单文件 index.js（思源插件集市只需 index.js）。
 *
 * 用法：改完 src/ 源码后，在插件目录执行：
 *   node build.js
 *   node --check index.js   （语法自检）
 */
var fs = require("fs");
var path = require("path");

var SRC_DIR = path.join(__dirname, "src");
var OUT = path.join(__dirname, "index.js");
var ENTRY = "./main";

var BANNER = [
    "/**",
    " * 闪卡小助手（ZY）v19.0.0 —— 本文件由 build.js 从 src/ 模块打包生成，请勿直接修改！",
    " * 源码结构：src/main.js（入口/生命周期）、src/common.js（公共常量）、src/data.js（拉卡统计）、",
    " *           src/review.js（复习面板）、src/settings.js（设置/面包屑）、src/ui.js（悬浮球/筛选/Dock）",
    " * 改代码：改 src/ 下对应模块 → 在插件目录执行 node build.js → node --check index.js 验证",
    " *",
    " * 悬浮球交互：",
    " *   单击 → 「选择复习范围」面板（按文档 / 按标签双页签，支持置顶与拖动排序），已打开则收起",
    " *   选择 → 数据驱动复习（PC: 右侧页签；移动端: 自研全屏面板）",
    " *   Alt+F（PC）→ 复习当前打开的文档",
    " *   编辑器面包屑「复习当前文档」图标按钮（新版思源 3.8.2+ 的 addBreadcrumbButton 插件 API；旧版静默跳过）",
    " *   Dock 栏（左下，闪卡图标）→ 常驻「闪卡筛选」面板（与悬浮球同款筛选 UI，点选条目直接复习，Dock 保持开启）",
    " *   其他插件可调用 openReviewPanel() 切换复习面板（如「胶囊启动器」）",
    " *   插件设置（齿轮）可隐藏悬浮球 / 关闭面包屑复习按钮（只用胶囊启动器 / Alt+F 时开启）",
    " *",
    " * 复习数据全部来自官方内核 API（拉卡 / 评分 / 跳过），不模拟按键、不逆向官方 DOM。",
    " * 性能：标签统计带缓存（时长可设置，复习操作后失效）；逐文档拉卡并发上限 API_CONCURRENCY。",
    " */",
    ""
].join("\n");

function readModule(id) {
    var file = path.join(SRC_DIR, id.slice(2) + ".js");   // "./common" → src/common.js
    if (!fs.existsSync(file)) {
        throw new Error("[fqa-build] 找不到模块: " + id + " (" + file + ")");
    }
    return fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").replace(/\n+$/, "\n");
}

// 从入口递归收集相对依赖（require("./xxx")），得到稳定排序的模块表
function collect(entry, mods, order) {
    if (mods[entry]) return;
    var src = readModule(entry);
    mods[entry] = src;
    order.push(entry);
    var re = /require\("(\.\/[A-Za-z0-9_-]+)"\)/g;
    var m;
    while ((m = re.exec(src))) {
        collect(m[1], mods, order);
    }
}

var mods = {};
var order = [];
collect(ENTRY, mods, order);

var parts = [];
parts.push(BANNER);
parts.push("(function () {");
parts.push("    // ===== 由 build.js 生成的微型 CommonJS 模块加载器（模块体逐字嵌入，无任何改写） =====");
parts.push("    var __modules = {");
for (var i = 0; i < order.length; i++) {
    var id = order[i];
    parts.push("        " + JSON.stringify(id) + ": function (module, exports, require) {");
    parts.push(mods[id]);
    parts.push("        },");
}
parts.push("    };");
parts.push("    var __cache = {};");
parts.push("    function __require(id) {");
parts.push('        if (id === "siyuan") { return require("siyuan"); }');
parts.push("        if (__cache[id]) { return __cache[id].exports; }");
parts.push("        var fn = __modules[id];");
parts.push('        if (!fn) { throw new Error("[fqa-build] Cannot find module \'" + id + "\'"); }');
parts.push("        var mod = { exports: {} };");
parts.push("        __cache[id] = mod;");
parts.push("        fn(mod, mod.exports, __require);");
parts.push("        return mod.exports;");
parts.push("    }");
parts.push('    module.exports = __require("./main");');
parts.push("})();");

fs.writeFileSync(OUT, parts.join("\n") + "\n", "utf8");
console.log("[OK] index.js 已生成（" + order.length + " 个模块: " + order.join(" -> ") + "），共 " + fs.statSync(OUT).size + " 字节");
