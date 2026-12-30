"""Fetch from a URL someone else chose (a model's tool call, a provider's answer, a skill
link a user pasted): the outbound request rules shared by every such caller.

- Credentials are sent only to the origins the caller vouches for
  (``trusted_origins``: an admin-configured provider or ComfyUI base URL) —
  never to an arbitrary address a model or a provider handed over.
- The host is resolved once and every address it resolves to must be public
  (not private, loopback, link-local, reserved, multicast or unspecified), unless
  the origin is one of the trusted ones. The connection then goes to that very
  address (TLS still checks the certificate against the host name), so a second
  DNS answer cannot swap in an internal address.
- Redirects are followed by hand, at most MAX_REDIRECTS, each hop checked the
  same way; credentials do not follow a redirect to another origin.
- The body is capped at MAX_IMAGE_BYTES and must be an image.

The Host header of the incoming request plays no part: it is the client's to
choose, so it is no evidence of where a URL points.
"""

import ipaddress
import logging
import socket
from typing import Callable, Iterable, Optional
from urllib.parse import urljoin, urlsplit

import certifi
import urllib3

from open_webui.env import REQUESTS_VERIFY, SRC_LOG_LEVELS

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS.get("IMAGES", logging.INFO))

MAX_IMAGE_BYTES = 40 * 1024 * 1024
MAX_REDIRECTS = 3
CONNECT_TIMEOUT_SECONDS = 10
READ_TIMEOUT_SECONDS = 60


class UnsafeImageUrl(ValueError):
    pass


def url_origin(url: Optional[str]) -> Optional[tuple[str, str, int]]:
    try:
        parts = urlsplit(str(url or "").strip())
        scheme = (parts.scheme or "").lower()
        host = (parts.hostname or "").lower()
        if scheme not in ("http", "https") or not host:
            return None
        port = parts.port or (443 if scheme == "https" else 80)
        return scheme, host, port
    except ValueError:
        return None


# Carrier-grade NAT / Tailscale: neither private nor global in ``ipaddress``.
_SHARED_ADDRESS_SPACE = ipaddress.ip_network("100.64.0.0/10")


def _is_public(address: str) -> bool:
    ip = ipaddress.ip_address(address.split("%", 1)[0])
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return not (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_reserved
        or ip.is_multicast
        or ip.is_unspecified
        or (isinstance(ip, ipaddress.IPv4Address) and ip in _SHARED_ADDRESS_SPACE)
    )


def is_public_address(address: str) -> bool:
    """True when ``address`` (an IPv4/IPv6 literal) is reachable on the public internet."""
    try:
        return _is_public(address)
    except ValueError:
        return False


def resolve_address(host: str, port: int, *, allow_internal: bool = False) -> str:
    """The address to connect to; every address the name has must be public."""
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as e:
        raise UnsafeImageUrl(f"cannot resolve {host}: {e}") from e
    addresses = []
    for info in infos:
        address = info[4][0]
        if address not in addresses:
            addresses.append(address)
    if not addresses:
        raise UnsafeImageUrl(f"cannot resolve {host}")
    if not allow_internal:
        for address in addresses:
            if not _is_public(address):
                raise UnsafeImageUrl(f"{host} resolves to a non-public address ({address})")
    return addresses[0]


def _request_once(url: str, headers: dict, *, allow_internal: bool):
    parts = urlsplit(url)
    origin = url_origin(url)
    if origin is None:
        raise UnsafeImageUrl("only http(s) URLs can be fetched")
    scheme, host, port = origin
    address = resolve_address(host, port, allow_internal=allow_internal)
    timeout = urllib3.Timeout(connect=CONNECT_TIMEOUT_SECONDS, read=READ_TIMEOUT_SECONDS)
    if scheme == "https":
        pool = urllib3.HTTPSConnectionPool(
            address,
            port=port,
            timeout=timeout,
            retries=False,
            server_hostname=host,
            assert_hostname=host if REQUESTS_VERIFY else False,
            cert_reqs="CERT_REQUIRED" if REQUESTS_VERIFY else "CERT_NONE",
            ca_certs=certifi.where(),
        )
    else:
        pool = urllib3.HTTPConnectionPool(address, port=port, timeout=timeout, retries=False)
    default_port = 443 if scheme == "https" else 80
    host_header = host if port == default_port else f"{host}:{port}"
    if ":" in host and not host.startswith("["):
        host_header = f"[{host}]" if port == default_port else f"[{host}]:{port}"
    target = parts.path or "/"
    if parts.query:
        target += "?" + parts.query
    response = pool.urlopen(
        "GET",
        target,
        headers={**headers, "Host": host_header},
        redirect=False,
        preload_content=False,
        retries=False,
    )
    return response, pool


def assert_public_url(url: str, *, trusted_origins: Iterable[str] = ()) -> None:
    """Raise UnsafeImageUrl unless ``url`` is http(s) and its host resolves to public
    addresses only (or it is one of ``trusted_origins``). For callers that send the
    request themselves (a webhook test); fetch_url checks this on every hop."""
    origin = url_origin(url)
    if origin is None:
        raise UnsafeImageUrl("only http(s) URLs can be used")
    trusted = {o for o in (url_origin(base) for base in trusted_origins) if o}
    if origin not in trusted:
        resolve_address(origin[1], origin[2])


def fetch_url(
    url: str,
    *,
    headers: Optional[dict] = None,
    trusted_origins: Iterable[str] = (),
    max_bytes: int,
    accept: Optional[Callable[[str], bool]] = None,
    user_agent: Optional[str] = None,
) -> tuple[bytes, str]:
    """(body, content type) of ``url`` under the rules in the module docstring.

    ``max_bytes``: the body is cut off (UnsafeImageUrl) past this; ``accept(content_type)``:
    refuse other content types; ``user_agent``: sent on every hop (it is no credential)."""
    trusted = {origin for origin in (url_origin(base) for base in trusted_origins) if origin}
    current = str(url or "").strip()
    for _hop in range(MAX_REDIRECTS + 1):
        origin = url_origin(current)
        if origin is None:
            raise UnsafeImageUrl("only http(s) URLs can be fetched")
        is_trusted = origin in trusted
        send_headers = dict(headers or {}) if is_trusted else {}
        if user_agent:
            send_headers["User-Agent"] = user_agent
        response, pool = _request_once(current, send_headers, allow_internal=is_trusted)
        try:
            if response.status in (301, 302, 303, 307, 308):
                location = response.headers.get("Location")
                if not location:
                    raise UnsafeImageUrl("redirect without a location")
                current = urljoin(current, location)
                continue
            if response.status >= 400:
                raise UnsafeImageUrl(f"HTTP {response.status}")
            content_type = (response.headers.get("Content-Type") or "").split(";")[0].strip()
            if accept is not None and not accept(content_type.lower()):
                raise UnsafeImageUrl(f"unexpected content type ({content_type or 'none'})")
            length = response.headers.get("Content-Length")
            if length and length.isdigit() and int(length) > max_bytes:
                raise UnsafeImageUrl("response too large")
            data = response.read(max_bytes + 1, decode_content=True)
            if len(data) > max_bytes:
                raise UnsafeImageUrl("response too large")
            return data, content_type
        finally:
            response.release_conn()
            pool.close()
    raise UnsafeImageUrl("too many redirects")


def fetch_image(
    url: str,
    *,
    headers: Optional[dict] = None,
    trusted_origins: Iterable[str] = (),
) -> tuple[bytes, str]:
    """(bytes, content type) of the image at ``url``; raises on anything unsafe or not an image."""
    try:
        return fetch_url(
            url,
            headers=headers,
            trusted_origins=trusted_origins,
            max_bytes=MAX_IMAGE_BYTES,
            accept=lambda content_type: content_type.startswith("image/"),
        )
    except UnsafeImageUrl as e:
        if "content type" in str(e):
            raise UnsafeImageUrl(f"not an image ({e})") from None
        if "too large" in str(e):
            raise UnsafeImageUrl("image too large") from None
        raise
