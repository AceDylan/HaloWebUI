"""scripts/ci_scope.py: which checks a branch needs. What it cannot place runs everything."""

import importlib.util
import subprocess
from pathlib import Path

import pytest

SPEC = importlib.util.spec_from_file_location("ci_scope", Path(__file__).resolve().parents[1] / "ci_scope.py")
scope = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(scope)

UNIT = "backend/open_webui/test/unit"
FILES = {
    "src/lib/util.ts": "export const a = 1;",
    "src/lib/Card.svelte": "<script lang=\"ts\">\n\timport { a } from '$lib/util';\n</script>",
    "src/lib/Page.svelte": "<script>\n\timport Card from './Card.svelte';\n</script>",
    "src/lib/i18n.ts": "export const load = (l) => import(`./locales/${l}/t.json`);",
    "src/lib/locales/zh/t.json": "{}",
    "src/lib/util.test.ts": "import { a } from './util';",
    "src/lib/i18n.test.ts": "import { load } from './i18n';",
    "src/lib/other.test.ts": "import { b } from './other';",
    "src/lib/source.test.ts": "import { readFileSync } from 'node:fs';",
    "src/lib/Page.mount-test.ts": "const { default: Page } = await import('./Page.svelte');",
    "backend/open_webui/__init__.py": "",
    "backend/open_webui/utils/__init__.py": "",
    "backend/open_webui/utils/low.py": "x = 1",
    "backend/open_webui/utils/mid.py": "from open_webui.utils.low import x",
    "backend/open_webui/utils/late.py": "def f():\n    from open_webui.utils import low\n    return low.x",
    "backend/open_webui/utils/far.py": "def f():\n    from open_webui.utils.late import f",
    f"{UNIT}/test_mid.py": "from open_webui.utils import mid",
    f"{UNIT}/test_late.py": "def test():\n    from open_webui.utils.late import f",
    f"{UNIT}/test_far.py": "import open_webui.utils.far",
    f"{UNIT}/test_patch.py": 'def test(monkeypatch):\n    monkeypatch.setattr("open_webui.utils.low.x", 2)',
    f"{UNIT}/test_reads.py": "from pathlib import Path\nSRC = Path(__file__).read_text()",
    f"{UNIT}/test_agent_teams.py": "",
}


@pytest.fixture(autouse=True)
def tree(tmp_path, monkeypatch):
    for name, text in FILES.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    monkeypatch.setattr(scope, "ROOT", tmp_path)
    return tmp_path


def decide(*changed):
    out = scope.decide(list(changed), list(FILES))
    names = [Path(p).name for key in ("frontend_unit", "frontend_mount", "backend_tests") for p in out[key]]
    return (out["frontend"], out["backend"], out["plugin"]), names


def test_documentation_runs_nothing():
    assert decide("docs/a.md", "AGENTS.md", "integrations/hermes-plugin/halowebui-teams/README.md") == (("skip", "skip", False), [])


def test_the_front_end_runs_what_imports_it_and_what_reads_sources():
    kinds, names = decide("src/lib/util.ts")
    assert kinds == ("scoped", "skip", False)
    assert names == ["source.test.ts", "util.test.ts", "Page.mount-test.ts"]
    assert decide("src/lib/locales/zh/t.json")[1] == ["i18n.test.ts", "source.test.ts"]
    assert decide("src/lib/other.test.ts")[1] == ["other.test.ts", "source.test.ts"]  # a changed test runs


def test_a_deleted_file_still_reaches_who_imported_it(tree):
    (tree / "src/lib/Card.svelte").unlink()
    assert "Page.mount-test.ts" in decide("src/lib/Card.svelte")[1]
    (tree / "src/lib/util.test.ts").unlink()
    assert "util.test.ts" not in decide("src/lib/util.test.ts")[1]  # nothing left to run


def test_the_back_end_follows_imports_and_one_call_deep():
    kinds, names = decide("backend/open_webui/utils/low.py")
    assert kinds == ("skip", "scoped", False)
    assert names == ["test_late.py", "test_mid.py", "test_patch.py", "test_reads.py"]


def test_the_plugin_runs_its_own_tests_and_those_of_its_interface():
    assert decide("integrations/hermes-plugin/halowebui-teams/lead.py") == (("skip", "scoped", True), ["test_agent_teams.py"])


@pytest.mark.parametrize("file", [
    "src/routes/auth/+page.svelte", "src/routes/+layout.svelte", "src/lib/apis/auths/index.ts",
    "backend/open_webui/routers/auths.py", "backend/open_webui/utils/access_control.py",
    "backend/open_webui/models/chats.py", "backend/open_webui/migrations/versions/a.py", "backend/open_webui/internal/db.py",
    "backend/open_webui/test/conftest.py", "backend/requirements/base.txt", "package-lock.json", "package.json",
    "vite.config.ts", ".github/workflows/branch-checks.yml", "scripts/ci_scope.py", "Dockerfile", "static/x.png",
    "CHANGELOG.md", "src/lib/worker.wasm", "integrations/hermes-runner/install.sh", "something/new.txt",
])
def test_what_is_sensitive_or_unknown_runs_everything(file):
    assert decide("docs/a.md", "src/lib/util.ts", file)[0] == ("full", "full", True)
    assert decide()[0] == ("full", "full", True)


def test_real_sensitive_paths_are_still_there():
    """A renamed file must not quietly leave the list."""
    root = Path(__file__).resolve().parents[2]
    for file in ("backend/open_webui/utils/auth.py", "backend/open_webui/utils/access_control.py", "backend/open_webui/routers/auths.py",
                 "backend/open_webui/models/users.py", "backend/open_webui/internal/db.py", "src/lib/apis/auths/index.ts",
                 "src/routes/auth/+page.svelte"):
        assert (root / file).is_file() and scope.SENSITIVE.fullmatch(file), file


def _output(tmp_path, monkeypatch, argv):
    target = tmp_path / "out.txt"
    target.unlink(missing_ok=True)
    monkeypatch.setenv("GITHUB_OUTPUT", str(target))
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    assert scope.main(argv) == 0
    return target.read_text()


def test_the_branch_is_compared_with_its_base(tree, tmp_path, monkeypatch):
    def git(*args):
        subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=tree, check=True, capture_output=True)

    git("init", "-b", "main")
    git("add", ".")
    git("commit", "-m", "base")
    assert "frontend=full\nbackend=full" in _output(tmp_path, monkeypatch, ["--base", "main"])  # main itself
    git("checkout", "-b", "work")
    (tree / "src/lib/util.ts").write_text("export const a = 2;")
    git("commit", "-am", "change")
    text = _output(tmp_path, monkeypatch, ["--base", "main"])
    assert "frontend=scoped\nbackend=skip\nplugin=false\n" in text
    assert "frontend_unit<<__LIST__\nsrc/lib/source.test.ts\nsrc/lib/util.test.ts\n__LIST__\n" in text
    assert "frontend=full\nbackend=full" in _output(tmp_path, monkeypatch, ["--base", "main", "--full"])
    # anything going wrong: everything
    assert "frontend=full\nbackend=full" in _output(tmp_path, monkeypatch, ["--base", "no-such-ref"])
