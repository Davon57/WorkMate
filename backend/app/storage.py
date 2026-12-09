import hashlib
import json
import os
import subprocess
from pathlib import Path

import keyring


def data_directory():
    override = os.environ.get("WORKMATE_REPORTS_DIR")
    if override:
        path = Path(override)
        if not path.is_absolute():
            raise ValueError("WORKMATE_REPORTS_DIR 必须是绝对路径。")
        return path
    return Path("D:/WorkMate/reports") if os.name == "nt" else Path.home() / ".workmate/board-reports"


def report_key(session, identifier):
    key = json.dumps([session.site, session.username, identifier], ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(key.encode()).hexdigest()


def remember(session):
    keyring.set_password("WorkMate Foxhis", f"{session.site}|{session.username}", session.password)


def remembered_password(site, username):
    normalized_site = site.rstrip("/").lower()
    username = username.strip()
    try:
        password = keyring.get_password("WorkMate Foxhis", f"{normalized_site}|{username}")
    except keyring.errors.KeyringError:
        password = None
    if password or os.name != "nt":
        return password
    for name in ("board-credentials.json", "foxhis-credentials.json"):
        path = Path.home() / ".workmate" / name
        try:
            document = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if (document.get("version") == 1 and document.get("baseUrl", "").rstrip("/").lower() == normalized_site
                and document.get("username") == username and document.get("protectedPassword")):
            powershell = Path(os.environ.get("SystemRoot", "C:/Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
            command = (
                "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; "
                "$cipher=[Convert]::FromBase64String([Console]::In.ReadToEnd()); "
                "$plain=[Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,'CurrentUser'); "
                "[Console]::Write([Convert]::ToBase64String($plain))"
            )
            try:
                from base64 import b64decode
                result = subprocess.run([str(powershell), "-NoProfile", "-NonInteractive", "-Command", command],
                                        input=document["protectedPassword"], text=True, capture_output=True,
                                        check=True, timeout=10, creationflags=0x08000000)
                return b64decode(result.stdout, validate=True).decode()
            except (OSError, subprocess.SubprocessError, ValueError):
                continue
    return None

