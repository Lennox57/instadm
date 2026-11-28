"""
Extraction des lookups exacts depuis le code TypeScript :
  - clés Redis utilisées dans lib/store.ts (redis.get("account"), p.lrange(`events:${id}`)…)
  - endpoints Meta Graph appelés dans lib/ig.ts (call("/me/messages", { method: "POST" })…)

Pas de vrai parser TS : des regex suffisent, le code de ces deux fichiers est
régulier. Les templates `${x}` sont normalisés en `{x}`.
"""

import re
from dataclasses import dataclass, field

_TEMPLATE_RE = re.compile(r"\$\{([^{}]*)\}")
_IDENT_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")

# Déclaration englobante : "export const foo =", "export async function foo(", "function foo(", "const foo ="
_DECL_RE = re.compile(
    r"^(?:export\s+)?(?:async\s+)?(?:function\s+([A-Za-z0-9_]+)|const\s+([A-Za-z0-9_]+)\s*=)",
    re.MULTILINE,
)

_REDIS_CMDS = "get|set|del|hget|hset|hdel|hgetall|lpush|ltrim|lrange|expire|incr|sadd|srem|smembers|zadd|zrange"
_REDIS_RE = re.compile(rf"\.({_REDIS_CMDS})(?:<[^>()]*>)?\(\s*([`\"'])(.+?)\2", re.DOTALL)
_TTL_RE = re.compile(r"\{\s*(?:nx:\s*true,\s*)?ex:\s*([A-Za-z0-9_]+)")

# call<…>("…") ou rawCall<…>(`…`) — le générique peut contenir des accolades, jamais "(".
_META_RE = re.compile(r"\b(?:call|rawCall)\s*(?:<[^()]*?>)?\(\s*([`\"])(.+?)\1", re.DOTALL)


def _norm(s: str) -> str:
    """`${mediaId}` → `{mediaId}`, `${encodeURIComponent(message)}` → `{message}`; coupe un `${` non fermé."""
    s = re.sub(r"\$\{[^}]*$", "", s, flags=re.DOTALL)
    def repl(m: re.Match) -> str:
        idents = _IDENT_RE.findall(m.group(1))
        return "{" + (idents[-1] if idents else "") + "}"
    return _TEMPLATE_RE.sub(repl, s).strip()


def _enclosing(code: str, pos: int) -> str | None:
    name = None
    for m in _DECL_RE.finditer(code, 0, pos):
        name = m.group(1) or m.group(2)
    return name


def _line(code: str, pos: int) -> int:
    return code.count("\n", 0, pos) + 1


@dataclass
class RedisKey:
    key: str
    commands: list[str] = field(default_factory=list)
    functions: list[str] = field(default_factory=list)
    ttl: str | None = None


def parse_redis_keys(code: str) -> list[RedisKey]:
    keys: dict[str, RedisKey] = {}
    for m in _REDIS_RE.finditer(code):
        cmd, key = m.group(1), _norm(m.group(3))
        # "events:{id}" et "events:{mediaId}" sont la même famille de clés : regroupées sous le 1er nom vu.
        family = re.sub(r"\{[^}]*\}", "{}", key)
        k = keys.setdefault(family, RedisKey(key))
        if cmd not in k.commands:
            k.commands.append(cmd)
        fn = _enclosing(code, m.start())
        if fn and fn not in k.functions:
            k.functions.append(fn)
        if cmd == "set":
            # options sur la même instruction (jusqu'au ";" ou à la fin de ligne suivante)
            tail = code[m.end() : m.end() + 200].split(";", 1)[0]
            t = _TTL_RE.search(tail)
            if t:
                ttl = t.group(1)
                # minuscule = paramètre de la fonction : la durée réelle est passée par l'appelant
                k.ttl = f"{ttl} (paramètre, fixé par l'appelant)" if ttl.islower() else ttl
    return list(keys.values())


@dataclass
class MetaEndpoint:
    method: str
    path: str
    query: str | None
    function: str | None
    line: int


def parse_meta_endpoints(code: str) -> list[MetaEndpoint]:
    out = []
    for m in _META_RE.finditer(code):
        raw = _norm(m.group(2))
        if raw in ("{path}",) or raw.startswith("{GRAPH}"):
            continue  # définition du helper lui-même, pas un endpoint
        path, _, query = raw.partition("?")
        tail = code[m.end() : m.end() + 300]
        # "method: X" dans les options de cet appel (avant le prochain appel)
        tail = re.split(r"\b(?:call|rawCall)\s*[<(]", tail, maxsplit=1)[0]
        meth = re.search(r"method:\s*\"([A-Z]+)\"", tail)
        out.append(
            MetaEndpoint(
                method=meth.group(1) if meth else "GET",
                path=path,
                query=query or None,
                function=_enclosing(code, m.start()),
                line=_line(code, m.start()),
            )
        )
    return out
