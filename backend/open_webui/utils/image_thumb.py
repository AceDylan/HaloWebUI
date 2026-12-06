"""缩略图 for the image studio's gallery and history: a page of tiles used to load every
picture at full size (about 400 KB and 1.5 MP each, 20 MB a page), which a phone has to fetch
and decode just to show 192 px cards. A tile asks for a small WebP instead (alpha kept for the
cut-outs), made once per file and kept in the cache; a file never changes under its id.
Animated pictures (a GIF made by the studio) and anything that is not a still image are served
as they are, so a tile never loses its motion or breaks."""

import asyncio
import io
import os
from typing import Optional

THUMB_MAX_SIDE = 640
THUMB_QUALITY = 78
_thumb_slots: Optional[asyncio.Semaphore] = None


def thumb_path(file_id: str) -> str:
    from open_webui.config import CACHE_DIR

    return os.path.join(str(CACHE_DIR), "image-thumbs", f"{file_id}.webp")


def make_thumb(source_path: str, max_side: int = THUMB_MAX_SIDE) -> Optional[bytes]:
    """The picture at *source_path* fitted into *max_side* as WebP; None when it is not a still
    image (unreadable, animated) or already small enough that a thumbnail would not help."""
    from PIL import Image, ImageOps

    try:
        with Image.open(source_path) as source:
            if getattr(source, "is_animated", False):
                return None
            if max(source.size) <= max_side:
                return None
            source.draft("RGB", (max_side, max_side))  # JPEG: decode at a smaller scale
            picture = ImageOps.exif_transpose(source)
            picture.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
            has_alpha = picture.mode in ("RGBA", "LA") or "transparency" in picture.info
            picture = picture.convert("RGBA" if has_alpha else "RGB")
            out = io.BytesIO()
            picture.save(out, "WEBP", quality=THUMB_QUALITY, method=4)
            return out.getvalue()
    except Exception:  # noqa: BLE001 — not a picture Pillow can read: the original is served
        return None


async def cached_thumb(file_id: str, source_path: str) -> Optional[bytes]:
    """The cached thumbnail of *file_id* (made from *source_path* the first time; two at a time,
    a page of tiles asks at once). None: serve the original."""
    global _thumb_slots
    target = thumb_path(file_id)
    try:
        with open(target, "rb") as f:
            return f.read()
    except OSError:
        pass
    if _thumb_slots is None:
        _thumb_slots = asyncio.Semaphore(2)
    async with _thumb_slots:
        if os.path.isfile(target):
            with open(target, "rb") as f:
                return f.read()
        data = await asyncio.to_thread(make_thumb, source_path)
        if data is None:
            return None
        os.makedirs(os.path.dirname(target), exist_ok=True)
        partial = f"{target}.{os.getpid()}.part"
        with open(partial, "wb") as f:
            f.write(data)
        os.replace(partial, target)
        return data
