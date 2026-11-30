/**
 * 工作空间切换（PC 桌面端）：顶栏 ⇄ 入口 + 弹出列表 + Alt+W 命令面板
 *
 * 入口：思源顶栏（原生空间名右侧）的 ⇄ 按钮，走插件 addTopBar；挂不上时退回面板/Dock 头栏胶囊。
 * 行为：已打开的空间 → 聚焦该窗口（秒切，不重启）；未打开 → 新窗口打开；
 *       行尾 ⇄ 才是在当前窗口重启式切换。
 *
 * 背景：思源的窗口与内核在 Electron 主进程里按 webContents.id 绑死，渲染进程改不了；
 *   原生 ipc「siyuan-open-workspace」只会「聚焦已开窗口」或「新开一个窗口」。
 *   做法：复用思源自己切换内核的那条路 —— 用 @electron/remote 调 app.relaunch({args:[--workspace=目标]})，
 *   再走思源的优雅退出（ipc siyuan-quit），重启后同一窗口几何载入新空间（约 1~3 秒启动遮罩）。
 *
 * ⚠️ 打包器把裸 require 改写成了插件内部的模块加载器，所以 Node 模块一律走 window.require。
 */

var siyuan = require("siyuan");
var C = require("./common");
var isMobile = C.isMobile;

var _mods = {};

/** 取真实的 Node require（打包后的模块内 require 是插件自定义加载器，不能加载裸包名） */
function natRequire(name) {
    try {
        var r = (typeof window !== "undefined" && window.require) ? window.require
            : (typeof globalThis !== "undefined" && globalThis.require) ? globalThis.require
                : null;
        if (typeof r !== "function") return null;
        return r(name);
    } catch (e) {
        return null;
    }
}

function mod(name) {
    if (!(name in _mods)) { _mods[name] = natRequire(name); }
    return _mods[name];
}

function esc(s) {
    return String(s == null ? "" : s)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

var WS_COLORS = ["#4c6ef5", "#12b886", "#f76707", "#9c36b5", "#0b7285", "#e8590c", "#2f9e44", "#4263eb"];

/** 顶栏 ⇄ 图标（addTopBar 支持内联 svg） */
var ICON_SWAP = '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<path d="M4 8h13M14 5l3 3-3 3M20 16H7M10 13l-3 3 3 3" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>' +
    '</svg>';

function hashColor(dir) {
    var h = 0;
    var s = String(dir || "");
    for (var i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) >>> 0; }
    return WS_COLORS[h % WS_COLORS.length];
}

function initialOf(name) {
    var s = String(name || "?").trim();
    if (!s) return "?";
    var c = s.charAt(0);
    return /[a-z]/.test(c) ? c.toUpperCase() : c;
}

function relTime(ms) {
    if (!ms) return "";
    var d = new Date(ms);
    var now = new Date();
    var startOf = function (x) { return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); };
    var diff = Math.round((startOf(now) - startOf(d)) / 86400000);
    if (diff <= 0) return "今天";
    if (diff === 1) return "昨天";
    if (diff < 7) return diff + " 天前";
    var mm = d.getMonth() + 1, dd = d.getDate();
    var pre = d.getFullYear() === now.getFullYear() ? "" : d.getFullYear() + "-";
    return pre + (mm < 10 ? "0" : "") + mm + "-" + (dd < 10 ? "0" : "") + dd;
}

/** 把路径规整成可用于比较的 key（Windows 不区分大小写） */
function dirKey(d) {
    return String(d || "").replace(/[\\/]+$/, "").toLowerCase();
}

module.exports = {

    // ==================== 环境 ====================

    /** 桌面端可用性：移动端、浏览器端一律不显示入口 */
    _wsAvailable: function () {
        if (isMobile()) return false;
        var el = mod("electron");
        return !!(el && el.ipcRenderer);
    },

    /** 当前工作空间目录：优先取 config（旧版本/桌面端有值），否则用列表里「正在运行」的那个兜底 */
    _wsDir: function () {
        try {
            var sys = window.siyuan && window.siyuan.config && window.siyuan.config.system;
            if (sys && sys.workspaceDir) return sys.workspaceDir;
        } catch (e) { /* ignore */ }
        return this._wsResolvedDir || "";
    },

    _wsName: function (dir) {
        var path = mod("path");
        var d = String(dir || "").replace(/[\\/]+$/, "");
        if (!d) return "工作空间";
        if (path) {
            try { return path.basename(d) || d; } catch (e) { /* fallthrough */ }
        }
        var seg = d.split(/[\\/]/);
        return seg[seg.length - 1] || d;
    },

    /** 读某个空间的「笔记本数 + 最近变更时间」（只读磁盘，不启内核） */
    _wsStat: function (dir) {
        var fs = mod("fs"), path = mod("path");
        if (!fs || !path) return { nbs: -1, mtime: 0 };
        try {
            var dataDir = path.join(dir, "data");
            var ents = fs.readdirSync(dataDir, { withFileTypes: true });
            var nbs = 0;
            for (var i = 0; i < ents.length; i++) {
                var e = ents[i];
                if (!e.isDirectory()) continue;
                if (fs.existsSync(path.join(dataDir, e.name, ".siyuan", "conf.json"))) nbs++;
            }
            return { nbs: nbs, mtime: fs.statSync(dataDir).mtimeMs };
        } catch (e) {
            return { nbs: -1, mtime: 0 };
        }
    },

    // ==================== 数据 ====================

    /**
     * 收集工作空间列表。
     * 来源①内核 /api/system/getWorkspaces；②本地 workspace.json 兜底；③扫当前空间的同级目录自动发现。
     * 返回 [{ dir, name, initial, color, nbs, mtime, current, open }]，当前空间排最前。
     */
    _wsLoad: async function () {
        var self = this;
        var fs = mod("fs"), path = mod("path"), os = mod("os");
        var cur = this._wsDir();
        var map = {};

        function add(dir, open) {
            if (!dir) return;
            var d = String(dir).replace(/[\\/]+$/, "");
            if (!d) return;
            var k = dirKey(d);
            if (!map[k]) {
                map[k] = { dir: d, open: (open === true ? true : (open === false ? false : null)) };
            } else if (open === true) {
                map[k].open = true;
            }
        }

        // ① 内核 API（返回结构在不同版本可能是数组或 {workspaces:[...]}，逐项兼容）
        try {
            var res = await siyuan.fetchSyncPost("/api/system/getWorkspaces", {});
            var data = res && res.code === 0 ? res.data : null;
            var arr = Array.isArray(data) ? data : (data && (data.workspaces || data.workspacesArray)) || [];
            arr.forEach(function (it) {
                if (typeof it === "string") { add(it, null); return; }
                if (!it || typeof it !== "object") return;
                var d = it.path || it.dir || it.workspace || it.workspaceDir || "";
                var o = it.closed === false ? true : (it.closed === true ? false : null);
                add(d, o);
            });
        } catch (e) { /* 内核老版本可能没有这个接口 */ }

        // ② 本地 workspace.json 兜底（老版本接口不可用时）
        if (!Object.keys(map).length && fs && path && os) {
            try {
                var conf = path.join(os.homedir(), ".config", "siyuan", "workspace.json");
                var raw = fs.readFileSync(conf, "utf8");
                var list = JSON.parse(raw);
                if (Array.isArray(list)) {
                    list.forEach(function (it) {
                        if (typeof it === "string") add(it, null);
                        else if (it && typeof it === "object") add(it.path || it.dir || it.workspaceDir, null);
                    });
                }
            } catch (e) { /* 没有就算了 */ }
        }

        // 当前目录：config 没有值时，先用「正在运行（closed:false）」的那个顶上，
        // 否则下面按它扫同级目录会扫不到东西。真正的当前项在最后统一判定。
        if (!cur) {
            var ks0 = Object.keys(map);
            var openKey = null;
            for (var i0 = 0; i0 < ks0.length; i0++) {
                if (map[ks0[i0]].open === true) { openKey = ks0[i0]; break; }
            }
            var pickKey = openKey || ks0[0];
            if (pickKey) cur = map[pickKey].dir;
        }

        // ③ 同级目录自动发现（workspace.json 往往只记了最近一两个）
        if (fs && path && cur) {
            try {
                var parent = path.dirname(cur.replace(/[\\/]+$/, ""));
                var sib = fs.readdirSync(parent, { withFileTypes: true });
                for (var i = 0; i < sib.length; i++) {
                    var e = sib[i];
                    if (!e.isDirectory()) continue;
                    var p = path.join(parent, e.name);
                    try {
                        if (fs.existsSync(path.join(p, "conf", "conf.json"))) add(p, null);
                    } catch (e2) { /* 单个目录不可读就跳过 */ }
                }
            } catch (e) { /* 父目录不可读就算了 */ }
        }

        add(cur, null);

        var out = Object.keys(map).map(function (k) {
            var it = map[k];
            var name = self._wsName(it.dir);
            var st = self._wsStat(it.dir);
            return {
                dir: it.dir,
                name: name,
                initial: initialOf(name),
                color: hashColor(k),
                nbs: st.nbs,
                mtime: st.mtime,
                current: dirKey(it.dir) === dirKey(cur),
                open: it.open
            };
        });

        // config 里拿不到当前目录时，用「正在运行（closed:false）」的那个兜底：
        // 单窗口场景下这就是当前窗口；同时把结果缓存下来给胶囊用。
        if (!cur) {
            var pick = null;
            for (var j = 0; j < out.length; j++) {
                if (out[j].open === true) { pick = out[j]; break; }
            }
            if (!pick) pick = out[0];
            if (pick) { this._wsResolvedDir = pick.dir; cur = pick.dir; }
        }
        out.forEach(function (it) {
            it.current = !!cur && dirKey(it.dir) === dirKey(cur);
        });
        // config 里没有值（新版内核把 workspaceDir 清空了）时，把这个解析结果记下来给胶囊用
        if (cur && !this._wsResolvedDir) { this._wsResolvedDir = cur; }

        // 颜色按「目录名排序」稳定分配：同一个空间每次都是同一个色，且相邻项不会撞色
        out.slice().sort(function (a, b) { return a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0; })
            .forEach(function (it, i) { it.color = WS_COLORS[i % WS_COLORS.length]; });

        out.sort(function (a, b) {
            if (a.current !== b.current) return a.current ? -1 : 1;
            if (a.open !== b.open) return a.open ? -1 : 1;
            return (b.mtime || 0) - (a.mtime || 0);
        });
        this._wsItems = out;
        return out;
    },

    /** 空闲时预热一次（拿到当前目录，供胶囊显示正确的名字），失败静默 */
    _wsWarm: function () {
        var self = this;
        if (!this._wsAvailable()) return;
        Promise.resolve().then(function () { return self._wsLoad(); }).then(function () {
            self._wsRefreshPills();
        }).catch(function () { });
    },

    /** 面板/Dock 已经建出来时，把胶囊文案刷成最新的当前空间 */
    _wsRefreshPills: function () {
        var self = this;
        var dir = this._wsDir();
        var name = this._wsName(dir);
        document.querySelectorAll(".fqa-ws-pill").forEach(function (pill) {
            var nm = pill.querySelector(".fqa-ws-pill-nm");
            var sq = pill.querySelector(".fqa-ws-sq");
            if (nm) nm.textContent = name;
            if (sq) {
                sq.textContent = initialOf(name);
                sq.style.background = self._wsColorFor(dir);
            }
        });
        this._wsPaintTopbar();
    },

    /** 某个目录的配色：优先用列表里已分配的（保证胶囊与菜单行同色），否则按路径哈希兜底 */
    _wsColorFor: function (dir) {
        var list = this._wsItems || [];
        for (var i = 0; i < list.length; i++) {
            if (dirKey(list[i].dir) === dirKey(dir)) return list[i].color;
        }
        return hashColor(dirKey(dir));
    },

    _wsSubText: function (it) {
        var parts = [];
        if (it.nbs > 0) parts.push(it.nbs + " 个笔记本");
        else if (it.nbs === 0) parts.push("空空间");
        if (it.mtime) parts.push(relTime(it.mtime));
        return parts.join(" · ");
    },

    // ==================== 顶栏入口（B 形态：原生空间名右侧的 ⇄） ====================

    /**
     * 在思源顶栏挂一枚 ⇄ 按钮（插件 addTopBar，position=left）。
     * 挂不上（移动端 / 无桌面接口 / addTopBar 异常）时返回 false，由头栏胶囊兜底。
     */
    _wsMountTopbar: function () {
        if (this._wsTopbarEl || isMobile() || !this._wsAvailable()) return false;
        if (typeof this.addTopBar !== "function") return false;
        var self = this;
        var el = null;
        try {
            el = this.addTopBar({
                id: "fqa-ws",
                icon: ICON_SWAP,
                title: "工作空间",
                position: "left",
                callback: function () { self._wsToggleMenu(el); }
            });
        } catch (e) { el = null; }
        if (!el) return false;
        el.classList.add("fqa-ws-top");
        el.setAttribute("aria-haspopup", "menu");
        var dot = document.createElement("i");
        dot.className = "fqa-ws-top-dot";
        el.appendChild(dot);
        this._wsTopbarEl = el;
        this._wsPaintTopbar();
        this._wsPlaceTopbar();
        return true;
    },

    /** 把按钮挪到原生工作空间名右侧；找不到锚点就保持 addTopBar 的默认位置（#drag 前） */
    _wsPlaceTopbar: function () {
        var el = this._wsTopbarEl;
        if (!el || !el.parentNode) return;
        var bar = document.getElementById("toolbar");
        if (!bar || el.parentNode !== bar) return;
        var name = this._wsName(this._wsDir());
        if (!name) return;
        var anchor = null;
        var kids = bar.children;
        for (var i = 0; i < kids.length; i++) {
            var k = kids[i];
            if (k === el) continue;
            var txt = (k.textContent || "").trim();
            if (!txt) continue;
            // 顶栏上文本恰好是空间名（或名字 + 一个箭头符号）的元素，视为原生空间名
            if (txt === name || (txt.indexOf(name) === 0 && txt.length <= name.length + 2)) {
                anchor = k;
                break;
            }
        }
        if (anchor) anchor.insertAdjacentElement("afterend", el);
    },

    /** 顶栏按钮：提示文案 + 空间色点 */
    _wsPaintTopbar: function () {
        var el = this._wsTopbarEl;
        if (!el) return;
        var dir = this._wsDir();
        var name = this._wsName(dir);
        var label = "工作空间：" + name + "（Alt+W）";
        el.setAttribute("aria-label", label);
        el.setAttribute("title", label);
        var dot = el.querySelector(".fqa-ws-top-dot");
        if (dot) dot.style.background = this._wsColorFor(dir);
    },

    /** 头栏标题：顶栏入口已就位（或当前环境没有工作空间功能）时用普通标题，否则退回胶囊 */
    _wsHeaderHtml: function (title, cls) {
        if (this._wsTopbarEl || !this._wsAvailable()) {
            return '<span class="' + cls + '">' + esc(title) + '</span>';
        }
        return this._wsPillHtml(title);
    },

    // ==================== 切换动作 ====================

    /** 聚焦已打开的空间窗口（思源原生行为：已开则聚焦；万一已关，则等同新窗口） */
    _wsFocusWindow: function (dir) {
        this._wsOpenInNewWindow(dir);
    },

    /** 在当前窗口切换（重启式）：app.relaunch(--workspace=目标) + 思源优雅退出 */
    _wsSwitchInPlace: async function (dir) {
        var self = this;
        if (!dir) return;
        if (dirKey(dir) === dirKey(this._wsDir())) return;
        if (this._wsBusy) return;
        this._wsBusy = true;

        var electron = mod("electron");
        var remote = mod("@electron/remote");
        var name = this._wsName(dir);
        try {
            if (!remote || !remote.app || !electron) throw new Error("桌面接口不可用");
            var mainArgv = (remote.process && remote.process.argv) || [];
            // 丢掉会和新空间打架的参数，再补 --workspace（与思源自家 connectionArgs 的做法一致）
            var args = [];
            for (var i = 1; i < mainArgv.length; i++) {
                var a = String(mainArgv[i] || "");
                if (/^--(workspace|port|remote|connection-session|lang)=/.test(a)) continue;
                if (a === "--workspace" || a === "--port" || a === "--remote") { i++; continue; }
                args.push(a);
            }
            args.push("--workspace=" + dir);
            if (typeof remote.app.relaunch !== "function") throw new Error("relaunch 不可用");
            var execPath = (remote.process && remote.process.execPath) || "";
            remote.app.relaunch(execPath ? { execPath: execPath, args: args } : { args: args });
            this._wsCloseMenu();
            this._wsClosePalette();
            this._wsShowBoot(name);
            // 留一拍让遮罩先画出来，再让思源正常退出（它会 flush 内核、关窗口，然后按 relaunch 参数重启）
            setTimeout(function () {
                try {
                    electron.ipcRenderer.send("siyuan-quit", String(location.port || ""));
                } catch (e) {
                    try { remote.app.quit(); } catch (e2) { self._wsBusy = false; }
                }
            }, 280);
        } catch (e) {
            this._wsBusy = false;
            this._wsHideBoot();
            siyuan.showMessage("当前窗口切换不可用（" + (e && e.message ? e.message : e) + "），已改为新窗口打开", 4000, "error");
            this._wsOpenInNewWindow(dir);
        }
    },

    /** 新窗口打开（思源原生行为：已开则聚焦，未开则起内核 + 新窗口） */
    _wsOpenInNewWindow: function (dir) {
        if (!dir) return;
        var electron = mod("electron");
        if (!electron || !electron.ipcRenderer) {
            siyuan.showMessage("当前环境不支持打开工作空间窗口", 3000, "error");
            return;
        }
        try {
            var lang = "";
            try { lang = window.siyuan.config.appearance.lang || ""; } catch (e) { lang = ""; }
            electron.ipcRenderer.send("siyuan-open-workspace", { workspace: dir, lang: lang });
            this._wsCloseMenu();
            this._wsClosePalette();
        } catch (e) {
            siyuan.showMessage("打开新窗口失败：" + (e && e.message ? e.message : e), 3000, "error");
        }
    },

    /** 选一个目录（不要求它在列表里，思源启动后会自己登记） */
    _wsPickDir: function () {
        var self = this;
        var remote = mod("@electron/remote");
        if (!remote || !remote.dialog) {
            siyuan.showMessage("当前环境不支持选择目录", 3000, "error");
            return;
        }
        try {
            var ret = remote.dialog.showOpenDialog({
                title: "选择工作空间目录",
                properties: ["openDirectory"],
                buttonLabel: "切换到此空间"
            });
            var handle = function (r) {
                var p = r && !r.canceled && r.filePaths && r.filePaths[0];
                if (p) self._wsSwitchInPlace(p);
            };
            if (ret && typeof ret.then === "function") { ret.then(handle).catch(function () { }); }
            else { handle(ret); }
        } catch (e) {
            siyuan.showMessage("打开目录选择器失败：" + (e && e.message ? e.message : e), 3000, "error");
        }
    },

    // ==================== 切换中遮罩 ====================

    _wsShowBoot: function (name) {
        this._wsHideBoot();
        var el = document.createElement("div");
        el.className = "fqa-ws-boot";
        el.innerHTML =
            '<div class="fqa-ws-boot-box">' +
                '<div class="fqa-ws-boot-ring"></div>' +
                '<div class="fqa-ws-boot-title">正在切换到 ' + esc(name) + '…</div>' +
                '<div class="fqa-ws-boot-sub">保存当前编辑 → 关闭内核 → 在新空间启动</div>' +
                '<div class="fqa-ws-boot-bar"><i></i></div>' +
            '</div>';
        document.body.appendChild(el);
        this._wsBootEl = el;
    },

    _wsHideBoot: function () {
        if (this._wsBootEl) {
            if (this._wsBootEl.parentNode) this._wsBootEl.parentNode.removeChild(this._wsBootEl);
            this._wsBootEl = null;
        }
    },

    // ==================== 胶囊（面板 / Dock 头栏） ====================

    /** 头栏胶囊 HTML；sub 是副标题（闪卡筛选 / 选择复习范围） */
    _wsPillHtml: function (sub) {
        var cur = this._wsDir();
        var name = this._wsName(cur);
        return '<button class="fqa-ws-pill" title="切换工作空间（Alt+W）" aria-haspopup="menu">' +
            '<span class="fqa-ws-sq" style="background:' + this._wsColorFor(cur) + '">' + esc(initialOf(name)) + '</span>' +
            '<span class="fqa-ws-pill-txt">' +
                '<span class="fqa-ws-pill-nm">' + esc(name) + '</span>' +
                '<span class="fqa-ws-pill-sub">' + esc(sub || "") + '</span>' +
            '</span>' +
            '<svg class="fqa-ws-pill-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>' +
        '</button>';
    },

    /** 绑定头栏胶囊（面板 / Dock 共用） */
    _wsBindPill: function (root) {
        if (!root || !root.querySelector) return;
        var self = this;
        var pill = root.querySelector(".fqa-ws-pill");
        if (!pill) return;
        pill.addEventListener("click", function (e) {
            e.preventDefault();
            e.stopPropagation();
            self._wsToggleMenu(pill);
        });
    },

    // ==================== 弹出列表 ====================

    _wsToggleMenu: function (anchor) {
        if (this._wsMenuEl) { this._wsCloseMenu(); return; }
        this._wsPlaceTopbar();
        this._wsOpenMenu(anchor);
    },

    _wsOpenMenu: async function (anchor) {
        var self = this;
        this._wsCloseMenu();
        var items = await this._wsLoad();
        if (!items.length) return;
        this._wsPaintTopbar();

        var rows = items.map(function (it, i) {
            var chips = it.current ? '<em class="fqa-ws-chip">当前</em>'
                : (it.open ? '<em class="fqa-ws-chip is-open">已打开</em>' : "");
            var acts;
            if (it.current) {
                acts = '<span class="fqa-ws-act is-check" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m5 13 4 4L19 7"/></svg></span>';
            } else if (it.open) {
                // 已打开：⚡ 聚焦窗口（秒切，不重启）+ ⇄ 重启式切换
                acts = '<button class="fqa-ws-act" data-act="focus" data-i="' + i + '" title="聚焦已打开窗口（不重启）">' +
                        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 3 5 14h6l-1 7 8-11h-6z"/></svg>' +
                    '</button>' +
                    '<button class="fqa-ws-act" data-act="switch" data-i="' + i + '" title="在此窗口重启切换">' +
                        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h13M14 5l3 3-3 3"/><path d="M20 16H7M10 13l-3 3 3 3"/></svg>' +
                    '</button>';
            } else {
                // 未打开：⇄ 重启式切换 + ⧉ 新窗口并存
                acts = '<button class="fqa-ws-act" data-act="switch" data-i="' + i + '" title="在此窗口重启切换">' +
                        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h13M14 5l3 3-3 3"/><path d="M20 16H7M10 13l-3 3 3 3"/></svg>' +
                    '</button>' +
                    '<button class="fqa-ws-act" data-act="window" data-i="' + i + '" title="新窗口打开">' +
                        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5H5v14h14v-4"/><path d="M14 4h6v6M20 4l-8 8"/></svg>' +
                    '</button>';
            }
            return '<div class="fqa-ws-row' + (it.current ? " is-current" : "") + '" data-i="' + i + '" data-open="' + (it.open ? 1 : 0) + '" role="menuitem">' +
                '<span class="fqa-ws-sq" style="background:' + it.color + '">' + esc(it.initial) + '</span>' +
                '<span class="fqa-ws-row-main">' +
                    '<span class="fqa-ws-row-nm">' + esc(it.name) + chips + '</span>' +
                    '<span class="fqa-ws-row-sub">' + esc(it.dir) +
                        (self._wsSubText(it) ? ' · ' + esc(self._wsSubText(it)) : '') + '</span>' +
                '</span>' +
                '<span class="fqa-ws-row-acts">' + acts + '</span>' +
            '</div>';
        }).join("");

        var el = document.createElement("div");
        el.className = "fqa-ws-menu";
        el.setAttribute("role", "menu");
        el.innerHTML =
            '<div class="fqa-ws-menu-head">工作空间<span>' + items.length + ' 个</span></div>' +
            '<div class="fqa-ws-menu-list">' + rows + '</div>' +
            '<div class="fqa-ws-menu-foot">' +
                '<button class="fqa-ws-add">+ 打开其他目录…</button>' +
                '<span class="fqa-ws-hint">Alt+W 快速切换</span>' +
            '</div>';
        document.body.appendChild(el);
        this._wsMenuEl = el;

        // 定位：优先贴在胶囊下方，空间不够就翻到上方，左右夹在视口内
        var r = anchor.getBoundingClientRect();
        var w = el.offsetWidth || 300;
        var h = el.offsetHeight || 320;
        var left = Math.max(8, Math.min(r.left, innerWidth - w - 8));
        var top = r.bottom + 6;
        if (top + h > innerHeight - 8) {
            top = Math.max(8, r.top - h - 6);
        }
        el.style.left = Math.round(left) + "px";
        el.style.top = Math.round(top) + "px";

        el.addEventListener("click", function (e) {
            var addBtn = e.target.closest && e.target.closest(".fqa-ws-add");
            if (addBtn) { e.stopPropagation(); self._wsPickDir(); return; }
            var hit = e.target.closest && e.target.closest("[data-act]");
            if (hit) {
                e.stopPropagation();
                var idx = parseInt(hit.getAttribute("data-i"), 10);
                var it = items[idx];
                if (!it) return;
                var act = hit.getAttribute("data-act");
                if (act === "focus") { self._wsFocusWindow(it.dir); return; }
                if (act === "window") { self._wsOpenInNewWindow(it.dir); return; }
                if (it.current) return;
                self._wsSwitchInPlace(it.dir);
                return;
            }
            // 点整行 = 主操作：已打开 → 聚焦窗口（秒切）；未打开 → 新窗口并存
            var row = e.target.closest && e.target.closest(".fqa-ws-row");
            if (!row) return;
            e.stopPropagation();
            var rit = items[parseInt(row.getAttribute("data-i"), 10)];
            if (!rit || rit.current) return;
            if (rit.open) self._wsFocusWindow(rit.dir);
            else self._wsOpenInNewWindow(rit.dir);
        });

        this._wsBindMenuOutside();
    },

    _wsBindMenuOutside: function () {
        var self = this;
        this._wsUnbindMenuOutside();
        var fn = function (e) {
            if (!self._wsMenuEl) return;
            if (self._wsMenuEl.contains(e.target)) return;
            if (e.target.closest && e.target.closest(".fqa-ws-pill")) return;
            self._wsCloseMenu();
        };
        var esc2 = function (e) { if (e.key === "Escape") self._wsCloseMenu(); };
        var t = setTimeout(function () { document.addEventListener("click", fn); }, 0);
        document.addEventListener("keydown", esc2);
        this._wsMenuOutside = { fn: fn, esc: esc2, timer: t };
    },

    _wsUnbindMenuOutside: function () {
        if (!this._wsMenuOutside) return;
        clearTimeout(this._wsMenuOutside.timer);
        document.removeEventListener("click", this._wsMenuOutside.fn);
        document.removeEventListener("keydown", this._wsMenuOutside.esc);
        this._wsMenuOutside = null;
    },

    _wsCloseMenu: function () {
        this._wsUnbindMenuOutside();
        if (this._wsMenuEl) {
            if (this._wsMenuEl.parentNode) this._wsMenuEl.parentNode.removeChild(this._wsMenuEl);
            this._wsMenuEl = null;
        }
    },

    // ==================== Alt+W 命令面板 ====================

    _wsBindAltW: function () {
        if (!this._wsAvailable()) return;
        var self = this;
        this._wsUnbindAltW();
        this._altWFn = function (e) {
            if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === "w" || e.key === "W")) {
                e.preventDefault();
                e.stopPropagation();
                self._wsTogglePalette();
            }
        };
        document.addEventListener("keydown", this._altWFn, true);
    },

    _wsUnbindAltW: function () {
        if (this._altWFn) {
            document.removeEventListener("keydown", this._altWFn, true);
            this._altWFn = null;
        }
    },

    _wsTogglePalette: function () {
        if (this._wsPaletteEl) { this._wsClosePalette(); return; }
        this._wsOpenPalette();
    },

    _wsOpenPalette: async function () {
        var self = this;
        this._wsCloseMenu();
        this._wsClosePalette();
        var items = await this._wsLoad();
        if (!items.length) { siyuan.showMessage("没有找到工作空间", 3000); return; }

        var mask = document.createElement("div");
        mask.className = "fqa-ws-palette-mask";
        mask.innerHTML =
            '<div class="fqa-ws-palette" role="dialog" aria-label="切换工作空间">' +
                '<div class="fqa-ws-pal-input">' +
                    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
                    '<input class="fqa-ws-pal-field" placeholder="搜索工作空间，或输入路径…" autocomplete="off" spellcheck="false">' +
                    '<span class="fqa-ws-kbd">Esc</span>' +
                '</div>' +
                '<div class="fqa-ws-pal-list"></div>' +
                '<div class="fqa-ws-pal-foot">' +
                    '<span class="fqa-ws-k"><b>↑</b><b>↓</b> 选择</span>' +
                    '<span class="fqa-ws-k"><b>Enter</b> 聚焦 / 切换</span>' +
                    '<span class="fqa-ws-k"><b>Ctrl</b>+<b>Enter</b> 新窗口</span>' +
                '</div>' +
            '</div>';
        document.body.appendChild(mask);
        this._wsPaletteEl = mask;
        this._wsPalItems = items;
        this._wsPalSel = 1; // 0 是当前空间，默认落在第二个（最可能是要切的那个）

        this._wsRenderPalette("");
        var field = mask.querySelector(".fqa-ws-pal-field");
        if (field) {
            setTimeout(function () { try { field.focus(); } catch (e) { } }, 30);
            field.addEventListener("input", function () { self._wsRenderPalette(field.value); });
            field.addEventListener("keydown", function (e) { self._wsPalKey(e); });
        }
        mask.addEventListener("mousedown", function (e) {
            if (e.target === mask) self._wsClosePalette();
        });
        mask.addEventListener("click", function (e) {
            var row = e.target.closest && e.target.closest(".fqa-ws-pal-row");
            if (!row) return;
            e.stopPropagation();
            var idx = parseInt(row.getAttribute("data-i"), 10);
            var it = items[idx];
            if (!it || it.current) return;
            if (e.ctrlKey || e.metaKey) { self._wsOpenInNewWindow(it.dir); return; }
            if (it.open) { self._wsFocusWindow(it.dir); return; }
            self._wsSwitchInPlace(it.dir);
        });
        document.addEventListener("keydown", this._wsPalEscFn = function (e) {
            if (e.key === "Escape" && self._wsPaletteEl) { e.preventDefault(); self._wsClosePalette(); }
        });
    },

    _wsRenderPalette: function (q) {
        var self = this;
        var list = this._wsPaletteEl && this._wsPaletteEl.querySelector(".fqa-ws-pal-list");
        if (!list) return;
        var items = this._wsPalItems || [];
        var kw = String(q || "").trim().toLowerCase();
        var rows = [];
        var vis = [];
        items.forEach(function (it, i) {
            if (kw && (it.name + " " + it.dir).toLowerCase().indexOf(kw) < 0) return;
            vis.push(i);
            var chips = it.current ? '<em class="fqa-ws-chip">当前</em>'
                : (it.open ? '<em class="fqa-ws-chip is-open">已打开</em>' : "");
            rows.push('<div class="fqa-ws-pal-row" data-i="' + i + '">' +
                '<span class="fqa-ws-sq" style="background:' + it.color + '">' + esc(it.initial) + '</span>' +
                '<span class="fqa-ws-row-main">' +
                    '<span class="fqa-ws-row-nm">' + esc(it.name) + chips + '</span>' +
                    '<span class="fqa-ws-row-sub">' + esc(it.dir) +
                        (self._wsSubText(it) ? ' · ' + esc(self._wsSubText(it)) : '') + '</span>' +
                '</span>' +
                '<span class="fqa-ws-pal-go">' + (it.current ? "" : (it.open ? "Enter 聚焦 →" : "Enter 切换 →")) + '</span>' +
            '</div>');
        });
        if (!rows.length) {
            rows.push('<div class="fqa-ws-pal-empty">没有匹配的工作空间</div>');
        }
        rows.push('<div class="fqa-ws-pal-row is-add" data-i="-1">' +
            '<span class="fqa-ws-sq is-plus">+</span>' +
            '<span class="fqa-ws-row-main"><span class="fqa-ws-row-nm">打开其他目录…</span>' +
            '<span class="fqa-ws-row-sub">从磁盘选一个工作空间文件夹</span></span>' +
        '</div>');
        list.innerHTML = rows.join("");
        this._wsPalVis = vis;
        if (!this._wsPalVis.length) this._wsPalSel = 0;
        else if (this._wsPalSel >= this._wsPalVis.length) this._wsPalSel = this._wsPalVis.length - 1;
        this._wsPalPaint();
    },

    _wsPalPaint: function () {
        if (!this._wsPaletteEl) return;
        var self = this;
        var vis = this._wsPalVis || [];
        var sel = this._wsPalSel;
        this._wsPaletteEl.querySelectorAll(".fqa-ws-pal-row").forEach(function (row) {
            var i = parseInt(row.getAttribute("data-i"), 10);
            var on = i >= 0 && vis[sel] === i;
            row.classList.toggle("is-sel", on);
            if (on && row.scrollIntoView) {
                try { row.scrollIntoView({ block: "nearest" }); } catch (e) { }
            }
        });
    },

    _wsPalKey: function (e) {
        var self = this;
        var vis = this._wsPalVis || [];
        if (e.key === "ArrowDown") {
            e.preventDefault();
            if (vis.length) { this._wsPalSel = Math.min(this._wsPalSel + 1, vis.length - 1); this._wsPalPaint(); }
            return;
        }
        if (e.key === "ArrowUp") {
            e.preventDefault();
            if (vis.length) { this._wsPalSel = Math.max(this._wsPalSel - 1, 0); this._wsPalPaint(); }
            return;
        }
        if (e.key === "Enter") {
            e.preventDefault();
            var idx = vis[this._wsPalSel];
            var it = (this._wsPalItems || [])[idx];
            if (!it) return;
            if (e.ctrlKey || e.metaKey) { this._wsOpenInNewWindow(it.dir); return; }
            if (it.current) return;
            if (it.open) { this._wsFocusWindow(it.dir); return; }
            this._wsSwitchInPlace(it.dir);
            return;
        }
    },

    _wsClosePalette: function () {
        if (this._wsPalEscFn) {
            document.removeEventListener("keydown", this._wsPalEscFn);
            this._wsPalEscFn = null;
        }
        if (this._wsPaletteEl) {
            if (this._wsPaletteEl.parentNode) this._wsPaletteEl.parentNode.removeChild(this._wsPaletteEl);
            this._wsPaletteEl = null;
        }
        this._wsPalItems = null;
        this._wsPalVis = null;
    }
};
