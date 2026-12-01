"""Headers for serving a stored file to a browser from this origin.

HTML, SVG and XML open as documents of this site: scripts in them would run with the
person's session. Those types are sent as downloads; everything else inline, always
with ``nosniff`` so a browser does not guess its way to HTML.
"""

from urllib.parse import quote

ACTIVE_CONTENT_TYPES = {
    "text/html",
    "application/xhtml+xml",
    "image/svg+xml",
    "text/xml",
    "application/xml",
    "text/xsl",
}


def is_active_content(content_type: str) -> bool:
    return str(content_type or "").split(";")[0].strip().lower() in ACTIVE_CONTENT_TYPES


def download_headers(filename: str, content_type: str) -> dict:
    disposition = "attachment" if is_active_content(content_type) else "inline"
    return {
        "Content-Disposition": f"{disposition}; filename*=UTF-8''{quote(filename or 'file')}",
        "X-Content-Type-Options": "nosniff",
    }
