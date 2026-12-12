/**
 * 题面插进页面之后的后处理，对齐官方复习：
 *   · ProtyleMethod 画公式、代码、图表、数据库、页签
 *   · 去掉内容可编辑，避免点进题面就出现光标
 *   · 解开卡源自己的折叠，否则揭晓后编辑器样式仍把答案藏着
 *   · 补上音视频 / 网页框 / 挂件
 *   · 查询嵌入：//!js 按官方 blockRender 执行；还没填上的 SQL 走 searchEmbedBlock，最多 4 层
 *   · 动态块引展开成被引用的块（沿引用链走到环或 8 层）
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;

var STEPS = [
    "mathRender",
    "plantumlRender",
    "mermaidRender",
    "flowchartRender",
    "chartRender",
    "graphvizRender",
    "mindmapRender",
    "abcRender",
    "htmlRender",
    "highlightRender",
    "avRender",
    "tabsRender"
];

function method() {
    try {
        var sy = require("siyuan");
        return sy && sy.ProtyleMethod;
    } catch (e) {
        return null;
    }
}

function renderers(el) {
    var api = method();
    if (!api) return;
    STEPS.forEach(function (name) {
        var fn = api[name];
        if (typeof fn !== "function") return;
        try { fn(el); } catch (e) { /* 单类渲染失败留源码，不挡住整张卡 */ }
    });
}

function freeze(el) {
    el.querySelectorAll('[contenteditable]:not([contenteditable="false"])').forEach(function (n) {
        n.setAttribute("contenteditable", "false");
    });
}

/** 只解开这张卡自己的折叠。标题下正文、列表项里的子列表揭晓后才看得见。 */
function unfoldSource(el) {
    el.querySelectorAll("[data-flashcard-reference]").forEach(function (ref) {
        var id = ref.getAttribute("data-flashcard-reference");
        var kids = ref.children;
        for (var k = 0; k < kids.length; k++) {
            var item = kids[k];
            if (item.getAttribute("data-node-id") !== id) continue;
            var type = item.getAttribute("data-type") || "";
            if (item.getAttribute("fold") === "1" && (type === "NodeListItem" || item.classList.contains("li"))) {
                item.removeAttribute("fold");
            }
            if (type !== "NodeHeading") continue;
            var sib = item.nextElementSibling;
            while (sib) {
                sib.removeAttribute("fold");
                sib.removeAttribute("heading-fold");
                sib.removeAttribute("parent-heading");
                sib = sib.nextElementSibling;
            }
        }
    });
}

var REF_DEPTH = 8;
var EMBED_DEPTH = 4;
var frameListener = false;

function bindMedia(el) {
    el.querySelectorAll("audio, video, source, iframe").forEach(function (node) {
        var src = node.getAttribute("src") || "";
        var raw = node.getAttribute("data-src") || "";
        if (!raw || raw.indexOf("data:") === 0) return;
        if (src && src.indexOf("data:") !== 0) return;
        node.setAttribute("src", raw);
    });
}

function frameSrc(raw) {
    var src = String(raw || "").trim();
    if (!src || /^javascript:/i.test(src)) return "";
    if (/^https?:/i.test(src) || src.charAt(0) === "/" || src.indexOf("data:") === 0) return src;
    return "/" + src.replace(/^\.?\//, "");
}

function listenFrameSize() {
    if (frameListener || typeof window === "undefined") return;
    frameListener = true;
    window.addEventListener("message", function (e) {
        var frames = document.querySelectorAll(".card__block iframe");
        var data = e.data;
        var h = typeof data === "number" ? data : (data && (data.height || (data.data && data.data.height)));
        if (typeof h !== "number" || !(h > 20) || h > 4000) return;
        for (var i = 0; i < frames.length; i++) {
            if (frames[i].contentWindow === e.source) frames[i].style.height = Math.round(h) + "px";
        }
    });
}

function mountFrame(node, src) {
    if (!src || node.querySelector("iframe")) return;
    var box = document.createElement("div");
    box.className = "iframe-content";
    var iframe = document.createElement("iframe");
    iframe.setAttribute("src", src);
    iframe.setAttribute("sandbox", "allow-forms allow-presentation allow-same-origin allow-scripts allow-popups allow-modals");
    iframe.setAttribute("allowfullscreen", "true");
    iframe.setAttribute("frameborder", "0");
    box.appendChild(iframe);
    var attr = node.querySelector(":scope > .protyle-attr");
    if (attr) node.insertBefore(box, attr);
    else node.insertBefore(box, node.firstChild);
}

/** 挂件和网页框：内核 DOM 往往只有 data-src，框要在这里补上。 */
function renderFrames(el) {
    var api = method();
    if (api && typeof api.widgetRender === "function") {
        try { api.widgetRender(el); } catch (e) { /* 官方渲染器要编辑器上下文时，下面自己补 */ }
    }
    el.querySelectorAll('[data-type="NodeWidget"]').forEach(function (node) {
        if (node.getAttribute("data-render") === "true" && node.querySelector("iframe")) return;
        var src = frameSrc(node.getAttribute("data-src") || "");
        if (!src) return;
        node.setAttribute("data-render", "true");
        mountFrame(node, src);
    });
    el.querySelectorAll('[data-type="NodeIFrame"]').forEach(function (node) {
        if (node.querySelector("iframe")) return;
        var src = frameSrc(node.getAttribute("data-src") || "");
        if (!src) return;
        mountFrame(node, src);
    });
    listenFrameSize();
}

function unescapeStmt(raw) {
    var s = String(raw || "");
    try {
        var lute = require("siyuan").Lute;
        if (lute && typeof lute.UnEscapeHTMLStr === "function") return lute.UnEscapeHTMLStr(s);
    } catch (e) { /* 没有 Lute 时用属性里已经解开的文本 */ }
    return s;
}

function jsBlocked() {
    var sys = (typeof window !== "undefined" && window.siyuan && window.siyuan.config && window.siyuan.config.system) || {};
    if (sys.safeMode) return "安全模式下不执行脚本查询嵌入";
    if (sys.remoteKernel) return "远程内核不执行脚本查询嵌入";
    return "";
}

function headingModeOf(item) {
    var attr = item.getAttribute("custom-heading-mode");
    if (attr === "0" || attr === "1" || attr === "2") return parseInt(attr, 10);
    var editor = (typeof window !== "undefined" && window.siyuan && window.siyuan.config && window.siyuan.config.editor) || {};
    var n = Number(editor.headingEmbedMode);
    return n === 1 || n === 2 ? n : 0;
}

function breadcrumbOn(item) {
    var attr = item.getAttribute("breadcrumb");
    if (attr === "true") return true;
    if (attr === "false") return false;
    var editor = (typeof window !== "undefined" && window.siyuan && window.siyuan.config && window.siyuan.config.editor) || {};
    return !!editor.embedBlockBreadcrumb;
}

function embedNote(item, text) {
    if (item.querySelector(".protyle-wysiwyg__embed, .fqa-embed-note")) return;
    var el = document.createElement("div");
    el.className = "fqa-embed-note";
    el.textContent = text;
    var attr = item.querySelector(":scope > .protyle-attr");
    if (attr) item.insertBefore(el, attr);
    else item.appendChild(el);
}

function escText(s) {
    return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function embedHTML(blocks) {
    return (blocks || []).map(function (item) {
        var block = item && (item.block || item);
        if (!block || !block.content) return "";
        var names = [];
        (item.blockPaths || []).forEach(function (p) {
            var name = p && (p.name || "");
            if (!name) return;
            names.push(escText(String(name).replace(/<[^>]*>/g, "")));
        });
        var crumb = names.length
            ? '<div class="protyle-breadcrumb__bar">' + names.join('<span class="protyle-breadcrumb__slash"> / </span>') + "</div>"
            : "";
        return '<div class="fqa-embed-item">' + crumb + block.content + "</div>";
    }).join("");
}

function runJsEmbed(item, content, onNode, depth) {
    var idsPromise;
    try {
        idsPromise = new Function(
            "fetchSyncPost",
            "item",
            "protyle",
            "top",
            "return (async () => {\n" + content + "\n})();"
        )(fetchSyncPost, item, { disabled: true, notebookId: "", block: { rootID: "" } }, 0);
    } catch (e) {
        embedNote(item, "脚本查询嵌入无法执行");
        return Promise.resolve();
    }
    return Promise.resolve(idsPromise).then(function (includeIDs) {
        if (!item.isConnected || !Array.isArray(includeIDs)) return;
        var selfId = item.getAttribute("data-node-id") || "";
        var ids = [];
        var seen = {};
        includeIDs.forEach(function (id) {
            if (typeof id !== "string" || id === selfId || seen[id]) return;
            if (!/^\d{14}-[0-9a-z]{7}$/.test(id)) return;
            seen[id] = 1;
            if (ids.length < 128) ids.push(id);
        });
        if (!ids.length) { embedNote(item, "没有匹配的块"); return; }
        return fetchSyncPost("/api/search/getEmbedBlock", {
            embedBlockID: selfId,
            includeIDs: ids,
            headingMode: headingModeOf(item),
            breadcrumb: breadcrumbOn(item),
            notebook: ""
        }).then(function (res) {
            if (!item.isConnected) return;
            if (!res || res.code !== 0) { embedNote(item, "查询嵌入没有展开"); return; }
            return mountEmbed(item, (res.data && res.data.blocks) || [], onNode, depth);
        });
    }).catch(function () {
        if (item.isConnected) embedNote(item, "脚本查询嵌入没有展开");
    });
}

function mountEmbed(item, blocks, onNode, depth) {
    var html = embedHTML(blocks);
    if (!html) { embedNote(item, "没有匹配的块"); return Promise.resolve(); }
    var box = document.createElement("div");
    box.className = "protyle-wysiwyg__embed";
    box.innerHTML = html;
    var attr = item.querySelector(":scope > .protyle-attr");
    if (attr) item.insertBefore(box, attr);
    else item.appendChild(box);
    if (onNode) onNode(box);
    return finish(box, onNode, 0, null, depth + 1);
}

/** 还没被 render.js 填上的 SQL 嵌入，含脚本查询结果里再套的一层。 */
function runSqlEmbed(item, content, onNode, depth) {
    var selfId = item.getAttribute("data-node-id") || "";
    return fetchSyncPost("/api/search/searchEmbedBlock", {
        embedBlockID: selfId,
        stmt: content,
        headingMode: headingModeOf(item),
        excludeIDs: selfId ? [selfId] : [],
        breadcrumb: breadcrumbOn(item),
        notebook: ""
    }).then(function (res) {
        if (!item.isConnected) return;
        if (!res || res.code !== 0) { embedNote(item, "查询嵌入没有展开"); return; }
        return mountEmbed(item, (res.data && res.data.blocks) || [], onNode, depth);
    }).catch(function () {
        if (item.isConnected) embedNote(item, "查询嵌入没有展开");
    });
}

/**
 * 题面上还空着的查询嵌入。
 * 卡面自己的 SQL 已由 render.js 用 getBlockDOMsWithEmbed 填过，这里看到结果就跳过。
 */
function expandQueryEmbeds(el, onNode, depth) {
    if (!el || !el.querySelectorAll || depth >= EMBED_DEPTH) return Promise.resolve();
    var jobs = [];
    el.querySelectorAll('[data-type="NodeBlockQueryEmbed"]').forEach(function (item) {
        if (item.getAttribute("data-fqa-embed") === "1") return;
        if (item.querySelector(":scope > .protyle-wysiwyg__embed")) return;
        var content = unescapeStmt(item.getAttribute("data-content") || "").replace(/^\uFEFF/, "").trim();
        item.setAttribute("data-fqa-embed", "1");
        if (!content) { embedNote(item, "查询嵌入是空的"); return; }
        if (content.indexOf("//!js") === 0) {
            var blocked = jsBlocked();
            if (blocked) { embedNote(item, blocked); return; }
            jobs.push(runJsEmbed(item, content, onNode, depth));
            return;
        }
        jobs.push(runSqlEmbed(item, content, onNode, depth));
    });
    return Promise.all(jobs);
}

function expandRefs(el, onNode, depth, chain) {
    if (!el || !el.querySelectorAll || depth > REF_DEPTH) return Promise.resolve();
    chain = chain || {};
    var jobs = [];
    var ids = [];
    var seen = {};
    el.querySelectorAll('span[data-type~="block-ref"][data-subtype="d"]').forEach(function (span) {
        if (span.getAttribute("data-fqa-ref") === "1") return;
        var id = span.getAttribute("data-id");
        if (!id) return;
        span.setAttribute("data-fqa-ref", "1");
        if (chain[id]) return;
        jobs.push({ span: span, id: id });
        if (!seen[id]) { seen[id] = 1; ids.push(id); }
    });
    if (!ids.length) return Promise.resolve();
    return fetchSyncPost("/api/block/getBlockDOMs", { ids: ids }).then(function (res) {
        if (!res || res.code !== 0 || !res.data) return;
        var nested = [];
        jobs.forEach(function (job) {
            if (!job.span.isConnected) return;
            var html = res.data[job.id];
            if (!html) return;
            var box = document.createElement("div");
            box.className = "fqa-ref-block";
            box.innerHTML = html;
            job.span.insertAdjacentElement("afterend", box);
            var nextChain = Object.create(chain);
            nextChain[job.id] = 1;
            var next = finish(box, onNode, depth + 1, nextChain, 0);
            if (next && next.then) nested.push(next);
            if (onNode) onNode(box);
        });
        return Promise.all(nested);
    }).catch(function () { /* 引用块拉不到就留锚文本 */ });
}

function finish(el, onNode, refDepth, chain, embedDepth) {
    if (!el || !el.querySelectorAll) return Promise.resolve();
    unfoldSource(el);
    renderFrames(el);
    bindMedia(el);
    renderers(el);
    freeze(el);
    return expandQueryEmbeds(el, onNode, embedDepth || 0).then(function () {
        return expandRefs(el, onNode, refDepth || 0, chain);
    });
}

module.exports = {
    paint: function (el) { return finish(el, null, 0, null, 0); },
    finish: function (el, onNode) { return finish(el, onNode, 0, null, 0); }
};
