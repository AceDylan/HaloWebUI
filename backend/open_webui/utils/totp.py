"""Two-step sign-in (TOTP, RFC 6238): 6-digit codes from an authenticator app.

The secret and the hashes of the one-time recovery codes live in ``auth.totp``
(never in the user row the API hands out). A code is accepted within one
30-second step either side of now, and each step only once (``last_step``), so
a code seen over someone's shoulder cannot be replayed.
"""

import base64
import hashlib
import hmac
import secrets
import struct
import time
from typing import Optional
from urllib.parse import quote, urlencode

DIGITS = 6
STEP_SECONDS = 30
WINDOW_STEPS = 1
RECOVERY_CODE_COUNT = 8
ISSUER = "HaloWebUI"


def new_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode("ascii").rstrip("=")


def _key(secret: str) -> bytes:
    padded = secret.upper() + "=" * (-len(secret) % 8)
    return base64.b32decode(padded)


def code_at(secret: str, step: int) -> str:
    digest = hmac.new(_key(secret), struct.pack(">Q", step), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return str(value % 10**DIGITS).zfill(DIGITS)


def current_step(now: Optional[float] = None) -> int:
    return int((time.time() if now is None else now) // STEP_SECONDS)


def matching_step(
    secret: str, code: str, *, last_step: Optional[int] = None, now: Optional[float] = None
) -> Optional[int]:
    """The step ``code`` belongs to (within the window), unless it was already used."""
    code = "".join(str(code or "").split())
    if len(code) != DIGITS or not code.isdigit():
        return None
    step = current_step(now)
    for candidate in range(step - WINDOW_STEPS, step + WINDOW_STEPS + 1):
        if last_step is not None and candidate <= last_step:
            continue
        if hmac.compare_digest(code_at(secret, candidate), code):
            return candidate
    return None


def provisioning_uri(secret: str, account: str) -> str:
    label = quote(f"{ISSUER}:{account}")
    query = urlencode(
        {"secret": secret, "issuer": ISSUER, "digits": DIGITS, "period": STEP_SECONDS}
    )
    return f"otpauth://totp/{label}?{query}"


def _normalize_recovery(code: str) -> str:
    return "".join(ch for ch in str(code or "").lower() if ch.isalnum())


def hash_recovery_code(code: str) -> str:
    # The codes are 50 random bits: a plain hash is enough, no slow KDF needed.
    return hashlib.sha256(_normalize_recovery(code).encode("utf-8")).hexdigest()


def new_recovery_codes() -> list[str]:
    alphabet = "abcdefghjkmnpqrstuvwxyz23456789"
    codes = []
    for _ in range(RECOVERY_CODE_COUNT):
        raw = "".join(secrets.choice(alphabet) for _ in range(10))
        codes.append(f"{raw[:5]}-{raw[5:]}")
    return codes


def use_recovery_code(hashes: list[str], code: str) -> Optional[list[str]]:
    """The remaining hashes once ``code`` is spent, or None when it is not one of them."""
    candidate = hash_recovery_code(code)
    if not _normalize_recovery(code):
        return None
    for index, stored in enumerate(hashes or []):
        if hmac.compare_digest(stored, candidate):
            return hashes[:index] + hashes[index + 1 :]
    return None
