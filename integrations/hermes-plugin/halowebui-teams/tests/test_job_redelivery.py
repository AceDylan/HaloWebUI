import hashlib
from datetime import datetime, timedelta

import pytest
from halowebui_teams.job_redelivery import send_once
from halowebui_teams.teams import TeamError


def test_resend_private_prompt_once_and_refuse_ambiguous(tmp_path):
    job = dict(id="abcd", deliver="telegram:123", last_run_at="now", last_delivery_error="403 forbidden")
    path = tmp_path / "a.md"
    content = "# Cron Job: test\n\n**Job ID:** abcd\n## Prompt\n\nprivate\n\n## Response\n\nanswer\n"
    path.write_text(content)
    now = datetime.now()
    execution = dict(status="completed", delivery_outcome="failed",
                     started_at=(now-timedelta(seconds=20)).isoformat(), finished_at=now.isoformat())
    data = dict(name=path.name, digest=hashlib.sha256(content.encode()).hexdigest(),
                last_run_at="now", deliver="telegram:123")
    sent = []
    def attempt(record, args):
        return send_once(tmp_path, record, execution, args, lambda j, text: sent.append(text))
    for change in (dict(last_delivery_error="timeout"), dict(last_delivery_queued=True), dict(deliver="telegram:456")):
        with pytest.raises(TeamError):
            attempt({**job, **change}, data)
    with pytest.raises(TeamError):
        attempt(job, {**data, "digest": "wrong"})
    assert attempt(job, data)["sent"]
    assert attempt(job, data)["existing"]
    assert sent == ["answer"]
