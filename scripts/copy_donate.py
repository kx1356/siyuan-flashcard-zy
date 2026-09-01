#!/usr/bin/env python3
import shutil
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
src = Path(
    r"C:\Users\i5156\.cursor\projects\e-SiYuan-One-data-plugins-siyuan-flashcard-zy\assets"
    r"\c__Users_i5156_AppData_Roaming_Cursor_User_workspaceStorage_e1bc1a12765899c374d83eefa7908fad_images_image-15389672-83a4-4831-94d5-1bf51b6a7a4a.png"
)
dst = root / "donate.jpg"
if not src.exists():
    print("missing source:", src, file=sys.stderr)
    sys.exit(1)
shutil.copy2(src, dst)
print("copied", dst, "size", dst.stat().st_size)
