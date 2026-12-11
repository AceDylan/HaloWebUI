import asyncio
import re
import uuid
import time
import datetime
import logging
from aiohttp import ClientSession

from open_webui.models.auths import (
    AddUserForm,
    ApiKey,
    Auths,
    Token,
    LdapForm,
    SigninForm,
    SigninResponse,
    SignupForm,
    UpdatePasswordForm,
    UpdateProfileForm,
    UserResponse,
)
from open_webui.models.users import Users
from open_webui.models.groups import Groups, GroupUpdateForm

from open_webui.constants import ERROR_MESSAGES, WEBHOOK_MESSAGES
from open_webui.env import (
    WEBUI_AUTH,
    WEBUI_AUTH_TRUSTED_EMAIL_HEADER,
    WEBUI_AUTH_TRUSTED_NAME_HEADER,
    WEBUI_AUTH_COOKIE_SAME_SITE,
    WEBUI_AUTH_COOKIE_SECURE,
    SRC_LOG_LEVELS,
)
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import RedirectResponse, Response
from open_webui.config import (
    ENABLE_LDAP,
    ENABLE_OAUTH_LOGIN,
    ENABLE_OAUTH_SIGNUP,
    OAUTH_ALLOWED_DOMAINS,
    OAUTH_CLIENT_ID,
    OAUTH_CLIENT_SECRET,
    OAUTH_MERGE_ACCOUNTS_BY_EMAIL,
    OAUTH_PROVIDER_NAME,
    OAUTH_SCOPES,
    OPENID_END_SESSION_ENDPOINT,
    OPENID_PROVIDER_URL,
    OPENID_REDIRECT_URI,
    load_oauth_providers,
)
from open_webui.config import (
    ENABLE_OAUTH_TOKEN_EXCHANGE,
    OAUTH_TOKEN_EXCHANGE_ISSUER,
    OAUTH_TOKEN_EXCHANGE_JWKS_URI,
    OAUTH_TOKEN_EXCHANGE_AUDIENCE,
)
from pydantic import BaseModel
from open_webui.utils.misc import parse_duration, validate_email_format
from open_webui.utils.encryption import decrypt_token, encrypt_token
from open_webui.utils import totp as totp_codes
from open_webui.utils.auth import (
    create_api_key,
    create_session_token,
    create_token,
    decode_token,
    get_admin_user,
    get_verified_user,
    get_current_user,
    get_password_hash,
    normalize_jwt_expires_in,
    presented_token,
    session_needs_renewal,
)
from open_webui.utils.session_revocation import revoke_session, revoke_user_sessions
from open_webui.utils.password_policy import password_problem
from open_webui.utils import login_throttle
from open_webui.utils.webhook import post_webhook
from open_webui.utils.access_control import get_permissions
from open_webui.utils.hub_embed import SESSION_EXPIRY_CLAIM, presented_session_expiry

from typing import Optional, List

from ssl import CERT_REQUIRED, PROTOCOL_TLS

if ENABLE_LDAP.value:
    from ldap3 import Server, Connection, NONE, Tls
    from ldap3.utils.conv import escape_filter_chars

router = APIRouter()

log = logging.getLogger(__name__)
log.setLevel(SRC_LOG_LEVELS["MAIN"])

# Lock to prevent race conditions during first-user (admin) creation
_signup_lock = asyncio.Lock()

############################
# GetSessionUser
############################


class SessionUserResponse(Token, UserResponse):
    expires_at: Optional[int] = None
    permissions: Optional[dict] = None


def _presented_token_payload(request: Request) -> Optional[dict]:
    """Decoded JWT this request authenticated with (header first, then cookie),
    mirroring get_current_user. None for API keys and anything undecodable."""
    token = presented_token(request)
    return decode_token(token) if token else None


def _set_session_cookie(response: Response, token: str, expires_at: int) -> None:
    response.set_cookie(
        key="token",
        value=token,
        expires=datetime.datetime.fromtimestamp(expires_at, datetime.timezone.utc),
        httponly=True,  # Ensures the cookie is not accessible via JavaScript
        samesite=WEBUI_AUTH_COOKIE_SAME_SITE,
        secure=WEBUI_AUTH_COOKIE_SECURE,
    )


def _issue_session(request: Request, response: Response, user) -> tuple[str, int]:
    """A new sign-in session for ``user``: its token, set as the cookie too."""
    token, expires_at = create_session_token(
        data={"id": user.id},
        expires_delta=parse_duration(request.app.state.config.JWT_EXPIRES_IN),
    )
    _set_session_cookie(response, token, expires_at)
    return token, expires_at


def _throttle_keys(request: Request, account: Optional[str]) -> list[str]:
    client_ip = request.client.host if request.client else None
    return login_throttle.throttle_keys(client_ip, account)


def _refuse_if_throttled(keys: list[str]) -> None:
    wait = login_throttle.retry_after(keys)
    if wait:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"登录失败次数过多，请 {max(1, (wait + 59) // 60)} 分钟后再试。",
            headers={"Retry-After": str(wait)},
        )


def _count_failed_sign_in(request: Request, keys: list[str], account: Optional[str]) -> None:
    locked = login_throttle.record_failure(keys)
    if locked:
        log.warning(
            "sign-in locked for %ss after repeated failures (client %s, account %s)",
            locked,
            request.client.host if request.client else "?",
            account,
        )


@router.get("/", response_model=SessionUserResponse)
async def get_session_user(
    request: Request, response: Response, user=Depends(get_current_user)
):
    # The page asks this on every load and keeps the token it answers with.
    # Sliding expiry: a session token with more than half its life left is
    # handed back as it is; an older one is renewed for the same session (same
    # "sid", so signing out still ends it). Anything else (an API key, a token
    # self-signed by a host script, one from before sessions expired) gets a new
    # session.
    token = presented_token(request)
    payload = decode_token(token) if token else None
    if payload is not None and str(payload.get("id")) != str(user.id):
        payload = None

    # A session opened with a Bookmark Hub ticket is deliberately short: it
    # keeps the expiry it was issued with, never a fresh full-length one.
    hub_expires_at = presented_session_expiry(payload)
    is_session = payload is not None and payload.get("hws") is not None
    if is_session and (hub_expires_at or not session_needs_renewal(payload)):
        expires_at = int(payload["exp"])
    else:
        token_data = {"id": user.id}
        if is_session and payload.get("sid"):
            token_data["sid"] = payload["sid"]
        if hub_expires_at:
            token_data[SESSION_EXPIRY_CLAIM] = hub_expires_at
        token, expires_at = create_session_token(
            data=token_data,
            expires_delta=parse_duration(request.app.state.config.JWT_EXPIRES_IN),
            # never past the Hub session's own end (a minute when that has passed)
            expires_at=max(hub_expires_at, int(time.time()) + 60) if hub_expires_at else None,
        )

    _set_session_cookie(response, token, expires_at)

    user_permissions = get_permissions(
        user.id, request.app.state.config.USER_PERMISSIONS
    )

    return {
        "token": token,
        "token_type": "Bearer",
        "expires_at": expires_at,
        "id": user.id,
        "email": user.email,
        "name": user.name,
        "role": user.role,
        "profile_image_url": user.profile_image_url,
        "permissions": user_permissions,
    }


############################
# Update Profile
############################


@router.post("/update/profile", response_model=UserResponse)
async def update_profile(
    form_data: UpdateProfileForm, session_user=Depends(get_verified_user)
):
    if session_user:
        user = Users.update_user_by_id(
            session_user.id,
            {"profile_image_url": form_data.profile_image_url, "name": form_data.name},
        )
        if user:
            return user
        else:
            raise HTTPException(400, detail=ERROR_MESSAGES.DEFAULT())
    else:
        raise HTTPException(400, detail=ERROR_MESSAGES.INVALID_CRED)


############################
# Update Password
############################


@router.post("/update/password", response_model=bool)
async def update_password(
    request: Request,
    form_data: UpdatePasswordForm,
    session_user=Depends(get_current_user),
):
    if WEBUI_AUTH_TRUSTED_EMAIL_HEADER:
        raise HTTPException(400, detail=ERROR_MESSAGES.ACTION_PROHIBITED)

    problem = password_problem(form_data.new_password)
    if problem:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail=problem)

    if session_user:
        # The current password is the same secret a sign-in guesses.
        keys = _throttle_keys(request, session_user.email)
        _refuse_if_throttled(keys)
        user = Auths.authenticate_user(session_user.email, form_data.password)
        if not user:
            _count_failed_sign_in(request, keys, session_user.email)

        if user:
            hashed = get_password_hash(form_data.new_password)
            updated = Auths.update_user_password_by_id(user.id, hashed)
            if updated:
                # Every other sign-in of this account ends; the one the password
                # was changed from stays (its page keeps working).
                current = _presented_token_payload(request) or {}
                keep_sid = current.get("sid") if current.get("hws") is not None else None
                revoke_user_sessions(user.id, keep_sid=keep_sid)
                log.info("password changed for user %s: other sessions signed out", user.id)
            return updated
        else:
            raise HTTPException(400, detail=ERROR_MESSAGES.INVALID_PASSWORD)
    else:
        raise HTTPException(400, detail=ERROR_MESSAGES.INVALID_CRED)


############################
# Two-step sign-in (TOTP)
############################

# The sign-in form asks for the code when it sees TOTP_REQUIRED.
TOTP_REQUIRED = "TOTP_REQUIRED"
TOTP_INVALID = "TOTP_INVALID"
TOTP_USE_FORM = "此账号开了两步验证，请用邮箱和密码登录。"
TOTP_SETUP_TTL_SECONDS = 15 * 60


class TotpStatusResponse(BaseModel):
    enabled: bool
    recovery_codes_left: int = 0


class TotpSetupResponse(BaseModel):
    secret: str
    otpauth_url: str


class TotpConfirmForm(BaseModel):
    password: str
    code: str


class TotpRecoveryCodesResponse(BaseModel):
    recovery_codes: list[str]


def _totp_on(state: Optional[dict]) -> bool:
    # On as long as a secret is stored, even one that no longer decrypts (a changed
    # WEBUI_SECRET_KEY): the sign-in then needs a recovery code instead of failing open.
    return bool(state and state.get("secret"))


def _totp_secret(state: Optional[dict]) -> Optional[str]:
    if not _totp_on(state):
        return None
    return decrypt_token(state["secret"])


def _verify_second_factor(user_id: str, state: dict, code: Optional[str]) -> bool:
    """A current authenticator code (each step once) or an unused recovery code."""
    secret = _totp_secret(state)
    step = (
        totp_codes.matching_step(secret, code or "", last_step=state.get("last_step"))
        if secret
        else None
    )
    if step is not None:
        Auths.set_totp(user_id, {**state, "last_step": step})
        return True
    remaining = totp_codes.use_recovery_code(state.get("recovery") or [], code or "")
    if remaining is not None:
        Auths.set_totp(user_id, {**state, "recovery": remaining})
        log.info("user %s signed in with a recovery code (%s left)", user_id, len(remaining))
        return True
    return False


def _confirm_password(request: Request, user, password: str) -> None:
    keys = _throttle_keys(request, user.email)
    _refuse_if_throttled(keys)
    if not Auths.authenticate_user(user.email, password):
        _count_failed_sign_in(request, keys, user.email)
        raise HTTPException(400, detail=ERROR_MESSAGES.INVALID_PASSWORD)


def _new_recovery_codes(state: dict) -> tuple[dict, list[str]]:
    codes = totp_codes.new_recovery_codes()
    return {**state, "recovery": [totp_codes.hash_recovery_code(c) for c in codes]}, codes


@router.get("/2fa", response_model=TotpStatusResponse)
async def get_totp_status(user=Depends(get_verified_user)):
    state = Auths.get_totp(user.id)
    if not _totp_on(state):
        return TotpStatusResponse(enabled=False)
    return TotpStatusResponse(
        enabled=True, recovery_codes_left=len(state.get("recovery") or [])
    )


@router.post("/2fa/setup", response_model=TotpSetupResponse)
async def setup_totp(user=Depends(get_verified_user)):
    if WEBUI_AUTH_TRUSTED_EMAIL_HEADER:
        raise HTTPException(400, detail=ERROR_MESSAGES.ACTION_PROHIBITED)
    state = Auths.get_totp(user.id) or {}
    if _totp_on(state):
        raise HTTPException(400, detail="两步验证已经开着。")
    secret = totp_codes.new_secret()
    Auths.set_totp(
        user.id, {"pending": encrypt_token(secret), "pending_at": int(time.time())}
    )
    return TotpSetupResponse(
        secret=secret, otpauth_url=totp_codes.provisioning_uri(secret, user.email)
    )


@router.post("/2fa/enable", response_model=TotpRecoveryCodesResponse)
async def enable_totp(
    request: Request, form_data: TotpConfirmForm, user=Depends(get_verified_user)
):
    _confirm_password(request, user, form_data.password)
    state = Auths.get_totp(user.id) or {}
    if _totp_on(state):
        raise HTTPException(400, detail="两步验证已经开着。")
    pending = decrypt_token(state["pending"]) if state.get("pending") else None
    if not pending or time.time() - int(state.get("pending_at") or 0) > TOTP_SETUP_TTL_SECONDS:
        raise HTTPException(400, detail="设置已过期，请重新开始。")
    step = totp_codes.matching_step(pending, form_data.code)
    if step is None:
        raise HTTPException(400, detail=TOTP_INVALID)
    enabled, codes = _new_recovery_codes(
        {"secret": encrypt_token(pending), "last_step": step, "enabled_at": int(time.time())}
    )
    if not Auths.set_totp(user.id, enabled):
        raise HTTPException(500, detail=ERROR_MESSAGES.DEFAULT())
    # Sessions opened with the password alone end; the one turning it on stays.
    current = _presented_token_payload(request) or {}
    keep_sid = current.get("sid") if current.get("hws") is not None else None
    revoke_user_sessions(user.id, keep_sid=keep_sid)
    log.info("two-step sign-in turned on for user %s; other sessions signed out", user.id)
    return TotpRecoveryCodesResponse(recovery_codes=codes)


@router.post("/2fa/disable", response_model=bool)
async def disable_totp(
    request: Request, form_data: TotpConfirmForm, user=Depends(get_verified_user)
):
    _confirm_password(request, user, form_data.password)
    state = Auths.get_totp(user.id)
    if not _totp_on(state):
        return True
    if not _verify_second_factor(user.id, state, form_data.code):
        raise HTTPException(400, detail=TOTP_INVALID)
    Auths.set_totp(user.id, None)
    log.info("two-step sign-in turned off for user %s", user.id)
    return True


@router.post("/2fa/recovery-codes", response_model=TotpRecoveryCodesResponse)
async def regenerate_totp_recovery_codes(
    request: Request, form_data: TotpConfirmForm, user=Depends(get_verified_user)
):
    _confirm_password(request, user, form_data.password)
    state = Auths.get_totp(user.id)
    if not _totp_on(state):
        raise HTTPException(400, detail="两步验证没有开。")
    if not _verify_second_factor(user.id, state, form_data.code):
        raise HTTPException(400, detail=TOTP_INVALID)
    # Re-read: verifying may have spent a recovery code or moved last_step.
    renewed, codes = _new_recovery_codes(Auths.get_totp(user.id) or state)
    Auths.set_totp(user.id, renewed)
    return TotpRecoveryCodesResponse(recovery_codes=codes)


# A family member who turned two-step sign-in on and then lost both the phone and the recovery
# codes could only be let back in by editing the database: the admin can see whether it is on
# and turn it off for them (they sign in with the password, then can turn it on again).
@router.get("/2fa/user/{user_id}", response_model=TotpStatusResponse)
async def get_user_totp_status(user_id: str, user=Depends(get_admin_user)):
    if not Users.get_user_by_id(user_id):
        raise HTTPException(404, detail=ERROR_MESSAGES.NOT_FOUND)
    state = Auths.get_totp(user_id)
    if not _totp_on(state):
        return TotpStatusResponse(enabled=False)
    return TotpStatusResponse(
        enabled=True, recovery_codes_left=len(state.get("recovery") or [])
    )


@router.post("/2fa/user/{user_id}/reset", response_model=bool)
async def reset_user_totp(user_id: str, user=Depends(get_admin_user)):
    if not Users.get_user_by_id(user_id):
        raise HTTPException(404, detail=ERROR_MESSAGES.NOT_FOUND)
    if not _totp_on(Auths.get_totp(user_id)):
        return True
    if not Auths.set_totp(user_id, None):
        raise HTTPException(500, detail=ERROR_MESSAGES.DEFAULT())
    log.info("two-step sign-in turned off for user %s by admin %s", user_id, user.id)
    return True


############################
# LDAP Authentication
############################
@router.post("/ldap", response_model=SessionUserResponse)
async def ldap_auth(request: Request, response: Response, form_data: LdapForm):
    # Same guessing throttle as the password sign-in (utils/login_throttle.py).
    keys = _throttle_keys(request, f"ldap:{form_data.user}")
    _refuse_if_throttled(keys)
    try:
        result = await _ldap_auth(request, response, form_data)
    except HTTPException as e:
        if e.status_code in (400, 401, 403):
            _count_failed_sign_in(request, keys, f"ldap:{form_data.user}")
        raise
    login_throttle.record_success(keys)
    return result


async def _ldap_auth(request: Request, response: Response, form_data: LdapForm):
    ENABLE_LDAP = request.app.state.config.ENABLE_LDAP
    LDAP_SERVER_LABEL = request.app.state.config.LDAP_SERVER_LABEL
    LDAP_SERVER_HOST = request.app.state.config.LDAP_SERVER_HOST
    LDAP_SERVER_PORT = request.app.state.config.LDAP_SERVER_PORT
    LDAP_ATTRIBUTE_FOR_MAIL = request.app.state.config.LDAP_ATTRIBUTE_FOR_MAIL
    LDAP_ATTRIBUTE_FOR_USERNAME = request.app.state.config.LDAP_ATTRIBUTE_FOR_USERNAME
    LDAP_SEARCH_BASE = request.app.state.config.LDAP_SEARCH_BASE
    LDAP_SEARCH_FILTERS = request.app.state.config.LDAP_SEARCH_FILTERS
    LDAP_APP_DN = request.app.state.config.LDAP_APP_DN
    LDAP_APP_PASSWORD = request.app.state.config.LDAP_APP_PASSWORD
    LDAP_USE_TLS = request.app.state.config.LDAP_USE_TLS
    LDAP_CA_CERT_FILE = request.app.state.config.LDAP_CA_CERT_FILE
    LDAP_CIPHERS = (
        request.app.state.config.LDAP_CIPHERS
        if request.app.state.config.LDAP_CIPHERS
        else "ALL"
    )

    if not ENABLE_LDAP:
        raise HTTPException(400, detail="LDAP authentication is not enabled")

    try:
        tls = Tls(
            validate=CERT_REQUIRED,
            version=PROTOCOL_TLS,
            ca_certs_file=LDAP_CA_CERT_FILE,
            ciphers=LDAP_CIPHERS,
        )
    except Exception as e:
        log.error(f"TLS configuration error: {str(e)}")
        raise HTTPException(400, detail="Failed to configure TLS for LDAP connection.")

    try:
        server = Server(
            host=LDAP_SERVER_HOST,
            port=LDAP_SERVER_PORT,
            get_info=NONE,
            use_ssl=LDAP_USE_TLS,
            tls=tls,
            connect_timeout=10,
        )
        connection_app = Connection(
            server,
            LDAP_APP_DN,
            LDAP_APP_PASSWORD,
            auto_bind="NONE",
            authentication="SIMPLE" if LDAP_APP_DN else "ANONYMOUS",
            receive_timeout=10,
        )
        if not connection_app.bind():
            raise HTTPException(400, detail="Application account bind failed")

        search_success = connection_app.search(
            search_base=LDAP_SEARCH_BASE,
            search_filter=f"(&({LDAP_ATTRIBUTE_FOR_USERNAME}={escape_filter_chars(form_data.user.lower())}){LDAP_SEARCH_FILTERS})",
            attributes=[
                f"{LDAP_ATTRIBUTE_FOR_USERNAME}",
                f"{LDAP_ATTRIBUTE_FOR_MAIL}",
                "cn",
                f"{request.app.state.config.LDAP_GROUP_ATTRIBUTE}",
            ],
        )

        if not search_success:
            raise HTTPException(400, detail="User not found in the LDAP server")

        entry = connection_app.entries[0]
        username = str(entry[f"{LDAP_ATTRIBUTE_FOR_USERNAME}"]).lower()
        email = entry[f"{LDAP_ATTRIBUTE_FOR_MAIL}"].value  # retrive the Attribute value
        if not email:
            raise HTTPException(400, "User does not have a valid email address.")
        elif isinstance(email, str):
            email = email.lower()
        elif isinstance(email, list):
            email = email[0].lower()
        else:
            email = str(email).lower()

        cn = str(entry["cn"])
        user_dn = entry.entry_dn

        if username == form_data.user.lower():
            connection_user = Connection(
                server,
                user_dn,
                form_data.password,
                auto_bind="NONE",
                authentication="SIMPLE",
                receive_timeout=10,
            )
            if not connection_user.bind():
                raise HTTPException(400, "Authentication failed.")

            user = Users.get_user_by_email(email)
            if not user:
                try:
                    user_count = Users.get_num_users()

                    role = (
                        "admin"
                        if user_count == 0
                        else request.app.state.config.DEFAULT_USER_ROLE
                    )

                    user = Auths.insert_new_auth(
                        email=email,
                        password=str(uuid.uuid4()),
                        name=cn,
                        role=role,
                    )

                    if not user:
                        raise HTTPException(
                            500, detail=ERROR_MESSAGES.CREATE_USER_ERROR
                        )

                except HTTPException:
                    raise
                except Exception as err:
                    log.error(f"LDAP user creation error: {str(err)}")
                    raise HTTPException(
                        500, detail="Internal error occurred during LDAP user creation."
                    )

            user = Auths.authenticate_user_by_trusted_header(email)

            # LDAP Group Sync
            if user and request.app.state.config.ENABLE_LDAP_GROUP_SYNC:
                try:
                    group_attr = request.app.state.config.LDAP_GROUP_ATTRIBUTE
                    ldap_groups = []
                    if group_attr in entry:
                        raw = entry[group_attr].values
                        # memberOf returns full DNs like "cn=devs,ou=groups,dc=..."
                        # Extract the CN portion as the group name
                        for dn_or_name in (raw if isinstance(raw, list) else [raw]):
                            dn_str = str(dn_or_name)
                            if dn_str.lower().startswith("cn="):
                                name = dn_str.split(",")[0].split("=", 1)[1]
                            else:
                                name = dn_str
                            ldap_groups.append(name)

                    if ldap_groups:
                        current_groups = Groups.get_groups_by_member_id(user.id)
                        all_groups = Groups.get_groups()

                        # Remove user from groups no longer in LDAP
                        for grp in current_groups:
                            if grp.name not in ldap_groups:
                                user_ids = [uid for uid in grp.user_ids if uid != user.id]
                                Groups.update_group_by_id(
                                    id=grp.id,
                                    form_data=GroupUpdateForm(
                                        name=grp.name,
                                        description=grp.description,
                                        permissions=grp.permissions or {},
                                        user_ids=user_ids,
                                    ),
                                    overwrite=False,
                                )

                        # Add user to matching groups
                        for grp in all_groups:
                            if (
                                grp.name in ldap_groups
                                and not any(g.name == grp.name for g in current_groups)
                            ):
                                user_ids = grp.user_ids + [user.id]
                                Groups.update_group_by_id(
                                    id=grp.id,
                                    form_data=GroupUpdateForm(
                                        name=grp.name,
                                        description=grp.description,
                                        permissions=grp.permissions or {},
                                        user_ids=user_ids,
                                    ),
                                    overwrite=False,
                                )

                        log.debug(f"LDAP group sync: {ldap_groups}")
                except Exception as e:
                    log.warning(f"LDAP group sync error (non-fatal): {e}")

            if user and _totp_on(Auths.get_totp(user.id)):
                # LDAP has no second step: an account with two-step sign-in uses the form.
                raise HTTPException(400, detail=TOTP_USE_FORM)
            if user:
                token, expires_at = _issue_session(request, response, user)

                user_permissions = get_permissions(
                    user.id, request.app.state.config.USER_PERMISSIONS
                )

                return {
                    "token": token,
                    "token_type": "Bearer",
                    "expires_at": expires_at,
                    "id": user.id,
                    "email": user.email,
                    "name": user.name,
                    "role": user.role,
                    "profile_image_url": user.profile_image_url,
                    "permissions": user_permissions,
                }
            else:
                raise HTTPException(400, detail=ERROR_MESSAGES.INVALID_CRED)
        else:
            raise HTTPException(400, "User record mismatch.")
    except Exception as e:
        log.error(f"LDAP authentication error: {str(e)}")
        raise HTTPException(400, detail="LDAP authentication failed.")


############################
# SignIn
############################


@router.post("/signin", response_model=SessionUserResponse)
async def signin(request: Request, response: Response, form_data: SigninForm):
    if WEBUI_AUTH_TRUSTED_EMAIL_HEADER:
        if WEBUI_AUTH_TRUSTED_EMAIL_HEADER not in request.headers:
            raise HTTPException(400, detail=ERROR_MESSAGES.INVALID_TRUSTED_HEADER)

        trusted_email = request.headers[WEBUI_AUTH_TRUSTED_EMAIL_HEADER].lower()
        trusted_name = trusted_email
        if WEBUI_AUTH_TRUSTED_NAME_HEADER:
            trusted_name = request.headers.get(
                WEBUI_AUTH_TRUSTED_NAME_HEADER, trusted_email
            )
        if not Users.get_user_by_email(trusted_email.lower()):
            await signup(
                request,
                response,
                SignupForm(
                    email=trusted_email, password=str(uuid.uuid4()), name=trusted_name
                ),
            )
        user = Auths.authenticate_user_by_trusted_header(trusted_email)
    elif WEBUI_AUTH == False:
        admin_email = "admin@localhost"
        user = Users.get_user_by_email(admin_email.lower())

        if user is None:
            user = Users.get_first_user()

        if user is None:
            user = Auths.insert_new_auth(
                admin_email.lower(),
                get_password_hash(str(uuid.uuid4())),
                "User",
                "/user.png",
                "admin",
            )
    else:
        keys = _throttle_keys(request, form_data.email)
        _refuse_if_throttled(keys)
        user = Auths.authenticate_user(form_data.email.lower(), form_data.password)
        if user:
            totp_state = Auths.get_totp(user.id)
            if _totp_on(totp_state):
                # The password was right; the second step decides. A wrong code
                # counts as a failed sign-in like a wrong password.
                if not (form_data.totp_code or "").strip():
                    raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail=TOTP_REQUIRED)
                if not _verify_second_factor(user.id, totp_state, form_data.totp_code):
                    _count_failed_sign_in(request, keys, form_data.email.lower())
                    raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail=TOTP_INVALID)
            login_throttle.record_success(keys)
        else:
            _count_failed_sign_in(request, keys, form_data.email.lower())

    if user:
        token, expires_at = _issue_session(request, response, user)

        user_permissions = get_permissions(
            user.id, request.app.state.config.USER_PERMISSIONS
        )

        return {
            "token": token,
            "token_type": "Bearer",
            "expires_at": expires_at,
            "id": user.id,
            "email": user.email,
            "name": user.name,
            "role": user.role,
            "profile_image_url": user.profile_image_url,
            "permissions": user_permissions,
        }
    else:
        raise HTTPException(400, detail=ERROR_MESSAGES.INVALID_CRED)


############################
# SignUp
############################


@router.post("/signup", response_model=SessionUserResponse)
async def signup(request: Request, response: Response, form_data: SignupForm):

    if not validate_email_format(form_data.email.lower()):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, detail=ERROR_MESSAGES.INVALID_EMAIL_FORMAT
        )

    problem = password_problem(form_data.password)
    if problem:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail=problem)

    # Use lock to prevent race condition where multiple concurrent requests
    # could each see user_count==0 and all create admin accounts
    async with _signup_lock:
        if WEBUI_AUTH:
            if (
                not request.app.state.config.ENABLE_SIGNUP
                or not request.app.state.config.ENABLE_LOGIN_FORM
            ):
                raise HTTPException(
                    status.HTTP_403_FORBIDDEN, detail=ERROR_MESSAGES.ACCESS_PROHIBITED
                )
        else:
            if Users.get_num_users() != 0:
                raise HTTPException(
                    status.HTTP_403_FORBIDDEN, detail=ERROR_MESSAGES.ACCESS_PROHIBITED
                )

        user_count = Users.get_num_users()

        if Users.get_user_by_email(form_data.email.lower()):
            raise HTTPException(400, detail=ERROR_MESSAGES.EMAIL_TAKEN)

        try:
            role = (
                "admin" if user_count == 0 else request.app.state.config.DEFAULT_USER_ROLE
            )

            if user_count == 0:
                # Disable signup after the first user is created
                request.app.state.config.ENABLE_SIGNUP = False

            hashed = get_password_hash(form_data.password)
            user = Auths.insert_new_auth(
                form_data.email.lower(),
                hashed,
                form_data.name,
                form_data.profile_image_url,
                role,
            )

            if user:
                token, expires_at = _issue_session(request, response, user)

                if request.app.state.config.WEBHOOK_URL:
                    post_webhook(
                        request.app.state.WEBUI_NAME,
                        request.app.state.config.WEBHOOK_URL,
                        WEBHOOK_MESSAGES.USER_SIGNUP(user.name),
                        {
                            "action": "signup",
                            "message": WEBHOOK_MESSAGES.USER_SIGNUP(user.name),
                            "user": user.model_dump_json(exclude_none=True),
                        },
                    )

                user_permissions = get_permissions(
                    user.id, request.app.state.config.USER_PERMISSIONS
                )

                return {
                    "token": token,
                    "token_type": "Bearer",
                    "expires_at": expires_at,
                    "id": user.id,
                    "email": user.email,
                    "name": user.name,
                    "role": user.role,
                    "profile_image_url": user.profile_image_url,
                    "permissions": user_permissions,
                }
            else:
                raise HTTPException(500, detail=ERROR_MESSAGES.CREATE_USER_ERROR)
        except Exception as err:
            log.error(f"Signup error: {str(err)}")
            raise HTTPException(500, detail="An internal error occurred during signup.")


def _end_presented_sessions(request: Request) -> None:
    """Sign out the session(s) this request carries (header and cookie): every
    token of that sign-in stops working, here and on whoever copied it."""
    authorization = request.headers.get("Authorization", "")
    scheme, _, credentials = authorization.partition(" ")
    candidates = {
        credentials.strip() if scheme.lower() == "bearer" else "",
        request.cookies.get("token", "") or "",
    }
    for token in candidates:
        if not token or token.startswith("sk-"):
            continue
        payload = decode_token(token)
        if payload and payload.get("sid") and payload.get("hws") is not None:
            try:
                revoke_session(payload["sid"], int(payload.get("exp") or 0))
                log.info("signed out session %s of user %s", payload["sid"], payload.get("id"))
            except Exception:
                log.exception("could not record the sign-out of user %s", payload.get("id"))


@router.get("/signout")
async def signout(request: Request, response: Response):
    _end_presented_sessions(request)
    response.delete_cookie("token")

    if ENABLE_OAUTH_SIGNUP.value:
        encrypted_token = request.cookies.get("oauth_id_token")
        if encrypted_token:
            oauth_id_token = decrypt_token(encrypted_token) or encrypted_token
            try:
                # Use custom end_session_endpoint if configured (e.g. AWS Cognito),
                # otherwise discover from OIDC provider's well-known config.
                logout_url = OPENID_END_SESSION_ENDPOINT or None
                if not logout_url:
                    async with ClientSession() as session:
                        async with session.get(OPENID_PROVIDER_URL.value) as resp:
                            if resp.status == 200:
                                openid_data = await resp.json()
                                logout_url = openid_data.get("end_session_endpoint")
                            else:
                                raise HTTPException(
                                    status_code=resp.status,
                                    detail="Failed to fetch OpenID configuration",
                                )
                if logout_url:
                    response.delete_cookie("oauth_id_token")
                    return RedirectResponse(
                        headers=response.headers,
                        url=f"{logout_url}?id_token_hint={oauth_id_token}",
                    )
            except Exception as e:
                log.error(f"OpenID signout error: {str(e)}")
                raise HTTPException(
                    status_code=500,
                    detail="Failed to sign out from the OpenID provider.",
                )

    return {"status": True}


############################
# AddUser
############################


@router.post("/add", response_model=SigninResponse)
async def add_user(form_data: AddUserForm, user=Depends(get_admin_user)):
    if not validate_email_format(form_data.email.lower()):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, detail=ERROR_MESSAGES.INVALID_EMAIL_FORMAT
        )

    if Users.get_user_by_email(form_data.email.lower()):
        raise HTTPException(400, detail=ERROR_MESSAGES.EMAIL_TAKEN)

    problem = password_problem(form_data.password)
    if problem:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail=problem)

    try:
        hashed = get_password_hash(form_data.password)
        user = Auths.insert_new_auth(
            form_data.email.lower(),
            hashed,
            form_data.name,
            form_data.profile_image_url,
            form_data.role,
        )

        if user:
            token = create_token(data={"id": user.id})
            return {
                "token": token,
                "token_type": "Bearer",
                "id": user.id,
                "email": user.email,
                "name": user.name,
                "role": user.role,
                "profile_image_url": user.profile_image_url,
            }
        else:
            raise HTTPException(500, detail=ERROR_MESSAGES.CREATE_USER_ERROR)
    except Exception as err:
        log.error(f"Add user error: {str(err)}")
        raise HTTPException(
            500, detail="An internal error occurred while adding the user."
        )


############################
# GetAdminDetails
############################


@router.get("/admin/details")
async def get_admin_details(request: Request, user=Depends(get_current_user)):
    if request.app.state.config.SHOW_ADMIN_DETAILS:
        admin_email = request.app.state.config.ADMIN_EMAIL
        admin_name = None

        log.info(f"Admin details - Email: {admin_email}, Name: {admin_name}")

        if admin_email:
            admin = Users.get_user_by_email(admin_email)
            if admin:
                admin_name = admin.name
        else:
            admin = Users.get_first_user()
            if admin:
                admin_email = admin.email
                admin_name = admin.name

        return {
            "name": admin_name,
            "email": admin_email,
        }
    else:
        raise HTTPException(400, detail=ERROR_MESSAGES.ACTION_PROHIBITED)


############################
# ToggleSignUp
############################


def _strip_string(value: Optional[str]) -> str:
    return value.strip() if isinstance(value, str) else ""


def _build_oauth_redirect_uri(webui_url: Optional[str]) -> str:
    base_url = _strip_string(webui_url)
    if not base_url:
        return ""
    return f"{base_url.rstrip('/')}/oauth/oidc/callback"


def _join_oauth_allowed_domains(value) -> str:
    if isinstance(value, list):
        return ", ".join([str(item).strip() for item in value if str(item).strip()])
    value = _strip_string(value)
    return value or "*"


def _parse_oauth_allowed_domains(value: Optional[str]) -> list[str]:
    domains = [
        domain.strip()
        for domain in _strip_string(value or "*").split(",")
        if domain.strip()
    ]
    return domains or ["*"]


def _is_oidc_config_complete() -> bool:
    return bool(
        _strip_string(OAUTH_CLIENT_ID.value)
        and _strip_string(OAUTH_CLIENT_SECRET.value)
        and _strip_string(OPENID_PROVIDER_URL.value)
    )


def _is_oauth_login_enabled() -> bool:
    if ENABLE_OAUTH_LOGIN.value is not None:
        return bool(ENABLE_OAUTH_LOGIN.value)
    return _is_oidc_config_complete()


def _get_oauth_provider_name_for_admin() -> str:
    provider_name = _strip_string(OAUTH_PROVIDER_NAME.value)
    if provider_name and (provider_name != "SSO" or _is_oidc_config_complete()):
        return provider_name
    return "Authentik"


def _get_oauth_admin_config(request: Request) -> dict:
    redirect_uri = _strip_string(OPENID_REDIRECT_URI.value) or _build_oauth_redirect_uri(
        request.app.state.config.WEBUI_URL
    )
    return {
        "ENABLE_OAUTH_LOGIN": _is_oauth_login_enabled(),
        "OAUTH_PROVIDER_NAME": _get_oauth_provider_name_for_admin(),
        "OPENID_PROVIDER_URL": _strip_string(OPENID_PROVIDER_URL.value),
        "OPENID_REDIRECT_URI": redirect_uri,
        "OAUTH_CLIENT_ID": _strip_string(OAUTH_CLIENT_ID.value),
        "OAUTH_CLIENT_SECRET": "",
        "OAUTH_CLIENT_SECRET_CONFIGURED": bool(
            _strip_string(OAUTH_CLIENT_SECRET.value)
        ),
        "OAUTH_SCOPES": _strip_string(OAUTH_SCOPES.value) or "openid email profile",
        "ENABLE_OAUTH_SIGNUP": bool(ENABLE_OAUTH_SIGNUP.value),
        "OAUTH_MERGE_ACCOUNTS_BY_EMAIL": bool(OAUTH_MERGE_ACCOUNTS_BY_EMAIL.value),
        "OAUTH_ALLOWED_DOMAINS": _join_oauth_allowed_domains(
            OAUTH_ALLOWED_DOMAINS.value
        ),
    }


def _prepare_oauth_admin_update(request: Request, form_data) -> Optional[dict]:
    if form_data.ENABLE_OAUTH_LOGIN is None:
        return None

    enabled = bool(form_data.ENABLE_OAUTH_LOGIN)
    webui_url = _strip_string(form_data.WEBUI_URL)
    provider_name = _strip_string(form_data.OAUTH_PROVIDER_NAME) or "Authentik"
    provider_url = _strip_string(form_data.OPENID_PROVIDER_URL)
    client_id = _strip_string(form_data.OAUTH_CLIENT_ID)
    client_secret = _strip_string(form_data.OAUTH_CLIENT_SECRET)
    existing_secret = _strip_string(request.app.state.config.OAUTH_CLIENT_SECRET)
    scopes = _strip_string(form_data.OAUTH_SCOPES) or "openid email profile"
    allowed_domains = _parse_oauth_allowed_domains(form_data.OAUTH_ALLOWED_DOMAINS)
    redirect_uri = _build_oauth_redirect_uri(webui_url)

    if enabled:
        if not webui_url:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                detail="请先填写 WebUI 公开访问地址，再启用第三方登录",
            )
        if not provider_url.startswith(("http://", "https://")):
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                detail="服务发现地址不完整，请填写以 http:// 或 https:// 开头的地址",
            )
        if ".well-known/openid-configuration" not in provider_url:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                detail="服务发现地址需要填写到 .well-known/openid-configuration",
            )
        if not client_id:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                detail="客户端 ID 未填写",
            )
        if not client_secret and not existing_secret:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                detail="客户端密钥未填写",
            )

    return {
        "enabled": enabled,
        "provider_name": provider_name,
        "provider_url": provider_url,
        "client_id": client_id,
        "client_secret": client_secret,
        "scopes": scopes,
        "allowed_domains": allowed_domains,
        "redirect_uri": redirect_uri,
        "enable_signup": (
            True
            if form_data.ENABLE_OAUTH_SIGNUP is None
            else bool(form_data.ENABLE_OAUTH_SIGNUP)
        ),
        "merge_accounts_by_email": (
            False
            if form_data.OAUTH_MERGE_ACCOUNTS_BY_EMAIL is None
            else bool(form_data.OAUTH_MERGE_ACCOUNTS_BY_EMAIL)
        ),
    }


def _apply_oauth_admin_update(request: Request, oauth_update: Optional[dict]) -> None:
    if oauth_update is None:
        return

    request.app.state.config.ENABLE_OAUTH_LOGIN = oauth_update["enabled"]
    request.app.state.config.OAUTH_PROVIDER_NAME = oauth_update["provider_name"]
    request.app.state.config.OPENID_PROVIDER_URL = oauth_update["provider_url"]
    request.app.state.config.OAUTH_CLIENT_ID = oauth_update["client_id"]
    if oauth_update["client_secret"]:
        request.app.state.config.OAUTH_CLIENT_SECRET = oauth_update["client_secret"]
    request.app.state.config.OPENID_REDIRECT_URI = oauth_update["redirect_uri"]
    request.app.state.config.OAUTH_SCOPES = oauth_update["scopes"]
    request.app.state.config.ENABLE_OAUTH_SIGNUP = oauth_update["enable_signup"]
    request.app.state.config.OAUTH_MERGE_ACCOUNTS_BY_EMAIL = oauth_update[
        "merge_accounts_by_email"
    ]
    request.app.state.config.OAUTH_ALLOWED_DOMAINS = oauth_update["allowed_domains"]

    load_oauth_providers()
    oauth_manager = getattr(request.app.state, "oauth_manager", None)
    if oauth_manager is not None:
        oauth_manager.refresh()


@router.get("/admin/config")
async def get_admin_config(request: Request, user=Depends(get_admin_user)):
    config = {
        "SHOW_ADMIN_DETAILS": request.app.state.config.SHOW_ADMIN_DETAILS,
        "WEBUI_URL": request.app.state.config.WEBUI_URL,
        "ENABLE_SIGNUP": request.app.state.config.ENABLE_SIGNUP,
        "ENABLE_API_KEY": request.app.state.config.ENABLE_API_KEY,
        "ENABLE_API_KEY_ENDPOINT_RESTRICTIONS": request.app.state.config.ENABLE_API_KEY_ENDPOINT_RESTRICTIONS,
        "API_KEY_ALLOWED_ENDPOINTS": request.app.state.config.API_KEY_ALLOWED_ENDPOINTS,
        "DEFAULT_USER_ROLE": request.app.state.config.DEFAULT_USER_ROLE,
        "JWT_EXPIRES_IN": request.app.state.config.JWT_EXPIRES_IN,
        "ENABLE_COMMUNITY_SHARING": request.app.state.config.ENABLE_COMMUNITY_SHARING,
        "ENABLE_CHANNELS": request.app.state.config.ENABLE_CHANNELS,
        "ENABLE_USER_WEBHOOKS": request.app.state.config.ENABLE_USER_WEBHOOKS,
    }
    config.update(_get_oauth_admin_config(request))
    return config


class AdminConfig(BaseModel):
    SHOW_ADMIN_DETAILS: bool
    WEBUI_URL: str
    ENABLE_SIGNUP: bool
    ENABLE_OAUTH_LOGIN: Optional[bool] = None
    OAUTH_PROVIDER_NAME: Optional[str] = None
    OPENID_PROVIDER_URL: Optional[str] = None
    OAUTH_CLIENT_ID: Optional[str] = None
    OAUTH_CLIENT_SECRET: Optional[str] = None
    OAUTH_SCOPES: Optional[str] = None
    ENABLE_OAUTH_SIGNUP: Optional[bool] = True
    OAUTH_MERGE_ACCOUNTS_BY_EMAIL: Optional[bool] = False
    OAUTH_ALLOWED_DOMAINS: Optional[str] = "*"
    ENABLE_API_KEY: bool
    ENABLE_API_KEY_ENDPOINT_RESTRICTIONS: bool
    API_KEY_ALLOWED_ENDPOINTS: str
    DEFAULT_USER_ROLE: str
    JWT_EXPIRES_IN: str
    ENABLE_COMMUNITY_SHARING: bool
    ENABLE_CHANNELS: bool
    ENABLE_USER_WEBHOOKS: bool


@router.post("/admin/config")
async def update_admin_config(
    request: Request, form_data: AdminConfig, user=Depends(get_admin_user)
):
    oauth_update = _prepare_oauth_admin_update(request, form_data)

    request.app.state.config.SHOW_ADMIN_DETAILS = form_data.SHOW_ADMIN_DETAILS
    request.app.state.config.WEBUI_URL = form_data.WEBUI_URL
    request.app.state.config.ENABLE_SIGNUP = form_data.ENABLE_SIGNUP

    request.app.state.config.ENABLE_API_KEY = form_data.ENABLE_API_KEY
    request.app.state.config.ENABLE_API_KEY_ENDPOINT_RESTRICTIONS = (
        form_data.ENABLE_API_KEY_ENDPOINT_RESTRICTIONS
    )
    request.app.state.config.API_KEY_ALLOWED_ENDPOINTS = (
        form_data.API_KEY_ALLOWED_ENDPOINTS
    )

    request.app.state.config.ENABLE_CHANNELS = form_data.ENABLE_CHANNELS

    if form_data.DEFAULT_USER_ROLE in ["pending", "user", "admin"]:
        request.app.state.config.DEFAULT_USER_ROLE = form_data.DEFAULT_USER_ROLE

    pattern = r"^(-1|0|(-?\d+(\.\d+)?)(ms|s|m|h|d|w))$"

    # Check if the input string matches the pattern
    if re.match(pattern, form_data.JWT_EXPIRES_IN):
        # "-1"/"0" used to mean a session that never ends; sessions always end now.
        request.app.state.config.JWT_EXPIRES_IN = normalize_jwt_expires_in(
            form_data.JWT_EXPIRES_IN
        )

    request.app.state.config.ENABLE_COMMUNITY_SHARING = (
        form_data.ENABLE_COMMUNITY_SHARING
    )

    request.app.state.config.ENABLE_USER_WEBHOOKS = form_data.ENABLE_USER_WEBHOOKS

    _apply_oauth_admin_update(request, oauth_update)

    config = {
        "SHOW_ADMIN_DETAILS": request.app.state.config.SHOW_ADMIN_DETAILS,
        "WEBUI_URL": request.app.state.config.WEBUI_URL,
        "ENABLE_SIGNUP": request.app.state.config.ENABLE_SIGNUP,
        "ENABLE_API_KEY": request.app.state.config.ENABLE_API_KEY,
        "ENABLE_API_KEY_ENDPOINT_RESTRICTIONS": request.app.state.config.ENABLE_API_KEY_ENDPOINT_RESTRICTIONS,
        "API_KEY_ALLOWED_ENDPOINTS": request.app.state.config.API_KEY_ALLOWED_ENDPOINTS,
        "ENABLE_CHANNELS": request.app.state.config.ENABLE_CHANNELS,
        "DEFAULT_USER_ROLE": request.app.state.config.DEFAULT_USER_ROLE,
        "JWT_EXPIRES_IN": request.app.state.config.JWT_EXPIRES_IN,
        "ENABLE_COMMUNITY_SHARING": request.app.state.config.ENABLE_COMMUNITY_SHARING,
        "ENABLE_USER_WEBHOOKS": request.app.state.config.ENABLE_USER_WEBHOOKS,
    }
    config.update(_get_oauth_admin_config(request))
    return config


class LdapServerConfig(BaseModel):
    label: str
    host: str
    port: Optional[int] = None
    attribute_for_mail: str = "mail"
    attribute_for_username: str = "uid"
    app_dn: str
    app_dn_password: str
    search_base: str
    search_filters: str = ""
    use_tls: bool = True
    certificate_path: Optional[str] = None
    ciphers: Optional[str] = "ALL"


@router.get("/admin/config/ldap/server", response_model=LdapServerConfig)
async def get_ldap_server(request: Request, user=Depends(get_admin_user)):
    return {
        "label": request.app.state.config.LDAP_SERVER_LABEL,
        "host": request.app.state.config.LDAP_SERVER_HOST,
        "port": request.app.state.config.LDAP_SERVER_PORT,
        "attribute_for_mail": request.app.state.config.LDAP_ATTRIBUTE_FOR_MAIL,
        "attribute_for_username": request.app.state.config.LDAP_ATTRIBUTE_FOR_USERNAME,
        "app_dn": request.app.state.config.LDAP_APP_DN,
        "app_dn_password": request.app.state.config.LDAP_APP_PASSWORD,
        "search_base": request.app.state.config.LDAP_SEARCH_BASE,
        "search_filters": request.app.state.config.LDAP_SEARCH_FILTERS,
        "use_tls": request.app.state.config.LDAP_USE_TLS,
        "certificate_path": request.app.state.config.LDAP_CA_CERT_FILE,
        "ciphers": request.app.state.config.LDAP_CIPHERS,
    }


@router.post("/admin/config/ldap/server")
async def update_ldap_server(
    request: Request, form_data: LdapServerConfig, user=Depends(get_admin_user)
):
    required_fields = [
        "label",
        "host",
        "attribute_for_mail",
        "attribute_for_username",
        "app_dn",
        "app_dn_password",
        "search_base",
    ]
    for key in required_fields:
        value = getattr(form_data, key)
        if not value:
            raise HTTPException(400, detail=f"Required field {key} is empty")

    request.app.state.config.LDAP_SERVER_LABEL = form_data.label
    request.app.state.config.LDAP_SERVER_HOST = form_data.host
    request.app.state.config.LDAP_SERVER_PORT = form_data.port
    request.app.state.config.LDAP_ATTRIBUTE_FOR_MAIL = form_data.attribute_for_mail
    request.app.state.config.LDAP_ATTRIBUTE_FOR_USERNAME = (
        form_data.attribute_for_username
    )
    request.app.state.config.LDAP_APP_DN = form_data.app_dn
    request.app.state.config.LDAP_APP_PASSWORD = form_data.app_dn_password
    request.app.state.config.LDAP_SEARCH_BASE = form_data.search_base
    request.app.state.config.LDAP_SEARCH_FILTERS = form_data.search_filters
    request.app.state.config.LDAP_USE_TLS = form_data.use_tls
    request.app.state.config.LDAP_CA_CERT_FILE = form_data.certificate_path
    request.app.state.config.LDAP_CIPHERS = form_data.ciphers

    return {
        "label": request.app.state.config.LDAP_SERVER_LABEL,
        "host": request.app.state.config.LDAP_SERVER_HOST,
        "port": request.app.state.config.LDAP_SERVER_PORT,
        "attribute_for_mail": request.app.state.config.LDAP_ATTRIBUTE_FOR_MAIL,
        "attribute_for_username": request.app.state.config.LDAP_ATTRIBUTE_FOR_USERNAME,
        "app_dn": request.app.state.config.LDAP_APP_DN,
        "app_dn_password": request.app.state.config.LDAP_APP_PASSWORD,
        "search_base": request.app.state.config.LDAP_SEARCH_BASE,
        "search_filters": request.app.state.config.LDAP_SEARCH_FILTERS,
        "use_tls": request.app.state.config.LDAP_USE_TLS,
        "certificate_path": request.app.state.config.LDAP_CA_CERT_FILE,
        "ciphers": request.app.state.config.LDAP_CIPHERS,
    }


@router.get("/admin/config/ldap")
async def get_ldap_config(request: Request, user=Depends(get_admin_user)):
    return {"ENABLE_LDAP": request.app.state.config.ENABLE_LDAP}


class LdapConfigForm(BaseModel):
    enable_ldap: Optional[bool] = None


@router.post("/admin/config/ldap")
async def update_ldap_config(
    request: Request, form_data: LdapConfigForm, user=Depends(get_admin_user)
):
    request.app.state.config.ENABLE_LDAP = form_data.enable_ldap
    return {"ENABLE_LDAP": request.app.state.config.ENABLE_LDAP}


############################
# API Key
############################


# create api key
@router.post("/api_key", response_model=ApiKey)
async def generate_api_key(request: Request, user=Depends(get_current_user)):
    if not request.app.state.config.ENABLE_API_KEY:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail=ERROR_MESSAGES.API_KEY_CREATION_NOT_ALLOWED,
        )

    api_key = create_api_key()
    success = Users.update_user_api_key_by_id(user.id, api_key)

    if success:
        return {
            "api_key": api_key,
        }
    else:
        raise HTTPException(500, detail=ERROR_MESSAGES.CREATE_API_KEY_ERROR)


# delete api key
@router.delete("/api_key", response_model=bool)
async def delete_api_key(user=Depends(get_current_user)):
    success = Users.update_user_api_key_by_id(user.id, None)
    return success


# get api key
@router.get("/api_key", response_model=ApiKey)
async def get_api_key(user=Depends(get_current_user)):
    api_key = Users.get_user_api_key_by_id(user.id)
    if api_key:
        return {
            "api_key": api_key,
        }
    else:
        raise HTTPException(404, detail=ERROR_MESSAGES.API_KEY_NOT_FOUND)


############################
# OAuth Token Exchange (RFC 8693)
############################


class TokenExchangeForm(BaseModel):
    subject_token: str
    subject_token_type: str = "urn:ietf:params:oauth:token-type:jwt"


@router.post("/token/exchange")
async def oauth_token_exchange(form_data: TokenExchangeForm, request: Request):
    if not ENABLE_OAUTH_TOKEN_EXCHANGE:
        raise HTTPException(400, detail="Token exchange is not enabled")

    if not OAUTH_TOKEN_EXCHANGE_JWKS_URI:
        raise HTTPException(500, detail="Token exchange JWKS URI not configured")

    try:
        import jwt as pyjwt
        from jwt import PyJWKClient

        jwks_client = PyJWKClient(OAUTH_TOKEN_EXCHANGE_JWKS_URI)
        signing_key = jwks_client.get_signing_key_from_jwt(form_data.subject_token)

        decode_options = {}
        if OAUTH_TOKEN_EXCHANGE_AUDIENCE:
            decode_options["audience"] = OAUTH_TOKEN_EXCHANGE_AUDIENCE

        claims = pyjwt.decode(
            form_data.subject_token,
            signing_key.key,
            algorithms=["RS256", "ES256"],
            issuer=OAUTH_TOKEN_EXCHANGE_ISSUER or None,
            **decode_options,
        )

        email = claims.get("email", "").lower()
        if not email:
            raise HTTPException(400, detail="Token missing email claim")

        user = Users.get_user_by_email(email)
        if not user:
            raise HTTPException(403, detail="User not found")

        token = create_token(
            data={"id": user.id},
            expires_delta=parse_duration(
                request.app.state.config.JWT_EXPIRES_IN
            ),
        )

        return {
            "access_token": token,
            "token_type": "Bearer",
            "issued_token_type": "urn:ietf:params:oauth:token-type:access_token",
        }
    except HTTPException:
        raise
    except Exception as e:
        log.error(f"Token exchange failed: {e}")
        raise HTTPException(400, detail="Token exchange failed")
