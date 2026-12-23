# -*- coding: utf-8 -*-
"""复习面板顶栏改版原型 · 结构断言（读 headless Chrome dump 出的 DOM）。

用法：
  chrome --headless=new --dump-dom index.html > dom.html
  python verify.py dom.html
"""
import io
import re
import sys


def strip_noise(html):
    html = re.sub(r"<style[\s\S]*?</style>", "", html, flags=re.I)
    html = re.sub(r"<script[\s\S]*?</script>", "", html, flags=re.I)
    return html


def text_of(frag):
    t = re.sub(r"<[^>]+>", "", frag)
    return re.sub(r"\s+", " ", t).strip()


def slice_scheme(doc, key):
    """按 data-scheme 切出一张面板的 HTML（到下一张卡片 / 页尾说明为止）。"""
    m = re.search(r'<div class="panel [^"]*" data-scheme="%s">' % re.escape(key), doc)
    if not m:
        return ""
    start = m.start()
    nxt = re.search(r'<div class="(?:scard|notes)"', doc[m.end():])
    end = m.end() + nxt.start() if nxt else len(doc)
    return doc[start:end]


def main():
    raw = io.open(sys.argv[1], encoding="utf-8", errors="replace").read()
    doc = strip_noise(raw)
    fails = []

    def ok(cond, msg):
        if not cond:
            fails.append(msg)

    # 页头与说明区
    ok("复习面板顶栏改版" in doc, "缺少页面主标题")
    ok("说明与共同约定" in doc, "缺少页尾说明")
    ok("加入复习集" in doc and "大纲" in doc, "说明区未提到被移除的入口")

    schemes = ["now", "A", "B", "C"]
    for key in schemes:
        frag = slice_scheme(doc, key)
        ok(bool(frag), "找不到方案面板 %s" % key)
        if not frag:
            continue
        hd = frag[frag.find('<div class="hd">'):frag.find('<div class="ops')]
        ops = frag[frag.find('<div class="ops'):frag.find('<div class="body">')]
        body = frag[frag.find('<div class="body">'):]

        # 每个面板都要有的真实文案（防止误删内容）
        flat = text_of(frag)
        for kw in ("成功之道", "学习中", "已复习", "剩余", "复习 2 次", "遗忘 0 次",
                   "上次 2026-12-23", "闪卡/成功之道", "稍后编辑", "暂停", "重置",
                   "旗标", "删除", "结束", "上一步", "显示答案", "跳过"):
            ok(kw in flat, "[%s] 文案缺失：%s" % (key, kw))

        # 操作条：6 枚按钮（ops 容器本身不算），含 1 枚主按钮
        n_op = len(re.findall(r'class="op(?:\s|")', ops))
        ok(n_op == 6, "[%s] 操作条按钮数 = %d != 6" % (key, n_op))
        ok('class="op end"' in ops, "[%s] 缺少「结束」主按钮" % key)
        # 统计条：复习/遗忘/上次 三个数据项 + 路径行
        ok(body.count('class="it"') == 3, "[%s] 数据项数量异常" % key)
        ok('class="s2">闪卡/成功之道<' in body, "[%s] 路径行缺失" % key)

        if key == "now":
            # 现状：顶栏有图标组（3 枚）+ 大纲，标签在统计条第三行
            ok('class="act-group"' in hd and hd.count('class="ibtn"') == 3, "[now] 图标组数量异常")
            ok('class="outline-wrap"' in hd and "大纲" in hd, "[now] 大纲按钮缺失")
            ok('class="tagrow"' in body and 'class="nowtag"' in body, "[now] 标签行不在统计条内")
            ok('class="tag"' not in hd, "[now] 顶栏不应出现新标签胶囊")
        else:
            # 方案 A/B/C：顶栏必须有标签胶囊，且图标组 / 大纲 / 标签行全部不存在
            ok(hd.count('class="tag"') == 1 and "成功之道" in hd, "[%s] 顶栏缺少标签胶囊" % key)
            ok(hd.count('<svg') >= 1 and 'class="tag"' in hd, "[%s] 标签胶囊缺少图标" % key)
            for gone in ("act-group", "ibtn", "outline-wrap", "outline-btn"):
                ok(gone not in frag, "[%s] 仍存在应移除的：%s" % (key, gone))
            for gone in ("tagrow", "nowtag"):
                ok(gone not in body, "[%s] 统计条仍在渲染标签行：%s" % (key, gone))
            # 统计条只剩两行：s1 + s2
            ok(body.count('class="s1"') == 1 and body.count('class="s2"') == 1,
               "[%s] 统计条行数不是 2" % key)
            # 顶栏不显示残留文字「大纲」
            ok("大纲" not in flat, "[%s] 仍出现「大纲」文字" % key)

    # 方案差异标记
    ok("方案 B · 推荐" in doc, "推荐标记缺失")
    print("schemes checked:", ", ".join(schemes))
    if fails:
        print("FAILED (%d):" % len(fails))
        for f in fails:
            print(" -", f)
        sys.exit(1)
    print("ALL PASS")


if __name__ == "__main__":
    main()
