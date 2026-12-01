"""Small, separate hardening fixes: terminal tool for admins only, the team file
proxy stays inside the workspace, logs without secrets."""

import logging
from types import SimpleNamespace

import pytest


class _Config:
    def __getattr__(self, name):
        return False


def _builtin_tools(monkeypatch, role):
    from open_webui.utils import builtin_tools

    monkeypatch.setattr(builtin_tools, "get_user_native_tools_config",
                        lambda request, user: {"ENABLE_TERMINAL_TOOL": True})
    monkeypatch.setattr(builtin_tools, "ENABLE_TERMINAL", SimpleNamespace(value=True))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(config=_Config())))
    user = SimpleNamespace(id="u1", role=role)
    return builtin_tools.get_builtin_tools(request, user, {"features": {}})


def test_the_terminal_tool_is_for_administrators_only(monkeypatch):
    assert "execute_command" in _builtin_tools(monkeypatch, "admin")
    assert "execute_command" not in _builtin_tools(monkeypatch, "user")


def test_a_user_cannot_switch_the_terminal_tool_on(monkeypatch):
    import asyncio

    from open_webui.routers import configs

    saved = {}

    def set_config(user, payload):
        saved.update(payload)
        return user

    monkeypatch.setattr(configs, "set_user_native_tools_config", set_config)
    monkeypatch.setattr(configs, "get_user_native_tools_config", lambda request, user: saved)
    fields = configs.NativeToolsConfigForm.model_fields
    values = {name: True for name, field in fields.items() if field.annotation is bool}
    values[configs.TOOL_CALLING_MODE_KEY] = "native"
    form = configs.NativeToolsConfigForm(**values)
    asyncio.run(configs.set_native_tools_config(None, form, SimpleNamespace(id="u", role="user")))
    assert saved["ENABLE_TERMINAL_TOOL"] is False
    asyncio.run(configs.set_native_tools_config(None, form, SimpleNamespace(id="a", role="admin")))
    assert saved["ENABLE_TERMINAL_TOOL"] is True


@pytest.mark.parametrize("path, ok", [
    ("report.md", True),
    ("out/images/a.png", True),
    ("../../etc/passwd", False),
    ("out/../../x", False),
    ("/etc/passwd", False),
    ("./x", False),
    ("a\\..\\b", False),
    ("", False),
])
def test_team_file_paths_stay_inside_the_workspace(path, ok):
    from open_webui.routers.teams import _safe_workspace_path

    assert _safe_workspace_path(path) is ok


def test_a_rejected_request_is_logged_without_its_input(caplog):
    import asyncio

    from fastapi.exceptions import RequestValidationError

    import importlib

    main = importlib.import_module("open_webui.main")  # the package also has a main() command
    exc = RequestValidationError(
        [{"type": "string_too_long", "loc": ("body", "password"), "msg": "too long",
          "input": "hunter2-secret"}]
    )
    request = SimpleNamespace(method="POST", url=SimpleNamespace(path="/api/v1/auths/signin"))
    lines = []

    class _Collect(logging.Handler):
        def emit(self, record):
            lines.append(record.getMessage())

    handler = _Collect(level=logging.WARNING)
    main.log.addHandler(handler)
    try:
        asyncio.run(main.log_request_validation_error(request, exc))
    except Exception:
        pass  # building the 422 body needs a real request; the log line came first
    finally:
        main.log.removeHandler(handler)
    assert any("Request validation failed" in line for line in lines)
    assert not any("hunter2-secret" in line for line in lines)
    assert any("password" in line for line in lines)  # where it failed is still there
