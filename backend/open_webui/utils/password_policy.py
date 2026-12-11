"""The rules a new password has to meet, wherever one is set.

Sign-up, changing your own password, an administrator adding a member or setting
a member's password all go through ``password_problem``. Existing passwords are
not checked: a short one keeps working until it is next changed.

- At least ``PASSWORD_MIN_LENGTH`` characters (default 8; a Chinese character
  counts as one). bcrypt reads at most 72 bytes, so longer ones are refused as
  before, with the same message.
- Not only spaces.
"""

import os
from typing import Optional

from open_webui.constants import ERROR_MESSAGES

PASSWORD_MAX_BYTES = 72


def _min_length() -> int:
    try:
        value = int(os.environ.get("PASSWORD_MIN_LENGTH", "8"))
    except ValueError:
        return 8
    return max(1, min(value, PASSWORD_MAX_BYTES))


PASSWORD_MIN_LENGTH = _min_length()


def password_too_short_message(min_length: int = PASSWORD_MIN_LENGTH) -> str:
    return f"密码至少需要 {min_length} 个字符。"


def password_problem(password: Optional[str]) -> Optional[str]:
    """Why ``password`` cannot be used as a new password, or None when it can."""
    password = password or ""
    if len(password.encode("utf-8")) > PASSWORD_MAX_BYTES:
        return ERROR_MESSAGES.PASSWORD_TOO_LONG
    if not password.strip() or len(password) < PASSWORD_MIN_LENGTH:
        return password_too_short_message()
    return None
