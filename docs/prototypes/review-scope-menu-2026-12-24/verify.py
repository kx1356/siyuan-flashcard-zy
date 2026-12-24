# -*- coding: utf-8 -*-
"""复习范围菜单原型 · 结构断言（读 headless Chrome dump 出的 DOM）。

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


def slice_plan(doc, key):
    m = re.search(r'<section class="scard[^"]*" data-plan="%s"' % re.escape(key), doc)
    if not m:
        return ""
    start = m.start()
    nxt = re.search(r'<section class="scard|<div class="notes"', doc[m.end():])
    return doc[start:m.end() + nxt.start()] if nxt else doc[start:]


def main():
    raw = io.open(sys.argv[1], encoding="utf-8", errors="replace").read()
    doc = strip_noise(raw)
    fails = []

    def ok(cond, msg):
        if not cond:
            fails.append(msg)

    ok(doc.count('class="scard') == 3, "方案卡片数量应为 3")
    A, B, C = slice_plan(doc, "a"), slice_plan(doc, "b"), slice_plan(doc, "c")
    for key, frag in (("A", A), ("B", B), ("C", C)):
        ok(bool(frag), "缺少方案 " + key)
        ok(frag.count('class="ic flash') == 1, key + " 闪电按钮应为 1 个")
        ok(len(re.findall(r'class="menu [^"]*\bopen\b', frag)) == 1, key + " 菜单应默认展开")
        ok("当前文档" in frag, key + " 缺少「当前文档」文案")

    ok("复习当前文档及子文档" in A and "Alt+F" in A, "方案 A 文案不完整")
    ok("12 张" in B and "38 张" in B and "记住本次选择" in B, "方案 B 信息增强元素缺失")
    ok('data-opt="current"' in C and 'data-opt="children"' in C and 'data-pick="复习当前文档及子文档"' in C, "方案 C 双卡选项缺失")
    ok("pop-go" not in C and "<button" not in C, "方案 C 不应残留确认按钮")
    ok('style="left:' in A and 'style="left:' in B and 'style="left:' in C, "菜单定位脚本未执行")
    ok("已落地行为" in doc and "最终定稿与实现说明" in doc, "页尾定稿说明缺失")

    if fails:
        print("FAIL:")
        for f in fails:
            print(" - " + f)
        sys.exit(1)
    print("PASS: 3 个方案结构、菜单展开态与关键文案全部通过")


if __name__ == "__main__":
    main()
