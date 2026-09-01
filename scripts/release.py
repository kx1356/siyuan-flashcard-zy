#!/usr/bin/env python3
"""Build package.zip and create GitHub Release for siyuan-flashcard-zy."""
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ZIP_FILES = [
    "plugin.json",
    "README.md",
    "icon.png",
    "preview.png",
    "index.js",
    "index.css",
    "LICENSE",
]


def run(cmd, **kwargs):
    print("+", " ".join(cmd))
    return subprocess.run(cmd, cwd=ROOT, check=True, text=True, **kwargs)


def git_credential_token():
    proc = subprocess.run(
        ["git", "credential", "fill"],
        input="protocol=https\nhost=github.com\n\n",
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    token = ""
    for line in proc.stdout.splitlines():
        if line.startswith("password="):
            token = line.split("=", 1)[1]
    if not token:
        raise RuntimeError("no github token from git credential")
    return token


def api_request(token, method, url, data=None, headers=None):
    req_headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "siyuan-flashcard-zy-release",
    }
    if headers:
        req_headers.update(headers)
    body = None
    if data is not None:
        body = json.dumps(data).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=body, headers=req_headers, method=method)
    with urllib.request.urlopen(req) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else {}


def build_zip(version):
    import zipfile

    zip_path = ROOT / "package.zip"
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
    print(f"zip version={ver} files={','.join(ZIP_FILES)}")
    if ver != version:
        raise RuntimeError(f"zip version mismatch: {ver} != {version}")
    return zip_path


def git_publish(version, message):
    paths = [
        "donate.jpg",
        "plugin.json",
        "README.md",
        "CHANGELOG.md",
        "build.js",
        "index.js",
        "index.css",
        "src",
        "AGENTS.md",
        ".cursor/rules/no-powershell.mdc",
        "scripts",
    ]
    run(["git", "add", *paths])
    status = subprocess.run(["git", "status", "--porcelain"], cwd=ROOT, capture_output=True, text=True, check=True)
    if not status.stdout.strip():
        print("nothing to commit")
    else:
        env = os.environ.copy()
        env.setdefault("GIT_AUTHOR_NAME", "kx1356")
        env.setdefault("GIT_AUTHOR_EMAIL", "kx1356@users.noreply.github.com")
        env.setdefault("GIT_COMMITTER_NAME", env["GIT_AUTHOR_NAME"])
        env.setdefault("GIT_COMMITTER_EMAIL", env["GIT_AUTHOR_EMAIL"])
        run(["git", "commit", "-m", message], env=env)
    run(["git", "push", "origin", "master"])
    tag_check = subprocess.run(["git", "rev-parse", f"refs/tags/{version}"], cwd=ROOT, capture_output=True, text=True)
    if tag_check.returncode != 0:
        run(["git", "tag", version])
        run(["git", "push", "origin", version])
    else:
        print(f"tag {version} already exists")


def main():
    version = json.loads((ROOT / "plugin.json").read_text(encoding="utf-8"))["version"]
    git_publish(version, f"v{version}: update donation QR and publish UI polish")
    run(["node", "build.js"])
    run(["node", "--check", "index.js"])
    zip_path = build_zip(version)
    token = git_credential_token()
    repo = "kx1356/siyuan-flashcard-zy"
    tag = version
    body = {
        "tag_name": tag,
        "name": f"v{tag}",
        "body": f"v{tag} - update donation QR image; review UI brighten; compact dock filter",
        "draft": False,
        "prerelease": False,
    }
    try:
        rel = api_request(token, "POST", f"https://api.github.com/repos/{repo}/releases", body)
    except urllib.error.HTTPError as e:
        if e.code != 422:
            raise
        rels = api_request(token, "GET", f"https://api.github.com/repos/{repo}/releases/tags/{tag}")
        rel = rels
    rel_id = rel["id"]
    upload_url = f"https://uploads.github.com/repos/{repo}/releases/{rel_id}/assets?name=package.zip"
    with open(zip_path, "rb") as f:
        data = f.read()
    req = urllib.request.Request(
        upload_url,
        data=data,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "Content-Type": "application/zip",
            "User-Agent": "siyuan-flashcard-zy-release",
        },
        method="POST",
    )
    with urllib.request.urlopen(req) as resp:
        asset = json.loads(resp.read().decode("utf-8"))
    print("release", rel.get("html_url", ""))
    print("asset", asset.get("name"), asset.get("state"), asset.get("size"))


if __name__ == "__main__":
    main()
