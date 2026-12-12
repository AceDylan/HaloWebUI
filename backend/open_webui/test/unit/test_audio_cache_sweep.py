"""Old read-aloud clips and voice recordings are cleared; recent or replayed ones stay."""

import os

from open_webui.utils.audio_cache_sweep import sweep

DAY = 86400


def test_only_files_older_than_the_limit_go(tmp_path):
    speech, recordings = tmp_path / "speech", tmp_path / "transcriptions"
    speech.mkdir()
    recordings.mkdir()
    now = 1_000 * DAY
    old_clip, new_clip, old_rec = speech / "a.mp3", speech / "b.mp3", recordings / "c.webm"
    for path, age in ((old_clip, 31), (new_clip, 5), (old_rec, 40)):
        path.write_bytes(b"x" * 10)
        os.utime(path, (now - age * DAY, now - age * DAY))
    (speech / "sub").mkdir()  # never a directory

    assert sweep([speech, recordings, tmp_path / "missing"], max_age_days=30, now=now) == (2, 20)
    assert sorted(p.name for p in speech.iterdir()) == ["b.mp3", "sub"]
    assert list(recordings.iterdir()) == []


def test_zero_days_disables_the_sweep(tmp_path):
    clip = tmp_path / "a.mp3"
    clip.write_bytes(b"x")
    os.utime(clip, (0, 0))
    assert sweep([tmp_path], max_age_days=0) == (0, 0)
    assert clip.exists()
