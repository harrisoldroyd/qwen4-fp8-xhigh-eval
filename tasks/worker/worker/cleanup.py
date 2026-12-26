"""Cleanup of abandoned staging and scratch files."""

from __future__ import annotations

import os
from pathlib import Path

from . import clock

TEMP_SUFFIXES = (".tmp", ".partial")


def cleanup_temp_files(directory, now_dt=None, max_age_seconds: int = 3600) -> int:
    """Remove stale scratch files under ``directory`` and return the removed count."""

    root = Path(directory)
    if not root.is_dir():
        return 0
    moment = now_dt or clock.now()
    cutoff = moment.timestamp() - max_age_seconds
    root_resolved = root.resolve()
    removed = 0
    for dirpath, _dirnames, filenames in os.walk(root, followlinks=False):
        base = Path(dirpath)
        for name in sorted(filenames):
            entry = base / name
            if entry.is_symlink():
                continue
            if entry.suffix not in TEMP_SUFFIXES:
                continue
            if not entry.resolve().is_relative_to(root_resolved):
                continue
            if not entry.is_file():
                continue
            if entry.stat().st_mtime > cutoff:
                continue
            entry.unlink()
            removed += 1
    return removed
