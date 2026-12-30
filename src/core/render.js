/**
 * 闪卡小助手（ZY）v21 —— V2 卡片渲染层
 *
 * 内核的 getRenderModel **不返回 DOM**：它只给 references（块 ID + fieldID + role）、
 * template.frontSpec / backSpec、contextPolicy，以及各评分档的间隔文案。
 * 所以渲染 = renderModel → 批量 getBlockDOMs → 按 frontSpec/backSpec 挑选 references 拼 HTML。
 * 块闪卡再对齐官方 loadFlashcardV2DOMs：标题带上下方正文、文档块补标题、查询嵌入展开。
 * contextPolicy 的祖先块 / 相邻块拼进 contextHTML。文档路径只由复习面板的统计条显示，题面上方不再铺面包屑。
 *
 * 输出与旧渲染保持同形，让 review.js 的卡片区、图片处理、挖空遮盖都能直接复用：
 *   {frontHTML, backHTML, contextHTML, doms, blockIDs, primaryBlockID, intervals, isSingleBlock, model}
 */
var fetchSyncPost = require("siyuan").fetchSyncPost;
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

function flashcardCfg() {
    return (typeof window !== "undefined" && window.siyuan && window.siyuan.config && window.siyuan.config.flashcard) || {};
}

/** 取卡片的 variantData（块闪卡没有这个字段，返回 {}）。
 *  内核可能把它序列化成 JSON 字符串返回（官方前端也会先反序列化），这里统一兜底解析，
 *  否则 isReviewMarks / Anki ord 这类判断在字符串形态下会静默失效。 */
function variantOf(model) {
    var v = model && model.card && model.card.variantData;
    if (!v) return {};
    if (typeof v === "string") {
        try { v = JSON.parse(v); } catch (e) { return {}; }
    }
    return (v && typeof v === "object") ? v : {};
}

function isReviewMarks(model) {
    return variantOf(model).mode === "reviewMarks";
}

/** 官方只对块闪卡展开标题下方和查询嵌入。旧内核没有 builtinType 时，按 sourceType=block 认。 */
function isBlockFlashcard(model) {
    var builtin = model.schema && model.schema.builtinType;
    if (builtin) return builtin === "block-flashcard";
    return !!(model.source && model.source.sourceType === "block");
}

function blockRefsOf(refs) {
    return (refs || []).filter(function (r) {
        return r && r.entityID && (!r.entityType || r.entityType === "block");
    });
}

function findNode(html, id) {
    var tpl = document.createElement("template");
    tpl.innerHTML = html || "";
    var nodes = tpl.content.querySelectorAll("[data-node-id]");
    for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].getAttribute("data-node-id") === id) return nodes[i];
    }
    return null;
}

/** 只去掉脚本和行内事件。网页框、挂件、音视频留在题面上，交给 paint 补 src。 */
function stripUnsafe(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll("script").forEach(function (n) { n.remove(); });
    root.querySelectorAll("*").forEach(function (el) {
        Array.prototype.slice.call(el.attributes).forEach(function (attr) {
            if (/^on/i.test(attr.name)) el.removeAttribute(attr.name);
        });
    });
}

function purifyEmbed(html) {
    if (typeof window !== "undefined" && window.DOMPurify && typeof window.DOMPurify.sanitize === "function") {
        return window.DOMPurify.sanitize(html, {
            ADD_TAGS: ["iframe", "object", "embed"],
            ADD_ATTR: ["allow", "allowfullscreen", "frameborder", "framespacing", "sandbox", "scrolling", "src"],
            FORBID_TAGS: ["script"]
        });
    }
    var box = document.createElement("div");
    box.innerHTML = html || "";
    stripUnsafe(box);
    return box.innerHTML;
}

/** 查询嵌入：SQL 走 getBlockDOMsWithEmbed。//!js 和没填上的 SQL 留在 DOM 里，由 paint 展开。 */
async function expandEmbeds(doms) {
    var selector = '[data-type="NodeBlockQueryEmbed"]';
    var templates = {};
    var embeds = {};
    Object.keys(doms).forEach(function (id) {
        var dom = doms[id] || "";
        if (dom.indexOf('data-type="NodeBlockQueryEmbed"') < 0) return;
        var template = document.createElement("template");
        template.innerHTML = dom;
        templates[id] = template;
        template.content.querySelectorAll(selector).forEach(function (item) {
            var statement = (item.getAttribute("data-content") || "").trim();
            var nodeId = item.getAttribute("data-node-id");
            if (!nodeId || !statement || statement.indexOf("//!js") === 0) return;
            if (!embeds[nodeId]) embeds[nodeId] = [];
            embeds[nodeId].push(item);
        });
    });
    var ids = Object.keys(embeds);
    if (!ids.length) return;
    var result;
    try {
        result = await fetchSyncPost("/api/block/getBlockDOMsWithEmbed", { ids: ids });
    } catch (e) { return; }
    if (!result || result.code !== 0 || !result.data) return;
    ids.forEach(function (id) {
        var raw = result.data[id] || "";
        var template = document.createElement("template");
        template.innerHTML = purifyEmbed(raw);
        var source = template.content.querySelector(selector);
        if (!source || source.getAttribute("data-node-id") !== id) return;
        var blocks = [];
        for (var i = 0; i < source.children.length; i++) {
            if (source.children[i].hasAttribute("data-node-id")) blocks.push(source.children[i]);
        }
        if (!blocks.length) return;
        (embeds[id] || []).forEach(function (host) {
            var content = document.createElement("div");
            content.className = "protyle-wysiwyg__embed";
            blocks.forEach(function (block) { content.appendChild(block.cloneNode(true)); });
            if (host.firstChild) host.insertBefore(content, host.firstChild);
            else host.appendChild(content);
        });
    });
    Object.keys(templates).forEach(function (id) {
        doms[id] = templates[id].innerHTML;
    });
}

/**
 * 块闪卡题面补全。返回「标题下方正文」的块 ID，上下文里要避开，避免答案提前露出来。
 */
async function prepareFace(model, refs, doms) {
    var concealed = [];
    if (!isBlockFlashcard(model) || isReviewMarks(model)) return concealed;
    var blocks = blockRefsOf(refs);
    if (blocks.length === 1) {
        var id = blocks[0].entityID;
        var source = findNode(doms[id] || "", id);
        var cfg = flashcardCfg();
        if (source && source.getAttribute("data-type") === "NodeHeading" &&
            (cfg.heading || source.getAttribute("fold") === "1")) {
            try {
                var heading = await fetchSyncPost("/api/block/getHeadingChildrenDOM", { id: id, removeFoldAttr: true });
                if (heading && heading.code === 0 && typeof heading.data === "string" && heading.data) {
                    doms[id] = heading.data;
                    var tpl = document.createElement("template");
                    tpl.innerHTML = heading.data;
                    tpl.content.querySelectorAll("[data-node-id]").forEach(function (n) {
                        var nid = n.getAttribute("data-node-id");
                        if (nid && nid !== id) concealed.push(nid);
                    });
                }
            } catch (e) { /* 接口不可用时仍只显示标题 */ }
        } else if (!source && Object.prototype.hasOwnProperty.call(doms, id)) {
            try {
                var title = await fetchSyncPost("/api/block/getDocTitle", { id: id });
                if (title && title.code === 0 && title.data && !title.data.empty && title.data.blockDOM) {
                    var box = document.createElement("template");
                    box.innerHTML = title.data.blockDOM;
                    var titleEl = box.content.querySelector("[data-document-title]");
                    if (titleEl) {
                        titleEl.removeAttribute("data-node-id");
                        titleEl.classList.add("h1");
                        doms[id] = titleEl.outerHTML + (doms[id] || "");
                    }
                }
            } catch (e2) { /* 没有文档标题就只留正文 */ }
        }
    }
    await expandEmbeds(doms);
    return concealed;
}

function plainText(html) {
    var d = document.createElement("div");
    d.innerHTML = html || "";
    return (d.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function clamp05(n) {
    n = Math.floor(Number(n) || 0);
    if (n < 0) return 0;
    if (n > 5) return 5;
    return n;
}

/**
 * 模板 contextPolicy 里的祖先块 / 相邻块。
 * 文档路径由复习面板统计条负责。题面上方不再重复铺面包屑：
 * 那条链会把上级标题、脚注和块全文拼进来，和统计条、题面正文叠在一起。
 * 祖先块 / 相邻块只在模板写了深度时才取，避免把标题下正文再贴一遍。
 */
async function buildContext(model, refs, doms, frontRefs, backRefs, concealed) {
    var policy = (model.template && model.template.contextPolicy) || {};
    var ancestorDepth = clamp05(policy.ancestorDepth);
    var adjacentBefore = clamp05(policy.adjacentBefore);
    var adjacentAfter = clamp05(policy.adjacentAfter);
    if (!ancestorDepth && !adjacentBefore && !adjacentAfter) return "";

    var source = null;
    var primary = model.source && model.source.primaryRefID;
    for (var i = 0; i < refs.length; i++) {
        if (primary && refs[i] && refs[i].id === primary) { source = refs[i]; break; }
    }
    if (!source) source = refs[0];
    var sourceBlockID = source && source.entityID;
    if (!sourceBlockID) return "";

    var frontIDs = {};
    (frontRefs || []).forEach(function (r) { if (r && r.entityID) frontIDs[r.entityID] = 1; });
    var answerRefs = (backRefs || []).filter(function (r) {
        return r && r.entityID && !frontIDs[r.entityID];
    });
    var sensitiveTexts = [];
    answerRefs.forEach(function (r) {
        var text = plainText(doms[r.entityID] || "");
        if (text.length >= 3) sensitiveTexts.push(text);
    });
    var sensitive = {};
    sensitive[sourceBlockID] = 1;
    answerRefs.forEach(function (r) { sensitive[r.entityID] = 1; });
    (concealed || []).forEach(function (id) { if (id) sensitive[id] = 1; });

    function leaks(html) {
        var text = plainText(html);
        if (text.length < 3) return false;
        for (var k = 0; k < sensitiveTexts.length; k++) {
            var answer = sensitiveTexts[k];
            if (text.indexOf(answer) >= 0 || answer.indexOf(text) >= 0) return true;
        }
        return false;
    }

    var sourceType = (model.source && model.source.sourceType) || "";
    var mode = variantOf(model).mode;
    var exclude = (sourceType === "cloze" || sourceType === "ordered" || mode === "reviewMarks") ? ["NodeTextMark-mark"] : [];
    var bc;
    try {
        bc = await fetchSyncPost("/api/block/getBlockBreadcrumb", { id: sourceBlockID, excludeTypes: exclude });
    } catch (e) { return ""; }
    if (!bc || bc.code !== 0 || !bc.data || !bc.data.length) return "";
    var allPaths = bc.data;

    var ancestorIDs = [];
    if (ancestorDepth) {
        var pool = [];
        allPaths.forEach(function (item, index) {
            if (item && item.id && item.id !== sourceBlockID && index > 0) pool.push(item.id);
        });
        ancestorIDs = pool.slice(-ancestorDepth);
    }

    var adjacentIDs = [];
    if (adjacentBefore || adjacentAfter) {
        var sourceIndex = -1;
        for (var p = 0; p < allPaths.length; p++) {
            if (allPaths[p] && allPaths[p].id === sourceBlockID) { sourceIndex = p; break; }
        }
        var parentID = sourceIndex > 0 && allPaths[sourceIndex - 1] ? allPaths[sourceIndex - 1].id : "";
        if (parentID) {
            try {
                var childrenRes = await fetchSyncPost("/api/block/getChildBlocks", { id: parentID });
                var children = (childrenRes && childrenRes.code === 0 && childrenRes.data) || [];
                var index = -1;
                for (var c = 0; c < children.length; c++) {
                    if (children[c] && children[c].id === sourceBlockID) { index = c; break; }
                }
                if (index >= 0) {
                    children.slice(Math.max(0, index - adjacentBefore), index)
                        .concat(children.slice(index + 1, index + 1 + adjacentAfter))
                        .forEach(function (item) { if (item && item.id) adjacentIDs.push(item.id); });
                }
            } catch (e2) { /* 相邻块缺失时仍显示祖先 */ }
        }
    }

    var ids = [];
    var seenID = {};
    ancestorIDs.concat(adjacentIDs).forEach(function (id) {
        if (!id || sensitive[id] || seenID[id]) return;
        seenID[id] = 1;
        ids.push(id);
    });

    if (!ids.length) return "";
    var ctxDoms = await api.blockDOMs(ids);
    var parts = [];
    ids.forEach(function (id) {
        var html = ctxDoms[id] || "";
        if (!html) return;
        var holder = document.createElement("div");
        holder.innerHTML = html;
        stripUnsafe(holder);
        holder.querySelectorAll("[data-node-id]").forEach(function (n) {
            if (sensitive[n.getAttribute("data-node-id")]) n.remove();
        });
        if (!(holder.textContent || "").trim() || leaks(holder.innerHTML)) return;
        parts.push('<div class="fqa-context-block">' + holder.innerHTML + '</div>');
    });
    return parts.join("");
}

function sanitizeMarkup(markup) {
    if (!markup || markup.length > 512 * 1024) return "";
    var clean = String(markup).replace(/@import\s+[\s\S]*?;/gi, "");
    if (typeof window !== "undefined" && window.DOMPurify && typeof window.DOMPurify.sanitize === "function") {
        return window.DOMPurify.sanitize(clean, {
            FORBID_TAGS: ["script", "style", "iframe", "frame", "frameset", "object", "embed"],
            FORBID_ATTR: ["style"]
        });
    }
    var box = document.createElement("div");
    box.innerHTML = clean;
    stripUnsafe(box);
    box.querySelectorAll("*").forEach(function (el) {
        el.removeAttribute("style");
        Array.prototype.slice.call(el.attributes).forEach(function (attr) {
            if (/^on/i.test(attr.name)) el.removeAttribute(attr.name);
        });
    });
    return box.innerHTML;
}

function ankiFieldToken(value) {
    var parts = String(value || "").split(":").map(function (p) { return p.trim(); }).filter(Boolean);
    return { filter: parts.length > 1 ? parts[0] : "", name: parts[parts.length - 1] || "" };
}

function ankiHasContent(dom) {
    if (/<(?:img|audio|video)\b/i.test(dom || "")) return true;
    return String(dom || "").replace(/<[^>]*>/g, "").replace(/\u00a0|\u200b/g, "").trim() !== "";
}

/** 解析 {{Field}}、{{#Field}}、{{^Field}}、{{FrontSide}}、{{type:Field}}。不是 Anki 模板时返回 null。 */
function renderAnkiTemplate(model, side, doms, frontHTML) {
    var source = model.source || {};
    var spec = model.template && (side === "front" ? model.template.frontSpec : model.template.backSpec);
    if (source.sourceType !== "anki" || !spec || spec.type !== "anki" || typeof spec.markup !== "string") return null;
    var safe = sanitizeMarkup(spec.markup);
    var fields = {};
    ((model.schema && model.schema.fields) || []).forEach(function (field) {
        if (field && field.name && field.id) fields[field.name] = field.id;
    });
    var references = {};
    (model.references || []).forEach(function (ref) {
        if (ref && ref.fieldID) references[ref.fieldID] = ref;
    });
    var root = [];
    var stack = [{ name: "", children: root }];
    var pattern = /\{\{\s*([#^/]?)([^{}]+?)\s*\}\}/g;
    var offset = 0;
    var match;
    while ((match = pattern.exec(safe))) {
        var top = stack[stack.length - 1];
        if (match.index > offset) top.children.push({ type: "text", value: safe.substring(offset, match.index) });
        var marker = match[1];
        var value = match[2].trim();
        if (marker === "#" || marker === "^") {
            var section = { type: "section", value: value, inverse: marker === "^", children: [] };
            top.children.push(section);
            stack.push({ name: value, children: section.children });
        } else if (marker === "/") {
            if (stack.length > 1 && stack[stack.length - 1].name === value) stack.pop();
        } else {
            top.children.push({ type: "field", value: value });
        }
        offset = pattern.lastIndex;
    }
    if (offset < safe.length) stack[stack.length - 1].children.push({ type: "text", value: safe.substring(offset) });

    function renderNodes(nodes) {
        return (nodes || []).map(function (node) {
            if (node.type === "text") return node.value;
            var token = ankiFieldToken(node.value);
            if (node.type === "section") {
                var sectionID = fields[token.name];
                var sectionRef = sectionID ? references[sectionID] : null;
                var has = !!(sectionRef && ankiHasContent(doms[sectionRef.entityID] || ""));
                return has !== node.inverse ? renderNodes(node.children) : "";
            }
            if (token.name === "FrontSide") return frontHTML || "";
            if (token.name.charAt(0) === "!") return "";
            var fieldID = fields[token.name];
            var reference = fieldID ? references[fieldID] : null;
            if (!reference) return "";
            if (token.filter === "type" && side === "front") {
                return '<input class="fqa-type-input" data-anki-type-answer="' +
                    String(fieldID).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;") +
                    '" maxlength="2048" autocomplete="off" aria-label="输入答案">';
            }
            return (doms[reference.entityID] || "");
        }).join("");
    }
    return renderNodes(root);
}

function textBoundary(nodes, offset) {
    var start = 0;
    for (var i = 0; i < nodes.length; i++) {
        var end = start + nodes[i].data.length;
        if (offset <= end) return { node: nodes[i], offset: Math.max(0, offset - start) };
        start = end;
    }
    return null;
}

function applyAnkiCloze(element, target, revealed) {
    if (!element) return;
    var walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    var nodes = [];
    var current = walker.nextNode();
    while (current) {
        nodes.push(current);
        current = walker.nextNode();
    }
    var text = nodes.map(function (node) { return node.data; }).join("");
    var re = /\{\{c(\d+)::([\s\S]*?)(?:::(.*?))?\}\}/gi;
    var matches = [];
    var found;
    while ((found = re.exec(text))) matches.push(found);
    for (var i = matches.length - 1; i >= 0; i--) {
        var match = matches[i];
        var start = textBoundary(nodes, match.index);
        var end = textBoundary(nodes, match.index + match[0].length);
        if (!start || !end) continue;
        var cloze = Number(match[1]);
        var span = document.createElement("span");
        if (cloze === target) span.className = "fqa-anki-cloze";
        span.textContent = !revealed && cloze === target ? (match[3] || "...") : (match[2] || "");
        try {
            var range = document.createRange();
            range.setStart(start.node, start.offset);
            range.setEnd(end.node, end.offset);
            range.deleteContents();
            range.insertNode(span);
        } catch (e) { /* 跨节点对不上时保留原文 */ }
    }
}

function applyAnkiClozeHTML(html, target, revealed) {
    var box = document.createElement("div");
    box.innerHTML = html || "";
    applyAnkiCloze(box, target, revealed);
    return box.innerHTML;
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
        var concealed = await prepareFace(model, refs, doms);
        var htmlOf = function (list) {
            return list.map(function (r) {
                var html = (r && doms[r.entityID]) || "";
                if (!html) return "";
                var bid = String((r && r.entityID) || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
                var role = r && r.role ? String(r.role) : "";
                var occ = "";
                if (role.indexOf("occlusion:") === 0) {
                    occ = ' data-flashcard-occlusion-id="' + role.slice("occlusion:".length).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;") + '"';
                }
                return '<div data-flashcard-reference="' + bid + '"' + occ + '>' + html + '</div>';
            }).join("");
        };

        var tpl = model.template || {};
        var sourceType = (model.source && model.source.sourceType) || "";
        var frontRefs = pickRefs(refs, tpl.frontSpec);
        var backRefs = pickRefs(refs, tpl.backSpec);
        // 输入答案的正面只留问题。spec 对不上时也不能把答案块整段铺到题面上。
        if (sourceType === "typed-answer") {
            var questions = refs.filter(function (r) { return r && r.role === "question"; });
            if (questions.length) frontRefs = questions;
        }
        // legacy-quick 的 frontSpec/backSpec 只有 {side,type}，没有 fieldID/role：
        // 此时整块既是正面也是背面（答案在块内部靠挖空/遮挡处理），与旧行为一致。
        // Anki 卡走模板。模板对不上时正面只留第一个字段，避免把背面字段铺到题面上。
        var frontHTML = null;
        var backHTML = null;
        if (sourceType === "anki") {
            var ankiFront = renderAnkiTemplate(model, "front", doms, "");
            if (ankiFront != null) {
                var ankiBack = renderAnkiTemplate(model, "back", doms, ankiFront) || "";
                var variant = variantOf(model);
                var ord = variant.ord;
                if (typeof ord === "number" && isFinite(ord)) {
                    frontHTML = applyAnkiClozeHTML(ankiFront, ord + 1, false);
                    backHTML = applyAnkiClozeHTML(ankiBack, ord + 1, true);
                } else {
                    frontHTML = ankiFront;
                    backHTML = ankiBack;
                }
            }
        }
        if (frontHTML == null) {
            if (!frontRefs.length) frontRefs = sourceType === "anki" ? refs.slice(0, 1) : refs;
            if (!backRefs.length) backRefs = refs;
            frontHTML = htmlOf(frontRefs);
            backHTML = htmlOf(backRefs);
        }
        var contextHTML = await buildContext(model, refs, doms, frontRefs, backRefs, concealed);

        return {
            model: model,
            cardID: cardID,
            doms: doms,
            blockIDs: blockIDs,
            primaryBlockID: blockIDs[0] || "",
            frontHTML: frontHTML,
            backHTML: backHTML,
            contextHTML: contextHTML,
            intervals: toNextDues(model.ratingIntervals),
            isSingleBlock: blockIDs.length <= 1,
            answerMode: (tpl.answerMode || "auto")
        };
    }
};
