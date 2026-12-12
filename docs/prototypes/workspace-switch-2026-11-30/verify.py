#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""结构断言：读 verify.sh 导出的 DOM，按方案区块切片后计数（避免跨方案串计数）。

用法：先跑 verify.sh 生成 dom-a/b/c.html，再跑本脚本。
"""
import re
import sys
import os

TMP = os.environ.get("PROTO_TMP", r"C:/Users/i5156/AppData/Local/Temp/wsproto")
fails = []
checks = 0


def load(k):
    p = os.path.join(TMP, "dom-%s.html" % k)
    s = open(p, encoding="utf-8").read()
    # 剔掉 <style> / <script>，否则 CSS 类名会污染计数
    s = re.sub(r"<style[\s\S]*?</style>", "", s)
    s = re.sub(r"<script[\s\S]*?</script>", "", s)
    return s


def slice_plan(doc, key, nxt):
    i = doc.find('id="plan-%s"' % key)
    if i < 0:
        return ""
    j = doc.find('id="plan-%s"' % nxt) if nxt else doc.find('<div class="foot"')
    if j < 0:
        j = len(doc)
    return doc[i:j] if j > i else doc[i:]


def check(name, cond, extra=""):
    global checks
    checks += 1
    if cond:
        print("  PASS  %s %s" % (name, extra))
    else:
        print("  FAIL  %s %s" % (name, extra))
        fails.append(name)


docs = {k: load(k) for k in "abc"}
A = slice_plan(docs["a"], "a", "b")
B = slice_plan(docs["b"], "b", "c")
C = slice_plan(docs["c"], "c", None)

print("== 切片长度", len(A), len(B), len(C))

print("== 方案 A：面板胶囊")
check("A 空间胶囊存在", 'class="ws-pill"' in A)
check("A 弹出层存在", 'class="popover"' in A)
check("A 空间行 = 5", A.count('class="ws-row') == 5, "实得 %d" % A.count('class="ws-row'))
check("A 本窗口切换按钮 = 4", A.count('data-switch=') == 4, "实得 %d" % A.count('data-switch='))
check("A 有「当前」徽章", "当前" in A)
check("A 有自动发现提示", "自动发现" in A)

print("== 方案 B：命令面板")
check("B 命令面板存在", 'class="palette"' in B)
check("B 输入框存在", 'id="palInput"' in B)
check("B 行数 = 5（4 空间 + 1 动作）", B.count('class="pal-row') == 5, "实得 %d" % B.count('class="pal-row'))
check("B 首行默认选中", 'pal-row sel' in B)
check("B 快捷键脚注含 Enter", "Enter" in B)

print("== 方案 C：设置页")
check("C 工作空间卡片 = 5", C.count('class="wcard') == 5, "实得 %d" % C.count('class="wcard'))
check("C 当前空间有高亮", "wcard cur" in C)
check("C 有自动发现条", 'class="discover"' in C)
check("C 有添加按钮", "添加" in C)
check("C 卡片统计含「卡片/文档/最近编辑」", C.count("最近编辑") >= 5, "实得 %d（含说明文案）" % C.count("最近编辑"))

print("== 共用")
for k in "abc":
    d = docs[k]
    check("%s 有切换遮罩" % k.upper(), 'class="boot"' in d)
    check("%s 尾部说明含 relaunch" % k.upper(), "app.relaunch" in d)

print("\n结果：%d 项检查，%d 项失败" % (checks, len(fails)))
if fails:
    print("失败项：", ", ".join(fails))
    sys.exit(1)
