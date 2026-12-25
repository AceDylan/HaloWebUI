#!/usr/bin/env python3
"""Which checks a branch needs, from the files it changes (.github/workflows/branch-checks.yml).

The release (docker-image.yml, every push to main) always runs everything; this only shortens the
wait on a branch. One question decides each file: can this script tell which tests reach it?

* documentation            → nothing to run
* src/                     → the front-end tests that import it (however indirectly), type check, lint
* integrations/hermes-plugin/ → the plugin's offline tests and the back end's tests of that interface
* backend/open_webui/*.py  → the back-end tests that import it
* sign-in, permissions, the database, dependencies, configuration, scripts, workflows,
  and whatever is not listed here → everything

Tests that read source files instead of importing them run with every change on their side. When
anything goes wrong in here the answer is 「everything」.

  python3 scripts/ci_scope.py                        # this branch against origin/main
  python3 scripts/ci_scope.py --base <ref> [--full]  # --full: everything, whatever changed
  python3 scripts/ci_scope.py --files a b            # what a change of these files would run

With $GITHUB_OUTPUT set it writes: frontend / backend (full | scoped | skip), plugin (true | false) and
the lists frontend_unit, frontend_mount, backend_tests (one file per line, scoped only).
"""

from __future__ import annotations

import argparse
import ast
import os
import posixpath
import re
import subprocess
import sys
from collections import defaultdict
from pathlib import Path
from typing import Iterable

ROOT = Path(__file__).resolve().parent.parent

DOCS = re.compile(r"(docs/.*|(README|AGENTS|INSTALLATION|TROUBLESHOOTING)\.md|LICENSE|integrations/.*\.md)")
PLUGIN = re.compile(r"integrations/hermes-plugin/.*")
FRONTEND = re.compile(r"src/.*\.(ts|js|svelte|css|json)")
BACKEND = re.compile(r"backend/open_webui/.*\.py")
UNIT_DIR = "backend/open_webui/test/unit/"
BACKEND_TEST = re.compile(UNIT_DIR + r"(.*/)?test_[^/]*\.py")
# Wrong here costs more than a few minutes: who may do what, and what is stored.
SENSITIVE = re.compile(
    r"src/(hooks[^/]*|routes/(auth/.*|\+layout[^/]*)|lib/apis/(auths|users|groups)/.*)"
    r"|backend/open_webui/((models|migrations|internal|socket|storage)/.*"
    r"|(main|config|env|constants|functions|runtime_migrations|migration_runner)\.py"
    r"|routers/(auths|users|groups|configs|scim)\.py"
    r"|utils/(auth|access_control|oauth|totp|login_throttle|password_policy|session_revocation|encryption"
    r"|security_headers|file_resource_access|chat_db|data_management|user_connections|public_share)\.py)"
)
# The back end's side of the plugin's interface: called over HTTP, so no import leads there.
PLUGIN_INTERFACE = re.compile(r"test_.*(team|hermes|halowebui).*\.py")


class Graph:
    """file → the files it imports, among *files*."""

    def __init__(self, files: Iterable[str]):
        self.files = set(files)
        self.needs: dict[str, set[str]] = defaultdict(set)
        # imported inside a function: the back end does that to break cycles
        self.later: dict[str, set[str]] = defaultdict(set)

    def reaching(self, targets: set[str]) -> set[str]:
        """The targets and every file that imports one of them, however indirectly."""
        users: dict[str, set[str]] = defaultdict(set)
        for file, needed in self.needs.items():
            for one in needed:
                users[one].add(file)
        seen, todo = set(targets), list(targets)
        while todo:
            for user in users[todo.pop()] - seen:
                seen.add(user)
                todo.append(user)
        return seen


def read(file: str) -> str:
    try:
        return (ROOT / file).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return ""  # deleted by the change: it imports nothing, but others may still name it


# --- front end ---------------------------------------------------------------------------------------

IMPORT = re.compile(r"""(?:\bfrom\s*|\bimport\s*\(?\s*(?:/\*.*?\*/\s*)?|@import\s+)(['"`])([^'"`\n]+)\1""")
GLOB = re.compile(r"""import\.meta\.glob(?:<[^>]*>)?\(\s*\[?\s*['"`]([^'"`]+)""")
READS_FILES = re.compile(r"\b(readFileSync|readFile|readdirSync|createReadStream)\b")
SUFFIXES = ("", ".ts", ".js", ".svelte", "/index.ts", "/index.js")


def frontend_graph(files: Iterable[str]) -> Graph:
    graph = Graph(files)
    for file in graph.files:
        text = read(file)
        for spec in [m[1] for m in IMPORT.findall(text)] + GLOB.findall(text):
            path = spec.split("?")[0]
            if path.startswith("$lib"):
                path = "src/lib" + path[4:]
            elif path.startswith("/src/"):
                path = path[1:]
            elif path.startswith("."):
                path = posixpath.join(posixpath.dirname(file), path)
            else:
                continue  # a package
            open_end = re.search(r"\$\{|\*", path)
            if open_end:  # import(`./locales/${lang}.json`): any file that starts like that
                start = path[: open_end.start()]
                start = posixpath.normpath(start) + ("/" if start.endswith("/") else "")
                graph.needs[file] |= {f for f in graph.files if f.startswith(start)}
                continue
            path = posixpath.normpath(path)
            found = next((path + s for s in SUFFIXES if path + s in graph.files), None)
            if found is None and path.endswith(".js"):
                found = next((f for f in (path[:-3] + ".ts",) if f in graph.files), None)
            if found:
                graph.needs[file].add(found)
    return graph


def frontend_tests(graph: Graph, changed: set[str]) -> tuple[list[str], list[str]]:
    # A test (or its helper) that reads source files depends on more than it imports.
    readers = {f for f in graph.files if (".test." in f or ".mount-test." in f or "test-support" in f) and READS_FILES.search(read(f))}
    reached = graph.reaching(changed | readers)
    unit = sorted(f for f in reached if re.search(r"\.(test|spec)\.(ts|js)$", f) and (ROOT / f).exists())
    mount = sorted(f for f in reached if f.endswith(".mount-test.ts") and (ROOT / f).exists())
    return unit, mount


# --- back end ----------------------------------------------------------------------------------------

DOTTED = re.compile(r"open_webui(\.\w+)+")


def nodes(tree: ast.AST, later: bool = False) -> Iterable[tuple[ast.AST, bool]]:
    """Every node, and whether it only runs when a function is called."""
    for child in ast.iter_child_nodes(tree):
        inside = later or isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda))
        yield child, later
        yield from nodes(child, inside)


def backend_graph(files: Iterable[str]) -> Graph:
    graph = Graph(files)
    modules = {}
    for file in graph.files:
        name = file.removeprefix("backend/").removesuffix(".py").replace("/", ".")
        modules[name.removesuffix(".__init__")] = file

    def add(user: str, dotted: str, later: bool) -> None:
        parts = dotted.split(".")
        for end in range(1, len(parts) + 1):  # importing a.b.c runs a and a.b as well
            if target := modules.get(".".join(parts[:end])):
                (graph.later if later else graph.needs)[user].add(target)

    for file in graph.files:
        package = file.removeprefix("backend/").split("/")[:-1]
        text = read(file)
        try:
            tree = ast.parse(text)
        except SyntaxError:
            raise ValueError(f"cannot read {file}") from None
        is_test = "/test/" in file  # a test's own functions are what runs
        for node, inside in nodes(tree):
            later = inside and not is_test
            if isinstance(node, ast.Import):
                for alias in node.names:
                    add(file, alias.name, later)
            elif isinstance(node, ast.ImportFrom):
                base = package[: len(package) - node.level + 1] if node.level else []
                module = ".".join([*base, *([node.module] if node.module else [])])
                for alias in node.names:
                    add(file, f"{module}.{alias.name}", later)
            elif isinstance(node, ast.Constant) and isinstance(node.value, str) and DOTTED.fullmatch(node.value):
                add(file, node.value, later)  # monkeypatch.setattr("open_webui.models.users.Users…"), import_module(…)
    return graph


def backend_tests(graph: Graph, changed: set[str], plugin: bool) -> list[str]:
    """Imports at the top of a module are followed all the way; one inside a function is followed from the
    changed file only. Following those too, any change would reach every test — the release's full run
    is what covers the rest."""
    tests = {f for f in graph.files if BACKEND_TEST.fullmatch(f) and (ROOT / f).exists()}
    picked = set()
    if changed:
        callers = {user for user, needed in graph.later.items() if needed & changed}
        picked |= graph.reaching(changed | callers) & tests
        picked |= {f for f in tests if "__file__" in (text := read(f)) and ".read_text(" in text}
    if plugin:
        picked |= {f for f in tests if PLUGIN_INTERFACE.fullmatch(posixpath.basename(f)) or "hermes-plugin" in read(f)}
    return sorted(picked)


# --- deciding ----------------------------------------------------------------------------------------

def everything(reason: str) -> dict:
    return {"frontend": "full", "backend": "full", "plugin": True, "reason": reason,
            "frontend_unit": [], "frontend_mount": [], "backend_tests": []}


def decide(changed: list[str], tracked: list[str]) -> dict:
    """What to run for *changed* (deleted files included); *tracked* are the files there are now."""
    if not changed:
        return everything("no changed files found")
    front, back, plugin = set(), set(), False
    for file in changed:
        if SENSITIVE.fullmatch(file):
            return everything(f"{file}: sign-in, permissions or stored data")
        if DOCS.fullmatch(file):
            continue
        if PLUGIN.fullmatch(file):
            plugin = True
        elif FRONTEND.fullmatch(file):
            front.add(file)
        elif BACKEND.fullmatch(file) and (not file.startswith("backend/open_webui/test/") or BACKEND_TEST.fullmatch(file)):
            back.add(file)
        else:
            return everything(f"{file}: no rule says which tests reach it")
    known = {*tracked, *changed}
    out = {"frontend": "skip", "backend": "skip", "plugin": plugin, "reason": "documentation only",
           "frontend_unit": [], "frontend_mount": [], "backend_tests": []}
    if front:
        graph = frontend_graph(f for f in known if FRONTEND.fullmatch(f))
        out["frontend"] = "scoped"
        out["frontend_unit"], out["frontend_mount"] = frontend_tests(graph, front)
    if back or plugin:
        graph = backend_graph(f for f in known if BACKEND.fullmatch(f))
        out["backend"] = "scoped"
        out["backend_tests"] = backend_tests(graph, back, plugin)
    if front or back or plugin:
        out["reason"] = " + ".join(filter(None, ["src/" if front else "", "backend/" if back else "", "the Hermes plugin" if plugin else ""]))
    return out


def git(*args: str) -> list[str]:
    done = subprocess.run(["git", "-c", "core.quotePath=false", *args], cwd=ROOT, capture_output=True, text=True, check=True)
    return [line for line in done.stdout.splitlines() if line]


def changed_since(base: str) -> list[str]:
    if git("rev-parse", base) == git("rev-parse", "HEAD"):
        return []  # the default branch itself: everything
    return git("diff", "--name-only", "--no-renames", f"{base}...HEAD")


def report(out: dict, changed: list[str]) -> str:
    def part(kind: str, tests: int) -> str:
        return f"{kind} ({tests} test files)" if kind == "scoped" else kind

    return "\n".join([
        f"Checks for {len(changed)} changed file(s) — {out['reason']}", "",
        f"- frontend: {part(out['frontend'], len(out['frontend_unit']) + len(out['frontend_mount']))}",
        f"- backend: {part(out['backend'], len(out['backend_tests']))}",
        f"- plugin and release scripts: {'yes' if out['plugin'] else 'no'}", ""])


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Which checks a branch needs.")
    parser.add_argument("--base", default="origin/main")
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--files", nargs="+")
    args = parser.parse_args(argv)
    changed: list[str] = []
    try:
        changed = args.files or changed_since(args.base)
        out = everything("asked for") if args.full else decide(changed, git("ls-files"))
    except Exception as exc:  # noqa: BLE001 — never fewer checks because this script broke
        out = everything(f"could not tell ({type(exc).__name__}: {str(exc)[:200]})")
    text = report(out, changed)
    print(text)
    if target := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(target, "a", encoding="utf-8") as handle:
            handle.write(text)
    if target := os.environ.get("GITHUB_OUTPUT"):
        with open(target, "a", encoding="utf-8") as handle:
            for key in ("frontend", "backend"):
                handle.write(f"{key}={out[key]}\n")
            handle.write(f"plugin={'true' if out['plugin'] else 'false'}\n")
            for key in ("frontend_unit", "frontend_mount", "backend_tests"):
                handle.write(f"{key}<<__LIST__\n" + "".join(f"{name}\n" for name in out[key]) + "__LIST__\n")
    else:
        for key in ("frontend_unit", "frontend_mount", "backend_tests"):
            for name in out[key]:
                print(f"  {name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
