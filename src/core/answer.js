/**
 * 输入答案、选择题、图片遮挡。
 * 检查后给出「良好 / 重来」，复习面板会按这个结果记分（点其它档可改）。口径对齐内核：
 *   typed-answer + answerMode typed、choice、image-occlusion。
 */
var MAX_LEN = 2048;

function escAttr(s) {
    return String(s || "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function asObj(v) {
    if (!v) return {};
    if (typeof v === "string") {
        try { v = JSON.parse(v); } catch (e) { return {}; }
    }
    return (v && typeof v === "object") ? v : {};
}

function textOf(html) {
    var d = document.createElement("div");
    d.innerHTML = html || "";
    return (d.textContent || "").replace(/\u00a0|\u200b/g, " ");
}

function refHTML(built, ref) {
    if (!ref) return "";
    var doms = built.doms || {};
    return doms[ref.entityID] || "";
}

function normalize(value, config) {
    var cfg = config || {};
    var s = String(value == null ? "" : value).normalize("NFKC");
    if (cfg.trimWhitespace !== false) s = s.trim();
    if (cfg.collapseWhitespace !== false) s = s.replace(/\s+/gu, " ");
    if (cfg.ignorePunctuation) s = s.replace(/\p{P}+/gu, "");
    if (cfg.ignoreDiacritics) s = s.normalize("NFD").replace(/\p{M}+/gu, "").normalize("NFC");
    if (!cfg.caseSensitive) s = s.toLowerCase();
    return s;
}

function distance(left, right) {
    if (left.length > MAX_LEN || right.length > MAX_LEN) return MAX_LEN + 1;
    if (left.length > right.length) return distance(right, left);
    var prev = [];
    var i;
    for (i = 0; i <= left.length; i++) prev[i] = i;
    for (var r = 1; r <= right.length; r++) {
        var cur = [r];
        for (var l = 1; l <= left.length; l++) {
            var cost = left[l - 1] === right[r - 1] ? 0 : 1;
            cur[l] = Math.min(cur[l - 1] + 1, prev[l] + 1, prev[l - 1] + cost);
        }
        prev = cur;
    }
    return prev[left.length];
}

/** 与官方 checkFlashcardV2Answer 同一套：折叠空白、忽略大小写、按距离 / 比例给「接近」。 */
function checkAnswer(input, accepted, config) {
    var cfg = config || {};
    var list = [];
    var seen = {};
    (accepted || []).forEach(function (a) {
        var t = String(a == null ? "" : a);
        if (seen[t]) return;
        seen[t] = 1;
        if (list.length < 100) list.push(t);
    });
    if (!list.length) list.push("");
    var normIn = normalize(input, cfg);
    var chars = Array.from(normIn);
    var best = list[0];
    var bestNorm = normalize(best, cfg);
    var bestDist = distance(chars, Array.from(bestNorm));
    list.slice(1).forEach(function (c) {
        var n = normalize(c, cfg);
        var d = distance(chars, Array.from(n));
        if (d < bestDist) { best = c; bestNorm = n; bestDist = d; }
    });
    var len = Math.max(chars.length, Array.from(bestNorm).length, 1);
    var ratio = bestDist / len;
    var fuzzyDist = Number.isInteger(cfg.fuzzyMaxDistance) && cfg.fuzzyMaxDistance > 0 &&
        bestDist <= Math.min(cfg.fuzzyMaxDistance, 64);
    var fuzzyRatio = isFinite(cfg.fuzzyMaxRatio) && cfg.fuzzyMaxRatio > 0 &&
        cfg.fuzzyMaxRatio <= 1 && ratio <= cfg.fuzzyMaxRatio;
    var within = chars.length <= MAX_LEN && Array.from(bestNorm).length <= MAX_LEN;
    var correct = within && (bestDist === 0 || fuzzyDist || fuzzyRatio);
    return {
        correct: correct,
        exact: String(input == null ? "" : input) === best,
        accepted: best,
        distance: bestDist,
        suggested: correct ? "良好" : "重来"
    };
}

function gradeOf(correct) {
    return correct ? "3" : "1";
}

function advice(result) {
    if (result.exact && result.correct) return "完全一致，即将记为「良好」。";
    if (result.correct) return "接近，即将记为「良好」。";
    return "不一致，即将记为「重来」。";
}

function fieldAdvice(result) {
    if (result.exact && result.correct) return "完全一致。";
    if (result.correct) return "接近。";
    return "不一致。";
}

function resultLine(result, text) {
    var el = document.createElement("div");
    el.className = "fqa-check " + (result.correct ? "is-ok" : "is-bad");
    el.textContent = text || advice(result);
    return el;
}

function hashSeed(s) {
    var h = 2166136261;
    s = String(s || "");
    for (var i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function shuffle(ids, seed) {
    var a = ids.slice();
    var h = hashSeed(seed);
    for (var i = a.length - 1; i > 0; i--) {
        h = Math.imul(h ^ (h >>> 16), 2246822507) >>> 0;
        var j = h % (i + 1);
        var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
}

function wys(blockEl) {
    return blockEl.querySelector(".protyle-wysiwyg");
}

function mountTyped(blockEl, built, model) {
    var face = wys(blockEl);
    if (!face) return null;
    var refs = model.references || [];
    var answers = refs.filter(function (r) { return r && String(r.role || "").indexOf("answer:") === 0; });
    var cfg = asObj(model.source && model.source.generationConfig);
    var box = document.createElement("div");
    box.className = "fqa-type";
    var input = document.createElement("input");
    input.type = "text";
    input.className = "fqa-type-input";
    input.maxLength = MAX_LEN;
    input.autocomplete = "off";
    input.placeholder = "输入答案";
    input.setAttribute("aria-label", "输入答案");
    box.appendChild(input);
    face.appendChild(box);
    var checked = false;
    setTimeout(function () { try { input.focus(); } catch (e) { /* 焦点给不上仍可点按钮 */ } }, 30);
    var ctl = {
        suppressBack: true,
        rating: "",
        label: function () { return "检查答案"; },
        reveal: function () {
            if (checked) return true;
            checked = true;
            input.disabled = true;
            var accepted = answers.map(function (r) { return textOf(refHTML(built, r)); });
            var result = checkAnswer(input.value, accepted, cfg);
            input.classList.add(result.correct ? "is-ok" : "is-bad");
            box.appendChild(resultLine(result));
            if (answers.length) {
                var back = document.createElement("div");
                back.className = "fqa-back";
                back.innerHTML = answers.map(function (r) { return refHTML(built, r); }).join("");
                face.appendChild(back);
            }
            ctl.rating = gradeOf(result.correct);
            return true;
        }
    };
    return ctl;
}

function mountChoice(blockEl, built, model, card) {
    var face = wys(blockEl);
    if (!face) return null;
    var cfg = asObj(model.source && model.source.generationConfig);
    if ((cfg.mode !== "single" && cfg.mode !== "multiple") || !Array.isArray(cfg.options)) return null;
    var refs = model.references || [];
    var question = null;
    var options = {};
    refs.forEach(function (r) {
        if (!r) return;
        if (r.role === "question") question = r;
        var role = String(r.role || "");
        if (role.indexOf("option:") === 0) options[role.slice(7)] = r;
    });
    var configured = cfg.options.slice().sort(function (a, b) {
        return (a.displayOrder || 0) - (b.displayOrder || 0);
    }).map(function (o) { return o.id; }).filter(function (id) { return options[id]; });
    Object.keys(options).forEach(function (id) {
        if (configured.indexOf(id) < 0) configured.push(id);
    });
    var order = card && Array.isArray(card._choiceOrder) ? card._choiceOrder : null;
    var same = order && order.length === configured.length &&
        order.every(function (id) { return configured.indexOf(id) >= 0; });
    if (!same) {
        order = cfg.randomize ? shuffle(configured, (card && card.cardID) || "") : configured;
        if (card) card._choiceOrder = order;
    }
    var multi = cfg.mode === "multiple";
    var name = "fqa-ch-" + ((card && card.cardID) || "x");
    var html = question ? refHTML(built, question) : "";
    html += '<div class="fqa-choice">';
    order.forEach(function (id) {
        var body = refHTML(built, options[id]);
        html += '<div class="fqa-choice-opt">' +
            '<input type="' + (multi ? "checkbox" : "radio") + '" name="' + escAttr(name) + '" value="' +
            escAttr(id) + '">' +
            '<div class="fqa-choice-body">' + body + '</div></div>';
    });
    html += '</div><div class="fqa-choice-sum"></div>';
    face.innerHTML = html;
    face.querySelectorAll(".fqa-choice-opt").forEach(function (opt) {
        opt.addEventListener("click", function (e) {
            if (e.target && e.target.tagName === "INPUT") return;
            var input = opt.querySelector("input");
            if (!input || input.disabled) return;
            if (input.type === "radio") input.checked = true;
            else input.checked = !input.checked;
        });
    });
    var checked = false;
    var correctIDs = {};
    (cfg.correctOptionIDs || []).forEach(function (id) { correctIDs[id] = 1; });
    var ctl = {
        suppressBack: true,
        rating: "",
        label: function () { return "检查答案"; },
        reveal: function () {
            if (checked) return true;
            checked = true;
            var selected = [];
            face.querySelectorAll(".fqa-choice-opt").forEach(function (opt) {
                var input = opt.querySelector("input");
                if (!input) return;
                input.disabled = true;
                var id = input.value;
                var on = !!input.checked;
                if (on) selected.push(id);
                opt.classList.toggle("is-correct", !!correctIDs[id]);
                opt.classList.toggle("is-wrong", on && !correctIDs[id]);
            });
            var correctList = Object.keys(correctIDs).sort();
            selected.sort();
            var ok = selected.length === correctList.length &&
                selected.every(function (id, i) { return id === correctList[i]; });
            var sum = face.querySelector(".fqa-choice-sum");
            if (sum) {
                sum.className = "fqa-check " + (ok ? "is-ok" : "is-bad");
                sum.textContent = ok ? "选对了，即将记为「良好」。" : "有选错或漏选，即将记为「重来」。";
            }
            ctl.rating = gradeOf(ok);
            return true;
        }
    };
    return ctl;
}

function shapeBox(shape) {
    if (!shape) return null;
    if (shape.type === "polygon") {
        var pts = shape.points || [];
        if (pts.length < 3) return null;
        var left = 1, top = 1, right = 0, bottom = 0;
        for (var i = 0; i < pts.length; i++) {
            var p = pts[i];
            if (!p || !isFinite(p.x) || !isFinite(p.y)) return null;
            if (p.x < left) left = p.x;
            if (p.y < top) top = p.y;
            if (p.x > right) right = p.x;
            if (p.y > bottom) bottom = p.y;
        }
        if (!(right > left) || !(bottom > top)) return null;
        return { left: left, top: top, right: right, bottom: bottom };
    }
    var x = shape.x == null ? 0 : shape.x;
    var y = shape.y == null ? 0 : shape.y;
    var w = shape.width, h = shape.height;
    if (![x, y, w, h].every(function (n) { return isFinite(n) && n >= 0 && n <= 1; })) return null;
    if (!(w > 0) || !(h > 0)) return null;
    return { left: x, top: y, right: Math.min(1, x + w), bottom: Math.min(1, y + h) };
}

function unionBox(boxes) {
    var box = null;
    (boxes || []).forEach(function (b) {
        if (!b) return;
        if (!box) { box = { left: b.left, top: b.top, right: b.right, bottom: b.bottom }; return; }
        box.left = Math.min(box.left, b.left);
        box.top = Math.min(box.top, b.top);
        box.right = Math.max(box.right, b.right);
        box.bottom = Math.max(box.bottom, b.bottom);
    });
    return box;
}

function imageRegion(raw) {
    if (!raw) return null;
    var x = Number(raw.x), y = Number(raw.y), w = Number(raw.width), h = Number(raw.height);
    if (![x, y, w, h].every(function (n) { return isFinite(n) && n >= 0 && n <= 1; })) return null;
    if (!(w > 0) || !(h > 0) || x + w > 1.001 || y + h > 1.001) return null;
    return { x: x, y: y, width: w, height: h };
}

function readFocusPref() {
    try { return localStorage.getItem("fqa-image-focus") === "1"; } catch (e) { return false; }
}

function writeFocusPref(on) {
    try { localStorage.setItem("fqa-image-focus", on ? "1" : "0"); } catch (e) { /* 隐私模式写不进就只在这一轮生效 */ }
}

/** 图片遮挡的视口：适应整张图，或把当前遮挡放到画面中间。Ctrl+滚轮或双指缩放，按住拖动。 */
function bindImageView(blockEl, wrap, image, getBox, region) {
    var frame = document.createElement("span");
    frame.className = "fqa-occ-frame";
    var scroll = document.createElement("span");
    scroll.className = "fqa-occ-scroll";
    wrap.parentNode.insertBefore(frame, wrap);
    frame.appendChild(scroll);
    scroll.appendChild(wrap);
    image.draggable = false;
    image.style.maxWidth = "none";

    var bar = document.createElement("span");
    bar.className = "fqa-occ-zoom";
    function btn(action, text, title) {
        var el = document.createElement("button");
        el.type = "button";
        el.className = "fqa-occ-zoom-btn";
        el.setAttribute("data-zoom", action);
        el.textContent = text;
        el.title = title;
        bar.appendChild(el);
        return el;
    }
    var zoomOut = btn("out", "－", "缩小");
    var fitBtn = btn("fit", "适应", "看整张图");
    var zoomIn = btn("in", "＋", "放大");
    var focusBtn = btn("focus", "对准", "把当前遮挡放到画面中间");
    frame.appendChild(bar);

    var userZoom = 1;
    var focusOn = readFocusPref();
    var drag = null;

    function viewSize() {
        var viewW = scroll.clientWidth || frame.clientWidth || blockEl.clientWidth || 320;
        var cap = Math.min(420, Math.max(180, Math.round(viewW * 0.7)));
        return { viewW: viewW, cap: cap };
    }

    function paint(mode, anchor) {
        var natW = image.naturalWidth;
        var natH = image.naturalHeight;
        if (!natW || !natH) return;
        var size = viewSize();
        var viewW = size.viewW;
        var cap = size.cap;
        var box = getBox();
        var fracW = region ? region.width : 1;
        var fracH = region ? region.height : 1;
        var fit = Math.min(natW * fracW, viewW, cap * natW / natH * fracW / fracH);
        if (!isFinite(fit) || fit <= 0) fit = viewW;
        var imgPx = fit * userZoom / fracW;
        if (focusOn && box && mode !== "anchor") {
            var tw = Math.max(0.08, box.right - box.left);
            var th = Math.max(0.08, box.bottom - box.top);
            var desired = Math.min(viewW * 0.7 / tw, cap * natW / natH * 0.7 / th);
            imgPx = Math.max(imgPx, Math.min(natW * 4, desired));
        }
        imgPx = Math.max(32, Math.min(natW * 4, imgPx));
        var prevW = wrap.offsetWidth || imgPx;
        var prevH = wrap.offsetHeight || imgPx;
        var center = mode === "center" ? {
            x: (scroll.scrollLeft + scroll.clientWidth / 2) / Math.max(1, prevW),
            y: (scroll.scrollTop + scroll.clientHeight / 2) / Math.max(1, prevH)
        } : null;
        image.style.width = Math.round(imgPx) + "px";
        image.style.height = "auto";
        var imgW = wrap.offsetWidth || imgPx;
        var imgH = wrap.offsetHeight || imgPx * natH / natW;
        scroll.style.height = Math.min(cap, Math.max(96, imgH)) + "px";
        var viewH = scroll.clientHeight || cap;
        if (mode === "anchor" && anchor) {
            scroll.scrollLeft = anchor.x * imgW - anchor.vx;
            scroll.scrollTop = anchor.y * imgH - anchor.vy;
        } else if (focusOn && box) {
            scroll.scrollLeft = (box.left + box.right) / 2 * imgW - viewW / 2;
            scroll.scrollTop = (box.top + box.bottom) / 2 * imgH - viewH / 2;
        } else if (region && userZoom === 1) {
            scroll.scrollLeft = region.x * imgW + (region.width * imgW - viewW) / 2;
            scroll.scrollTop = region.y * imgH + (region.height * imgH - viewH) / 2;
        } else if (center) {
            scroll.scrollLeft = center.x * imgW - viewW / 2;
            scroll.scrollTop = center.y * imgH - viewH / 2;
        } else if (mode === "fit") {
            scroll.scrollLeft = 0;
            scroll.scrollTop = 0;
        }
        zoomIn.disabled = userZoom >= 8;
        zoomOut.disabled = userZoom <= 1 && !focusOn;
        focusBtn.classList.toggle("is-on", focusOn);
        focusBtn.setAttribute("aria-pressed", focusOn ? "true" : "false");
    }

    zoomIn.addEventListener("click", function () {
        userZoom = Math.min(8, userZoom * 1.5);
        paint("center");
    });
    zoomOut.addEventListener("click", function () {
        userZoom = Math.max(1, userZoom / 1.5);
        if (userZoom < 1.05) userZoom = 1;
        paint("center");
    });
    fitBtn.addEventListener("click", function () {
        userZoom = 1;
        focusOn = false;
        writeFocusPref(false);
        paint("fit");
    });
    focusBtn.addEventListener("click", function () {
        focusOn = !focusOn;
        if (focusOn) userZoom = 1;
        writeFocusPref(focusOn);
        paint(focusOn ? "focus" : "fit");
    });
    scroll.addEventListener("wheel", function (e) {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        userZoom = Math.max(1, Math.min(8, userZoom * (e.deltaY < 0 ? 1.25 : 0.8)));
        paint("center");
    }, { passive: false });
    var points = {};
    var pinch = null;
    function pointCount() { return Object.keys(points).length; }
    function pinchFrom(zoom) {
        var ids = Object.keys(points);
        if (ids.length < 2) return null;
        var a = points[ids[0]];
        var b = points[ids[1]];
        var rect = scroll.getBoundingClientRect();
        var mx = (a.x + b.x) / 2;
        var my = (a.y + b.y) / 2;
        var vx = mx - rect.left;
        var vy = my - rect.top;
        return {
            dist: Math.max(12, Math.hypot(a.x - b.x, a.y - b.y)),
            zoom: zoom,
            fx: (scroll.scrollLeft + vx) / Math.max(1, wrap.offsetWidth),
            fy: (scroll.scrollTop + vy) / Math.max(1, wrap.offsetHeight)
        };
    }
    scroll.addEventListener("pointerdown", function (e) {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        points[e.pointerId] = { x: e.clientX, y: e.clientY };
        try { scroll.setPointerCapture(e.pointerId); } catch (err) { /* 捕获不到时仍靠 pointermove */ }
        if (pointCount() >= 2) {
            drag = null;
            focusOn = false;
            pinch = pinchFrom(userZoom);
        } else {
            drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: scroll.scrollLeft, top: scroll.scrollTop };
            pinch = null;
        }
    });
    scroll.addEventListener("pointermove", function (e) {
        if (!points[e.pointerId]) return;
        points[e.pointerId] = { x: e.clientX, y: e.clientY };
        if (pointCount() >= 2 && pinch) {
            e.preventDefault();
            var ids = Object.keys(points);
            var a = points[ids[0]];
            var b = points[ids[1]];
            var dist = Math.max(12, Math.hypot(a.x - b.x, a.y - b.y));
            var rect = scroll.getBoundingClientRect();
            var mx = (a.x + b.x) / 2;
            var my = (a.y + b.y) / 2;
            userZoom = Math.max(1, Math.min(8, pinch.zoom * dist / pinch.dist));
            paint("anchor", {
                x: pinch.fx,
                y: pinch.fy,
                vx: mx - rect.left,
                vy: my - rect.top
            });
            return;
        }
        if (!drag || drag.id !== e.pointerId) return;
        if (Math.hypot(drag.x - e.clientX, drag.y - e.clientY) < 4) return;
        scroll.scrollLeft = drag.left + drag.x - e.clientX;
        scroll.scrollTop = drag.top + drag.y - e.clientY;
    }, { passive: false });
    function endPointer(e) {
        if (!e) { drag = null; pinch = null; points = {}; return; }
        delete points[e.pointerId];
        if (drag && drag.id === e.pointerId) drag = null;
        if (pointCount() < 2) pinch = null;
        if (pointCount() === 1) {
            var id = Object.keys(points)[0];
            var p = points[id];
            drag = { id: id, x: p.x, y: p.y, left: scroll.scrollLeft, top: scroll.scrollTop };
        }
    }
    scroll.addEventListener("pointerup", endPointer);
    scroll.addEventListener("pointercancel", endPointer);
    image.addEventListener("load", function () { paint(focusOn ? "focus" : "fit"); });
    if (typeof ResizeObserver === "function") {
        var lastW = 0;
        var laying = false;
        var observer = new ResizeObserver(function () {
            if (laying) return;
            var w = frame.clientWidth;
            if (w === lastW) return;
            lastW = w;
            paint(focusOn ? "focus" : "fit");
        });
        var rawPaint = paint;
        paint = function (mode, anchor) {
            laying = true;
            try { rawPaint(mode, anchor); } finally { laying = false; lastW = frame.clientWidth; }
        };
        observer.observe(frame);
    }
    paint(focusOn ? "focus" : "fit");
    return { sync: function () { paint(focusOn ? "focus" : "fit"); } };
}

function shapeStyle(shape) {
    if (shape.type === "polygon") {
        var pts = shape.points || [];
        if (pts.length < 3) return "";
        var bad = pts.some(function (p) {
            return !isFinite(p.x) || !isFinite(p.y) || p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1;
        });
        if (bad) return "";
        return "inset:0;width:100%;height:100%;clip-path:polygon(" +
            pts.map(function (p) { return (p.x * 100) + "% " + (p.y * 100) + "%"; }).join(",") + ")";
    }
    var x = shape.x == null ? 0 : shape.x;
    var y = shape.y == null ? 0 : shape.y;
    var w = shape.width;
    var h = shape.height;
    if (![x, y, w, h].every(function (n) { return isFinite(n) && n >= 0 && n <= 1; })) return "";
    if (!(w > 0) || !(h > 0)) return "";
    return "left:" + (x * 100) + "%;top:" + (y * 100) + "%;width:" + (w * 100) + "%;height:" + (h * 100) + "%" +
        (shape.type === "ellipse" ? ";border-radius:50%" : "");
}

function mountImage(blockEl, built, model, onHTML) {
    var cfg = asObj(model.source && model.source.generationConfig);
    var variant = asObj(model.card && model.card.variantData);
    if (!Array.isArray(cfg.shapes) || !cfg.shapes.length) return null;
    var group = null;
    (cfg.groups || []).forEach(function (g) {
        if (g && g.id === variant.groupID) group = g;
    });
    if (!group) {
        group = { id: "", shapeIDs: cfg.shapes.map(function (s) { return s.id; }), stepOrder: [] };
    }
    var imgs = blockEl.querySelectorAll("img");
    var image = null;
    var asset = cfg.assetID || "";
    for (var i = 0; i < imgs.length; i++) {
        var src = (imgs[i].getAttribute("data-src") || "") + (imgs[i].getAttribute("src") || "");
        if (asset && src.indexOf(asset) >= 0) { image = imgs[i]; break; }
    }
    if (!image) image = imgs[0];
    if (!image || image.closest(".fqa-occ")) return null;

    var targetIDs = {};
    (group.shapeIDs || []).forEach(function (id) { targetIDs[id] = 1; });
    var hideAll = cfg.frontMode !== "hideCurrent";
    var shown = hideAll ? cfg.shapes : cfg.shapes.filter(function (s) { return targetIDs[s.id]; });
    if (!shown.length) return null;

    var wrap = document.createElement("span");
    wrap.className = "fqa-occ";
    image.parentNode.insertBefore(wrap, image);
    wrap.appendChild(image);

    var overlays = {};
    shown.forEach(function (raw) {
        var shape = raw;
        if (raw.type === "rectangle" || raw.type === "ellipse") {
            shape = {
                id: raw.id, type: raw.type, label: raw.label, answer: raw.answer,
                explanationBlockID: raw.explanationBlockID, points: raw.points,
                x: raw.x == null ? 0 : raw.x, y: raw.y == null ? 0 : raw.y,
                width: raw.width, height: raw.height
            };
        }
        var style = shapeStyle(shape);
        if (!style) return;
        var el = document.createElement("span");
        el.className = "fqa-occ-shape";
        el.setAttribute("style", style);
        el.setAttribute("aria-hidden", "true");
        wrap.appendChild(el);
        overlays[shape.id] = { el: el, shape: shape };
    });

    var targets = (group.shapeIDs || []).filter(function (id) { return overlays[id]; });
    var order = Array.isArray(group.stepOrder) ? group.stepOrder.filter(function (id) {
        return targets.indexOf(id) >= 0;
    }) : [];
    var steps = (order.length > 1 && order.length === targets.length) ? order.map(function (id) { return [id]; }) : [targets];
    if (!steps.length || !steps[0].length) return null;

    var step = 0;
    var hint = document.createElement("div");
    hint.className = "fqa-occ-hint";
    wrap.insertAdjacentElement("afterend", hint);

    var fields = document.createElement("div");
    fields.className = "fqa-occ-fields";
    var inputs = {};
    steps.forEach(function (ids) {
        ids.forEach(function (id) {
            var shape = overlays[id].shape;
            if (!shape.answer || !String(shape.answer).trim()) return;
            var row = document.createElement("div");
            row.className = "fn__none";
            var lab = document.createElement("div");
            lab.className = "fqa-occ-hint";
            lab.textContent = shape.label ? ("输入：" + shape.label) : "输入这块遮挡的答案";
            var input = document.createElement("input");
            input.type = "text";
            input.className = "fqa-img-answer";
            input.maxLength = MAX_LEN;
            input.autocomplete = "off";
            input.setAttribute("aria-label", lab.textContent);
            row.appendChild(lab);
            row.appendChild(input);
            fields.appendChild(row);
            inputs[id] = { row: row, input: input };
        });
    });
    if (fields.childNodes.length) blockEl.appendChild(fields);

    var view = null;
    function showStep() {
        var n = steps.length;
        hint.textContent = n > 1 ? ("当前遮挡 " + (step + 1) + " / " + n) : "回忆被挡住的部分";
        steps[step].forEach(function (id) {
            overlays[id].el.classList.add("is-target");
            var field = inputs[id];
            if (field) field.row.classList.remove("fn__none");
        });
        if (view) view.sync();
        var first = inputs[steps[step][0]];
        if (first) setTimeout(function () { try { first.input.focus(); } catch (e) { /* 忽略 */ } }, 30);
    }
    view = bindImageView(blockEl, wrap, image, function () {
        return unionBox(steps[step].map(function (id) { return shapeBox(overlays[id] && overlays[id].shape); }));
    }, imageRegion(group.visibleRegion));
    showStep();

    var others = [];
    Object.keys(overlays).forEach(function (id) {
        if (!targetIDs[id]) others.push(overlays[id].el);
    });
    if (others.length) {
        var peek = document.createElement("button");
        peek.type = "button";
        peek.className = "fqa-occ-peek";
        peek.textContent = "看其它遮挡";
        var open = false;
        peek.addEventListener("click", function () {
            open = !open;
            others.forEach(function (el) { el.classList.toggle("fn__none", open); });
            peek.textContent = open ? "盖上其它遮挡" : "看其它遮挡";
        });
        hint.appendChild(peek);
    }

    var checked = [];
    function uncover(id) {
        var item = overlays[id];
        item.el.classList.remove("is-target");
        if (item.shape.type === "polygon" && item.shape.points && item.shape.points.length) {
            item.el.classList.add("is-open");
            var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
            svg.setAttribute("class", "fqa-occ-outline");
            svg.setAttribute("viewBox", "0 0 100 100");
            svg.setAttribute("preserveAspectRatio", "none");
            var poly = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
            poly.setAttribute("points", item.shape.points.map(function (p) {
                return (p.x * 100) + "," + (p.y * 100);
            }).join(" "));
            svg.appendChild(poly);
            wrap.appendChild(svg);
        } else {
            item.el.classList.add("is-revealed");
        }
        var field = inputs[id];
        if (field && !field.done) {
            field.done = true;
            field.input.disabled = true;
            var result = checkAnswer(field.input.value, [item.shape.answer], {});
            field.input.classList.add(result.correct ? "is-ok" : "is-bad");
            field.row.appendChild(resultLine(result, fieldAdvice(result)));
            checked.push(!!result.correct);
        }
        var exp = item.shape.explanationBlockID;
        if (exp && field) {
            var slot = document.createElement("div");
            slot.className = "fqa-back";
            field.row.appendChild(slot);
            var known = (built.doms || {})[exp];
            if (known) { slot.innerHTML = known; }
            else {
                require("./api").blockDOMs([exp]).then(function (doms) {
                    if (doms && doms[exp]) {
                        slot.innerHTML = doms[exp];
                        if (onHTML) onHTML(slot);
                    }
                }).catch(function () { /* 解析块拉不到就留空 */ });
            }
        }
    }

    var ctl = {
        suppressBack: true,
        rating: "",
        label: function () {
            return steps.length > 1 && step < steps.length - 1 ? "揭晓这一处" : "显示答案";
        },
        reveal: function () {
            if (step >= steps.length) return true;
            steps[step].forEach(uncover);
            step++;
            if (step < steps.length) {
                showStep();
                return false;
            }
            if (checked.length) {
                var ok = checked.every(Boolean);
                ctl.rating = gradeOf(ok);
                hint.textContent = ok ? "遮挡已揭晓，即将记为「良好」。" : "遮挡已揭晓，即将记为「重来」。";
            } else {
                hint.textContent = "遮挡已揭晓";
            }
            return true;
        }
    };
    return ctl;
}

function unique(list) {
    var seen = {};
    var out = [];
    (list || []).forEach(function (id) {
        if (!id || seen[id]) return;
        seen[id] = 1;
        out.push(id);
    });
    return out;
}

function buildRevealPlan(model) {
    var source = model.source || {};
    var type = source.sourceType || "";
    var variant = asObj(model.card && model.card.variantData);
    var cfg = asObj(source.generationConfig);
    if (type === "multi-line") return { kind: "multi" };
    if (variant.mode === "reviewMarks" && Array.isArray(variant.occlusionIDs) &&
        (type === "block" || type === "cloze")) {
        var marks = variant.occlusionIDs.filter(function (id) { return typeof id === "string" && id; });
        return marks.length ? { kind: "text", steps: [marks], persistent: [] } : null;
    }
    if (type === "cloze" && Array.isArray(cfg.occlusions) && Array.isArray(variant.groupIDs)) {
        var groups = {};
        variant.groupIDs.forEach(function (id) { if (typeof id === "string") groups[id] = 1; });
        var hideSelected = variant.mode !== "showGroups";
        var ids = unique(cfg.occlusions.filter(function (o) {
            var selected = (o.groupIDs || []).some(function (g) { return groups[g]; });
            return hideSelected ? selected : !selected;
        }).sort(function (a, b) {
            return (a.displayOrder || 0) - (b.displayOrder || 0);
        }).map(function (o) { return o.id; }));
        return ids.length ? { kind: "text", steps: [ids], persistent: [] } : null;
    }
    if (type !== "ordered" || !Array.isArray(cfg.steps)) return null;
    var steps = cfg.steps.slice().sort(function (a, b) {
        return (a.displayOrder || 0) - (b.displayOrder || 0);
    });
    if (variant.mode === "single") {
        var want = {};
        (variant.stepIDs || []).forEach(function (id) { want[id] = 1; });
        var picked = steps.filter(function (s) { return want[s.id]; }).map(function (s) {
            return unique(s.occlusionIDs || []);
        }).filter(function (ids) { return ids.length; });
        return picked.length ? { kind: "text", steps: picked, persistent: [] } : null;
    }
    if (variant.mode === "progressive" && typeof variant.stepID === "string") {
        var at = -1;
        steps.forEach(function (s, i) { if (s.id === variant.stepID) at = i; });
        if (at < 0) return null;
        var current = unique(steps[at].occlusionIDs || []);
        var persistent = [];
        steps.slice(at + 1).forEach(function (s) {
            (s.occlusionIDs || []).forEach(function (id) {
                if (current.indexOf(id) < 0 && persistent.indexOf(id) < 0) persistent.push(id);
            });
        });
        return current.length ? { kind: "text", steps: [current], persistent: persistent } : null;
    }
    return null;
}

function findOcclusion(root, id) {
    var out = [];
    if (!root || !id) return out;
    root.querySelectorAll("[data-flashcard-occlusion-id],[data-occlusion-id],[data-id],[data-node-id]").forEach(function (el) {
        var v = el.getAttribute("data-flashcard-occlusion-id") || el.getAttribute("data-occlusion-id") ||
            el.getAttribute("data-id") || "";
        if (!v && el.getAttribute("data-node-id") === id) v = id;
        if (v === id) out.push(el);
    });
    return out;
}

function hideOcclusion(root, id) {
    var els = findOcclusion(root, id);
    els.forEach(function (el) {
        el.classList.add("fqa-cloze-hide");
        var dtype = el.getAttribute("data-type") || "";
        if (el.tagName !== "SPAN" && dtype.indexOf("mark") < 0) el.classList.add("fqa-cloze-block");
    });
    return els.length > 0;
}

function showOcclusion(root, id) {
    findOcclusion(root, id).forEach(function (el) {
        el.classList.remove("fqa-cloze-hide");
        el.classList.remove("fqa-cloze-block");
    });
}

function mountTextSteps(blockEl, model) {
    var plan = buildRevealPlan(model);
    if (!plan || plan.kind !== "text") return null;
    var wanted = unique(plan.steps.reduce(function (all, step) { return all.concat(step); }, []).concat(plan.persistent || []));
    var found = wanted.filter(function (id) { return hideOcclusion(blockEl, id); });
    if (!found.length) return null;
    if (found.length === wanted.length) blockEl.classList.remove("fqa-hide-mark");
    var pending = {};
    found.forEach(function (id) { pending[id] = 1; });
    var steps = plan.steps.map(function (step) {
        return step.filter(function (id) {
            if (!pending[id]) return false;
            delete pending[id];
            return true;
        });
    }).filter(function (step) { return step.length; });
    if (!steps.length) return null;
    var index = 0;
    var hint = null;
    if (steps.length > 1) {
        hint = document.createElement("div");
        hint.className = "fqa-occ-hint";
        var face = wys(blockEl);
        if (face) face.insertAdjacentElement("afterend", hint);
    }
    function paint() {
        if (hint) hint.textContent = "第 " + (index + 1) + " / " + steps.length + " 处";
    }
    paint();
    return {
        suppressBack: true,
        label: function () {
            return steps.length - index > 1 ? "揭晓这一处" : "显示答案";
        },
        reveal: function () {
            if (index >= steps.length) return true;
            steps[index].forEach(function (id) { showOcclusion(blockEl, id); });
            index++;
            if (hint) {
                hint.textContent = index >= steps.length ? "已全部揭晓" : ("第 " + (index + 1) + " / " + steps.length + " 处");
            }
            return index >= steps.length;
        }
    };
}

function mountAnki(blockEl, built, model) {
    var inputs = [];
    blockEl.querySelectorAll("[data-anki-type-answer]").forEach(function (el) { inputs.push(el); });
    if (!inputs.length) return null;
    var refs = {};
    (model.references || []).forEach(function (r) {
        if (r && r.fieldID) refs[r.fieldID] = r;
    });
    var cfg = asObj(model.template && model.template.frontSpec && model.template.frontSpec.answerCheck);
    var extra = Array.isArray(cfg.acceptedAnswers) ? cfg.acceptedAnswers : [];
    var ctl = {
        suppressBack: false,
        rating: "",
        reveal: function () {
            var allOk = true;
            var any = false;
            inputs.forEach(function (input) {
                if (input.disabled) return;
                var ref = refs[input.getAttribute("data-anki-type-answer") || ""];
                var expected = ref ? textOf(refHTML(built, ref)).replace(/\s+/g, " ").trim() : "";
                var accepted = [expected].concat(extra);
                var result = checkAnswer(input.value, accepted, cfg);
                input.disabled = true;
                input.classList.add(result.correct ? "is-ok" : "is-bad");
                input.insertAdjacentElement("afterend", resultLine(result));
                any = true;
                if (!result.correct) allOk = false;
            });
            if (any) ctl.rating = gradeOf(allOk);
            return true;
        }
    };
    return ctl;
}

function mountMulti(blockEl, built, model) {
    var cfg = asObj(model.source && model.source.generationConfig);
    if (!Array.isArray(cfg.answers) || (cfg.revealMode !== "all" && cfg.revealMode !== "steps")) return null;
    var face = wys(blockEl);
    if (!face) return null;
    var refs = model.references || [];
    var question = null;
    var byID = {};
    refs.forEach(function (r) {
        if (!r) return;
        if (r.role === "question") question = r;
        var role = String(r.role || "");
        if (role.indexOf("answer:") === 0) byID[role.slice(7)] = r;
    });
    var ordered = cfg.answers.slice().sort(function (a, b) {
        return (a.displayOrder || 0) - (b.displayOrder || 0);
    });
    var html = question ? refHTML(built, question) : "";
    var n = 0;
    ordered.forEach(function (a) {
        var ref = byID[a.id];
        if (!ref) return;
        n++;
        html += '<div class="fqa-ml fqa-ml-hide">' + refHTML(built, ref) + '</div>';
    });
    if (!n) return null;
    face.innerHTML = html;
    var nodes = [];
    face.querySelectorAll(".fqa-ml").forEach(function (el) { nodes.push(el); });
    var stepped = cfg.revealMode === "steps" && nodes.length > 1;
    var index = 0;
    return {
        suppressBack: true,
        label: function () {
            return stepped && index < nodes.length - 1 ? "揭晓这一处" : "显示答案";
        },
        reveal: function () {
            if (!stepped) {
                nodes.forEach(function (el) { el.classList.remove("fqa-ml-hide"); });
                return true;
            }
            if (index >= nodes.length) return true;
            nodes[index].classList.remove("fqa-ml-hide");
            index++;
            return index >= nodes.length;
        }
    };
}

module.exports = {
    checkAnswer: checkAnswer,
    /**
     * 在题面 DOM 上挂交互。普通揭示卡返回 null。
     * controller.reveal() 为 false 时还要再揭一步（图片遮挡的多步）。
     */
    mount: function (blockEl, built, card, onHTML) {
        if (!blockEl || !built || !built.model) return null;
        var model = built.model;
        var source = model.source || {};
        var mode = (model.template && model.template.answerMode) || "";
        try {
            if (source.sourceType === "typed-answer" && mode === "typed") return mountTyped(blockEl, built, model);
            if (source.sourceType === "choice") return mountChoice(blockEl, built, model, card);
            if (source.sourceType === "image-occlusion") return mountImage(blockEl, built, model, onHTML);
            if (source.sourceType === "multi-line") return mountMulti(blockEl, built, model);
            if (source.sourceType === "anki") {
                var ankiCtl = mountAnki(blockEl, built, model);
                if (ankiCtl) return ankiCtl;
            }
            return mountTextSteps(blockEl, model);
        } catch (e) { /* 题型数据不完整时退回普通揭示 */ }
        return null;
    }
};
