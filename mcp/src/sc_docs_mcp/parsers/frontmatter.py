import frontmatter


def parse_frontmatter(raw: str) -> tuple[dict, str]:
    post = frontmatter.loads(raw)
    return post.metadata, post.content
