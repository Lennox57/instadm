import json
import unicodedata

from pydantic import BaseModel

from .. import db, stats


class SearchHit(BaseModel):
    path: str
    title: str
    module: str | None
    domain: str | None
    kind: str
    heading_path: list[str]
    excerpt: str


class SearchResult(BaseModel):
    query: str
    hits: list[SearchHit]


SQL = """
SELECT
d.path, d.title, d.module, d.domain, d.kind,
c.heading_path,
snippet(chunks_fts, 0, '**', '**', '…', 24) AS excerpt,
bm25(chunks_fts) AS score
FROM chunks_fts
JOIN chunks c ON c.id = chunks_fts.rowid
JOIN documents d ON d.id = c.document_id
WHERE chunks_fts MATCH :query
AND (:kind IS NULL OR d.kind = :kind)
AND (:module IS NULL OR d.module = :module)
ORDER BY score
LIMIT :limit;
"""


def normalize_query(q: str) -> str:
    # Enlève les accents
    q = unicodedata.normalize("NFD", q).encode("ascii", "ignore").decode()
    # Échappe la ponctuation qui perturbe FTS5 (chemins de fichiers, imports…)
    for ch in ".-_/":
        q = q.replace(ch, " ")
    words = q.split()
    if words:
        words[-1] = words[-1] + "*"
    return " ".join(words)


def _search_impl(
    query: str,
    limit: int = 5,
    kind: str | None = None,
    module: str | None = None,
) -> SearchResult:
    """
    Recherche fulltext dans le code source indexé du projet (lib, app, tests,
    README, AGENTS.md, .env.example, vercel.json). Retourne extraits + chemins.

    Args:
        query: Termes recherchés (langage naturel ou syntaxe FTS5).
        limit: Nombre max de résultats (défaut 5).
        kind: Filtrer par type ('lib', 'page', 'component', 'server-action',
            'api-route', 'test', 'readme', 'config', 'other').
        module: Filtrer par module ('lib', 'app', 'tests').
    """
    if not query or not query.strip():
        return SearchResult(query=query, hits=[])

    with db.cursor() as cur:
        rows = cur.execute(
            SQL,
            {
                "query": normalize_query(query),
                "kind": kind,
                "module": module,
                "limit": limit,
            },
        ).fetchall()
    hits = [
        SearchHit(
            path=row["path"],
            title=row["title"],
            module=row["module"],
            domain=row["domain"],
            kind=row["kind"],
            heading_path=json.loads(row["heading_path"]),
            excerpt=row["excerpt"],
        )
        for row in rows
    ]

    return SearchResult(query=query, hits=hits)


def register(mcp):
    @mcp.tool()
    @stats.track("sc_search")
    def sc_search(
        query: str,
        limit: int = 5,
        kind: str | None = None,
        module: str | None = None,
    ) -> SearchResult:
        """Recherche fulltext dans le code source indexé de Simplechat / InstaAutoDM (lib, app, tests, README, config). Retourne extraits + chemins."""
        return _search_impl(query, limit, kind, module)
