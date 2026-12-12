"""Clears old voice files: read-aloud clips (cache/audio/speech) and recordings sent for
transcription (cache/audio/transcriptions) were written and never removed.

A clip is reused while people keep playing it (a hit refreshes its time, routers/audio.py),
so only clips nobody has played for AUDIO_CACHE_MAX_AGE_DAYS (default 30) go; a later
play makes it again. A recording is only needed while it is being transcribed."""

import asyncio
import logging
import os
import time
from pathlib import Path
from typing import Iterable, Optional

log = logging.getLogger(__name__)

AUDIO_CACHE_MAX_AGE_DAYS = float(os.environ.get("AUDIO_CACHE_MAX_AGE_DAYS", "30") or 30)
AUDIO_CACHE_SWEEP_INTERVAL = float(os.environ.get("AUDIO_CACHE_SWEEP_INTERVAL", str(24 * 3600)) or 0)
AUDIO_CACHE_STARTUP_DELAY = 600.0


def audio_cache_dirs() -> list[Path]:
    from open_webui.config import CACHE_DIR

    return [Path(CACHE_DIR) / "audio" / "speech", Path(CACHE_DIR) / "audio" / "transcriptions"]


def sweep(
    dirs: Optional[Iterable[Path]] = None,
    max_age_days: float = AUDIO_CACHE_MAX_AGE_DAYS,
    now: Optional[float] = None,
) -> tuple[int, int]:
    """Delete plain files older than ``max_age_days``; returns (files, bytes) removed."""
    if max_age_days <= 0:
        return 0, 0
    cutoff = (time.time() if now is None else now) - max_age_days * 86400
    removed = freed = 0
    for directory in audio_cache_dirs() if dirs is None else dirs:
        try:
            entries = list(os.scandir(directory))
        except FileNotFoundError:
            continue
        for entry in entries:
            try:
                if not entry.is_file(follow_symlinks=False):
                    continue
                info = entry.stat(follow_symlinks=False)
                if info.st_mtime >= cutoff:
                    continue
                os.unlink(entry.path)
            except FileNotFoundError:
                continue
            except OSError as exc:
                log.debug("audio cache sweep: kept %s: %s", entry.path, exc)
                continue
            removed += 1
            freed += info.st_size
    if removed:
        log.info("audio cache sweep: removed %d file(s), %d MB", removed, freed // (1024 * 1024))
    return removed, freed


async def periodic_audio_cache_sweep() -> None:
    """Background loop started from the app lifespan."""
    if AUDIO_CACHE_SWEEP_INTERVAL <= 0 or AUDIO_CACHE_MAX_AGE_DAYS <= 0:
        return
    await asyncio.sleep(AUDIO_CACHE_STARTUP_DELAY)
    while True:
        try:
            await asyncio.to_thread(sweep)
        except Exception:
            log.exception("audio cache sweep failed")
        await asyncio.sleep(AUDIO_CACHE_SWEEP_INTERVAL)
