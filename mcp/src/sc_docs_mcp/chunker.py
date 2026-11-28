from dataclasses import dataclass
import frontmatter
import re

MAX_CHARS = 6000  # ≈ 1500 tokens
OVERLAP = 800
MIN_CHARS = 50


@dataclass
class Chunk:
    doc_path: str
    doc_title: str
    heading_path: list[str]
    level: int
    content: str
    ord: int


def chunk_document(doc_path: str, doc_title: str, md: str) -> list[Chunk]:
    """
    Découpe un .md en chunks.

    Algorithme :
      1. Retirer le frontmatter (entre les --- en début de fichier).
      2. Split sur les H2 (regex sur ^## ).
      3. Pour chaque section H2 :
         - Si len(body) <= MAX_CHARS → un chunk niveau 2.
         - Sinon, split sur les H3.
           - Si pas de H3 ou H3 toujours trop grand → fenêtre glissante.
      4. Si pas de H2 du tout : fenêtre glissante directe sur tout le doc.
      5. Skip les chunks < MIN_CHARS.
    """
    chunks = []
    ord = 0

    # 1. Retire le frontmatter
    post = frontmatter.loads(md)
    body = post.content.strip()

    # 2. Cherche des H2
    sections_h2 = re.findall(
        r"^## (.+?)$\n(.*?)(?=^## |\Z)", body, flags=re.MULTILINE | re.DOTALL
    )

    # récupérer l'introduction avant le premier H2
    if sections_h2:
        first_h2_match = re.search(r"^## ", body, flags=re.MULTILINE)
        if first_h2_match:
            intro_content = body[: first_h2_match.start()].strip()
            if len(intro_content) >= MIN_CHARS:
                chunks.append(
                    Chunk(
                        doc_path=doc_path,
                        doc_title=doc_title,
                        heading_path=[doc_title],
                        level=1,
                        content=intro_content,
                        ord=ord,
                    )
                )
                ord += 1

    # 4. pas de H2 du tout = fenêtre glissante
    if not sections_h2:
        old_start = 0
        while old_start < len(body):
            new_start = old_start + MAX_CHARS - OVERLAP
            chunks.append(
                Chunk(
                    doc_path=doc_path,
                    doc_title=doc_title,
                    heading_path=[doc_title],
                    level=1,
                    content=body[old_start : old_start + MAX_CHARS],
                    ord=ord,
                )
            )
            ord += 1
            old_start = new_start

    # 3. section H2
    for h2_title, h2_content in sections_h2:
        h2_content = h2_content.strip()

        if len(h2_content) < MIN_CHARS:
            continue

        # cherche des H3
        sections_h3 = re.findall(
            r"^### (.+?)$\n?(.*?)(?=^### |\Z)",
            h2_content,
            flags=re.MULTILINE | re.DOTALL,
        )

        # H3 existent = traiter
        # extraire le contenu AVANT le premier H3 important
        if sections_h3:
            first_h3_match = re.search(r"^### ", h2_content, flags=re.MULTILINE)
            if first_h3_match:
                content_before_h3 = h2_content[: first_h3_match.start()].strip()
                if len(content_before_h3) >= MIN_CHARS:
                    chunks.append(
                        Chunk(
                            doc_path=doc_path,
                            doc_title=doc_title,
                            heading_path=[doc_title, h2_title],
                            level=2,
                            content=content_before_h3,
                            ord=ord,
                        )
                    )
                    ord += 1

            for h3_title, h3_content in sections_h3:
                h3_content = h3_content.strip()

                if len(h3_content) < MIN_CHARS:
                    continue

                if len(h3_content) <= MAX_CHARS:
                    chunks.append(
                        Chunk(
                            doc_path=doc_path,
                            doc_title=doc_title,
                            heading_path=[doc_title, h2_title, h3_title],
                            level=3,
                            content=h3_content,
                            ord=ord,
                        )
                    )
                    ord += 1
                else:
                    # H3 trop gros = fenêtre glissante
                    old_start = 0
                    while old_start < len(h3_content):
                        new_start = old_start + MAX_CHARS - OVERLAP
                        chunks.append(
                            Chunk(
                                doc_path=doc_path,
                                doc_title=doc_title,
                                heading_path=[doc_title, h2_title, h3_title],
                                level=3,
                                content=h3_content[old_start : old_start + MAX_CHARS],
                                ord=ord,
                            )
                        )
                        ord += 1
                        old_start = new_start

        # traiter H2 directement
        else:
            if len(h2_content) <= MAX_CHARS:
                chunks.append(
                    Chunk(
                        doc_path=doc_path,
                        doc_title=doc_title,
                        heading_path=[doc_title, h2_title],
                        level=2,
                        content=h2_content,
                        ord=ord,
                    )
                )
                ord += 1
            else:
                # H2 trop gros sans H3 = fenêtre glissante
                old_start = 0
                while old_start < len(h2_content):
                    new_start = old_start + MAX_CHARS - OVERLAP
                    chunks.append(
                        Chunk(
                            doc_path=doc_path,
                            doc_title=doc_title,
                            heading_path=[doc_title, h2_title],
                            level=2,
                            content=h2_content[old_start : old_start + MAX_CHARS],
                            ord=ord,
                        )
                    )
                    ord += 1
                    old_start = new_start

    # Skip les chunks trop petits
    return [c for c in chunks if len(c.content) >= MIN_CHARS]
