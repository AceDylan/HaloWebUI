"""Cross-device Halo Orbit save (utils/orbit_state.py)."""

import json

import pytest

from open_webui.utils import orbit_state

NOW = 1_798_728_000


@pytest.fixture(autouse=True)
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(orbit_state, "DATA_DIR", tmp_path)
    monkeypatch.setattr(orbit_state.time, "time", lambda: NOW)
    return tmp_path


def test_a_new_user_is_empty_and_users_are_isolated():
    assert orbit_state.get_user_state("alice") == orbit_state.empty_state()
    orbit_state.update_user_state("alice", {"n": {"coin.in": 50}})
    assert orbit_state.get_user_state("bob") == orbit_state.empty_state()
    assert orbit_state.get_user_state("alice")["n"] == {"coin.in": 50}


def test_two_devices_never_wipe_each_other():
    phone = {
        "n": {"coin.in": 300, "fish.bluefin": 4, "cm.bluefin": 41.8},
        "lo": {"jig.24": 95},
        "own": ["zone.1"],
        "day": {"2027-01-01": {"fish": 3}},
        "pref": {"pilot": 0, "mute": True},
        "at": (NOW - 60) * 1000,
    }
    desk = {
        "n": {"coin.in": 120, "coin.out": 80, "fish.manta": 1},
        "lo": {"jig.24": 80, "jig.48": 400},
        "own": ["badge.a"],
        "day": {"2027-01-01": {"fish": 1, "run": 1}},
        "pref": {"pilot": 2},
        "at": (NOW - 5) * 1000,
    }
    first = orbit_state.merge_state(phone, desk)
    second = orbit_state.merge_state(desk, phone)
    assert first == second
    assert first["n"] == {"coin.in": 300, "fish.bluefin": 4, "cm.bluefin": 41.8, "coin.out": 80, "fish.manta": 1}
    assert first["lo"] == {"jig.24": 80, "jig.48": 400}
    assert first["own"] == ["badge.a", "zone.1"]
    assert first["day"] == {"2027-01-01": {"fish": 3, "run": 1}}
    assert first["pref"] == {"pilot": 2, "mute": True}


def test_only_plain_numbers_and_names_are_kept():
    state = orbit_state.update_user_state(
        "alice",
        {
            "n": {"ok": 1, "../x": 5, "neg": -1, "nan": float("nan"), "text": "9", "yes": True, "huge": 1e20},
            "own": ["fine", "<b>", 7],
            "day": {"2027-01-01": {"a": 1}, "yesterday": {"a": 1}, "2027-01-02": "x"},
            "pref": {"name": "x" * 500, "list": [1]},
            "tank": {"bluefin": {"count": 99}},
        },
    )
    assert state["n"] == {"ok": 1}
    assert state["own"] == ["fine"]
    assert state["day"] == {"2027-01-01": {"a": 1}}
    assert state["pref"] == {"name": "x" * orbit_state.MAX_TEXT}
    assert "tank" not in state


def test_days_and_the_clock_are_bounded():
    days = {f"2026-12-{day:02d}": {"a": day} for day in range(1, 31)}
    state = orbit_state.update_user_state("alice", {"day": days, "pref": {"a": 1}, "at": (NOW + 10**6) * 1000})
    assert len(state["day"]) == orbit_state.DAYS_KEEP
    assert min(state["day"]) == "2026-12-17"
    assert state["at"] == NOW * 1000 + 60_000
    later = orbit_state.update_user_state("alice", {"pref": {"a": 2}, "at": (NOW + 120) * 1000})
    assert later["pref"] == {"a": 2}


def test_the_old_aquarium_is_carried_over_and_kept(data_dir):
    path = data_dir / orbit_state.FILE
    legacy = {
        "tank": {"bluefin": {"count": 10, "bestCm": 41.8, "firstAt": NOW}, "manta": {"count": 1, "bestCm": 129.5, "firstAt": NOW}},
        "treasure": {"clears": 2},
    }
    path.write_text(json.dumps({"users": {"alice": legacy}}), encoding="utf-8")
    expected = {"fish.bluefin": 10, "cm.bluefin": 41.8, "fish.manta": 1, "cm.manta": 129.5, "treasure.old": 2}
    assert orbit_state.get_user_state("alice")["n"] == expected
    orbit_state.update_user_state("alice", {"n": {"fish.bluefin": 11}})
    assert orbit_state.get_user_state("alice")["n"] == {**expected, "fish.bluefin": 11}
    assert json.loads(path.read_text(encoding="utf-8"))["users"]["alice"] == legacy


def test_a_damaged_file_is_set_aside(data_dir):
    path = data_dir / orbit_state.FILE
    path.write_text("{oops", encoding="utf-8")
    assert orbit_state.get_user_state("alice") == orbit_state.empty_state()
    assert (data_dir / f"{orbit_state.FILE}.bad-{NOW}").read_text(encoding="utf-8") == "{oops"


def test_what_is_laid_out_by_hand_goes_to_the_later_hand_one_by_one():
    phone = {"doc": {"base": {"v": "dock@1.1", "at": 5}, "ship": {"v": "old", "at": 9}}}
    desk = {"doc": {"base": {"v": "dock@2.2", "at": 8}, "ship": {"v": "older", "at": 3}}}
    first = orbit_state.merge_state(phone, desk)
    assert first == orbit_state.merge_state(desk, phone)
    assert {key: row["v"] for key, row in first["doc"].items()} == {"base": "dock@2.2", "ship": "old"}


def test_every_play_that_keeps_something_has_room_for_it():
    # 22 of them write one today, and one wears, chooses and turns down some 60 things
    docs = {f"play.{i}": {"v": "x", "at": 1} for i in range(30)}
    prefs = {f"pref.{i}": i + 1 for i in range(90)}
    kept = orbit_state.update_user_state("alice", {"doc": docs, "pref": prefs, "at": 1})
    assert kept["doc"] == docs
    assert kept["pref"] == prefs


def test_a_layout_is_kept_whole_or_not_at_all():
    rows = {
        "fine": {"v": "a", "at": 1},
        "long": {"v": "x" * (orbit_state.MAX_DOC_TEXT + 1), "at": 1},
        "ahead": {"v": "b", "at": (NOW + 10**6) * 1000},
        "bare": "text",
        "../up": {"v": "c", "at": 1},
    }
    assert orbit_state.update_user_state("alice", {"doc": rows})["doc"] == {
        "fine": {"v": "a", "at": 1},
        "ahead": {"v": "b", "at": NOW * 1000 + orbit_state.CLOCK_AHEAD_MS},
    }


CITY = {"tower": [12, 4, 1, 3, 2], "lab": [3, 0, 1, 0, 0]}


def _port(since, rate="858", **counts):
    doc = {"till": {"v": rate, "at": NOW * 1000}} if rate is not None else {}
    orbit_state.update_user_state("alice", {"n": {"coin.in": 500, "coin.out": 100, "base.at": since, **counts}, "doc": doc})


def test_the_till_and_the_gifts_are_taken_once():
    _port(NOW - 5 * 3600, **{"gift.tower": 10, "gift.lab": 3, "base.n": 4})
    got = orbit_state.collect("alice", CITY, 480)
    assert (got["coins"], got["gifts"]) == (5 * 858 + 2 * 30, 2)
    kept = orbit_state.get_user_state("alice")
    assert got["state"] == kept
    assert kept["n"] == {"coin.in": 500 + 4350, "coin.out": 100, "base.at": NOW, "base.n": 5, "gift.tower": 12, "gift.lab": 3}
    # the day is the one on the clock of the one who asks: 1_798_728_000 is 14:40 UTC, 22:40 in Shanghai
    assert kept["day"] == {"2026-12-31": {"base": 1}}
    assert orbit_state.collect("alice", CITY, 480) == {"coins": 0, "gifts": 0, "state": kept}


def test_the_day_follows_the_clock_of_the_one_who_asks():
    _port(NOW - 3600)
    assert orbit_state.collect("alice", None, 14 * 60)["state"]["day"] == {"2027-01-01": {"base": 1}}


@pytest.mark.parametrize(
    "since, rate, coins",
    [
        (NOW - 12 * 3600, "858", 12 * 858),
        (NOW - 90 * 3600, "858", 12 * 858),  # it holds no more than twelve hours
        (NOW - 1, "858", 0),
        (NOW + 500, "858", 0),  # emptied on a device whose clock runs ahead
        (NOW - 3600, None, 0),  # the page has not written the rate down yet
        (NOW - 3600, "7e3", 0),
        (0, "858", 0),
    ],
)
def test_what_lies_in_the_till(since, rate, coins):
    _port(since, rate)
    before = orbit_state.get_user_state("alice")
    got = orbit_state.collect("alice", None)
    assert (got["coins"], got["gifts"]) == (coins, 0)
    if not coins:
        assert got["state"] == before == orbit_state.get_user_state("alice")


def test_gifts_alone_leave_the_till_running():
    _port(NOW - 2, "0")
    got = orbit_state.collect("alice", CITY)
    assert (got["coins"], got["gifts"]) == (15 * 30, 15)
    assert got["state"]["n"]["base.at"] == NOW - 2
    assert got["state"]["day"] == {}


def test_a_device_that_still_has_the_old_save_cannot_take_it_back():
    _port(NOW - 3600)
    old = orbit_state.get_user_state("alice")
    got = orbit_state.collect("alice", None)
    assert orbit_state.update_user_state("alice", old) == got["state"]
    assert orbit_state.collect("", CITY) == {"coins": 0, "gifts": 0, "state": orbit_state.empty_state()}
