# -*- coding: utf-8 -*-
"""校验 panel-height-2026-12-25/index.html 的布局：三套高度策略符合公式、面板不越界不盖球。"""
import re, sys

dom = open(sys.argv[1], encoding="utf-8").read()
wins = {}
for m in re.finditer(r'<div class="win" data-plan="([abc])" data-state="(short|long)"([^>]*)>', dom):
    attrs = dict(re.findall(r'data-([a-z-]+)="([^"]+)"', m.group(3)))
    wins[(m.group(1), m.group(2))] = {k.replace("-", ""): float(v) for k, v in attrs.items() if v.replace(".", "", 1).isdigit()}

fails = []
def chk(cond, msg):
    if not cond:
        fails.append(msg)

GAP, MARGIN, BALL_INSET, BALL_SZ = 10, 10, 14, 32
for key in [("a", "short"), ("a", "long"), ("b", "short"), ("b", "long"), ("c", "short"), ("c", "long")]:
    if key not in wins:
        fails.append("缺少窗口 %s" % (key,))
        continue
    w = wins[key]
    plan, state = key
    W, H = w["winw"], w["winh"]
    maxH = H - BALL_INSET - BALL_SZ - GAP - MARGIN
    chk(abs(w["maxh"] - maxH) <= 1, "%s 可用高度应为 %.0f，实际 %.0f" % (key, maxH, w["maxh"]))
    nat = w["natural"]
    exp = min(nat, maxH) if plan == "a" else (maxH if plan == "b" else min(maxH, max(nat, 360)))
    chk(abs(w["panelh"] - exp) <= 1.5, "%s 高度规则不符：期望 %.0f 实际 %.0f (natural=%.0f maxH=%.0f)" % (key, exp, w["panelh"], nat, w["maxh"]))
    chk(w["panelleft"] >= MARGIN - 1, "%s 左边越界 left=%.0f" % (key, w["panelleft"]))
    chk(w["panelright"] <= W - MARGIN + 1, "%s 右边越界 right=%.0f W=%.0f" % (key, w["panelright"], W))
    chk(w["paneltop"] >= MARGIN - 1, "%s 顶部越界 top=%.0f" % (key, w["paneltop"]))
    chk(w["panelbottom"] <= w["balltop"] - GAP + 1.5, "%s 盖住球或越过球间隙 bottom=%.0f ballTop=%.0f" % (key, w["panelbottom"], w["balltop"]))
    chk(w["panelbottom"] >= w["balltop"] - GAP - 2, "%s 底边应贴球上方 10px bottom=%.0f ballTop=%.0f" % (key, w["panelbottom"], w["balltop"]))
    chk(nat > 0 and w["panelh"] > 0, "%s 高度应大于 0" % (key,))

a_s, a_l = wins[("a", "short")]["panelh"], wins[("a", "long")]["panelh"]
b_s, b_l = wins[("b", "short")]["panelh"], wins[("b", "long")]["panelh"]
c_s, c_l = wins[("c", "short")]["panelh"], wins[("c", "long")]["panelh"]
maxh = wins[("a", "short")]["maxh"]

chk(wins[("a", "long")]["natural"] > maxh, "A 长内容自然高度应超过可用空间（否则撑满效果看不出来）")
chk(wins[("a", "short")]["natural"] < 360, "A 短内容自然高度应小于 360（三档高度才有区分）")
chk(a_s < c_s < b_s, "短内容高度应满足 A(%.0f) < C(%.0f) < B(%.0f)" % (a_s, c_s, b_s))
chk(abs(c_s - 360) <= 1, "C 短内容应为基础高度 360，实际 %.0f" % c_s)
chk(abs(b_s - maxh) <= 1, "B 短内容应撑满 %.0f，实际 %.0f" % (maxh, b_s))
chk(abs(a_l - maxh) <= 1 and abs(b_l - maxh) <= 1 and abs(c_l - maxh) <= 1, "长内容三方案都应撑满 %.0f：A=%.0f B=%.0f C=%.0f" % (maxh, a_l, b_l, c_l))
chk(a_l > a_s, "A 长内容应高于短内容")

for k in sorted(wins):
    w = wins[k]
    print("%s/%s: natural=%.0f maxH=%.0f h=%.0f rect=[%.0f,%.0f,%.0f,%.0f]" % (
        k[0], k[1], w["natural"], w["maxh"], w["panelh"], w["panelleft"], w["paneltop"], w["panelright"], w["panelbottom"]))

if fails:
    print("FAIL:\n - " + "\n - ".join(fails))
    sys.exit(1)
print("VERIFY OK")