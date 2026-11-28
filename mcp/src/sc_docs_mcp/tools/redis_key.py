import json

from pydantic import BaseModel

from .. import db, stats


class RedisKeyInfo(BaseModel):
    key: str
    commands: list[str]
    functions: list[str]
    ttl: str | None
    source_path: str


class RedisKeys(BaseModel):
    query: str | None
    keys: list[RedisKeyInfo]
    not_found_reason: str | None = None


def _redis_key_impl(key: str | None = None) -> RedisKeys:
    """
    Lookup des clés Upstash Redis du projet (lib/store.ts) : commandes utilisées,
    fonctions qui les lisent/écrivent, TTL. Sans argument : toutes les clés.

    Args:
        key: Nom ou préfixe de clé (ex "events", "rules", "page_token_cache"),
            insensible à la casse. Vide = tout lister.
    """
    q = (key or "").strip().lower()
    with db.cursor() as cur:
        rows = cur.execute(
            "SELECT * FROM redis_keys WHERE :q = '' OR LOWER(key) LIKE :like OR LOWER(functions) LIKE :fn ORDER BY key",
            {"q": q, "like": f"{q}%", "fn": f"%{q}%"},
        ).fetchall()
    keys = [
        RedisKeyInfo(
            key=r["key"],
            commands=json.loads(r["commands"]),
            functions=json.loads(r["functions"]),
            ttl=r["ttl"],
            source_path=r["source_path"],
        )
        for r in rows
    ]
    return RedisKeys(
        query=key,
        keys=keys,
        not_found_reason=None if keys else f"Aucune clé Redis ne correspond à : {key}",
    )


def register(mcp):
    @mcp.tool()
    @stats.track("sc_redis_key")
    def sc_redis_key(key: str | None = None) -> RedisKeys:
        """Clés Upstash Redis du projet (lib/store.ts) : commandes, fonctions qui y touchent, TTL. Filtre par nom/préfixe de clé ou nom de fonction ; vide = toutes."""
        return _redis_key_impl(key)
