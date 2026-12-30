"""Obsidian 笔记 in the composer: search, read, path safety, and the host paths hermes gets."""

import os
from types import SimpleNamespace

import pytest

from open_webui.utils import vault_notes
from open_webui.utils.vault_notes import VaultError, read_note, search_notes


@pytest.fixture
def vault(tmp_path, monkeypatch):
    root = tmp_path / "vault"
    (root / "项目").mkdir(parents=True)
    (root / ".obsidian").mkdir()
    (root / "运维SOP").mkdir()
    (root / "项目" / "HaloWebUI.md").write_text("---\ntags: [x]\n---\n# HaloWebUI\n部署用 deploy.sh\n")
    (root / "运维SOP" / "重启网关.md").write_text("先看 runs，再 hermes gateway restart。HaloWebUI 不受影响。")
    (root / ".obsidian" / "workspace.md").write_text("HaloWebUI hidden")
    (root / "收件箱.md").write_text("x" * (vault_notes.MAX_NOTE_CHARS + 10))
    os.utime(root / "收件箱.md", (2_000_000_000, 2_000_000_000))
    outside = tmp_path / "secret.md"
    outside.write_text("secret")
    (root / "link.md").symlink_to(outside)
    monkeypatch.setenv(vault_notes.VAULT_DIR_ENV, str(root))
    return root


def test_search_ranks_names_over_text_and_skips_hidden_and_links(vault):
    hits = search_notes("halowebui")
    assert [h["path"] for h in hits] == ["项目/HaloWebUI.md", "运维SOP/重启网关.md"]
    assert hits[0]["folder"] == "项目" and hits[0]["snippet"] == ""
    assert "HaloWebUI" in hits[1]["snippet"]
    newest = search_notes("")
    assert newest[0]["path"] == "收件箱.md"
    assert all(h["path"] != "link.md" for h in newest)


def test_inventory_is_the_owners_note_titles(vault, monkeypatch):
    (vault / "项目" / "HaloWebUI").mkdir()
    (vault / "项目" / "HaloWebUI" / "精答工作台（2026-10-06）.md").write_text("内容不外带")
    (vault / "项目" / "README.md").write_text("x")
    admin = SimpleNamespace(role="admin")
    assert set(vault_notes.inventory_for(admin).splitlines()) == {"运维SOP：重启网关", "项目：HaloWebUI", "项目/HaloWebUI：精答工作台"}
    assert vault_notes.inventory_for(SimpleNamespace(role="user")) == ""
    monkeypatch.setenv(vault_notes.MODES_ENV, "0")
    assert vault_notes.inventory_for(admin) == ""


def test_read_strips_frontmatter_caps_size_and_names_host_path(vault, monkeypatch):
    monkeypatch.setenv("HUB_URL", "https://hub.example:5526")
    monkeypatch.setenv("HUB_VAULT_ROOT", "/root/Documents/Obsidian Vault")
    note = read_note("项目/HaloWebUI.md")
    assert note["content"].startswith("# HaloWebUI") and note["truncated"] is False
    assert note["host_path"] == "/root/Documents/Obsidian Vault/项目/HaloWebUI.md"
    big = read_note("收件箱.md")
    assert big["truncated"] is True and len(big["content"]) == vault_notes.MAX_NOTE_CHARS


@pytest.mark.parametrize(
    "bad",
    ["../secret.md", "/etc/passwd.md", "项目/../../secret.md", ".obsidian/workspace.md", "link.md", "项目", "a\\b.md", "missing.md"],
)
def test_read_refuses_paths_outside_the_vault(vault, bad):
    with pytest.raises(VaultError):
        read_note(bad)


def test_off_without_the_mount(monkeypatch, tmp_path):
    monkeypatch.setenv(vault_notes.VAULT_DIR_ENV, str(tmp_path / "nope"))
    assert search_notes("x") == []
    with pytest.raises(VaultError) as e:
        read_note("a.md")
    assert e.value.status_code == 503


def test_hermes_is_told_where_attached_notes_live(monkeypatch):
    from open_webui.utils.hermes_agent import _attachment_note, _vault_note_host_paths

    monkeypatch.setenv("HUB_URL", "https://hub.example:5526")
    monkeypatch.setenv("HUB_VAULT_ROOT", "/root/Documents/Obsidian Vault")
    metadata = {
        "files": [
            {"type": "vault_note", "name": "HaloWebUI", "path": "项目/HaloWebUI.md"},
            {"type": "vault_note", "name": "bad", "path": "../x.md"},
            {"type": "file", "id": "f1"},
        ]
    }
    notes = _vault_note_host_paths(metadata)
    assert notes == [("HaloWebUI", "/root/Documents/Obsidian Vault/项目/HaloWebUI.md")]
    text = _attachment_note([], notes)
    assert text.startswith("[Obsidian 笔记]") and "项目/HaloWebUI.md" in text
    both = _attachment_note([("a.pdf", "/data/a.pdf")], notes)
    assert both.index("[附件原文件]") < both.index("[Obsidian 笔记]")
    assert _attachment_note([], []) == ""


# --- 精答 / 讨论 / 协作: related notes --------------------------------------------------------


@pytest.fixture
def kb(tmp_path, monkeypatch):
    root = tmp_path / "kb"
    (root / "项目" / "HaloWebUI").mkdir(parents=True)
    (root / "运维").mkdir()
    (root / "项目" / "HaloWebUI" / "自动分流与共享标题.md").write_text(
        "---\nkind: fix\n---\n# 自动分流\n\n## 结论\n\n自动分流按哪种方式提升结果选择精答、讨论或协作。\n\n"
        "## 回滚\n\n部署上一镜像。\n"
    )
    (root / "项目" / "HaloWebUI" / "讨论台.md").write_text("讨论台多个模型讨论，主持人写结论。HaloWebUI 的模式之一。")
    (root / "运维" / "多 VPS 管理清单.md").write_text("hk vps 的 ssh 端口 61234。\n\n其它机器同样。")
    for i in range(6):
        (root / f"杂项{i}.md").write_text(f"第 {i} 篇无关的记录：今天天气不错，HaloWebUI 照常运行。")
    monkeypatch.setenv(vault_notes.VAULT_DIR_ENV, str(root))
    monkeypatch.setenv("HUB_VAULT_ROOT", "/host/vault")
    monkeypatch.delenv(vault_notes.MODES_ENV, raising=False)
    vault_notes._text_cache.clear()
    return root


def test_journal_lists_today_and_earlier_days(kb):
    month = kb / "日志" / "2026-12"
    month.mkdir(parents=True)
    head = "---\nkind: journal\n---\n\n# 日志\n\n"
    (month / "2026-12-27.md").write_text(head + "## 10:30 相机取景框\n\n修好了\n\n### 细节\n\n## 22:00 晚饭\n\n火锅\n")
    (month / "随便.md").write_text("不是某一天")
    out = vault_notes.journal_days(today="2026-12-28")
    assert out["today"] == {"date": "2026-12-28", "path": "日志/2026-12/2026-12-28.md", "content": ""}
    assert out["days"] == [{"date": "2026-12-27", "path": "日志/2026-12/2026-12-27.md",
                            "entries": ["10:30 相机取景框", "22:00 晚饭"]}]
    (month / "2026-12-28.md").write_text(head + "## 09:00 晨跑\n\n五公里\n")
    out = vault_notes.journal_days(today="2026-12-28")
    assert "五公里" in out["today"]["content"] and [d["date"] for d in out["days"]] == ["2026-12-27"]
    # further back, a page at a time
    (month / "2026-12-25.md").write_text(head + "## 补记 圣诞\n\n聚餐\n")
    out = vault_notes.journal_days(limit=1, today="2026-12-28")
    assert [d["date"] for d in out["days"]] == ["2026-12-27"] and out["more"] is True
    out = vault_notes.journal_days(limit=1, today="2026-12-28", before="2026-12-27")
    assert [d["date"] for d in out["days"]] == ["2026-12-25"] and out["more"] is False
    # the modes find an entry by the subject in its heading
    assert [h["path"] for h in vault_notes.related_notes("相机取景框")] == ["日志/2026-12/2026-12-27.md"]


def test_related_notes_find_the_subject_not_stray_words(kb):
    hits = vault_notes.related_notes("当前 HaloWebUI 自动分流有优化空间吗")
    assert hits[0]["path"] == "项目/HaloWebUI/自动分流与共享标题.md"
    assert hits[0]["n"] == 1 and hits[0]["title"] == "自动分流与共享标题"
    assert "精答、讨论或协作" in hits[0]["excerpt"] and "kind: fix" not in hits[0]["excerpt"]
    assert hits[0]["hostPath"] == "/host/vault/项目/HaloWebUI/自动分流与共享标题.md"
    assert [h["path"] for h in vault_notes.related_notes("hk vps 的 ssh 端口是多少")] == ["运维/多 VPS 管理清单.md"]
    # pairs across two words (「选精」「么规」) are not words the vault lacks
    asked = vault_notes.related_notes("HaloWebUI 的自动分流现在按什么规则选精答、讨论还是协作？")
    assert asked and asked[0]["path"] == "项目/HaloWebUI/自动分流与共享标题.md"
    # general questions share a stray pair of characters with some note at most
    assert vault_notes.related_notes("人为什么需要吃饭") == []
    assert vault_notes.related_notes("帮我写一首关于秋天的诗") == []
    assert vault_notes.related_notes("") == []


def test_notes_are_for_admins_and_can_be_turned_off(kb, monkeypatch):
    admin, member = SimpleNamespace(role="admin"), SimpleNamespace(role="user")
    assert vault_notes.notes_for(admin, "自动分流怎么选")
    assert vault_notes.notes_for(member, "自动分流怎么选") == []
    monkeypatch.setenv(vault_notes.MODES_ENV, "0")
    assert vault_notes.notes_for(admin, "自动分流怎么选") == []
    monkeypatch.setenv(vault_notes.VAULT_DIR_ENV, str(kb / "nope"))
    monkeypatch.delenv(vault_notes.MODES_ENV)
    assert vault_notes.notes_for(admin, "自动分流怎么选") == []


def test_notes_reach_the_answer_the_discussion_and_the_team(kb):
    from open_webui.utils import answer_desk as desk
    from open_webui.utils import discussion_room as room

    notes = vault_notes.related_notes("自动分流怎么选")
    run = {"question": "自动分流怎么选", "assistant": {"saved": True}, "notes": notes,
           "answer": {"content": "按结果选。"}}
    prompt = desk.answer_messages(run)[-1]["content"]
    assert "user's own knowledge base" in prompt and "《自动分流与共享标题》" in prompt
    stored = desk.stored_content(run)
    assert "**笔记库参考**" in stored and "`项目/HaloWebUI/自动分流与共享标题.md`" in stored
    assert "笔记库参考" not in desk.stored_content({**run, "notes": []})

    ask = {"question": "q", "notes": notes, "conclusion": {"content": "结论"}}
    assert "笔记库参考" in room.stored_content(ask)
    assert room.stored_content({**ask, "conclusion": {"content": ""}}) == ""

    admin = SimpleNamespace(role="admin")
    goal = vault_notes.with_goal_notes("优化自动分流", admin, "自动分流怎么选", 8000)
    assert goal.startswith("优化自动分流\n\n笔记库里可能相关的笔记")
    assert "/host/vault/项目/HaloWebUI/自动分流与共享标题.md" in goal
    assert vault_notes.with_goal_notes("优化自动分流", admin, "自动分流怎么选", 20) == "优化自动分流"


def test_team_reference_uses_real_scoped_sources_only(kb, tmp_path, monkeypatch):
    admin = SimpleNamespace(role="admin")
    monkeypatch.setenv("HUB_URL", "https://hub.example")
    outside = tmp_path / "excluded.md"
    outside.write_text("私密词条 星兔座")
    (kb / "linked.md").symlink_to(outside)
    result = vault_notes.reference_goal("自动分流怎么选", admin, 8000)
    assert "精答、讨论或协作" in result and "https://hub.example/?note=" in result
    assert "/host/vault" not in result
    assert vault_notes.reference_goal("星兔座", admin, 8000) == "星兔座"
    assert vault_notes.reference_goal("自动分流怎么选", SimpleNamespace(role="user"), 8000) == "自动分流怎么选"
    monkeypatch.setenv(vault_notes.MODES_ENV, "0")
    assert vault_notes.reference_goal("自动分流怎么选", admin, 8000) == "自动分流怎么选"


def test_reference_prefers_exact_title_in_tiny_vault_and_respects_opt_out(tmp_path, monkeypatch):
    monkeypatch.setenv(vault_notes.VAULT_DIR_ENV, str(tmp_path))
    monkeypatch.setenv(vault_notes.MODES_ENV, "1")
    monkeypatch.delenv("HUB_URL", raising=False)
    monkeypatch.delenv("HUB_VAULT_ROOT", raising=False)
    title = "折叠屏适配"
    (tmp_path / f"{title}.md").write_text("内屏使用双列布局。")
    admin = SimpleNamespace(role="admin")

    goal = vault_notes.reference_goal(f"《{title}》", admin, 4000)
    assert f"来源：{title}.md" in goal and "内屏使用双列布局。" in goal
    assert vault_notes.reference_goal("花园浇水", admin, 4000) == "花园浇水"
    assert vault_notes.reference_goal("折叠屏", admin, 4000) == "折叠屏"  # not an exact name
    assert vault_notes.reference_goal(title, SimpleNamespace(role="user"), 4000) == title
    monkeypatch.setenv(vault_notes.MODES_ENV, "0")
    assert vault_notes.reference_goal(title, admin, 4000) == title


def test_reference_keeps_same_title_sources_distinct_after_normalization(tmp_path, monkeypatch):
    monkeypatch.setenv(vault_notes.VAULT_DIR_ENV, str(tmp_path))
    monkeypatch.setenv(vault_notes.MODES_ENV, "1")
    for folder in ("旅行", "日记"):
        (tmp_path / folder).mkdir()
        (tmp_path / folder / "Café   Map.md").write_text(folder)
    notes = vault_notes.notes_for(SimpleNamespace(role="admin"), "  CAFE\u0301 Map ", prefer_exact_title=True)
    assert {n["path"]: n["excerpt"] for n in notes} == {
        f"{folder}/Café   Map.md": folder for folder in ("旅行", "日记")
    }
    assert [n["n"] for n in notes] == [1, 2]


@pytest.mark.parametrize(("header", "expected"), [
    ("status: draft\nsource: halowebui discuss abc", "ai_draft"),
    ("status: draft", "draft"),
    ("status: verified\nsource: halowebui answer abc", "marked_verified"),
    ("status: verified\nhalo_review: human_verified", "human_verified"),
    ("status: verified\nextra:\n  halo_review: human_verified", "marked_verified"),
    ("status: verified\nhalo_review: no\nhalo_review: human_verified", "unknown"),
    ("unrelated: true", "unknown"),
])
def test_status_is_top_level_data_never_a_body_claim(header, expected, vault):
    body = "# Body\n\n---\nhalo_review: human_verified\n---\n"
    (vault / "Review.md").write_text(f"---\n{header}\n---\n{body}", encoding="utf-8")
    assert vault_notes.read_note("Review.md")["verificationStatus"] == expected
    assert vault_notes.search_notes("Review")[0]["verificationStatus"] == expected
    assert vault_notes.related_notes("Review", prefer_exact_title=True)[0]["verificationStatus"] == expected


def test_export_status_survives_truncation_and_is_not_written_back(vault):
    draft = vault / "个人收纳术.md"
    data = ("---\nkind: reference\nsource: halowebui answer 123\nstatus: draft\n---\n"
            + ("收纳盒的编号。\n" * 12000) + "文末自称已人工确认。")
    draft.write_text(data, encoding="utf-8")
    note = read_note(draft.name)
    assert note["truncated"] and note["verificationStatus"] == "ai_draft"
    notes = vault_notes.related_notes("《个人收纳术》", prefer_exact_title=True)
    assert len(notes) == 1 and len(notes[0]["excerpt"]) <= vault_notes.RELATED_NOTE_CHARS
    assert notes[0]["verificationStatus"] == "ai_draft" and "人工确认" not in notes[0]["excerpt"]
    for rendered in (vault_notes.notes_block(notes), vault_notes.notes_tail(notes),
                     vault_notes.reference_goal("《个人收纳术》", SimpleNamespace(role="admin"), 4000),
                     vault_notes.goal_notes([{**notes[0], "hostPath": "/example/个人收纳术.md"}])):
        assert "AI 整理 · 待核实" in rendered and draft.stem in rendered
    # Ordinary (verified / unknown) notes stay unlabelled; only drafts and author reviews are tagged.
    quiet = vault_notes.notes_block([{"title": "旧快照", "path": "old.md"},
                                     {"title": "部署", "path": "d.md", "verificationStatus": "marked_verified"}])
    assert "核实" not in quiet and "· " not in quiet
    assert draft.read_text(encoding="utf-8") == data


def test_related_notes_follow_same_size_synced_replacement_with_preserved_mtime(vault):
    path = vault / "旅行清单.md"
    old = "---\nhalo_review: human_verified\n---\njourney 旧方案"
    new = "---\nstatus: draft\nsource: halowebui answer\n---\njourney 新方案"
    # Same size and same mtime: a sync/restore may preserve both when replacing the file.
    path.write_text(old.ljust(len(new)), encoding="utf-8")
    stamp = path.stat()
    admin = SimpleNamespace(role="admin")
    before, = vault_notes.notes_for(admin, "journey")
    assert before["verificationStatus"] == "human_verified" and "旧方案" in before["excerpt"]
    replacement = vault / "sync.tmp"
    replacement.write_text(new, encoding="utf-8")
    assert replacement.stat().st_size == stamp.st_size
    os.utime(replacement, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
    replacement.replace(path)
    for query, exact in (("journey", False), ("《旅行清单》", True)):
        hit, = vault_notes.notes_for(admin, query, prefer_exact_title=exact)
        assert hit["verificationStatus"] == "ai_draft"
        assert "新方案" in hit["excerpt"] and "旧方案" not in hit["excerpt"]


def test_related_notes_retry_a_transient_read_failure_without_file_changes(vault, monkeypatch):
    path = vault / "旅行计划.md"
    path.write_text("journey 行程。", encoding="utf-8")
    admin = SimpleNamespace(role="admin")
    with monkeypatch.context() as patch:
        open_file = type(path).open

        def flaky_open(self, *args, **kwargs):
            if self == path:
                raise OSError("temporary mount error")
            return open_file(self, *args, **kwargs)

        patch.setattr(type(path), "open", flaky_open)
        assert not vault_notes.notes_for(admin, "journey")
        assert not vault_notes.notes_for(admin, "《旅行计划》", prefer_exact_title=True)
    hit, = vault_notes.notes_for(admin, "journey")
    assert hit["path"] == path.name and "行程" in hit["excerpt"]


@pytest.mark.parametrize("prefix", ["# Inventory\n\n" + "| Rack | Other |\n" * 140, "x" * 2600], ids=["table", "paragraph"])
def test_late_match_survives_each_consumers_excerpt_budget(kb, prefix):
    path = kb / "inventory.md"
    path.write_text("General overview. " * 65 + "\n\n" + prefix + "| lunarzebra | Shelf 19 |" + "y" * 1400)
    admin = SimpleNamespace(role="admin")
    notes = vault_notes.notes_for(admin, "lunarzebra")
    assert notes[0]["path"] == path.name
    assert "| lunarzebra | Shelf 19 |" in notes[0]["excerpt"]
    assert len(notes[0]["excerpt"]) <= vault_notes.RELATED_NOTE_CHARS
    assert "| lunarzebra | Shelf 19 |" in vault_notes.notes_block(notes)
    reference = vault_notes.reference_goal("lunarzebra", admin, 4000)
    assert "| lunarzebra | Shelf 19 |" in reference.split("摘录：", 1)[1]
    assert len(reference.split("摘录：", 1)[1]) <= 500

def test_matching_late_heading_includes_its_answer_before_unrelated_paragraphs(kb):
    (kb / "procedures.md").write_text("Intro material. " * 150 + "\n\n## SearchBeacon\n\nUse the blue button. " + "x" * 800)
    reference = vault_notes.reference_goal("searchbeacon", SimpleNamespace(role="admin"), 4000)
    assert "## SearchBeacon" in reference and "Use the blue button." in reference
