"""Bring the 灵感库 (utils/image_inspiration.py) onto this server, update it, or take it off.

    docker exec halowebui python -m open_webui.utils.image_inspiration_import --check
    docker exec halowebui python -m open_webui.utils.image_inspiration_import
    docker exec halowebui python -m open_webui.utils.image_inspiration_import --latest
    docker exec halowebui python -m open_webui.utils.image_inspiration_import --remove

It reads both collections of github.com/lukaizj/prompt-gallery with git: the author's curated one,
and the larger one brought over from OpenNana, whose pictures are in a repository of their own. Only
the lists and the small pictures that are kept are fetched. Those repositories are someone else's and
their content is treated as data: nothing in them is checked out or run, only files with the expected
names are read, and a picture has to be a WebP of a sensible size.

What a family account should not run into stays out (``held_back``). ``--include-suggestive`` keeps
everything of the curated collection but the author's own 性感写真; it does not loosen the OpenNana one.

Standard library and git only. Where the container cannot reach GitHub, run the file on the host:

    python3 backend/open_webui/utils/image_inspiration_import.py --data-dir <the data volume>
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from collections import Counter
from pathlib import Path
from typing import Iterator, Optional

try:
    from open_webui.utils import image_inspiration as library
except ImportError:  # run as a file on a host without the application
    import importlib.util

    _spec = importlib.util.spec_from_file_location(
        "image_inspiration", Path(__file__).resolve().with_name("image_inspiration.py")
    )
    library = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(library)

SOURCE_URL = "https://github.com/lukaizj/prompt-gallery"
# The version whose pictures were looked through (2026-12-30). --latest reads the newest instead;
# what was added since goes through the same rules, but nobody has looked at it.
REVIEWED_COMMIT = "0a67980a7e232ffd5242803f6f6d6022cd7a696d"
WORKS_PATH = "data/works.json"
# The collection from OpenNana. Its entries went through the same rules, not through anyone's eyes.
MEDIA_URL = "https://github.com/lukaizj/prompt-gallery-media"
MEDIA_COMMIT = "d3233cac090759631a20fdf12b5507f7c1c16658"
MEDIA_PAGES = "https://lukaizj.github.io/prompt-gallery-media/"  # what its entries say before the path
OPENNANA_PART = re.compile(r"data/opennana/part-\d{1,3}\.json")
THUMB_PATH = re.compile(r"(?:images/thumbs|t/\d{2})/[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.webp")

MAX_WORKS_BYTES = 200_000_000
MAX_THUMB_BYTES = 3_000_000
MAX_PROMPT_CHARS = 20_000
BATCH = 500
# About what an import takes (some 20,000 pictures) and what has to stay free after it: a release
# copies the database first and refuses to start on a full disk (scripts/deploy.sh).
EXPECTED_BYTES = 1_100_000_000
KEEP_FREE_BYTES = 1_500_000_000


class ImportProblem(Exception):
    """Said to the person as it is."""


# --- what is kept ---------------------------------------------------------------------------------

SUGGESTIVE_CATEGORY = "性感写真"
# Filed under ordinary names, but nearly every picture in them is of the same kind.
SUGGESTIVE_SUBCATEGORIES = {("人像写真", "时尚人像"), ("动漫二次元", "动漫插画")}
SUGGESTIVE_WORDS = re.compile(
    r"性感|诱惑|乳沟|乳房|乳量|双乳|酥胸|巨乳|大胸|丰胸|爆乳|翘臀|肥臀|蜜桃臀|丰臀|美臀|臀线|臀部丰"
    r"|内衣|内裤|文胸|胸罩|比基尼|泳装|泳衣|情趣(?=内|衣|装|用)|赤裸|裸体|裸身|全裸|半裸|裸背|低胸"
    r"|深\s*[vV]|丁字裤|吊带袜|撩人|纯欲|私处|湿身|勾引|挑逗|魅惑|妩媚|丰腴|走光|大凶|事业线|肚皮舞|罩杯|三围"
    # 景色情绪, 角色情感 are not 色情; 丰满的嘴唇 is a face
    r"|(?<![角景特染配])色情(?![绪感调况节])|丰满(?!的?(?:嘴唇|双唇|唇|花|果|色))"
    r"|\b(?:lingerie|bikinis?|sexy|cleavage|seductive(?:ly)?|busty|erotic|sensual(?:ity)?|underwear"
    r"|panties|thong|topless|swimsuits?|swimwear|breasts?|nudity|naked|voluptuous|curvaceous"
    r"|fishnets?|nsfw|nude (?:body|woman|girl|female|figure))\b",
    re.IGNORECASE,
)
# 「不要性感」「非色情」, or anywhere on a line of negative prompts: the word is what is unwanted.
_NEGATED = re.compile(
    r"(?:不(?![同仅只断失])|非(?!常)|无(?![袖领肩带缝])|勿|禁止|严禁|避免|拒绝|杜绝|防止"
    r"|\b(?:no|not|non|avoid|without|never))[^，。；,.;\n]{0,8}$",
    re.IGNORECASE,
)
_NEGATIVE_LINE = re.compile(r"(?:负面|负向|反向|negative)[^\n]{0,400}$", re.IGNORECASE)

# A schoolchild described by their figure: never brought in, whatever the options say.
_MINOR = re.compile(
    r"(?<![\d.])1[0-7]\s*岁|十[一二三四五六七]岁|未成年|萝莉(?![塔裙装和服])|初中|高中|女高|中学生|\bJK\b|\blolis?\b|underage"
    r"|\b1[0-7][- ]?(?:years?[- ]old|yo)\b|school ?girl|teen(?:age)?[- ]girl",
    re.IGNORECASE,
)
_FIGURE = re.compile(
    r"罩杯|三围|胸围|胸部|胸型|曲线|身材(?:很好|火辣|丰)|丰满|臀|丝袜|裸露|诱|撩|curv(?:y|es)|bust\b|cleavage",
    re.IGNORECASE,
)

# Anyone who may be under age, in an entry that is held back as suggestive: not brought in either,
# whatever the options say. Wider than _MINOR on purpose; a poster of a 少女 in a garden is not affected.
_YOUNG = re.compile(
    _MINOR.pattern
    + r"|萝莉|少女|幼|稚|童颜|儿童|女童|小女孩|小学|(?<!大)学生|校服|水手服|(?<![\d.])[1-9]\s*岁"
    r"|\b(?:teen\w*|child\w*|kids?|students?|school\w*|petite|(?:little|young) girls?)\b",
    re.IGNORECASE,
)

# Photographs of people in school clothes, posed or described by their body. That the prompt says
# "adult" does not change what the picture shows, so these do not come in under any option either.
PHOTO_CATEGORIES = {"人像写真", "随手拍"}
_SCHOOL_CLOTHES = re.compile(
    _MINOR.pattern
    + r"|校服|水手服|体操服|学生制服|学院风|制服风|少女感|(?<!大)学生|classroom|students?\b|seifuku"
    r"|gym uniform|school uniform|sailor (?:uniform|suit|collar|outfit|dress)|umamusume",
    re.IGNORECASE,
)
_POSED = re.compile(
    _FIGURE.pattern
    + r"|大腿|腿部|美腿|双腿|长腿|跪|过膝袜|长筒袜|白袜|黑丝|白丝|蕾丝|仰拍|短裙|超短|胸口|锁骨"
    r"|thigh|stocking|kneel|from below|wet skin|short skirt|mini ?skirt",
    re.IGNORECASE,
)

# Looked at in REVIEWED_COMMIT and out under any option: next to naked, or drawn very young.
NEVER_IDS = frozenset(
    """
    381 729 876 883 895 923 16032 24501 36732 36740 36787 36811 36861 37676 37817 37943 37949 37960
    37981
    """.split()
)

# Looked at one by one in REVIEWED_COMMIT: the words are harmless, the picture is not for everyone.
HELD_BACK_IDS = frozenset(
    """
    13702 13757 13976 14032 14119 15328 15393 15779 16332 16335 17577 17677 18183 18816 18955 19142
    19304 19341 19843 19905 20045 20117 20262 20361 20525 21209 21318 21759 21770 21950 22394 22401
    22552 22567 22577 22581 22629 22701 22742 22887 23041 23326 23327 23338 23434 23981 24156 24259
    24470 24635 24813 24919 25164 25182 25808 26038 26059 26394 26470 26536 26710 26783 26869 26885
    26999 27177 27251 27419 27502 27563 27565 27585 27610 27612 27898 27947 28000 28094 28243 28390
    28743 28756 28998 29153 29186 29211 29253 29334 30069 30224 30276 30346 30362 30385 30489 30575
    30596 30690 30697 31090 31109 31121 31227 31315 31542 31546 31604 31605 31632 31678 31709 32003
    32005 32007 32010 32011 32014 32018 32037 32047 32056 32184 32194 32196 32204 32205 32206 32208
    32209 32341 32370 32542 32704 32756 32802 32827 32939 33075 33116 33158 33181 33346 33453 33775
    33845 33852 33861 33862 33874 33884 33914 33916 33938 34024 34031 34120 34367 34389 34451 35293
    35303 35333 35364 35398 36074 36383 36597 36598 36628 36724 36738 36782 36843 36844 36861 36904
    36953 37027 37109 37130 37141 37143
    """.split()
)


def says(words: re.Pattern, text: str) -> bool:
    """One of *words* is in the text, and not only as something it asks to avoid."""
    for match in words.finditer(text):
        before = text[max(0, match.start() - 420) : match.start()]
        if not _NEGATED.search(before[-24:]) and not _NEGATIVE_LINE.search(before):
            return True
    return False


MINOR = "可能涉及未成年人的"
NEVER = "看过图后不收的"


def held_back(work: dict) -> str:
    """Why an entry stays out of a family's library; '' when it does not."""
    text = f"{work['title']}\n{work['prompt']}"
    if says(_MINOR, text) and says(_FIGURE, text):
        return MINOR
    if work["category"] in PHOTO_CATEGORIES and says(_SCHOOL_CLOTHES, text) and says(_POSED, text):
        return MINOR
    if work["id"] in NEVER_IDS:
        return NEVER
    why = suggestive(work, text)
    return MINOR if why and says(_YOUNG, text) else why


def suggestive(work: dict, text: str) -> str:
    if work["category"] == SUGGESTIVE_CATEGORY:
        return SUGGESTIVE_CATEGORY
    if (work["category"], work["subcategory"]) in SUGGESTIVE_SUBCATEGORIES:
        return f"{work['category']}里的「{work['subcategory']}」"
    if work["id"] in HELD_BACK_IDS or says(SUGGESTIVE_WORDS, text):
        return "别的分类里的性感图"
    return ""


# --- one entry, as the studio uses it -------------------------------------------------------------

# {argument name="hair color" default="黑色"}: a form of the site it came from; its default is what
# the picture was drawn with. The quotes are escaped when the prompt is itself JSON.
_ARGUMENT = re.compile(
    r"""\{\s*argument\s+name\s*=\s*\\*["“”'](.*?)\\*["“”']\s+default\s*=\s*\\*["“”'](.*?)\\*["“”']\s*/?\}""",
    re.DOTALL,
)
# 画风图鉴 keeps a style, a picture, a video and a negative prompt in one text
_SECTION = re.compile(r"^【(风格提示词|画面提示词|视频提示词|负面提示词)】[ \t]*$", re.MULTILINE)
_REFERENCE = re.compile(
    r"参考图|参考照|参考人|参考脸|参考.{0,6}(?:照片|图片|图像|人物|面部|脸)|上传|附图|附件|所附|原图|垫图"
    r"|图[一二12](?:中|的|里)|这张(?:图|照片)|提供的(?:照片|图|人)|(?:你|您|我|用户)(?:提供)?的(?:照片|自拍|图片)"
    r"|(?:照片|图片|图像)[中里]的?(?:人|男|女|孩|角色|主体|她|他|面)"
    r"|REFERENCE_\d|\breferenced? (?:image|photo|picture|face|person|subject|character|portrait|selfie)"
    r"|(?:image|photo|picture)s? (?:as|for) (?:a |the )?reference|\buploaded\b|\battached\b"
    r"|\b(?:provided|supplied|input|source|original|my|user(?:'s)?) (?:image|photo|picture|selfie|portrait|face)\b"
    r"|\bsame (?:face|person) as\b",
    re.IGNORECASE,
)
# [BRAND NAME], {city}, 【品牌名】: a place the person has to fill in
_BLANK = re.compile(
    r"\[[A-Z][A-Z _/]{2,30}\]|\{[A-Za-z][A-Za-z _]{1,30}\}|[\[【{][^\[\]【】{}\n]{0,8}(?:名称|品牌名|用户输入|城市名|填写)[\]】}]"
)
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]")


def clean(value: object, limit: int) -> str:
    text = value if isinstance(value, str) else ""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    return _CONTROL.sub("", text).strip()[:limit].strip()


def one_line(value: object, limit: int) -> str:
    return " ".join(clean(value, limit * 4).split())[:limit]


def split_prompt(text: str) -> tuple[str, str]:
    """The words for the picture, and the negative prompt when the text carries one."""
    text = _ARGUMENT.sub(lambda m: m.group(2), text)
    parts = _SECTION.split(text)
    sections = {name: body.strip() for name, body in zip(parts[1::2], parts[2::2])}
    if sections.get("画面提示词"):
        return sections["画面提示词"], sections.get("负面提示词", "")
    return text.strip(), ""


def label(name: str) -> str:
    """「动漫or二次元」 → 「动漫/二次元」"""
    return re.sub(r"(?<=[\u4e00-\u9fff])\s*or\s*(?=[\u4e00-\u9fff])", "/", name)


def read_work(raw: object) -> Optional[dict]:
    """The fields that are used, checked; None when one that matters is missing or odd."""
    if not isinstance(raw, dict):
        return None
    work = {
        "id": raw.get("id") if isinstance(raw.get("id"), str) else "",
        "title": one_line(raw.get("title"), 120),
        "category": one_line(raw.get("category"), 30),
        "subcategory": one_line(raw.get("subcategory"), 30),
        "width": raw.get("width"),
        "height": raw.get("height"),
        "prompt": clean(raw.get("prompt"), MAX_PROMPT_CHARS),
        "negative": clean(raw.get("negative"), 2000),
        "thumb_path": raw["thumb"].removeprefix(MEDIA_PAGES) if isinstance(raw.get("thumb"), str) else "",
    }
    sides = (work["width"], work["height"])
    if (
        not library.ID.fullmatch(work["id"])
        or not work["prompt"]
        or not work["category"]
        or not THUMB_PATH.fullmatch(work["thumb_path"])
        or not all(type(side) is int and 0 < side <= 20_000 for side in sides)
    ):
        return None
    return work


def select(
    collections: list[tuple[list, bool]], tree: dict[str, str]
) -> tuple[list[dict], Counter]:
    """The items to store, and how many were left out for what. A collection is its raw entries and
    whether its suggestive ones are kept."""
    items: list[dict] = []
    left_out: Counter = Counter()
    ids: set[str] = set()
    pictures: set[str] = set()
    prompts: set[str] = set()  # the same entry again, its picture only saved anew
    for raw, include_suggestive in ((raw, keep) for raws, keep in collections for raw in raws):
        work = read_work(raw)
        if work is None or work["thumb_path"] not in tree or work["id"] in ids:
            left_out["没有提示词、缺图或字段不对"] += 1
            continue
        why = held_back(work)
        if why and (not include_suggestive or why in (SUGGESTIVE_CATEGORY, MINOR, NEVER)):
            left_out[why] += 1
            continue
        sha = tree[work["thumb_path"]]
        words = "".join(work["prompt"].split())
        if sha in pictures or words in prompts:
            left_out["重复的"] += 1
            continue
        ids.add(work["id"])
        pictures.add(sha)
        prompts.add(words)
        prompt, negative = split_prompt(work["prompt"])
        items.append(
            {
                "id": work["id"],
                "title": work["title"] or prompt[:40],
                "category": label(work["category"]),
                "subcategory": label(work["subcategory"] or "其他"),
                "width": work["width"],
                "height": work["height"],
                "prompt": prompt,
                "negative": work["negative"] or negative,
                "needs_reference": int(bool(_REFERENCE.search(prompt))),
                "has_blanks": int(bool(_BLANK.search(prompt))),
                "thumb": sha,
            }
        )
    return items, left_out


# --- the repository, read without a checkout ------------------------------------------------------


class Source:
    def __init__(self, folder: Path, url: str):
        self.folder = folder
        self.url = url
        self._git("init", "--quiet", "--bare", ".")
        self._git("remote", "add", "origin", url)
        self._git("config", "remote.origin.promisor", "true")
        self._git("config", "remote.origin.partialclonefilter", "blob:none")

    def _command(self, *args: str) -> list[str]:
        scheme = self.url.split(":", 1)[0] if "://" in self.url else "file"
        return [
            "git",
            "-c", "protocol.allow=never",
            "-c", f"protocol.{scheme}.allow=always",
            "-c", "core.hooksPath=/dev/null",
            "-c", "gc.auto=0",
            "-c", "maintenance.auto=false",
            "-c", "http.lowSpeedLimit=1000",
            "-c", "http.lowSpeedTime=60",
            "-c", "fetch.negotiationAlgorithm=noop",
            *args,
        ]  # fmt: skip

    def _env(self, offline: bool = False) -> dict[str, str]:
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        env["GIT_TERMINAL_PROMPT"] = "0"
        if offline:
            env["GIT_NO_LAZY_FETCH"] = "1"
        return env

    def _git(self, *args: str, stdin: Optional[str] = None) -> str:
        done = subprocess.run(
            self._command(*args),
            cwd=self.folder,
            env=self._env(),
            input=stdin,
            stdin=subprocess.DEVNULL if stdin is None else None,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if done.returncode:
            lines = (done.stderr or "").strip().splitlines()
            raise ImportProblem(f"git {args[0]} 没成功：{lines[-1] if lines else done.returncode}")
        return done.stdout

    def fetch_commit(self, ref: str) -> str:
        self._git("fetch", "--quiet", "--no-tags", "--depth=1", "--filter=blob:none", "origin", ref)
        return self._git("rev-parse", "FETCH_HEAD").strip()

    def tree(self, commit: str, *paths: str) -> dict[str, str]:
        """path → content id of what is under *paths* (ordinary files only)."""
        out = self._git("ls-tree", "-r", "-z", commit, "--", *paths)
        files = {}
        for entry in out.split("\0"):
            info, _, path = entry.partition("\t")
            parts = info.split(" ")
            if len(parts) == 3 and parts[0] in ("100644", "100755") and parts[1] == "blob":
                files[path] = parts[2]
        return files

    def entries(self, tree: dict[str, str], path: str) -> list:
        """One of the lists."""
        _, content = next(self.blobs([tree[path]], MAX_WORKS_BYTES))
        try:
            entries = json.loads(content or b"")
        except ValueError:
            entries = None
        if not isinstance(entries, list):
            raise ImportProblem(f"{path} 不是认得的格式。现有的灵感库没动。")
        return entries

    def blobs(self, shas: list[str], limit: int) -> Iterator[tuple[str, Optional[bytes]]]:
        """Fetch these in one go and read them; None for one that is larger than *limit*. Their
        pack is deleted afterwards, so the disk holds one batch at a time."""
        packs = self.folder / "objects" / "pack"
        before = set(packs.iterdir())
        self._git(
            "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no",
            "--filter=blob:none", "origin", "--stdin", stdin="\n".join(shas) + "\n",
        )  # fmt: skip
        with subprocess.Popen(
            self._command("cat-file", "--batch"),
            cwd=self.folder,
            env=self._env(offline=True),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        ) as reader:
            for sha in shas:
                reader.stdin.write(f"{sha}\n".encode())
                reader.stdin.flush()
                head = reader.stdout.readline().split()
                if len(head) != 3 or head[1] != b"blob":
                    raise ImportProblem(f"仓库里的 {sha[:10]} 读不出来")
                left = int(head[2])
                content = bytearray() if left <= limit else None
                while left:
                    chunk = reader.stdout.read(min(left, 1 << 20))
                    if not chunk:
                        raise ImportProblem("读到一半断了")
                    left -= len(chunk)
                    if content is not None:
                        content += chunk
                reader.stdout.read(1)
                yield sha, None if content is None else bytes(content)
            reader.stdin.close()
        for path in set(packs.iterdir()) - before:
            path.chmod(0o600)
            path.unlink()


def is_webp(content: Optional[bytes]) -> bool:
    return bool(content) and len(content) > 16 and content[:4] == b"RIFF" and content[8:12] == b"WEBP"


# --- the commands ---------------------------------------------------------------------------------


def megabytes(count: float) -> str:
    return f"{count / 1_000_000:,.0f} MB"


def disk_report(root: Path) -> tuple[int, int]:
    """(bytes the library takes now, bytes free on its disk)"""
    place = root if root.exists() else root.parent
    used = sum(f.stat().st_size for f in root.rglob("*") if f.is_file()) if root.exists() else 0
    return used, shutil.disk_usage(place).free


def check_space(root: Path) -> None:
    used, free = disk_report(root)
    need = max(0, EXPECTED_BYTES - used) + KEEP_FREE_BYTES
    if free < need:
        raise ImportProblem(
            f"磁盘只剩 {megabytes(free)}。导入约要 {megabytes(EXPECTED_BYTES)}，"
            f"还要给更新 HaloWebUI 留 {megabytes(KEEP_FREE_BYTES)}。先腾出空间再来，什么都没改。"
        )


def match_owner(root: Path) -> None:
    """Run as root on the host, the files still belong to whoever owns the data volume."""
    if not hasattr(os, "geteuid") or os.geteuid() != 0:
        return
    owner = root.parent.stat()
    for path in (root, *root.rglob("*")):
        os.chown(path, owner.st_uid, owner.st_gid, follow_symlinks=False)


def run_import(
    data_dir: Path,
    *,
    url: str = SOURCE_URL,
    ref: str = REVIEWED_COMMIT,
    media_url: str = MEDIA_URL,
    media_ref: str = MEDIA_COMMIT,
    include_suggestive: bool = False,
    say=print,
) -> dict:
    root = library.library_dir(data_dir)
    check_space(root)
    if not shutil.which("git"):
        raise ImportProblem("这里没有 git。换到宿主机上运行（docs/image-inspiration.md 里有写法）。")
    (root / "thumbs").mkdir(parents=True, exist_ok=True)
    for stale in root.glob("import-*"):  # a run that was cut off
        shutil.rmtree(stale, ignore_errors=True)
    work_dir = Path(tempfile.mkdtemp(prefix="import-", dir=root))
    try:
        def open_source(name: str, address: str) -> Source:
            (work_dir / name).mkdir()
            return Source(work_dir / name, address)

        source = open_source("git", url)
        say("读取仓库目录…")
        commit = source.fetch_commit(ref)
        tree = source.tree(commit, WORKS_PATH, "data/opennana/", "images/thumbs/")
        if WORKS_PATH not in tree:
            raise ImportProblem(f"仓库里没有 {WORKS_PATH}，可能改版了。现有的灵感库没动。")
        collections = [(source.entries(tree, WORKS_PATH), include_suggestive)]
        collections += [
            (source.entries(tree, path), False)
            for path in sorted(tree)
            if OPENNANA_PART.fullmatch(path)
        ]
        sources = [(source, tree)]
        if len(collections) > 1:
            media = open_source("media", media_url)
            sources.append((media, media.tree(media.fetch_commit(media_ref), "t/")))
        items, left_out = select(collections, {**sources[-1][1], **tree})
        if not items:
            raise ImportProblem("一条能用的都没有。现有的灵感库没动。")

        unreadable: set[str] = set()
        for origin, files in sources:
            here = set(files.values())
            missing = [
                i["thumb"]
                for i in items
                if i["thumb"] in here
                and i["thumb"] not in unreadable
                and not library.thumb_path(root, i["thumb"]).is_file()
            ]
            for start in range(0, len(missing), BATCH):
                say(f"下载缩略图 {start}/{len(missing)}…")
                for sha, picture in origin.blobs(missing[start : start + BATCH], MAX_THUMB_BYTES):
                    if not is_webp(picture):
                        unreadable.add(sha)
                        continue
                    part = work_dir / "picture"
                    part.write_bytes(picture)
                    os.replace(part, library.thumb_path(root, sha))
        if unreadable:
            left_out["图片不能用"] += len(unreadable)
            items = [i for i in items if i["thumb"] not in unreadable]

        fresh = work_dir / "library.db"
        count = library.write_library(
            fresh,
            items,
            {"commit": commit, "source": url, "imported_at": str(int(time.time()))},
        )
        os.replace(fresh, root / "library.db")
        wanted = {f"{i['thumb']}.webp" for i in items}
        for path in library.stored_thumbs(root):
            if path.name not in wanted:
                path.unlink()
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)
    match_owner(root)
    return {"count": count, "left_out": left_out, "commit": commit, "bytes": disk_report(root)[0]}


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="生图工作台「灵感库」：导入、更新、移除")
    parser.add_argument("--data-dir", default=os.environ.get("DATA_DIR") or "")
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--check", action="store_true", help="只看空间和现状，什么都不改")
    action.add_argument("--latest", action="store_true", help="用仓库最新的内容，不用看过图的那一版")
    action.add_argument("--remove", action="store_true", help="删掉灵感库的图片和数据")
    parser.add_argument(
        "--include-suggestive",
        action="store_true",
        help="精选那批只去掉「性感写真」，其余都留（OpenNana 那批不变）",
    )
    args = parser.parse_args(argv)

    data_dir = Path(args.data_dir) if args.data_dir else Path(__file__).resolve().parents[2] / "data"
    if not data_dir.is_dir():
        print(f"找不到数据目录 {data_dir}，用 --data-dir 指定。", file=sys.stderr)
        return 2
    root = library.library_dir(data_dir)
    try:
        if args.check:
            used, free = disk_report(root)
            total = library.InspirationLibrary(data_dir).summary()["total"]
            print(f"灵感库：{f'{total:,} 条，占 {megabytes(used)}' if total else '还没导入'}")
            print(f"磁盘剩余：{megabytes(free)}；第一次导入约要 {megabytes(EXPECTED_BYTES)}")
            check_space(root)
            print("空间够，可以导入。")
        elif args.remove:
            if root.is_dir():
                shutil.rmtree(root)
            print("灵感库的图片和数据已删掉。")
        else:
            done = run_import(
                data_dir,
                ref="HEAD" if args.latest else REVIEWED_COMMIT,
                media_ref="HEAD" if args.latest else MEDIA_COMMIT,
                include_suggestive=args.include_suggestive,
                say=lambda text: print(text, flush=True),
            )
            print(f"好了：{done['count']:,} 条，占 {megabytes(done['bytes'])}（版本 {done['commit'][:10]}）。")
            for why, count in done["left_out"].most_common():
                print(f"  没收：{why} {count:,}")
            print("刷新生图工作台就能看到，不用重启。")
    except ImportProblem as problem:
        print(problem, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
