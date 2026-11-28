from pydantic import BaseModel

from .. import db, stats


class MetaCall(BaseModel):
    method: str
    path: str
    query: str | None
    function: str | None
    location: str  # "lib/ig.ts:42"


class MetaCalls(BaseModel):
    query: str | None
    calls: list[MetaCall]
    not_found_reason: str | None = None


def _meta_endpoint_impl(query: str | None = None) -> MetaCalls:
    """
    Appels Meta Graph API faits par l'app (lib/ig.ts) : méthode, chemin, paramètres,
    fonction appelante et ligne. Sans argument : tous les appels.

    Args:
        query: Morceau de chemin ou nom de fonction (ex "messages", "media",
            "subscribeWebhooks"), insensible à la casse. Vide = tout lister.
    """
    q = (query or "").strip().lower()
    with db.cursor() as cur:
        rows = cur.execute(
            "SELECT * FROM meta_endpoints WHERE :q = '' OR LOWER(path) LIKE :like OR LOWER(function) LIKE :like "
            "OR LOWER(IFNULL(query, '')) LIKE :like ORDER BY line",
            {"q": q, "like": f"%{q}%"},
        ).fetchall()
    calls = [
        MetaCall(
            method=r["method"],
            path=r["path"],
            query=r["query"],
            function=r["function"],
            location=f"{r['source_path']}:{r['line']}",
        )
        for r in rows
    ]
    return MetaCalls(
        query=query,
        calls=calls,
        not_found_reason=None if calls else f"Aucun appel Meta ne correspond à : {query}",
    )


def register(mcp):
    @mcp.tool()
    @stats.track("sc_meta_endpoint")
    def sc_meta_endpoint(query: str | None = None) -> MetaCalls:
        """Appels Meta Graph API de l'app (lib/ig.ts) : méthode, chemin, paramètres, fonction et ligne. Filtre par chemin ou nom de fonction ; vide = tous."""
        return _meta_endpoint_impl(query)
