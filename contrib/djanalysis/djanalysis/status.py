"""Local status tracking, systemd timer inspection, and Navidrome status reporting for djanalysis."""

from __future__ import annotations

import json
import os
import re
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path

from .analyse import HOME
from .subsonic import Uploader

STATUS_FILE = HOME / "status.json"


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def short_game_name(raw: str | None) -> str | None:
    """Extracts just the executable/basename so local filesystem paths are never leaked to the server."""
    if not raw:
        return None
    # nvidia-smi lines can look like: "|    0   N/A  N/A   12345  G   S:\\steamapps\\...\\Game.exe   1200MiB |"
    m = re.search(r"([^\s\\/|]+\.exe)\b", raw, flags=re.IGNORECASE)
    if m:
        return m.group(1)
    # Fall back to the final path segment of the last path-like token.
    cleaned = raw.strip().strip("|").strip()
    parts = re.split(r"[\\/]+", cleaned)
    return parts[-1].split()[0] if parts else cleaned


def _parse_systemd_utc(value: str) -> str | None:
    val = value.strip()
    if not val or val.lower() == "n/a":
        return None
    for fmt in ("%a %Y-%m-%d %H:%M:%S UTC", "%Y-%m-%d %H:%M:%S UTC"):
        try:
            dt = datetime.strptime(val, fmt).replace(tzinfo=timezone.utc)
            return dt.isoformat().replace("+00:00", "Z")
        except ValueError:
            continue
    return None


def query_systemd_timer() -> dict:
    """Queries systemd --user for djanalysis.timer schedule and djanalysis.service state."""
    info: dict = {
        "timerActive": False,
        "nextRunAt": None,
        "lastTriggerAt": None,
        "serviceState": None,
    }
    try:
        out = subprocess.run(
            [
                "systemctl",
                "--user",
                "show",
                "djanalysis.timer",
                "-p",
                "ActiveState",
                "-p",
                "NextElapseUSecRealtime",
                "-p",
                "LastTriggerUSec",
                "--timestamp=utc",
            ],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if out.returncode == 0:
            props = {}
            for line in out.stdout.splitlines():
                if "=" in line:
                    k, v = line.split("=", 1)
                    props[k.strip()] = v.strip()
            info["timerActive"] = props.get("ActiveState") == "active"
            info["nextRunAt"] = _parse_systemd_utc(props.get("NextElapseUSecRealtime", ""))
            info["lastTriggerAt"] = _parse_systemd_utc(props.get("LastTriggerUSec", ""))
    except (OSError, subprocess.TimeoutExpired):
        pass

    try:
        svc = subprocess.run(
            ["systemctl", "--user", "show", "djanalysis.service", "-p", "ActiveState", "-p", "SubState"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if svc.returncode == 0:
            props = {}
            for line in svc.stdout.splitlines():
                if "=" in line:
                    k, v = line.split("=", 1)
                    props[k.strip()] = v.strip()
            state = props.get("ActiveState")
            sub = props.get("SubState")
            if state:
                info["serviceState"] = f"{state} ({sub})" if sub else state
    except (OSError, subprocess.TimeoutExpired):
        pass

    return info


def read_status(path: Path = STATUS_FILE) -> dict:
    try:
        data = json.loads(path.read_text())
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def write_status(data: dict, path: Path = STATUS_FILE) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, separators=(",", ":"), sort_keys=True))
        tmp.replace(path)
    except OSError:
        pass


def _pid_alive(pid: int | None) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def report_status(
    updates: dict,
    *,
    push: bool = True,
    path: Path = STATUS_FILE,
    uploader: Uploader | None = None,
) -> dict:
    """Updates local status.json and best-effort pushes the snapshot to Navidrome."""
    doc = read_status(path)
    doc.update(updates)
    doc["updatedAt"] = now_iso()
    doc["pid"] = os.getpid()
    timer = query_systemd_timer()
    if timer.get("nextRunAt"):
        doc["nextRunAt"] = timer["nextRunAt"]
    elif "nextRunAt" not in doc:
        doc["nextRunAt"] = None
    doc["timerActive"] = timer.get("timerActive", False)

    write_status(doc, path)

    if push:
        try:
            up = uploader or Uploader.from_settings()
            # Only send clean, server-relevant fields (no local PID).
            payload = {k: v for k, v in doc.items() if k != "pid" and v is not None}
            if payload.get("state"):
                up.put_status(payload)
        except Exception:
            pass
    return doc


def _format_duration_short(seconds: float) -> str:
    secs = max(0, int(round(seconds)))
    if secs < 60:
        return f"{secs}s"
    mins, rem_s = divmod(secs, 60)
    if mins < 60:
        return f"{mins}m {rem_s}s" if rem_s else f"{mins}m"
    hours, rem_m = divmod(mins, 60)
    return f"{hours}h {rem_m}m" if rem_m else f"{hours}h"


def _parse_iso(iso: str | None) -> datetime | None:
    if not iso:
        return None
    try:
        return datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except ValueError:
        return None


def _local_clock(iso: str | None) -> str:
    dt = _parse_iso(iso)
    if not dt:
        return "unknown"
    return dt.astimezone().strftime("%Y-%m-%d %H:%M")


def format_status(
    doc: dict,
    timer: dict,
    *,
    cached_count: int = 0,
    library_counts: tuple[int, int] | None = None,
    now: datetime | None = None,
) -> str:
    """Formats a concise human-readable local status dashboard."""
    now = now or datetime.now(timezone.utc)
    state = doc.get("state") or "idle"
    pid = doc.get("pid")
    stale_active = state in ("running", "uploading") and pid is not None and not _pid_alive(pid)

    if stale_active:
        state_line = "Idle (previous run ended unexpectedly)"
    elif state == "running":
        cur = int(doc.get("current") or 0)
        tot = int(doc.get("total") or 0)
        pct = f" ({int(round(cur / tot * 100))}%)" if tot > 0 else ""
        state_line = f"Analysing — {cur} / {tot}{pct}"
    elif state == "uploading":
        cur = int(doc.get("current") or 0)
        tot = int(doc.get("total") or 0)
        state_line = f"Uploading — {cur} / {tot}"
    elif state == "paused_game":
        game = doc.get("game")
        state_line = f"Paused — game using GPU ({game})" if game else "Paused — game using GPU"
    elif state == "error":
        state_line = "Idle (last run had errors)"
    else:
        state_line = "Idle"

    lines = [
        "DJ Analysis Status",
        "------------------",
        f"State:      {state_line}",
    ]

    if state == "running" and not stale_active:
        if doc.get("currentTrack"):
            lines.append(f"Track:      {doc['currentTrack']}")
        started_dt = _parse_iso(doc.get("startedAt"))
        if started_dt:
            elapsed = (now - started_dt).total_seconds()
            lines.append(f"Elapsed:    {_format_duration_short(elapsed)}")

    if library_counts is not None:
        total_songs, pending_songs = library_counts
        done_songs = max(total_songs - pending_songs, 0)
        suffix = f" ({pending_songs} pending)" if pending_songs > 0 else " (all up to date)"
        lines.append(f"Library:    {done_songs} / {total_songs} songs analysed{suffix}")
    elif cached_count:
        lines.append(f"Local cache:{' '}{cached_count} songs")

    if doc.get("lastResult"):
        when = _local_clock(doc.get("lastRunAt") or doc.get("updatedAt"))
        lines.append(f"Last run:   {when} — {doc['lastResult']}")
    elif timer.get("lastTriggerAt"):
        lines.append(f"Last timer: {_local_clock(timer['lastTriggerAt'])}")

    next_iso = timer.get("nextRunAt") or doc.get("nextRunAt")
    next_dt = _parse_iso(next_iso)
    if next_dt:
        diff = (next_dt - now).total_seconds()
        if diff > 0:
            lines.append(f"Next run:   {_local_clock(next_iso)} (in {_format_duration_short(diff)})")
        else:
            lines.append(f"Next run:   {_local_clock(next_iso)} (due now)")
    elif timer.get("timerActive") is False:
        lines.append("Next run:   timer inactive")

    return "\n".join(lines)


def watch_loop(render_fn, interval: float = 2.0) -> int:
    try:
        while True:
            print("\033[2J\033[H" + render_fn(), flush=True)
            time.sleep(interval)
    except KeyboardInterrupt:
        return 0
