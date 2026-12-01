"""An environment variable the database overrides is named in a warning (never its value)."""

import logging

from open_webui import config


def _collect():
    lines = []

    class Collect(logging.Handler):
        def emit(self, record):
            lines.append((record.levelno, record.getMessage()))

    return lines, Collect(level=logging.INFO)


def test_a_set_variable_the_database_overrides_is_named(monkeypatch):
    monkeypatch.setattr(config, "get_config_value", lambda path: "db-secret-value")
    monkeypatch.setattr(config, "ENABLE_PERSISTENT_CONFIG", True)
    monkeypatch.setattr(config, "PERSISTENT_CONFIG_REGISTRY", [])
    monkeypatch.setenv("HALO_TEST_SETTING", "env-secret-value")
    lines, handler = _collect()
    config.log.addHandler(handler)
    try:
        item = config.PersistentConfig("HALO_TEST_SETTING", "test.setting", "env-secret-value")
    finally:
        config.log.removeHandler(handler)
    assert item.value == "db-secret-value"
    warnings = [m for level, m in lines if level == logging.WARNING]
    assert len(warnings) == 1 and "HALO_TEST_SETTING" in warnings[0]
    assert not any("secret-value" in m for _, m in lines)


def test_no_warning_when_unset_or_equal(monkeypatch):
    monkeypatch.setattr(config, "get_config_value", lambda path: "same")
    monkeypatch.setattr(config, "ENABLE_PERSISTENT_CONFIG", True)
    monkeypatch.setattr(config, "PERSISTENT_CONFIG_REGISTRY", [])
    monkeypatch.delenv("HALO_TEST_SETTING", raising=False)
    lines, handler = _collect()
    config.log.addHandler(handler)
    try:
        config.PersistentConfig("HALO_TEST_SETTING", "test.setting", "default")
        monkeypatch.setenv("HALO_TEST_SETTING", "same")
        config.PersistentConfig("HALO_TEST_SETTING", "test.setting", "same")
    finally:
        config.log.removeHandler(handler)
    assert not [m for level, m in lines if level == logging.WARNING]


def test_a_refresh_does_not_log_the_value(monkeypatch):
    monkeypatch.setattr(config, "PERSISTENT_CONFIG_REGISTRY", [])
    monkeypatch.setattr(config, "get_config_value", lambda path: None)
    item = config.PersistentConfig("HALO_TEST_KEY", "test.key", "")
    monkeypatch.setattr(config, "get_config_value", lambda path: "sk-very-secret")
    lines, handler = _collect()
    config.log.addHandler(handler)
    previous = config.log.level
    config.log.setLevel(logging.INFO)
    try:
        item.update()
    finally:
        config.log.removeHandler(handler)
        config.log.setLevel(previous)
    assert item.value == "sk-very-secret"
    assert lines and not any("sk-very-secret" in m for _, m in lines)
