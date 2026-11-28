import logging
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

from mcp.server.fastmcp import FastMCP

# stderr et pas stdout : stdout est réservé au protocole MCP
# (si tu fais un print() quelque part, tu casses la communication)
logging.basicConfig(
    level=os.environ.get("SC_DOCS_LOG_LEVEL", "INFO"),
    stream=sys.stderr,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
log = logging.getLogger("sc-docs")

mcp = FastMCP("simplechat-docs")


def _check_index_freshness() -> None:
    """
    Vérifie au boot l'état de l'index.

      - Si index.db n'existe pas et SC_DOCS_AUTO_REBUILD=true : rebuild.
      - Si index.db n'existe pas sinon : log ERROR + raise (on ne peut
        rien faire sans index).
      - Si index.db a plus de SC_DOCS_MAX_AGE_DAYS jours : log WARNING
        (mais on continue, l'index reste utilisable).
    """
    db_path = Path(
        os.environ.get("SC_DOCS_DB_PATH", Path(__file__).parents[2] / "index.db")
    )
    auto_rebuild = os.getenv("SC_DOCS_AUTO_REBUILD", "false")

    if not db_path.exists():
        if auto_rebuild == "true":
            log.warning("index.db manquant, rebuild auto activé")
            from .indexer import build

            build()
        else:
            log.error("index.db introuvable et auto-rebuild désactivé")
            raise FileNotFoundError(
                f"Index manquant: {db_path}. Lance `python -m sc_docs_mcp.indexer` "
                f"(ou mets SC_DOCS_AUTO_REBUILD=true)."
            )
    else:
        max_age = int(os.environ.get("SC_DOCS_MAX_AGE_DAYS", "7"))
        now = datetime.now(timezone.utc)
        indexed_at = datetime.fromtimestamp(db_path.stat().st_mtime, tz=timezone.utc)
        age_days = (now - indexed_at).days
        if age_days > max_age:
            log.warning(
                f"index.db a {age_days} jours (> {max_age}), considérer un rebuild "
                f"(`python -m sc_docs_mcp.indexer`)"
            )


_check_index_freshness()

# Chaque module tools/*.py expose une fonction register(mcp) qui décore
# ses fonctions avec @mcp.tool(). On les appelle ici, dans l'ordre.
from .tools import (  # noqa: E402
    doc_for_file,
    module_overview,
    meta_endpoint,
    redis_key,
    search,
    usage,
)

for module in (search, redis_key, meta_endpoint, module_overview, doc_for_file, usage):
    module.register(mcp)
