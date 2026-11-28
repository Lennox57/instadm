import functools
import json
import logging
import os
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

log = logging.getLogger("sc-docs.stats")

STATS_DB_PATH = Path(
    os.environ.get("SC_DOCS_STATS_DB_PATH", Path(__file__).parents[2] / "stats.db")
)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS tool_calls (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    tool         TEXT    NOT NULL,
    called_at    TEXT    NOT NULL,
    params       TEXT,
    duration_ms  REAL    NOT NULL,
    success      INTEGER NOT NULL,
    error        TEXT,
    result_count INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tool_calls_tool      ON tool_calls(tool);
CREATE INDEX IF NOT EXISTS idx_tool_calls_called_at ON tool_calls(called_at);
"""


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(STATS_DB_PATH, timeout=2.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    return conn


def init() -> None:
    """Crée la base/table si absente. Idempotent, appelé à l'import du module."""
    try:
        with _connect() as conn:
            conn.executescript(_SCHEMA)
    except Exception as e:  # ne doit jamais empêcher le serveur de démarrer
        log.warning("stats: init impossible (%s)", e)


@contextmanager
def _cursor():
    conn = _connect()
    try:
        yield conn.cursor()
        conn.commit()
    finally:
        conn.close()


def _safe_params(args: tuple, kwargs: dict) -> str | None:
    """Sérialise les paramètres d'appel en JSON, en tronquant les valeurs longues."""
    try:
        data = dict(kwargs)
        # les tools sont appelés en kwargs par FastMCP ; args positionnels en secours
        for i, v in enumerate(args):
            data.setdefault(f"arg{i}", v)
        # tronque les chaînes trop longues (ex: query) pour limiter le volume
        for k, v in data.items():
            if isinstance(v, str) and len(v) > 500:
                data[k] = v[:500] + "…"
        return json.dumps(data, ensure_ascii=False, default=str)
    except Exception:
        return None


def _result_count(result) -> int | None:
    """Déduit un nombre de résultats du retour du tool."""
    if result is None:
        return 0
    if hasattr(result, "hits"):  # SearchResult
        return len(result.hits)
    if hasattr(result, "tools"):  # UsageStats
        return len(result.tools)
    if isinstance(result, (list, tuple)):
        return len(result)
    return 1


def record(
    tool: str,
    params: str | None,
    duration_ms: float,
    success: bool,
    error: str | None,
    result_count: int | None,
) -> None:
    """Insert une ligne. Jamais bloquant : log un WARNING si l'écriture échoue."""
    try:
        with _cursor() as cur:
            cur.execute(
                """
                INSERT INTO tool_calls
                    (tool, called_at, params, duration_ms, success, error, result_count)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    tool,
                    datetime.now(timezone.utc).isoformat(),
                    params,
                    duration_ms,
                    1 if success else 0,
                    error,
                    result_count,
                ),
            )
    except Exception as e:
        log.warning("stats: écriture impossible pour %s (%s)", tool, e)


def track(tool_name: str):
    """
    Décorateur qui chronomètre un tool et enregistre l'appel dans stats.db.

    À empiler SOUS @mcp.tool() :
        @mcp.tool()
        @stats.track("sc_search")
        def sc_search(...): ...

    functools.wraps préserve la signature, indispensable car FastMCP introspecte
    la fonction pour générer le schéma JSON du tool.
    """

    def deco(fn):
        @functools.wraps(fn)
        def wrapper(*args, **kwargs):
            t0 = time.perf_counter()
            success, error, result = True, None, None
            try:
                result = fn(*args, **kwargs)
                return result
            except Exception as e:
                success, error = False, str(e)
                raise
            finally:
                record(
                    tool=tool_name,
                    params=_safe_params(args, kwargs),
                    duration_ms=(time.perf_counter() - t0) * 1000,
                    success=success,
                    error=error,
                    result_count=_result_count(result),
                )

        return wrapper

    return deco


init()
