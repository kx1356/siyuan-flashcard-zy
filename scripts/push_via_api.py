#!/usr/bin/env python3
"""走 GitHub Data API 把本地工作树推到 origin（github.com:443 被阻断时的替代通道）。

做法与 git push 等价：blob → tree → commit → 移动 ref → 打 tag。
安全闸门：新 tree 的 sha 必须**等于本地 HEAD^{tree}**，不等就中止，远端 ref 一个字节都不动。
因此它推上去的内容 == 本地 HEAD 的完整快照（含删除），不会残留旧文件。

远端父提交取"远端真实头"（不是本地过期的 origin/master）。

用法：
    python scripts/push_via_api.py --dry
    python scripts/push_via_api.py
"""
import base64
import json
import subprocess
import sys
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO = "kx1356/siyuan-flashcard-zy"
BRANCH = "master"
API = "https://api.github.com"

TOK = None


def git(*args, binary=False):
    out = subprocess.run(["git", *args], cwd=ROOT, capture_output=True, check=True)
    return out.stdout if binary else out.stdout.decode("utf-8", "replace")


def token():
    p = subprocess.run(["git", "credential", "fill"],
                       input="protocol=https\nhost=github.com\n\n",
                       capture_output=True, text=True, cwd=ROOT)
    for line in p.stdout.splitlines():
        if line.startswith("password="):
            return line.split("=", 1)[1]
    raise RuntimeError("拿不到 github token")


def api(method, path, payload=None):
    headers = {"Authorization": "Bearer " + TOK, "User-Agent": "fqa-release",
               "Accept": "application/vnd.github+json"}
    data = json.dumps(payload).encode() if payload is not None else None
    if data:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(API + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            body = r.read()
            return json.loads(body) if body else {}
    except urllib.error.HTTPError as e:
        raise RuntimeError("%s %s -> %s %s" % (method, path, e.code,
                                              e.read()[:300].decode("utf-8", "replace")))


def local_tree_map():
    """path → (mode, blob sha)，取自本地 HEAD（不是工作区，避免脏文件混进来）"""
    out = {}
    for line in git("ls-tree", "-r", "HEAD").splitlines():
        meta, path = line.split("\t", 1)
        mode, _t, sha = meta.split()
        out[path] = (mode, sha)
    return out


def remote_tree_map(commit_sha):
    """远端某个 commit 的完整文件表（递归 tree），返回 (map, truncated)"""
    c = api("GET", "/repos/%s/git/commits/%s" % (REPO, commit_sha))
    t = api("GET", "/repos/%s/git/trees/%s?recursive=1" % (REPO, c["tree"]["sha"]))
    out = {}
    for e in t.get("tree", []):
        if e.get("type") == "blob":
            out[e["path"]] = (e["mode"], e["sha"])
    return out, bool(t.get("truncated")), c["tree"]["sha"]


def main():
    global TOK
    dry = "--dry" in sys.argv
    TOK = token()

    ref = api("GET", "/repos/%s/git/ref/heads/%s" % (REPO, BRANCH))
    parent = ref["object"]["sha"]
    head = git("rev-parse", "HEAD").strip()
    local_tree = git("rev-parse", "HEAD^{tree}").strip()
    print("远端 %s = %s | 本地 HEAD = %s | 本地 tree = %s" % (BRANCH, parent[:10], head[:10], local_tree[:10]))

    local = local_tree_map()
    remote, truncated, remote_tree_sha = remote_tree_map(parent)
    if truncated:
        raise SystemExit("✗ 远端 tree 列表被截断，脚本需要分目录拉取，先中止")
    print("本地 %d 个文件 / 远端 %d 个文件" % (len(local), len(remote)))

    upload = [(p, v) for p, v in local.items() if remote.get(p) != v]
    delete = [p for p in remote if p not in local]
    total = sum(len(git("cat-file", "blob", sha, binary=True)) for _p, (_m, sha) in upload)
    print("需上传 %d 个（%.1f MB），删除 %d 个" % (len(upload), total / 1048576.0, len(delete)))
    for p, _v in upload[:8]:
        print("   ↑", p)
    if len(upload) > 8:
        print("    ...")
    for p in delete[:5]:
        print("   ✗", p)

    if dry:
        return

    def up(item):
        path, (mode, sha) = item
        blob = git("cat-file", "blob", sha, binary=True)
        res = api("POST", "/repos/%s/git/blobs" % REPO, {
            "content": base64.b64encode(blob).decode(),
            "encoding": "base64",
        })
        return {"path": path, "mode": mode, "type": "blob", "sha": res["sha"]}

    with ThreadPoolExecutor(max_workers=6) as ex:
        entries = list(ex.map(up, upload))
    print("blob 上传完成:", len(entries))

    for p in delete:
        entries.append({"path": p, "mode": "100644", "type": "blob", "sha": None})

    new_tree = api("POST", "/repos/%s/git/trees" % REPO, {"base_tree": remote_tree_sha, "tree": entries})
    print("新 tree =", new_tree["sha"][:10], "| 本地 tree =", local_tree[:10])
    if new_tree["sha"] != local_tree:
        raise SystemExit("✗ tree 与本地不一致，中止（远端未改动）——说明差异算漏了")

    # commit 身份/时间沿用本地那个提交，信息可追溯
    fmt = "%an%x00%ae%x00%cn%x00%ce"
    an, ae, cn, ce = [x.strip() for x in git("log", "-1", "--format=" + fmt, "HEAD").split("\x00")]
    msg = git("log", "-1", "--format=%B", "HEAD").strip()
    commit = api("POST", "/repos/%s/git/commits" % REPO, {
        "message": msg,
        "tree": new_tree["sha"],
        "parents": [parent],
        "author": {"name": an, "email": ae},
        "committer": {"name": cn, "email": ce},
    })
    print("新 commit =", commit["sha"][:10])

    api("PATCH", "/repos/%s/git/refs/heads/%s" % (REPO, BRANCH), {"sha": commit["sha"], "force": False})
    print("分支已快进 ->", commit["sha"][:10])

    version = json.loads((ROOT / "plugin.json").read_text(encoding="utf-8"))["version"]
    try:
        api("POST", "/repos/%s/git/refs" % REPO, {"ref": "refs/tags/" + version, "sha": commit["sha"]})
        print("tag 已创建:", version)
    except RuntimeError as e:
        if "422" in str(e):
            api("PATCH", "/repos/%s/git/refs/tags/%s" % (REPO, version), {"sha": commit["sha"], "force": True})
            print("tag 已存在，已指向新提交:", version)
        else:
            raise

    ok = api("GET", "/repos/%s/git/ref/heads/%s" % (REPO, BRANCH))
    print("校验：远端 %s = %s" % (BRANCH, ok["object"]["sha"]))
    print("PUSHED_SHA=" + commit["sha"])


if __name__ == "__main__":
    main()
