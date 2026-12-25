"""Server-side lightweight video head/tail trim and middle-segment removal for the video library.

Takes one owned video file and an ordered list of kept segments ``[(start, end, mute), ...]``
and produces a frame-accurate H.264/AAC ``+faststart`` MP4 via ffmpeg. Concurrency is capped
to protect the 4-core / 6 GB server; temporary files always live in a per-call temp dir.
"""

import asyncio
import json
import logging
import math
import os
from dataclasses import dataclass
from typing import Iterable, Optional

log = logging.getLogger(__name__)

TRIM_MAX_SEGMENTS = 20
TRIM_MIN_SEGMENT_SEC = 0.2
TRIM_MAX_TOTAL_SEC = 3600.0
TRIM_TIMEOUT_SEC = 180.0
TRIM_MAX_CONCURRENCY = 2

_trim_sem: Optional[asyncio.Semaphore] = None


def _semaphore() -> asyncio.Semaphore:
    global _trim_sem
    if _trim_sem is None:
        _trim_sem = asyncio.Semaphore(TRIM_MAX_CONCURRENCY)
    return _trim_sem


class VideoTrimError(Exception):
    """Raised on invalid trim parameters (422) or ffmpeg failures (502/504)."""

    def __init__(self, detail: str, status_code: int = 422):
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code


@dataclass(frozen=True)
class VideoProbe:
    duration: float
    has_audio: bool
    width: int
    height: int


@dataclass(frozen=True)
class TrimSegment:
    start: float
    end: float
    mute: bool = False


async def probe_video(src_path: str) -> VideoProbe:
    """Reads duration, audio presence, and dimensions via ffprobe."""
    if not src_path or not os.path.isfile(src_path):
        raise VideoTrimError("原视频文件不存在", status_code=404)
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        src_path,
    ]
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
        )
        stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=20.0)
    except asyncio.TimeoutError as exc:
        raise VideoTrimError("读取视频时长超时", status_code=504) from exc
    except FileNotFoundError as exc:
        raise VideoTrimError("服务器未安装 ffprobe，无法裁切视频", status_code=503) from exc

    if proc.returncode != 0:
        msg = stderr.decode("utf-8", "replace").strip()[:200]
        raise VideoTrimError(f"无法读取视频信息：{msg or '格式不支持'}", status_code=422)

    try:
        info = json.loads(stdout.decode("utf-8", "replace"))
    except json.JSONDecodeError as exc:
        raise VideoTrimError("视频信息解析失败", status_code=502) from exc

    streams = info.get("streams") or []
    vstream = next((s for s in streams if s.get("codec_type") == "video"), None)
    if vstream is None:
        raise VideoTrimError("文件不包含视频轨", status_code=422)
    has_audio = any(s.get("codec_type") == "audio" for s in streams)

    raw_dur = (info.get("format") or {}).get("duration") or vstream.get("duration")
    try:
        duration = float(raw_dur)
    except (TypeError, ValueError) as exc:
        raise VideoTrimError("无法识别视频时长", status_code=422) from exc
    if not math.isfinite(duration) or duration < TRIM_MIN_SEGMENT_SEC:
        raise VideoTrimError("视频时长过短，无法裁切", status_code=422)

    width = int(vstream.get("width") or 0)
    height = int(vstream.get("height") or 0)
    return VideoProbe(duration=duration, has_audio=has_audio, width=width, height=height)


def normalize_segments(
    raw_segments: Iterable[TrimSegment], duration: float
) -> list[TrimSegment]:
    """Validates and clamps ordered kept segments against the probed video duration."""
    segs = list(raw_segments)
    if not segs:
        raise VideoTrimError("请至少保留一段视频")
    if len(segs) > TRIM_MAX_SEGMENTS:
        raise VideoTrimError(f"最多保留 {TRIM_MAX_SEGMENTS} 个片段")

    cleaned: list[TrimSegment] = []
    total = 0.0
    prev_end = -1.0
    for idx, seg in enumerate(segs):
        if not (math.isfinite(seg.start) and math.isfinite(seg.end)):
            raise VideoTrimError(f"第 {idx + 1} 段起止时间无效")
        start = max(0.0, float(seg.start))
        end = min(float(duration), float(seg.end))
        if seg.start < -0.05 or seg.end > duration + 0.5:
            raise VideoTrimError(f"第 {idx + 1} 段时间超出视频范围")
        if end - start < TRIM_MIN_SEGMENT_SEC:
            raise VideoTrimError(f"第 {idx + 1} 段时长不能短于 {TRIM_MIN_SEGMENT_SEC} 秒")
        if start < prev_end - 0.01:
            raise VideoTrimError("保留片段不能重叠或乱序")
        start = max(start, prev_end) if prev_end >= 0 else start
        if end - start < TRIM_MIN_SEGMENT_SEC:
            raise VideoTrimError(f"第 {idx + 1} 段时长不能短于 {TRIM_MIN_SEGMENT_SEC} 秒")
        cleaned.append(TrimSegment(start=round(start, 3), end=round(end, 3), mute=bool(seg.mute)))
        total += end - start
        prev_end = end

    if total > TRIM_MAX_TOTAL_SEC:
        raise VideoTrimError("裁切后总时长超出上限（60 分钟）")
    return cleaned


def build_ffmpeg_args(
    src_path: str, dst_path: str, segments: list[TrimSegment], probe: VideoProbe
) -> list[str]:
    """Builds a frame-accurate ffmpeg command for single or multi-segment trim/concat."""
    use_audio = probe.has_audio and not all(seg.mute for seg in segments)
    base_encode = [
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-threads",
        "2",
        "-movflags",
        "+faststart",
    ]
    if len(segments) == 1:
        seg = segments[0]
        cmd = [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-ss",
            f"{seg.start:.3f}",
            "-to",
            f"{seg.end:.3f}",
            "-i",
            src_path,
            *base_encode,
        ]
        if use_audio:
            cmd.extend(["-c:a", "aac", "-b:a", "128k"])
        else:
            cmd.append("-an")
        cmd.append(dst_path)
        return cmd

    filters: list[str] = []
    concat_inputs: list[str] = []
    for i, seg in enumerate(segments):
        filters.append(
            f"[0:v]trim=start={seg.start:.3f}:end={seg.end:.3f},setpts=PTS-STARTPTS[v{i}]"
        )
        concat_inputs.append(f"[v{i}]")
        if use_audio:
            if seg.mute:
                filters.append(
                    f"[0:a]atrim=start={seg.start:.3f}:end={seg.end:.3f},asetpts=PTS-STARTPTS,volume=0[a{i}]"
                )
            else:
                filters.append(
                    f"[0:a]atrim=start={seg.start:.3f}:end={seg.end:.3f},asetpts=PTS-STARTPTS[a{i}]"
                )
            concat_inputs.append(f"[a{i}]")

    if use_audio:
        filters.append(f"{''.join(concat_inputs)}concat=n={len(segments)}:v=1:a=1[vout][aout]")
        maps = ["-map", "[vout]", "-map", "[aout]", "-c:a", "aac", "-b:a", "128k"]
    else:
        filters.append(f"{''.join(concat_inputs)}concat=n={len(segments)}:v=1:a=0[vout]")
        maps = ["-map", "[vout]", "-an"]

    return [
        "ffmpeg",
        "-y",
        "-v",
        "error",
        "-i",
        src_path,
        "-filter_complex",
        ";".join(filters),
        *maps,
        *base_encode,
        dst_path,
    ]


async def trim_video(
    src_path: str, dst_path: str, raw_segments: Iterable[TrimSegment]
) -> tuple[VideoProbe, list[TrimSegment]]:
    """Probes, validates, and renders the trimmed MP4 into *dst_path*."""
    probe = await probe_video(src_path)
    segments = normalize_segments(raw_segments, probe.duration)
    cmd = build_ffmpeg_args(src_path, dst_path, segments, probe)

    async with _semaphore():
        try:
            proc = await asyncio.create_subprocess_exec(
                *cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
            )
            try:
                _, stderr = await asyncio.wait_for(proc.communicate(), timeout=TRIM_TIMEOUT_SEC)
            except asyncio.TimeoutError as exc:
                proc.kill()
                await proc.wait()
                raise VideoTrimError("视频裁切超时，请缩短片段后重试", status_code=504) from exc
        except FileNotFoundError as exc:
            raise VideoTrimError("服务器未安装 ffmpeg，无法裁切视频", status_code=503) from exc

    if proc.returncode != 0 or not os.path.isfile(dst_path) or os.path.getsize(dst_path) == 0:
        err = stderr.decode("utf-8", "replace").strip()[:300]
        log.warning("ffmpeg trim failed rc=%s: %s", proc.returncode, err)
        raise VideoTrimError(f"视频裁切失败：{err or 'ffmpeg 处理异常'}", status_code=502)

    return probe, segments
