import re
from ..chunker import Chunk, MAX_CHARS, MIN_CHARS, OVERLAP

# Bloc JSDoc en tout début de fichier : /** ... */
_HEADER_BLOCK_RE = re.compile(r"\A\s*/\*\*(.*?)\*/", re.DOTALL)

# Dividers de section façon "// ─── Titre ──────────" (utilisés dans ~100
# fichiers scripts/lib/app du projet). Accepte "─", "—" ou "-" comme trait.
_DIVIDER_RE = re.compile(
    r"^[ \t]*//[ \t]*[─—\-]{2,}[ \t]*(.*?)[ \t]*[─—\-]{2,}[ \t]*$", re.MULTILINE
)

# Déclaration exportée précédée directement d'un commentaire JSDoc.
_JSDOC_EXPORT_RE = re.compile(
    r"/\*\*(.*?)\*/\s*\n\s*"
    r"(export\s+(?:default\s+)?(?:async\s+)?"
    r"(?:function|const|class|interface|type)\s+([A-Za-z0-9_]+)[^\n{;]*)",
    re.DOTALL,
)


def _clean_comment_block(raw: str) -> str:
    lines = []
    for line in raw.splitlines():
        line = re.sub(r"^\s*\*+\s?", "", line.rstrip())
        lines.append(line)
    return "\n".join(lines).strip()


def _extract_header(raw_code: str) -> tuple[str, int]:
    """
    Retourne (texte du header nettoyé, offset dans raw_code où le corps
    "utile" commence — après le bloc /** */ ou le run de lignes // initial).
    """
    m = _HEADER_BLOCK_RE.match(raw_code)
    if m:
        return _clean_comment_block(m.group(1)), m.end()

    # Sinon : run de lignes "//" (hors dividers) en tout début de fichier.
    collected = []
    offset = 0
    for line in raw_code.splitlines(keepends=True):
        stripped = line.strip()
        if stripped.startswith("//") and not _DIVIDER_RE.match(line):
            collected.append(stripped.removeprefix("//").strip())
            offset += len(line)
            continue
        if stripped == "":
            offset += len(line)
            continue
        break
    return "\n".join(collected).strip(), offset


def chunk_typescript(doc_path: str, doc_title: str, raw_code: str) -> list[Chunk]:
    """
    Découpe un fichier .ts/.tsx en chunks :
      1. Header (JSDoc ou // en tête de fichier) → chunk "Vue d'ensemble".
      2. Corps découpé sur les dividers "// ─── Titre ───" (fenêtre glissante
         si une section dépasse MAX_CHARS) ; à défaut, tout le corps en un
         bloc "Code" (fenêtré si besoin).
      3. Déclarations exportées précédées d'un JSDoc → un chunk dédié par
         déclaration, pour un lookup précis (ex: recherche d'une fonction).
    """
    chunks: list[Chunk] = []
    ord_counter = 0

    header, body_start = _extract_header(raw_code)
    if len(header) >= MIN_CHARS:
        chunks.append(
            Chunk(doc_path, doc_title, [doc_title, "Vue d'ensemble"], 2, header, 0)
        )
        ord_counter += 1

    body = raw_code[body_start:]
    dividers = list(_DIVIDER_RE.finditer(body))
    sections: list[tuple[str, str]] = []
    if dividers:
        for i, m in enumerate(dividers):
            title = m.group(1).strip() or f"Section {i + 1}"
            start = m.end()
            end = dividers[i + 1].start() if i + 1 < len(dividers) else len(body)
            content = body[start:end].strip()
            if content:
                sections.append((title, content))
    else:
        stripped_body = body.strip()
        if stripped_body:
            sections.append(("Code", stripped_body))

    for title, content in sections:
        if len(content) < MIN_CHARS:
            continue
        if len(content) <= MAX_CHARS:
            chunks.append(
                Chunk(doc_path, doc_title, [doc_title, title], 2, content, ord_counter)
            )
            ord_counter += 1
        else:
            old_start = 0
            while old_start < len(content):
                new_start = old_start + MAX_CHARS - OVERLAP
                chunks.append(
                    Chunk(
                        doc_path,
                        doc_title,
                        [doc_title, title],
                        2,
                        content[old_start : old_start + MAX_CHARS],
                        ord_counter,
                    )
                )
                ord_counter += 1
                old_start = new_start

    for m in _JSDOC_EXPORT_RE.finditer(raw_code):
        comment = _clean_comment_block(m.group(1))
        if len(comment) < MIN_CHARS:
            continue
        decl_line = re.sub(r"\s+", " ", m.group(2)).strip()
        name = m.group(3)
        content = f"```typescript\n{decl_line}\n```\n\n{comment}"
        chunks.append(
            Chunk(doc_path, doc_title, [doc_title, name], 3, content, ord_counter)
        )
        ord_counter += 1

    return [c for c in chunks if len(c.content) >= MIN_CHARS]
