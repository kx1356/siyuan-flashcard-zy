/* 复习面板「更多菜单 → 顶部按钮」效果图：面板模拟 + 四种方案 */
(function () {
    var ICO = {
        filter: '<path d="M4.5 5.5h15l-5.8 7v5.6l-3.4-1.9v-3.7z" fill="currentColor" stroke="none"/>',
        collect: '<path d="M4.5 5.5h15v9.5h-4.2l-1.6 2.3h-3.4l-1.6-2.3H4.5z"/>',
        refresh: '<path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20.2 4.8v4.2h-4.2"/>',
        close: '<path d="M6.4 6.4l11.2 11.2M17.6 6.4L6.4 17.6"/>',
        edit: '<path d="M4.5 19.5h4L19 9a2.12 2.12 0 0 0-3-3L5.5 16.5v3z"/><path d="M14.6 6.4l3 3"/>',
        pause: '<path d="M9.2 6v12M14.8 6v12" stroke-width="2.4"/>',
        play: '<path d="M8.5 5.5v13l10-6.5z" fill="currentColor" stroke="none"/>',
        pauseAll: '<path d="M8 7v10M12.2 7v10"/><path d="M15.6 9v10M19.4 9v10" opacity=".5"/>',
        reset: '<path d="M4.6 12a7.4 7.4 0 1 0 2.2-5.2"/><path d="M4.4 4.8v4.2h4.2"/>',
        due: '<circle cx="12" cy="12" r="8.2"/><path d="M12 7.3v4.9l3.3 2"/>',
        flag: '<path d="M6.5 4.5h11v15l-5.5-3.4-5.5 3.4z"/>',
        tag: '<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h5.1c.4 0 .78.16 1.06.44l8.1 8.1c.6.6.6 1.55 0 2.15l-5.07 5.07a1.52 1.52 0 0 1-2.15 0l-8.1-8.1A1.5 1.5 0 0 1 4 10.6V5.5z"/><circle cx="8.1" cy="8.1" r="1.35" fill="currentColor" stroke="none"/>',
        trash: '<path d="M5 7h14M9.5 7V5.2h5V7M6.7 7l.9 12.3h8.8L17.3 7"/><path d="M10.3 10.5v5.5M13.7 10.5v5.5"/>',
        info: '<circle cx="12" cy="12" r="8.2"/><path d="M12 11v5"/><circle cx="12" cy="8" r=".9" fill="currentColor" stroke="none"/>'
    };
    var TIP = {
        filter: '筛选', collect: '加入复习集', refresh: '刷新', close: '关闭',
        edit: '稍后编辑…', pause: '暂停复习', pauseAll: '暂停同源卡片', reset: '重置',
        due: '设置到期时间', flag: '旗标', tag: '标签 - 卡源', trash: '删除闪卡', info: '卡片信息'
    };

    function ico(k) { return '<svg viewBox="0 0 24 24">' + (ICO[k] || '') + '</svg>'; }
    function act(k, cls) {
        if (k === 'more') { return '<span class="act more" title="更多">⋯</span>'; }
        return '<span class="act ' + (cls || '') + '" title="' + TIP[k] + '">' + ico(k) + '</span>';
    }
    function acts(list) {
        return '<div class="acts">' + list.map(function (k) {
            return act(k, k === 'trash' ? 'danger' : '');
        }).join('') + '</div>';
    }
    function pill(k, label, cls) {
        return '<span class="pillbtn ' + (cls || '') + '">' + (k ? ico(k) : '') + (label || '') + '</span>';
    }

    var HEAD_MAIN =
        '<div class="hmain">' +
            '<span class="ttl"><span class="tic">🏷️</span><span class="tname">学习方法 · 概念卡</span></span>' +
            '<span class="badge">新</span>' +
            '<span class="prog">7 / 37</span>' +
        '</div>';

    var BODY =
        '<div class="body">' +
            '<div class="stats"><span>今日 <b>12</b></span><span>连续 <b>3</b> 天</span><span class="path">/ 学习方法 / 概念卡</span></div>' +
            '<div class="qcard"><span class="qtag">问</span>什么是间隔重复？</div>' +
            '<div class="foot">' +
                '<div class="foot-tools"><span class="ftool">埋藏</span><span class="ftool">稍后再学</span><span class="ftool">标签</span></div>' +
                '<div class="fbtns"><span class="fbtn prev">← 上一步</span><span class="fbtn reveal">显示答案</span><span class="fbtn skip">跳过</span></div>' +
            '</div>' +
        '</div>';

    var INFO_MENU =
        '<div class="menu">' +
            '<div class="info-row"><span>遗忘次数</span><b>0</b></div>' +
            '<div class="info-row"><span>复习次数</span><b>2</b></div>' +
            '<div class="info-row"><span>卡片状态</span><b class="blue">学习中</b></div>' +
            '<div class="info-row"><span>最后复习</span><b>昨天</b></div>' +
        '</div>';

    var C_MENU =
        '<div class="menu">' +
            '<div class="mi">' + ico('edit') + '稍后编辑…</div>' +
            '<div class="mi">' + ico('pauseAll') + '暂停同源卡片</div>' +
            '<div class="mi">' + ico('flag') + '旗标<span class="chev">›</span></div>' +
            '<div class="mi">' + ico('tag') + '标签 - 卡源</div>' +
            '<div class="sep2"></div>' +
            '<div class="info-row"><span>遗忘次数</span><b>0</b></div>' +
            '<div class="info-row"><span>复习次数</span><b>2</b></div>' +
            '<div class="info-row"><span>卡片状态</span><b class="blue">学习中</b></div>' +
        '</div>';

    function panelHtml(v, w, opt) {
        opt = opt || {};
        var narrow = w < 400;
        var head = '', row2 = '';

        if (v === 'A') {
            head = '<div class="head">' + HEAD_MAIN + acts([
                'filter', 'collect', 'edit', 'pause', 'pauseAll', 'reset', 'due',
                'flag', 'tag', 'trash', 'refresh', 'close'
            ]) + '</div>';
        } else if (v === 'C') {
            head = '<div class="head">' + HEAD_MAIN + acts([
                'filter', 'collect', 'pause', 'reset', 'due', 'trash', 'more', 'refresh', 'close'
            ]) + (opt.menu ? C_MENU : '') + '</div>';
        } else {
            head = '<div class="head">' + HEAD_MAIN + acts(['filter', 'collect', 'refresh', 'close']) + '</div>';
            if (v === 'B') {
                row2 = '<div class="row2">' +
                    ['edit', 'pause', 'pauseAll', 'reset', 'due', 'flag', 'tag'].map(function (k) { return act(k); }).join('') +
                    act('trash', 'danger') +
                    act('info', 'info') +
                    (opt.popover ? INFO_MENU : '') +
                '</div>';
            } else {
                row2 = '<div class="row2 labeled">' +
                    pill('edit', '稍后编辑') + pill('pause', '暂停') + pill('pauseAll', '暂停同源') +
                    pill('reset', '重置') + pill('due', '改期') + pill('flag', '旗标') +
                    pill('tag', '卡源标签') + pill('trash', '删除', 'danger') +
                    pill('info', '', 'only-ico') +
                '</div>';
            }
        }

        return '<div class="panel ' + (narrow ? 'narrow' : 'wide') + '" data-v="' + v + '">' +
            head + row2 + BODY +
        '</div>';
    }

    window.FQA = {
        panel: panelHtml,
        ico: ico,
        variantMeta: {
            A: {
                title: '全摊成一排（纯图标）',
                steps: '菜单 2 步 → <b>1 步</b>',
                desc: '把 9 个操作与原有一排按钮并成 <b>12 个图标</b>，菜单直接取消；卡片信息改成悬停进度胶囊查看。<br>' +
                      '560px 页签勉强成形；<b>296px 时按钮组只能露 6 个（右侧被裁）</b>，标题退化成图标。',
                chips: [['good', '高频操作一步直达'], ['bad', '296px 不可用：按钮被裁'], ['bad', '触控目标 24px，易误点']]
            },
            B: {
                title: '第二行图标条',
                rec: true,
                steps: '菜单 2 步 → <b>1 步</b>',
                desc: '第一行只留导航：标题、进度、筛选、复习集、刷新、关闭；新增一条 <b>44px 高的操作条</b>，8 个卡片操作等距排开，删除置右标红；' +
                      '最右 <b>ⓘ</b> 点开就是原来的遗忘 / 复习 / 状态信息（见 560px 图）。菜单取消。',
                chips: [['good', '296 / 560 两种宽度都一行放下'], ['good', '标题、进度不被挤压'], ['good', '常用与危险操作都能一眼看到'], ['warn', '顶部多占 44px，卡片区矮一点']]
            },
            C: {
                title: '常用上顶 + 菜单保留',
                rec: false,
                steps: '常用 1 步、其余仍 2 步',
                desc: '只把最常用的 <b>暂停 / 重置 / 改期 / 删除</b> 加进现有按钮组；稍后编辑、暂停同源、旗标、卡源标签、信息继续留在 <b>⋯</b> 里（560px 图里是展开态）。',
                chips: [['good', '改动最小，窄屏仍可用'], ['warn', '仍要开菜单，没彻底解决'], ['warn', '296px 下 9 个键压到 21px、标题消失']]
            },
            D: {
                title: '第二行图标 + 文字',
                rec: false,
                steps: '菜单 2 步 → <b>1 步</b>',
                desc: '与 B 同位置，但每个按钮带 2~4 字说明（稍后编辑 / 暂停 / 暂停同源 …），不用记图标含义。<br>' +
                      '<b>296px 折成 3 行、560px 折成 2 行</b>，顶部最高多出约 110px。',
                chips: [['good', '零学习成本，一眼懂'], ['warn', '顶部明显变高（70~110px）'], ['warn', '与底部「埋藏 / 稍后再学 / 标签」工具行观感重复']]
            }
        }
    };
})();
