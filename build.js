#!/usr/bin/env node
/**
 * 闪卡小助手（ZY）打包脚本（零依赖，Node 自带 fs/path 即可）
 * 把 src/ 下的 CommonJS 模块合并为单文件 index.js（思源插件集市只需 index.js）。
 *
 * 支持子目录：require("./core/api") 会解析到 src/core/api.js，
 * 且 core/ 内部的 require("./render") 按**自身所在目录**解析（不是 src/ 根）。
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
    " * 闪卡小助手（ZY）v28.0.4 —— 本文件由 build.js 从 src/ 模块打包生成，请勿直接修改！",
    " * 源码结构：src/main.js（入口/生命周期）、src/common.js（公共常量）、",
    " *           src/core/mode.js（模式探测）、src/core/api.js（Flashcard V2 接口层）、",
    " *           src/core/render.js（V2 渲染模型 → DOM）、",
    " *           src/data.js（拉卡统计）、src/review.js（复习面板）、src/manage.js（闪卡管理面板）、",
    " *           src/settings.js（设置/面包屑）、src/ui.js（悬浮球/筛选/Dock）、src/overdue.js（逾期重学）、",
    " *           src/conflicts.js（内核实体冲突兜底）、src/workspace.js（工作空间切换：胶囊/Alt+W）、",
    " *           src/make.js（制卡入口：Alt+K 命令 + 块图标菜单）",
    " * 改代码：改 src/ 下对应模块 → 在插件目录执行 node build.js → node --check index.js 验证",
    " *",
    " * 内核适配：思源 3.9 起闪卡底层换成 Flashcard V2，旧 /api/riff/* 退化为兼容投影层。",
    " *   探测：/api/flashcard/getMigrationStatus → Active/Preparing/LegacyDiverged 视为 V2。",
    " *   拉卡：previewReviewSet(returnCards) 全量 + 本地按范围过滤（不再逐文档打内核）。",
    " *   渲染：getRenderModel → references → getBlockDOMs（批量）→ 拼 HTML。",
    " *   评分：reviewCard（rating = again/hard/good/easy；不传 sessionID 故不受每日限额）。",
    " *   撤销：undoReview（真正的排期回滚，比旧版仅回退 UI 更正确）。",
    " *   旧内核（<3.9）自动走原 /api/riff 路径，行为不变。",
    " *",
    " * 悬浮球交互：",
    " *   单击 → 「选择复习范围」面板（只按标签选，支持置顶与拖动排序），已打开则收起",
    " *   选择 → 数据驱动复习（PC: 右侧页签；移动端: 自研全屏面板）",
    " *   Alt+F（PC）→ 复习当前打开的文档",
    " *   Alt+K（PC）→ 制卡：光标所在块 / 选中块一键做成「块闪卡」（块图标菜单也有一级入口）",
    " *   编辑器面包屑「复习当前文档」图标按钮（新版思源 3.8.2+ 的 addBreadcrumbButton 插件 API；旧版静默跳过）",
    " *   Dock 栏（左下，闪卡图标）→ 常驻「闪卡筛选」面板（与悬浮球同款筛选 UI，点选条目直接复习，Dock 保持开启）",
    " *   其他插件可调用 openReviewPanel() 切换复习面板（如「胶囊启动器」）",
    " *   插件设置（齿轮）可隐藏悬浮球 / 关闭面包屑复习按钮（只用胶囊启动器 / Alt+F 时开启）",
    " *",
    " * 复习数据全部来自官方内核 API（拉卡 / 评分 / 跳过），不模拟按键、不逆向官方 DOM。",
    " */",
    ""
].join("\n");

/** "./core/api" → "core/api"（内部统一用不带 ./ 的 key） */
function toKey(id) {
    return id.replace(/^\.\//, "");
}

/** Node 侧解析依赖：fromId="core/api", dep="./render" → "./core/render" */
function resolveDep(fromId, dep) {
    var dir = fromId.indexOf("/") >= 0 ? fromId.slice(0, fromId.lastIndexOf("/")) : "";
    var raw = (dir ? dir + "/" : "") + dep.replace(/^\.\//, "");
    var parts = raw.split("/");
    var out = [];
    for (var i = 0; i < parts.length; i++) {
        var p = parts[i];
        if (!p || p === ".") continue;
        if (p === "..") { out.pop(); continue; }
        out.push(p);
    }
    return "./" + out.join("/");
}

function readModule(id) {
    var file = path.join(SRC_DIR, toKey(id) + ".js");
    if (!fs.existsSync(file)) {
        throw new Error("[fqa-build] 找不到模块: " + id + " (" + file + ")");
    }
    return fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").replace(/\n+$/, "\n");
}

// 从入口递归收集相对依赖（require("./xxx")），得到稳定排序的模块表
function collect(id, mods, order) {
    var key = toKey(id);
    if (mods[key]) return;
    var src = readModule(key);
    mods[key] = src;
    order.push(key);
    // 同时认 "./x" 与 "../x"：子目录模块（core/）引用根目录的公共模块要用 ".."
    var re = /require\("(\.\.?\/[A-Za-z0-9_\/.-]+)"\)/g;
    var m;
    while ((m = re.exec(src))) {
        collect(resolveDep(key, m[1]), mods, order);
    }
}

var mods = {};
var order = [];
collect(ENTRY, mods, order);

var parts = [];
parts.push(BANNER);
parts.push("(function () {");
parts.push("    // ===== 由 build.js 生成的微型 CommonJS 加载器（模块体逐字嵌入，无任何改写） =====");
parts.push("    var __modules = {};");
for (var i = 0; i < order.length; i++) {
    var id = order[i];
    parts.push("    __modules[\"./" + id + "\"] = function (module, exports, require) {");
    parts.push(mods[id]);
    parts.push("    };");
}
parts.push("    var __cache = {};");
parts.push("    // 相对依赖按调用方所在目录解析：\"./core/api\" 里的 require(\"./render\") → \"./core/render\"，");
parts.push("    // \"./core/api\" 里的 require(\"../common\") → \"./common\"（与 Node 侧 resolveDep 同一套规则）");
parts.push("    function __norm(fromId, dep) {");
parts.push("        if (dep.slice(0, 1) !== \".\") { return dep; }");
parts.push("        var slash = fromId.lastIndexOf(\"/\");");
parts.push("        var dir = slash > 0 ? fromId.slice(0, slash) : \"\";");
parts.push("        var parts = ((dir ? dir + \"/\" : \"\") + dep).split(\"/\");");
parts.push("        var out = [];");
parts.push("        for (var i = 0; i < parts.length; i++) {");
parts.push("            var p = parts[i];");
parts.push("            if (!p || p === \".\") { continue; }");
parts.push("            if (p === \"..\") { out.pop(); continue; }");
parts.push("            out.push(p);");
parts.push("        }");
parts.push("        return \"./\" + out.join(\"/\");");
parts.push("    }");
parts.push("    function __mkRequire(fromId) {");
parts.push("        return function (dep) {");
parts.push("            if (dep === \"siyuan\") { return require(\"siyuan\"); }");
parts.push("            return __require(__norm(fromId, dep));");
parts.push("        };");
parts.push("    }");
parts.push("    function __require(id) {");
parts.push("        if (__cache[id]) { return __cache[id].exports; }");
parts.push("        var fn = __modules[id];");
parts.push("        if (!fn) { throw new Error(\"[fqa-build] Cannot find module '\" + id + \"'\"); }");
parts.push("        var mod = { exports: {} };");
parts.push("        __cache[id] = mod;");
parts.push("        fn(mod, mod.exports, __mkRequire(id));");
parts.push("        return mod.exports;");
parts.push("    }");
parts.push('    module.exports = __require("./main");');
parts.push("})();");

fs.writeFileSync(OUT, parts.join("\n") + "\n", "utf8");
console.log("[OK] index.js 已生成（" + order.length + " 个模块: " + order.map(function (k) { return "./" + k; }).join(" -> ") + "），共 " + fs.statSync(OUT).size + " 字节");
