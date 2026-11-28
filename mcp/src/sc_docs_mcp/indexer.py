import hashlib
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

from .chunker import chunk_document
from .parsers.frontmatter import parse_frontmatter
from .parsers.lookups import parse_meta_endpoints, parse_redis_keys
from .parsers.typescript import chunk_typescript

REPO_ROOT = Path(__file__).resolve().parents[3]
DB_PATH = Path(__file__).parents[2] / "index.db"
SCHEMA = Path(__file__).parents[2] / "schema.sql"

# Répertoires source indexés (relatifs à REPO_ROOT), avec les extensions suivies.
SOURCE_DIRS: list[tuple[str, tuple[str, ...]]] = [
    ("lib", (".ts",)),
    ("app", (".ts", ".tsx")),
    ("tests", (".ts",)),
]

# Fichiers indexés individuellement : docs et config qui expliquent le projet.
STANDALONE_FILES = [
    "README.md",
    "AGENTS.md",
    "mcp/README.md",
    ".env.example",
    "vercel.json",
    "next.config.ts",
]

# Sources des lookups exacts (clés Redis, endpoints Meta).
REDIS_SOURCE = "lib/store.ts"
META_SOURCE = "lib/ig.ts"

EXCLUDE_SUBSTRINGS = ("/.next/", "/node_modules/")

# Fichiers app/ qui ne sont ni des pages ni des routes (convention App Router).
_ROUTE_FILES = {"page.tsx", "layout.tsx", "loading.tsx", "error.tsx", "not-found.tsx"}


def detect_kind(rel: str) -> str:
    name = Path(rel).name
    if rel.endswith(".md"):
        return "readme"
    if "/" not in rel:
        return "config"
    if rel.startswith("tests/"):
        return "test"
    if rel.startswith("lib/"):
        return "lib"
    if rel.startswith("app/api/"):
        return "api-route"
    if rel == "app/actions.ts":
        return "server-action"
    if rel.startswith("app/") and name in _ROUTE_FILES:
        return "page"
    if rel.startswith("app/"):
        return "component"
    return "other"


def detect_module(rel: str) -> str | None:
    return rel.split("/", 1)[0] if "/" in rel else None


def _route_of(rel: str) -> str:
    """app/(dash)/automations/[mediaId]/page.tsx → /automations/[mediaId] (groupes (x) retirés)."""
    parts = [p for p in rel.split("/")[1:-1] if not (p.startswith("(") and p.endswith(")"))]
    return "/" + "/".join(parts)


def detect_domain(rel: str) -> str | None:
    """
    Route API : son premier segment (ex "webhook", "export").
    Page / layout : la route servie (ex "/automations/[mediaId]").
    Sinon : None.
    """
    if rel.startswith("app/api/"):
        parts = rel.split("/")
        return parts[2] if len(parts) > 3 else None
    if detect_kind(rel) == "page":
        return _route_of(rel)
    return None


def _should_index(rel: str) -> bool:
    return not any(x in f"/{rel}/" for x in EXCLUDE_SUBSTRINGS)


def _iter_files() -> list[tuple[Path, str]]:
    found: list[tuple[Path, str]] = []

    for rel in STANDALONE_FILES:
        p = REPO_ROOT / rel
        if p.is_file():
            found.append((p, rel))

    for dirname, exts in SOURCE_DIRS:
        root = REPO_ROOT / dirname
        if not root.exists():
            continue
        for f in sorted(root.rglob("*")):
            if not f.is_file() or f.suffix not in exts:
                continue
            rel = f.relative_to(REPO_ROOT).as_posix()
            if not _should_index(rel):
                continue
            found.append((f, rel))

    return found


def build() -> None:
    DB_PATH.unlink(missing_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.executescript(SCHEMA.read_text(encoding="utf-8"))
    cur = conn.cursor()

    files = _iter_files()
    n_md = n_ts = n_cfg = 0

    for fpath, rel in files:
        raw = fpath.read_text(encoding="utf-8", errors="replace")
        kind = detect_kind(rel)
        sha = hashlib.sha256(raw.encode()).hexdigest()
        title = fpath.name

        if kind == "readme":
            fm, body = parse_frontmatter(raw)
            title = fm.get("title") or fpath.stem
            chunks = chunk_document(rel, title, body)
            n_md += 1
        elif kind == "config" and not rel.endswith(".ts"):
            # .env.example / vercel.json : texte brut, découpé comme un markdown sans titres
            chunks = chunk_document(rel, title, raw)
            n_cfg += 1
        else:
            chunks = chunk_typescript(rel, title, raw)
            n_ts += 1

        cur.execute(
            "INSERT INTO documents (path, title, module, domain, kind, sha256, indexed_at) "
            "VALUES (?,?,?,?,?,?,?)",
            (rel, title, detect_module(rel), detect_domain(rel), kind, sha, datetime.now(timezone.utc).isoformat()),
        )
        doc_id = cur.lastrowid

        for chunk in chunks:
            cur.execute(
                "INSERT INTO chunks (document_id, heading_path, anchor, level, ord, content) "
                "VALUES (?,?,?,?,?,?)",
                (
                    doc_id,
                    json.dumps(chunk.heading_path, ensure_ascii=False),
                    chunk.heading_path[-1] if chunk.heading_path else None,
                    chunk.level,
                    chunk.ord,
                    chunk.content,
                ),
            )

        if rel == REDIS_SOURCE:
            for k in parse_redis_keys(raw):
                cur.execute(
                    "INSERT OR REPLACE INTO redis_keys (key, commands, functions, ttl, source_path) VALUES (?,?,?,?,?)",
                    (k.key, json.dumps(k.commands), json.dumps(k.functions), k.ttl, rel),
                )
        if rel == META_SOURCE:
            for e in parse_meta_endpoints(raw):
                cur.execute(
                    "INSERT INTO meta_endpoints (method, path, query, function, source_path, line) VALUES (?,?,?,?,?,?)",
                    (e.method, e.path, e.query, e.function, rel, e.line),
                )

    conn.commit()
    n_chunks = conn.execute("SELECT count(*) FROM chunks").fetchone()[0]
    n_keys = conn.execute("SELECT count(*) FROM redis_keys").fetchone()[0]
    n_meta = conn.execute("SELECT count(*) FROM meta_endpoints").fetchone()[0]
    conn.close()
    print(
        f"OK — {len(files)} fichiers indexés ({n_md} md, {n_ts} ts/tsx, {n_cfg} config) — "
        f"{n_chunks} chunks, {n_keys} clés Redis, {n_meta} appels Meta"
    )


if __name__ == "__main__":
    build()
