"""The image studio's 灵感库: pictures with the prompts that made them, to browse and pick from.

The pictures and prompts are other people's work, so none of them are in this repository or in the
image. An administrator brings them onto the server's data volume with
``image_inspiration_import.py`` (docs/image-inspiration.md); until then the tab says it is empty.

On disk, under ``DATA_DIR/image_inspiration``:

* ``library.db``   a SQLite file of its own (not the application's database: no migration, and
  removing the directory removes the feature's data). The importer replaces it whole, so a reader
  sees the old library or the new one, never half of one.
* ``thumbs/<sha1>.webp``  the pictures, named by content.
* ``hidden.json``  ids an administrator took off the tab; kept when the library is imported again.

Standard library only: the importer also runs on a host without the application's packages.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import threading
from contextlib import closing
from pathlib import Path
from typing import Iterable, Iterator, Optional

DIR_NAME = "image_inspiration"
SCHEMA_VERSION = "1"

ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
SHA = re.compile(r"[0-9a-f]{40}")
MAX_QUERY_CHARS = 100
MAX_QUERY_WORDS = 6
# Where each item stands in the mixed order; 换一批 starts it from another place.
SHUFFLE_RANGE = 1_000_003

SCHEMA = """
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE item (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    subcategory TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    prompt TEXT NOT NULL,
    negative TEXT NOT NULL,
    needs_reference INTEGER NOT NULL,
    has_blanks INTEGER NOT NULL,
    thumb TEXT NOT NULL,
    shuffle INTEGER NOT NULL,
    search TEXT NOT NULL
);
CREATE INDEX item_category ON item (category, subcategory);
"""

COLUMNS = (
    "id", "title", "category", "subcategory", "width", "height", "prompt", "negative",
    "needs_reference", "has_blanks", "thumb", "shuffle", "search",
)


def library_dir(data_dir: str | os.PathLike) -> Path:
    return Path(data_dir) / DIR_NAME


def thumb_path(root: Path, sha: str) -> Path:
    if not SHA.fullmatch(sha):
        raise ValueError("not a picture name")
    return root / "thumbs" / f"{sha}.webp"


def shuffle_place(item_id: str) -> int:
    return int.from_bytes(hashlib.sha256(item_id.encode()).digest()[:8], "big") % SHUFFLE_RANGE


def write_library(path: Path, items: Iterable[dict], meta: dict[str, str]) -> int:
    """Build a new library file at *path* (which must not exist). Returns how many items it holds."""
    with closing(sqlite3.connect(path)) as db:
        db.executescript(SCHEMA)
        rows = (
            {
                **item,
                "shuffle": shuffle_place(item["id"]),
                "search": "\n".join(
                    (item["title"], item["category"], item["subcategory"], item["prompt"])
                ).lower(),
            }
            for item in items
        )
        db.executemany(
            f"INSERT INTO item ({', '.join(COLUMNS)}) VALUES ({', '.join(':' + c for c in COLUMNS)})",
            rows,
        )
        db.executemany(
            "INSERT INTO meta (key, value) VALUES (?, ?)",
            {**meta, "schema": SCHEMA_VERSION}.items(),
        )
        db.commit()
        return db.execute("SELECT count(*) FROM item").fetchone()[0]


class InspirationLibrary:
    """What the studio reads. Every method answers for a server without a library too."""

    def __init__(self, data_dir: str | os.PathLike):
        self.root = library_dir(data_dir)
        self.db_path = self.root / "library.db"
        self.hidden_path = self.root / "hidden.json"
        self._lock = threading.Lock()

    def _open(self) -> Optional[sqlite3.Connection]:
        if not self.db_path.is_file():
            return None
        try:
            # read only; the importer swaps the file, so an open one never changes underneath
            db = sqlite3.connect(f"{self.db_path.resolve().as_uri()}?mode=ro", uri=True)
        except sqlite3.OperationalError:
            return None
        db.row_factory = sqlite3.Row
        try:
            version = db.execute("SELECT value FROM meta WHERE key = 'schema'").fetchone()
        except sqlite3.DatabaseError:
            version = None
        if not version or version[0] != SCHEMA_VERSION:
            db.close()
            return None
        return db

    def hidden(self) -> list[str]:
        try:
            ids = json.loads(self.hidden_path.read_text("utf-8"))
        except (OSError, ValueError):
            return []
        return [i for i in ids if isinstance(i, str) and ID.fullmatch(i)] if isinstance(ids, list) else []

    def set_hidden(self, item_id: str, hidden: bool) -> bool:
        """Take an item off the tab for everyone, or put it back. False: there is no such item."""
        db = self._open()
        if db is None:
            return False
        with closing(db):
            if not db.execute("SELECT 1 FROM item WHERE id = ?", (item_id,)).fetchone():
                return False
        with self._lock:
            ids = [i for i in self.hidden() if i != item_id]
            if hidden:
                ids.append(item_id)
            tmp = self.hidden_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(ids), "utf-8")
            os.replace(tmp, self.hidden_path)
        return True

    def summary(self) -> dict:
        """``ready`` and, when there is a library, its categories with how many items each has."""
        db = self._open()
        if db is None:
            return {"ready": False, "total": 0, "categories": []}
        with closing(db):
            rows = db.execute(
                "SELECT category, subcategory, count(*) AS n FROM item"
                " WHERE id NOT IN (SELECT value FROM json_each(?)) GROUP BY 1, 2",
                (json.dumps(self.hidden()),),
            ).fetchall()
        categories: dict[str, dict] = {}
        for row in rows:
            entry = categories.setdefault(
                row["category"], {"name": row["category"], "count": 0, "subcategories": []}
            )
            entry["count"] += row["n"]
            entry["subcategories"].append({"name": row["subcategory"], "count": row["n"]})
        for entry in categories.values():
            entry["subcategories"].sort(key=lambda s: (-s["count"], s["name"]))
        ordered = sorted(categories.values(), key=lambda c: (-c["count"], c["name"]))
        return {
            "ready": True,
            "total": sum(c["count"] for c in ordered),
            "categories": ordered,
        }

    def page(
        self,
        *,
        category: str = "",
        subcategory: str = "",
        query: str = "",
        start: int = 0,
        offset: int = 0,
        limit: int = 40,
    ) -> dict:
        """One page in the mixed order that begins at place *start*: the author's own order runs
        category by category, which makes a dull first screen."""
        db = self._open()
        if db is None:
            return {"items": [], "total": 0}
        where = ["id NOT IN (SELECT value FROM json_each(:hidden))"]
        args: dict = {"hidden": json.dumps(self.hidden())}
        if category:
            where.append("category = :category")
            args["category"] = category
        if subcategory:
            where.append("subcategory = :subcategory")
            args["subcategory"] = subcategory
        for i, word in enumerate(query[:MAX_QUERY_CHARS].lower().split()[:MAX_QUERY_WORDS]):
            where.append(f"search LIKE :q{i} ESCAPE '\\'")
            args[f"q{i}"] = "%" + re.sub(r"([\\%_])", r"\\\1", word) + "%"
        condition = " AND ".join(where)
        with closing(db):
            total = db.execute(f"SELECT count(*) FROM item WHERE {condition}", args).fetchone()[0]
            rows = db.execute(
                "SELECT id, title, category, subcategory, width, height, prompt, negative,"
                f" needs_reference, has_blanks, thumb FROM item WHERE {condition}"
                f" ORDER BY (shuffle + :start) % {SHUFFLE_RANGE}, id LIMIT :limit OFFSET :offset",
                {**args, "start": start % SHUFFLE_RANGE, "limit": limit, "offset": offset},
            ).fetchall()
        return {
            "items": [
                {
                    **dict(row),
                    "needs_reference": bool(row["needs_reference"]),
                    "has_blanks": bool(row["has_blanks"]),
                    # only what the picture's address needs to change when the picture does
                    "thumb": row["thumb"][:10],
                }
                for row in rows
            ],
            "total": total,
        }

    def thumb(self, item_id: str) -> Optional[Path]:
        """The picture's file; None when the item is unknown, hidden or its file is missing."""
        if not ID.fullmatch(item_id) or item_id in self.hidden():
            return None
        db = self._open()
        if db is None:
            return None
        with closing(db):
            row = db.execute("SELECT thumb FROM item WHERE id = ?", (item_id,)).fetchone()
        if not row or not SHA.fullmatch(row["thumb"]):
            return None
        path = thumb_path(self.root, row["thumb"])
        return path if path.is_file() else None


def stored_thumbs(root: Path) -> Iterator[Path]:
    folder = root / "thumbs"
    if folder.is_dir():
        for path in folder.iterdir():
            if path.is_file():
                yield path
