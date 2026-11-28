#!/usr/bin/env python3
"""提交推送 / 打包 / 发 GitHub Release（siyuan-flashcard-zy）。

用法：
    python scripts/release.py              # 提交 + 推送 + tag + Release + 上传 package.zip
    python scripts/release.py --no-release # 只提交 + 推送（不发 Release，按 AGENTS.md 的默认档位）
    python scripts/release.py --dry-run    # 只打印将要执行的动作

代理：默认探测 127.0.0.1:7897（Clash 常见端口），也可用环境变量 FQA_PROXY 指定，
      设 FQA_PROXY=none 强制直连。git 与 urllib 都走同一个代理。
"""
import json
import os
import re
import socket
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO = "kx1356/siyuan-flashcard-zy"
BRANCH = "master"
ZIP_NAME = "package.zip"
ZIP_FILES = [
    "plugin.json",
    "README.md",
    "icon.png",
    "preview.png",
    "index.js",
    "index.css",
    "LICENSE",
    "assets/screenshots/manage-pc.png",
    "assets/screenshots/manage-mobile.png",
    "assets/screenshots/review-notes.png",
]
# 入库路径（存在的才会加入；.workbuddy/ 与 package.zip 已在 .gitignore）
TRACKED_PATHS = [
    "plugin.json",
    "README.md",
    "CHANGELOG.md",
    "AGENTS.md",
    "build.js",
    "index.js",
    "index.css",
    "src",
    "scripts",
    "docs",
    "assets",
    "donate.jpg",
    "icon.png",
    "preview.png",
    "LICENSE",
    ".gitignore",
]


# ---------------------------------------------------------------- 基础工具


def detect_proxy():
    raw = os.environ.get("FQA_PROXY", "").strip()
    if raw.lower() in ("none", "off", "0"):
        return None
    if raw:
        return raw
    for host, port in (("127.0.0.1", 7897), ("127.0.0.1", 7890)):
        with socket.socket() as s:
            s.settimeout(0.3)
            if s.connect_ex((host, port)) == 0:
                return f"http://{host}:{port}"
    return None


PROXY = detect_proxy()


def git(*args, check=True, capture=False):
    cmd = ["git"]
    if PROXY:
        cmd += ["-c", f"http.proxy={PROXY}"]
    cmd += list(args)
    print("+", " ".join(cmd[1:] if PROXY else cmd))
    return subprocess.run(cmd, cwd=ROOT, check=check, text=True,
                          capture_output=capture)


def run(cmd, **kwargs):
    print("+", " ".join(cmd))
    return subprocess.run(cmd, cwd=ROOT, check=True, text=True, **kwargs)


def read_version():
    return json.loads((ROOT / "plugin.json").read_text(encoding="utf-8"))["version"]


def changelog_section(version):
    """取出 CHANGELOG 里当前版本那一节（不含标题行），作为 Release 说明。"""
    text = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    m = re.search(rf"^##\s+v{re.escape(version)}\s*$(.*?)(?=^##\s+v|\Z)",
                  text, re.M | re.S)
    body = (m.group(1).strip() if m else "").strip()
    return body or f"v{version}"


def changelog_headline(version):
    """CHANGELOG 该节第一段非空文本，用作 commit 标题。"""
    for line in changelog_section(version).splitlines():
        line = line.strip().strip("*").strip()
        if line and not line.startswith("-"):
            return line
    return f"release v{version}"


# ---------------------------------------------------------------- 步骤


def git_publish(version, message, push=True):
    existing = [p for p in TRACKED_PATHS if (ROOT / p).exists()]
    git("add", "-A", "--", *existing)
    status = git("status", "--porcelain", capture=True)
    if not status.stdout.strip():
        print("nothing to commit")
    else:
        env = os.environ.copy()
        env.setdefault("GIT_AUTHOR_NAME", "kx1356")
        env.setdefault("GIT_AUTHOR_EMAIL", "kx1356@users.noreply.github.com")
        env.setdefault("GIT_COMMITTER_NAME", env["GIT_AUTHOR_NAME"])
        env.setdefault("GIT_COMMITTER_EMAIL", env["GIT_AUTHOR_EMAIL"])
        subprocess.run(["git", "commit", "-m", message], cwd=ROOT,
                       check=True, text=True, env=env)
    if not push:
        return
    git("push", "origin", BRANCH)


def ensure_tag(version):
    if git("rev-parse", f"refs/tags/{version}", check=False, capture=True).returncode != 0:
        git("tag", version)
        git("push", "origin", version)
    else:
        print(f"tag {version} already exists")


def build_zip(version):
    import zipfile

    zip_path = ROOT / ZIP_NAME
    if zip_path.exists():
        zip_path.unlink()
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        for name in ZIP_FILES:
            path = ROOT / name
            if not path.exists():
                raise FileNotFoundError(path)
            zf.write(path, name)
    with zipfile.ZipFile(zip_path) as zf:
        ver = json.loads(zf.read("plugin.json"))["version"]
        bad = zf.testzip()
    if bad:
        raise RuntimeError(f"corrupt entry in zip: {bad}")
    print(f"zip version={ver} bytes={zip_path.stat().st_size} files={len(ZIP_FILES)}")
    if ver != version:
        raise RuntimeError(f"zip version mismatch: {ver} != {version}")
    return zip_path


def git_credential_token():
    proc = subprocess.run(["git", "credential", "fill"],
                          input="protocol=https\nhost=github.com\n\n",
                          cwd=ROOT, capture_output=True, text=True, check=True)
    for line in proc.stdout.splitlines():
        if line.startswith("password="):
            return line.split("=", 1)[1]
    raise RuntimeError("no github token from git credential")


def opener():
    handlers = []
    if PROXY:
        handlers.append(urllib.request.ProxyHandler({"http": PROXY, "https": PROXY}))
    return urllib.request.build_opener(*handlers)


def api_request(token, method, url, data=None):
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "siyuan-flashcard-zy-release",
    }
    body = None
    if data is not None:
        body = json.dumps(data).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    with opener().open(req) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else {}


def create_release(version, body):
    token = git_credential_token()
    payload = {
        "tag_name": version,
        "name": f"v{version}",
        "body": body,
        "draft": False,
        "prerelease": False,
    }
    try:
        rel = api_request(token, "POST", f"https://api.github.com/repos/{REPO}/releases", payload)
    except urllib.error.HTTPError as e:
        if e.code != 422:
            raise
        rel = api_request(token, "GET", f"https://api.github.com/repos/{REPO}/releases/tags/{version}")
    rel_id = rel["id"]
    # 同名资产先删，避免重复上传 422
    for asset in rel.get("assets", []):
        if asset.get("name") == ZIP_NAME:
            api_request(token, "DELETE",
                        f"https://api.github.com/repos/{REPO}/releases/assets/{asset['id']}")
    data = (ROOT / ZIP_NAME).read_bytes()
    req = urllib.request.Request(
        f"https://uploads.github.com/repos/{REPO}/releases/{rel_id}/assets?name={ZIP_NAME}",
        data=data,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "Content-Type": "application/zip",
            "User-Agent": "siyuan-flashcard-zy-release",
        },
        method="POST",
    )
    with opener().open(req) as resp:
        asset = json.loads(resp.read().decode("utf-8"))
    print("release", rel.get("html_url", ""))
    print("asset", asset.get("name"), asset.get("state"), asset.get("size"))


def main():
    argv = sys.argv[1:]
    args = set(a for a in argv if a.startswith("--"))
    do_release = "--no-release" not in args
    dry = "--dry-run" in args
    note = ""
    if "--note" in argv:
        note = argv[argv.index("--note") + 1].strip()
    version = read_version()
    message = f"v{version}: {changelog_headline(version)}"
    if "--message" in argv:
        message = argv[argv.index("--message") + 1].strip()
    if note:
        message += f"\n\n{note}"
    print(f"version={version} proxy={PROXY or 'direct'} release={do_release} dry={dry}")

    if dry:
        print("commit message:", message)
        print("--- release body ---")
        print(changelog_section(version))
        return

    # 先构建再提交，避免 commit 之后产物又变、留下脏工作区
    run(["node", "build.js"])
    run(["node", "--check", "index.js"])
    git_publish(version, message, push=True)
    build_zip(version)
    if do_release:
        ensure_tag(version)
        create_release(version, changelog_section(version))


if __name__ == "__main__":
    main()
