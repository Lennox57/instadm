from pydantic import BaseModel

from .. import db, stats


class DocResult(BaseModel):
    path: str | None = None
    title: str | None = None
    kind: str | None = None
    module: str | None = None
    domain: str | None = None
    content: str | None = None  # contenu reconstitué depuis les chunks indexés
    not_found_reason: str | None = None


SQL = """
SELECT d.path, d.title, d.kind, d.module, d.domain, c.content
FROM chunks c
JOIN documents d ON d.id = c.document_id
WHERE d.path = :path OR d.path LIKE :path_suffix
ORDER BY c.ord ASC;
"""


def _doc_for_file_impl(path: str) -> DocResult:
    """
    Récupère le contenu indexé (en-tête + sections) d'un fichier précis sans
    le relire en entier — utile pour un premier aperçu avant d'ouvrir le
    fichier réel si besoin de détail.

    Args:
        path: Chemin du fichier, complet (ex "lib/bot.ts")
            ou juste le nom de fichier (ex "bot.ts")
    """
    if not path or not path.strip():
        return DocResult(not_found_reason="Il faut fournir un chemin de fichier.")

    with db.cursor() as cur:
        rows = cur.execute(SQL, {"path": path, "path_suffix": f"%/{path}"}).fetchall()

    if not rows:
        return DocResult(
            not_found_reason=f"Pas de document indexé pour : {path}. "
            f"Essayez sc_search pour une recherche plus large."
        )

    full_content = "\n\n".join(row["content"] for row in rows)
    return DocResult(
        path=rows[0]["path"],
        title=rows[0]["title"],
        kind=rows[0]["kind"],
        module=rows[0]["module"],
        domain=rows[0]["domain"],
        content=full_content,
    )


def register(mcp):
    @mcp.tool()
    @stats.track("sc_doc_for_file")
    def sc_doc_for_file(path: str) -> DocResult:
        """À partir d'un chemin (ou nom) de fichier, renvoie son contenu indexé reconstitué (en-tête + sections) — sans le lire en entier."""
        return _doc_for_file_impl(path)
