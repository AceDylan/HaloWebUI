"""Cross-device Halo Orbit state persistence (utils/orbit_state.py)."""

import pytest

from open_webui.utils import orbit_state

NOW = 1_798_728_000


@pytest.fixture(autouse=True)
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(orbit_state, "DATA_DIR", tmp_path)
    monkeypatch.setattr(orbit_state.time, "time", lambda: NOW)
    return tmp_path


def test_empty_user_gets_defaults_and_users_are_isolated():
    fresh = orbit_state.get_user_state("alice")
    assert fresh["tank"] == {}
    assert fresh["fishing"] == {
        "missStreak": 0,
        "zone": "all",
        "sonarBought": 0,
        "sonarUsed": 0,
        "sonarOn": False,
    }
    assert fresh["fleet"] == {"theme": "ion", "themes": ["ion"], "badge": "", "badges": []}
    assert fresh["treasure"] == {"days": {}, "streak": {"last": "", "count": 0}, "best": {}, "clears": 0}

    orbit_state.update_user_state(
        "alice",
        {"tank": {"bluefin": {"count": 2, "bestCm": 35.4, "firstAt": NOW - 50}}},
    )
    assert orbit_state.get_user_state("bob")["tank"] == {}
    assert orbit_state.get_user_state("alice")["tank"]["bluefin"]["count"] == 2


def test_monotonic_merge_preserves_progress_across_devices():
    # Device A catches moonwhale, buys amber theme, completes treasure mode 0 & 1.
    orbit_state.update_user_state(
        "u1",
        {
            "tank": {
                "moonwhale": {"count": 1, "bestCm": 280.5, "firstAt": NOW - 100},
                "bluefin": {"count": 3, "bestCm": 30.0, "firstAt": NOW - 200},
            },
            "fishing": {"missStreak": 4, "zone": "abyss", "sonarBought": 6, "sonarUsed": 1, "sonarOn": True},
            "fleet": {"theme": "amber", "themes": ["ion", "amber"], "badge": "voyager", "badges": ["voyager"]},
            "treasure": {
                "days": {"2026-12-31": [0, 1]},
                "streak": {"last": "2026-12-31", "count": 3},
                "best": {"0": {"moves": 2, "seconds": 15}},
                "clears": 1,
            },
        },
    )

    # Device B sends a stale snapshot with different catches/seals and a better record for mode 0.
    merged = orbit_state.update_user_state(
        "u1",
        {
            "tank": {
                "bluefin": {"count": 1, "bestCm": 41.2, "firstAt": NOW - 300},
                "bottle": {"count": 1, "bestCm": 22.0, "firstAt": NOW},
            },
            "fishing": {"missStreak": 0, "zone": "shallow", "sonarBought": 3, "sonarUsed": 2, "sonarOn": False},
            "fleet": {"theme": "emerald", "themes": ["emerald"], "badge": "", "badges": ["admiral"]},
            "treasure": {
                "days": {"2026-12-31": [2, 3], "2027-01-01": [0]},
                "streak": {"last": "2027-01-01", "count": 4},
                "best": {"0": {"moves": 1, "seconds": 25}, "1": {"moves": 12, "seconds": 40}},
                "clears": 0,
            },
        },
    )

    assert merged["tank"]["moonwhale"]["count"] == 1
    assert merged["tank"]["bluefin"] == {"count": 3, "bestCm": 41.2, "firstAt": NOW - 300}
    assert merged["tank"]["bottle"]["count"] == 1

    assert merged["fishing"] == {
        "missStreak": 0,
        "zone": "shallow",
        "sonarBought": 6,
        "sonarUsed": 2,
        "sonarOn": False,
    }

    assert merged["fleet"]["themes"] == ["amber", "emerald", "ion"]
    assert merged["fleet"]["theme"] == "emerald"
    assert merged["fleet"]["badges"] == ["admiral", "voyager"]
    assert merged["fleet"]["badge"] == ""

    assert merged["treasure"]["days"] == {"2026-12-31": [0, 1, 2, 3], "2027-01-01": [0]}
    assert merged["treasure"]["streak"] == {"last": "2027-01-01", "count": 4}
    assert merged["treasure"]["best"]["0"] == {"moves": 1, "seconds": 25}
    assert merged["treasure"]["best"]["1"] == {"moves": 12, "seconds": 40}
    assert merged["treasure"]["clears"] == 1


def test_sanitizes_invalid_fields_trims_old_days_and_recovers_corrupt_file(data_dir):
    bad_days = {f"2026-12-{d:02d}": [0, 99, "x"] for d in range(1, 21)}
    res = orbit_state.update_user_state(
        "u1",
        {
            "tank": {"evil": {"count": 5, "bestCm": 10, "firstAt": 1}, "bluefin": {"count": -2, "bestCm": 10}},
            "fishing": {"zone": "hacked", "sonarBought": 2, "sonarUsed": 99, "sonarOn": True},
            "fleet": {"theme": "unknown", "themes": ["hack"], "badge": "admiral", "badges": []},
            "treasure": {"days": bad_days, "streak": {"last": "bad-date", "count": 5}},
        },
    )
    assert res["tank"] == {}
    assert res["fishing"] == {
        "missStreak": 0,
        "zone": "all",
        "sonarBought": 2,
        "sonarUsed": 2,
        "sonarOn": False,
    }
    assert res["fleet"] == {"theme": "ion", "themes": ["ion"], "badge": "", "badges": []}
    assert len(res["treasure"]["days"]) == orbit_state.TREASURE_DAYS_KEEP
    assert res["treasure"]["days"]["2026-12-20"] == [0]
    assert res["treasure"]["streak"] == {"last": "", "count": 0}

    path = data_dir / orbit_state.FILE
    path.write_text("{corrupt", encoding="utf-8")
    recovered = orbit_state.get_user_state("u1")
    assert recovered["tank"] == {}
    assert (data_dir / f"{orbit_state.FILE}.bad-{NOW}").read_text(encoding="utf-8") == "{corrupt"


def test_hermes_router_orbit_state_endpoints():
    import asyncio
    from types import SimpleNamespace

    from open_webui.routers import hermes as hermes_router

    user = SimpleNamespace(id="owner-1")
    initial = asyncio.run(hermes_router.get_orbit_state(user=user))
    assert initial["state"]["tank"] == {}

    form = hermes_router.OrbitStateForm(
        tank={"astrofox": {"count": 1, "bestCm": 55.2, "firstAt": NOW}},
        fleet={"theme": "amber", "themes": ["ion", "amber"]},
    )
    saved = asyncio.run(hermes_router.put_orbit_state(form_data=form, user=user))
    assert saved["state"]["tank"]["astrofox"]["count"] == 1
    assert saved["state"]["fleet"]["theme"] == "amber"
    reloaded = asyncio.run(hermes_router.get_orbit_state(user=user))
    assert reloaded["state"]["tank"]["astrofox"]["bestCm"] == 55.2

