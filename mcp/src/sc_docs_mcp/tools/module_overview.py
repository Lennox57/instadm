import json

from pydantic import BaseModel

from .. import db, stats


class ModuleFile(BaseModel):
    path: str
    content: str


class ModuleOverview(BaseModel):
    module: str | None = None
    count: int = 0
    files: list[ModuleFile] = []
    not_found_reason: str | None = None


def _candidates(module: str) -> list[str]:
    """Accepte singulier/pluriel indifféremment ('test' == 'tests')."""
    m = module.strip().lower()
    return [m, m[:-1]] if m.endswith("s") else [m, m + "s"]


def _module_overview_impl(module: str) -> ModuleOverview:
    """
    Vue d'ensemble condensée d'un module entier : concatène le premier chunk
    (en-tête / intro) de chaque fichier indexé du module — au lieu d'ouvrir
    chaque fichier un par un.

    Args:
        module: Nom du module ("lib", "app", "tests") ou d'un kind
            ("page", "component", "api-route", "server-action", "config"…)
    """
    if not module or not module.strip():
        return ModuleOverview(not_found_reason="Il faut fournir un module.")

    cands = _candidates(module)
    placeholders = ",".join("?" for _ in cands)
    sql = f"""
        SELECT c.content, c.heading_path, d.path
        FROM chunks c
        JOIN documents d ON d.id = c.document_id
        WHERE (d.module IN ({placeholders}) OR d.kind IN ({placeholders}))
        AND c.ord = 0
        ORDER BY d.path
    """

    with db.cursor() as cur:
        rows = cur.execute(sql, cands + cands).fetchall()

    if not rows:
        return ModuleOverview(
            not_found_reason=f"Aucun document indexé pour ce module : {module}"
        )

    files = [ModuleFile(path=row["path"], content=row["content"]) for row in rows]
    return ModuleOverview(module=module, count=len(files), files=files)


def register(mcp):
    @mcp.tool()
    @stats.track("sc_module_overview")
    def sc_module_overview(module: str) -> ModuleOverview:
        """Vue d'ensemble d'un module (ex 'lib', 'app', 'pages', 'components', 'api-route') : en-tête de chaque fichier indexé, sans les ouvrir un par un."""
        return _module_overview_impl(module)
