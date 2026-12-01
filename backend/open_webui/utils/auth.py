import logging
import uuid
import jwt
import base64
import hmac
import hashlib
import requests
import os
import time


from datetime import datetime, timedelta
import pytz
from pytz import UTC
from typing import Optional, Union, List, Dict

from open_webui.models.users import Users
from open_webui.utils.user_connections import maybe_migrate_user_connections

from open_webui.constants import ERROR_MESSAGES
from open_webui.env import (
    WEBUI_SECRET_KEY,
    TRUSTED_SIGNATURE_KEY,
    STATIC_DIR,
    SRC_LOG_LEVELS,
)

from fastapi import BackgroundTasks, Depends, HTTPException, Request, Response, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from passlib.context import CryptContext


logging.getLogger("passlib").setLevel(logging.ERROR)

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["OAUTH"])

SESSION_SECRET = WEBUI_SECRET_KEY
ALGORITHM = "HS256"

# Simple TTL cache for authenticated user lookups to reduce DB queries
_user_cache: dict[str, tuple[float, any]] = {}
_USER_CACHE_TTL = 5  # seconds


def _get_cached_user(user_id: str):
    """Get user from cache if still fresh, else return None."""
    entry = _user_cache.get(user_id)
    if entry and (time.monotonic() - entry[0]) < _USER_CACHE_TTL:
        return entry[1]
    return None


def _set_cached_user(user_id: str, user):
    """Store user in cache with current timestamp."""
    _user_cache[user_id] = (time.monotonic(), user)
    # Evict stale entries periodically (keep cache bounded)
    if len(_user_cache) > 1000:
        now = time.monotonic()
        stale = [k for k, (ts, _) in _user_cache.items() if now - ts > _USER_CACHE_TTL]
        for k in stale:
            del _user_cache[k]


# "Last active" is shown in minutes; writing it on every authenticated request was a
# user-row UPDATE per request (a page load is dozens). At most one per user a minute.
LAST_ACTIVE_WRITE_INTERVAL_SECONDS = 60
_last_active_written: dict[str, float] = {}


def should_record_last_active(user_id: str, now: Optional[float] = None) -> bool:
    """True when ``user_id``'s last-active time is due a write (and counts it as written)."""
    now = time.monotonic() if now is None else now
    last = _last_active_written.get(user_id)
    if last is not None and now - last < LAST_ACTIVE_WRITE_INTERVAL_SECONDS:
        return False
    _last_active_written[user_id] = now
    if len(_last_active_written) > 10000:
        cutoff = now - LAST_ACTIVE_WRITE_INTERVAL_SECONDS
        for key in [k for k, v in _last_active_written.items() if v < cutoff]:
            _last_active_written.pop(key, None)
    return True


def invalidate_cached_user(user_id: Optional[str] = None):
    if user_id:
        _user_cache.pop(user_id, None)
        return

    _user_cache.clear()

##############
# Auth Utils
##############


def verify_signature(payload: str, signature: str) -> bool:
    """
    Verifies the HMAC signature of the received payload.
    """
    try:
        expected_signature = base64.b64encode(
            hmac.new(TRUSTED_SIGNATURE_KEY, payload.encode(), hashlib.sha256).digest()
        ).decode()

        # Compare securely to prevent timing attacks
        return hmac.compare_digest(expected_signature, signature)

    except Exception:
        return False


def override_static(path: str, content: str):
    # Ensure path is safe
    if "/" in path or ".." in path:
        log.error(f"Invalid path: {path}")
        return

    file_path = os.path.join(STATIC_DIR, path)
    os.makedirs(os.path.dirname(file_path), exist_ok=True)

    with open(file_path, "wb") as f:
        f.write(base64.b64decode(content))  # Convert Base64 back to raw binary


def get_license_data(app, key):
    if key:
        try:
            res = requests.post(
                "https://api.openwebui.com/api/v1/license/",
                json={"key": key, "version": "1"},
                timeout=5,
            )

            if getattr(res, "ok", False):
                payload = getattr(res, "json", lambda: {})()
                for k, v in payload.items():
                    if k == "resources":
                        for p, c in v.items():
                            globals().get("override_static", lambda a, b: None)(p, c)
                    elif k == "count":
                        setattr(app.state, "USER_COUNT", v)
                    elif k == "name":
                        setattr(app.state, "WEBUI_NAME", v)
                    elif k == "metadata":
                        setattr(app.state, "LICENSE_METADATA", v)
                return True
            else:
                log.error(
                    f"License: retrieval issue: {getattr(res, 'text', 'unknown error')}"
                )
        except Exception as ex:
            log.exception(f"License: Uncaught Exception: {ex}")
    return False


bearer_security = HTTPBearer(auto_error=False)
pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")


def verify_password(plain_password, hashed_password):
    return (
        pwd_context.verify(plain_password, hashed_password) if hashed_password else None
    )


def get_password_hash(password):
    return pwd_context.hash(password)


# Sign-in sessions (see utils/session_revocation.py for signing out).
#
# Every token this server issues is a session token: it carries SESSION_TOKEN_CLAIM,
# a session id ("sid", the same for every renewal of one sign-in), a unique "jti",
# "iat" and always an "exp" — JWT_EXPIRES_IN, where "-1"/"0" (never) now means
# DEFAULT_SESSION_LIFETIME. Such a token is refused once its session was signed
# out, or when it was issued before its user's password change.
#
# A token without SESSION_TOKEN_CLAIM was not issued by this code. It is either
# signed by a holder of WEBUI_SECRET_KEY on this host — the Hermes scripts
# sync-halowebui-user-agents.py ({id, jti, iat}) and halowebui-model-profiles.py
# ({id, jti, iat, exp +30 min}) mint one right before their requests — or a
# session token issued before this change, most of them without any expiry. The
# claims cannot tell the two apart; their age can: such a token is accepted only
# while its "iat" is at most SERVICE_TOKEN_MAX_AGE_SECONDS old. The scripts keep
# working unchanged, and the old never-expiring sessions stop working (everyone
# signs in once). Self-signed tokens are outside revocation: whoever can mint one
# holds the signing key, and revoking them would not stop that.
SESSION_TOKEN_CLAIM = "hws"
SESSION_TOKEN_VERSION = 1
DEFAULT_SESSION_LIFETIME = timedelta(days=30)
SERVICE_TOKEN_MAX_AGE_SECONDS = 3600
TOKEN_CLOCK_SKEW_SECONDS = 300


def session_lifetime(expires_delta: Union[timedelta, None]) -> timedelta:
    """The lifetime of a new session token: the configured one, or the default
    when the configuration says "never" ("-1"/"0" parse to None)."""
    if expires_delta is None or expires_delta.total_seconds() <= 0:
        return DEFAULT_SESSION_LIFETIME
    return expires_delta


def normalize_jwt_expires_in(value: Optional[str]) -> str:
    """JWT_EXPIRES_IN as stored: "-1"/"0"/empty (a session that never ends)
    become the default lifetime, which is what new tokens get anyway."""
    text = str(value or "").strip()
    if text in ("", "-1", "0"):
        return f"{DEFAULT_SESSION_LIFETIME.days}d"
    return text


def create_session_token(
    data: dict,
    expires_delta: Union[timedelta, None] = None,
    *,
    expires_at: Optional[int] = None,
) -> tuple[str, int]:
    """A session token for ``data["id"]`` (see the notes above) and its expiry
    (epoch seconds). ``data["sid"]``: the session it renews; a new one otherwise.
    ``expires_at``: a fixed expiry instead of a lifetime (a Hub session)."""
    payload = data.copy()
    now = int(time.time())
    if expires_at is None or expires_at <= now:
        expires_at = now + int(session_lifetime(expires_delta).total_seconds())
    payload["exp"] = expires_at
    payload[SESSION_TOKEN_CLAIM] = SESSION_TOKEN_VERSION
    if not payload.get("sid"):
        payload["sid"] = str(uuid.uuid4())
    # Unique per token (multi-device session tracking).
    if "jti" not in payload:
        payload["jti"] = str(uuid.uuid4())
    payload["iat"] = now

    return jwt.encode(payload, SESSION_SECRET, algorithm=ALGORITHM), expires_at


def create_token(data: dict, expires_delta: Union[timedelta, None] = None) -> str:
    return create_session_token(data, expires_delta)[0]


def presented_token(request: Request) -> Optional[str]:
    """The sign-in token a request carries, as get_current_user picks it: the
    Authorization header first, then the cookie. None for an API key."""
    authorization = request.headers.get("Authorization", "")
    scheme, _, credentials = authorization.partition(" ")
    token = credentials.strip() if scheme.lower() == "bearer" else ""
    if not token:
        token = request.cookies.get("token", "") or ""
    if not token or token.startswith("sk-"):
        return None
    return token


def session_needs_renewal(payload: Optional[dict], now: Optional[float] = None) -> bool:
    """True unless ``payload`` is a session token with more than half its life left."""
    if not payload or payload.get(SESSION_TOKEN_CLAIM) is None:
        return True
    now = time.time() if now is None else now
    exp, iat = payload.get("exp"), payload.get("iat")
    if not isinstance(exp, (int, float)) or not isinstance(iat, (int, float)) or exp <= iat:
        return True
    return exp - now < (exp - iat) / 2


def token_rejection(payload: dict, now: Optional[float] = None) -> Optional[str]:
    """Why a correctly signed, unexpired token is not accepted; None when it is."""
    from open_webui.utils.session_revocation import is_session_revoked, user_rule

    now = time.time() if now is None else now
    iat = payload.get("iat")
    if isinstance(iat, bool) or not isinstance(iat, (int, float)):
        return "no issue time"
    if iat > now + TOKEN_CLOCK_SKEW_SECONDS:
        return "issued in the future"
    if payload.get(SESSION_TOKEN_CLAIM) is None:
        if iat < now - SERVICE_TOKEN_MAX_AGE_SECONDS:
            return "token from before session expiry (sign in again)"
        return None
    if "exp" not in payload:
        return "session token without expiry"
    sid = payload.get("sid")
    if is_session_revoked(sid):
        return "signed out"
    rule = user_rule(payload.get("id"))
    if rule and iat < rule.get("before", 0) and (not sid or sid != rule.get("keep_sid")):
        return "issued before the password change"
    return None


def decode_token(token: str) -> Optional[dict]:
    """The claims of a token this request may use, or None.

    Every reader of a sign-in token goes through here (HTTP, socket.io, the
    terminal websocket), so a revoked or outdated token is refused everywhere."""
    try:
        decoded = jwt.decode(token, SESSION_SECRET, algorithms=[ALGORITHM])
    except Exception:
        return None
    try:
        reason = token_rejection(decoded)
    except Exception:
        log.exception("session token check failed")
        return None
    if reason:
        log.debug("token for user %s refused: %s", decoded.get("id"), reason)
        return None
    return decoded


def extract_token_from_auth_header(auth_header: str):
    return auth_header[len("Bearer ") :]


def create_api_key():
    key = str(uuid.uuid4()).replace("-", "")
    return f"sk-{key}"


def get_http_authorization_cred(auth_header: Optional[str]):
    if not auth_header:
        return None
    try:
        scheme, credentials = auth_header.split(" ")
        return HTTPAuthorizationCredentials(scheme=scheme, credentials=credentials)
    except Exception:
        return None


def get_current_user(
    request: Request,
    background_tasks: BackgroundTasks,
    auth_token: HTTPAuthorizationCredentials = Depends(bearer_security),
):
    token = None

    if auth_token is not None:
        token = auth_token.credentials

    if token is None and "token" in request.cookies:
        token = request.cookies.get("token")

    if token is None:
        raise HTTPException(status_code=403, detail="Not authenticated")

    # auth by api key
    if token.startswith("sk-"):
        if not request.state.enable_api_key:
            raise HTTPException(
                status.HTTP_403_FORBIDDEN, detail=ERROR_MESSAGES.API_KEY_NOT_ALLOWED
            )

        if request.app.state.config.ENABLE_API_KEY_ENDPOINT_RESTRICTIONS:
            allowed_paths = [
                path.strip()
                for path in str(
                    request.app.state.config.API_KEY_ALLOWED_ENDPOINTS
                ).split(",")
            ]

            # Check if the request path matches any allowed endpoint.
            if not any(
                request.url.path == allowed
                or request.url.path.startswith(allowed + "/")
                for allowed in allowed_paths
            ):
                raise HTTPException(
                    status.HTTP_403_FORBIDDEN, detail=ERROR_MESSAGES.API_KEY_NOT_ALLOWED
                )

        user = get_current_user_by_api_key(token)
        user = maybe_migrate_user_connections(request, user)
        return user

    # auth by jwt token
    try:
        data = decode_token(token)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token",
        )

    if data is not None and "id" in data:
        user = _get_cached_user(data["id"])
        if user is None:
            user = Users.get_user_by_id(data["id"])
            if user is None:
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail=ERROR_MESSAGES.INVALID_TOKEN,
                )
            _set_cached_user(data["id"], user)

        # Refresh the user's last active timestamp asynchronously
        # to prevent blocking the request
        if background_tasks and should_record_last_active(user.id):
            background_tasks.add_task(Users.update_user_last_active_by_id, user.id)

        # One-time/conditional migration for per-user external connections.
        # Safe: only writes when the legacy/global config needs to be copied into user settings.
        user = maybe_migrate_user_connections(request, user)
        return user
    else:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=ERROR_MESSAGES.UNAUTHORIZED,
        )


def get_current_user_by_api_key(api_key: str):
    user = Users.get_user_by_api_key(api_key)

    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=ERROR_MESSAGES.INVALID_TOKEN,
        )
    elif should_record_last_active(user.id):
        Users.update_user_last_active_by_id(user.id)

    return user


def get_verified_user(user=Depends(get_current_user)):
    if user.role not in {"user", "admin"}:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=ERROR_MESSAGES.ACCESS_PROHIBITED,
        )
    return user


def get_admin_user(user=Depends(get_current_user)):
    if user.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=ERROR_MESSAGES.ACCESS_PROHIBITED,
        )
    return user
