# -*- coding: utf-8 -*-
"""「选择复习范围」面板弹出方案原型 · 结构断言（读 headless Chrome dump 出的 DOM）。

用法：
  chrome --headless=new --window-size=1540,1200 --dump-dom index.html > dom.html
  python verify.py dom.html
"""
import io
import re
import sys


def main():
    raw = io.open(sys.argv[1], encoding="utf-8", errors="replace").read()
    fails = []

    def ok(cond, msg):
        if not cond:
            fails.append(msg)

    ok(raw.count('class="scard') == 3, "方案卡片数量应为 3")
    for key in ("a", "b", "c"):
        m = re.search(r'data-plan="%s"' % key, raw)
        ok(bool(m), "缺少方案 " + key.upper())
        if not m:
            continue
        tail = raw[m.end():m.end() + 9000]
        r = re.search(r'data-rect="([^"]+)"', tail)
        ok(bool(r), "方案 " + key.upper() + " 缺少定位结果")
        if not r:
            continue
        v = [int(x) for x in r.group(1).split(",")]
        W, H, x1, y1, x2, y2, bx1, by1, bx2, by2, overlap, sh, ch = v
        ok(0 <= x1 and x2 <= W and 0 <= y1 and y2 <= H,
           "方案 %s 面板越出窗口：面板=(%d,%d,%d,%d) 窗口=%dx%d" % (key.upper(), x1, y1, x2, y2, W, H))
        # 方案 C 刻意让球骑在抽屉左缘当把手（球层级高于面板），A / B 不允许与球重叠
        if key != "c":
            ok(overlap == 0, "方案 " + key.upper() + " 面板与悬浮球重叠")
        else:
            ok(bx2 > x1 and bx1 < x1, "方案 C 悬浮球应骑在抽屉左缘当把手")
        ok(0 <= bx1 and bx2 <= W and 0 <= by1 and by2 <= H,
           "方案 " + key.upper() + " 悬浮球越出窗口")
        ok(sh > ch, "方案 " + key.upper() + " 列表未触发内部滚动（scrollHeight=%d clientHeight=%d）" % (sh, ch))
        print("  %s: 窗口 %dx%d | 面板 (%d,%d)-(%d,%d) | 球 (%d,%d)-(%d,%d) | 重叠=%d | 列表滚动 %d/%d"
              % (key.upper(), W, H, x1, y1, x2, y2, bx1, by1, bx2, by2, overlap, sh, ch))

    ok("闪卡标签" in raw and "笔记标签" in raw and "成功之道" in raw and "全部闪卡复习" in raw,
       "面板示例内容不完整")
    ok("z-index" in raw and "maxHeight" in raw, "共同修复说明缺失")

    if fails:
        print("FAIL:")
        for f in fails:
            print(" - " + f)
        sys.exit(1)
    print("PASS: 3 个方案面板均在窗口内、不遮球、列表内部滚动")


if __name__ == "__main__":
    main()