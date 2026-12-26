"""Cleanup removes stale scratch files and keeps recent ones."""

import os
from datetime import datetime, timedelta, timezone

from worker.cleanup import cleanup_temp_files


def test_cleanup_removes_only_stale_scratch_files(tmp_path):
    stale = tmp_path / "scratch.tmp"
    stale.write_text("x")
    recent = tmp_path / "fresh.tmp"
    recent.write_text("y")
    unrelated = tmp_path / "keep.csv"
    unrelated.write_text("sku,quantity,version\n")

    now = datetime.now(timezone.utc)
    old = (now - timedelta(hours=3)).timestamp()
    os.utime(stale, (old, old))

    removed = cleanup_temp_files(tmp_path, now_dt=now, max_age_seconds=3600)

    assert removed == 1
    assert not stale.exists()
    assert recent.exists()
    assert unrelated.exists()
