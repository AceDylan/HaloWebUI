import asyncio
import shutil
import subprocess
from pathlib import Path

import pytest

from open_webui.utils.video_trim import (
    TrimSegment,
    VideoTrimError,
    normalize_segments,
    probe_video,
    trim_video,
)


def _make_sample_mp4(path: Path, *, duration: float = 3.0, with_audio: bool = True) -> None:
    cmd = [
        "ffmpeg",
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        f"color=c=blue:s=160x120:r=25:d={duration}",
    ]
    if with_audio:
        cmd.extend(["-f", "lavfi", "-i", f"sine=frequency=440:duration={duration}"])
    cmd.extend(["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"])
    if with_audio:
        cmd.extend(["-c:a", "aac", "-shortest"])
    cmd.append(str(path))
    subprocess.run(cmd, check=True)


def test_normalize_segments_validation():
    segs = normalize_segments([TrimSegment(0.5, 2.0), TrimSegment(2.5, 4.0, mute=True)], 4.0)
    assert [(s.start, s.end, s.mute) for s in segs] == [(0.5, 2.0, False), (2.5, 4.0, True)]

    with pytest.raises(VideoTrimError):
        normalize_segments([], 4.0)
    with pytest.raises(VideoTrimError):
        normalize_segments([TrimSegment(1.0, 1.1)], 4.0)
    with pytest.raises(VideoTrimError):
        normalize_segments([TrimSegment(2.0, 3.0), TrimSegment(1.5, 2.5)], 4.0)
    with pytest.raises(VideoTrimError):
        normalize_segments([TrimSegment(0.0, 10.0)], 4.0)


@pytest.mark.skipif(not shutil.which("ffmpeg") or not shutil.which("ffprobe"), reason="ffmpeg required")
def test_trim_video_single_and_multi_segments(tmp_path: Path):
    src = tmp_path / "src.mp4"
    _make_sample_mp4(src, duration=3.0, with_audio=True)

    # 1. Single head/tail trim (0.5s .. 2.0s => ~1.5s)
    out_single = tmp_path / "single.mp4"
    probe, segs = asyncio.run(trim_video(str(src), str(out_single), [TrimSegment(0.5, 2.0)]))
    assert probe.has_audio is True
    assert len(segs) == 1
    p_single = asyncio.run(probe_video(str(out_single)))
    assert 1.3 <= p_single.duration <= 1.7
    assert p_single.has_audio is True

    # 2. Multi-segment cut removing middle (0.0..1.0 + 2.0..3.0 with 2nd muted => ~2.0s)
    out_multi = tmp_path / "multi.mp4"
    asyncio.run(
        trim_video(
            str(src),
            str(out_multi),
            [TrimSegment(0.0, 1.0, mute=False), TrimSegment(2.0, 3.0, mute=True)],
        )
    )
    p_multi = asyncio.run(probe_video(str(out_multi)))
    assert 1.8 <= p_multi.duration <= 2.2
    assert p_multi.has_audio is True

    # 3. Silent video (no audio track) multi-segment trim
    silent_src = tmp_path / "silent.mp4"
    _make_sample_mp4(silent_src, duration=3.0, with_audio=False)
    out_silent = tmp_path / "silent_cut.mp4"
    asyncio.run(
        trim_video(
            str(silent_src),
            str(out_silent),
            [TrimSegment(0.0, 0.8), TrimSegment(1.8, 2.8)],
        )
    )
    p_silent = asyncio.run(probe_video(str(out_silent)))
    assert 1.6 <= p_silent.duration <= 2.0
    assert p_silent.has_audio is False
