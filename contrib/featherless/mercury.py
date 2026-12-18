"""Optional KDE Plasma desktop progress & notification helper via `mercury` CLI."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path


class ProgressBar:
    """Thin wrapper around `mercury start/update/finish/fail`; safely no-ops if unavailable."""

    def __init__(self, title: str, total: int | None = None) -> None:
        self._bin = shutil.which("mercury")
        self._id: str | None = None
        if not self._bin:
            return
        cmd = [self._bin, "start", title]
        if total is not None and total > 0:
            cmd += ["--total", str(total)]
        try:
            out = subprocess.check_output(cmd, stderr=subprocess.DEVNULL, timeout=5).decode().strip()
            if out:
                self._id = out.splitlines()[-1].strip()
        except Exception:
            self._id = None

    def update(self, count: int, status: str = "") -> None:
        if not self._bin or not self._id:
            return
        cmd = [self._bin, "update", self._id, "--count", str(count)]
        if status:
            cmd += ["--status", status[:120]]
        try:
            subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5, check=False)
        except Exception:
            pass

    def finish(self, message: str = "") -> None:
        if not self._bin or not self._id:
            return
        cmd = [self._bin, "finish", self._id]
        if message:
            cmd += ["--message", message[:160]]
        try:
            subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5, check=False)
        except Exception:
            pass
        self._id = None

    def fail(self, reason: str) -> None:
        if not self._bin or not self._id:
            return
        try:
            subprocess.run(
                [self._bin, "fail", self._id, reason[:160]],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=5,
                check=False,
            )
        except Exception:
            pass
        self._id = None


def notify(message: str, *, open_path: Path | str | None = None, failed: bool = False) -> None:
    bin_path = shutil.which("mercury")
    if not bin_path:
        return
    cmd = [bin_path, "notify", message[:180]]
    if open_path:
        cmd += ["--open", str(open_path)]
    if failed:
        cmd.append("--failed")
    try:
        subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5, check=False)
    except Exception:
        pass
