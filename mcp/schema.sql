PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ─── Métadonnées par fichier ────────────────────────────────────────────
CREATE TABLE documents (
    id          INTEGER PRIMARY KEY,
    path        TEXT NOT NULL UNIQUE,    -- ex: "lib/bot.ts"
    title       TEXT NOT NULL,           -- nom de fichier ou titre markdown
    module      TEXT,                    -- ex: "lib", "app", "tests"
    domain      TEXT,                    -- ex: "webhook" (route API), "/automations/[mediaId]" (page) ou NULL
    kind        TEXT NOT NULL,           -- 'readme', 'config', 'lib', 'server-action', 'component', 'api-route', 'page', 'test', 'other'
    sha256      TEXT NOT NULL,           -- hash du fichier brut (rebuilds incrémentaux futurs)
    indexed_at  TEXT NOT NULL            -- ISO8601 UTC
);
CREATE INDEX idx_documents_module ON documents(module);
CREATE INDEX idx_documents_kind   ON documents(kind);
CREATE INDEX idx_documents_domain ON documents(domain);

-- ─── Chunks (source de vérité du contenu indexé) ────────────────────────
CREATE TABLE chunks (
    id              INTEGER PRIMARY KEY,
    document_id     INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    heading_path    TEXT NOT NULL,       -- JSON array: '["norqain.ts","Vue d'ensemble"]'
    anchor          TEXT,                -- slug du dernier heading (liens)
    level           INTEGER NOT NULL,    -- 1, 2 ou 3
    ord             INTEGER NOT NULL,    -- ordre dans le document
    content         TEXT NOT NULL        -- markdown/code brut du chunk
);
CREATE INDEX idx_chunks_document ON chunks(document_id);

-- ─── Index FTS5 en external content (pas de duplication des données) ────
CREATE VIRTUAL TABLE chunks_fts USING fts5(
    content,
    heading_path,
    content='chunks',
    content_rowid='id',
    tokenize='unicode61 remove_diacritics 2'
);

-- ─── Triggers de synchro chunks → chunks_fts ────────────────────────────
CREATE TRIGGER chunks_ai AFTER INSERT ON chunks BEGIN
    INSERT INTO chunks_fts(rowid, content, heading_path)
    VALUES (new.id, new.content, new.heading_path);
END;

CREATE TRIGGER chunks_ad AFTER DELETE ON chunks BEGIN
    INSERT INTO chunks_fts(chunks_fts, rowid, content, heading_path)
    VALUES('delete', old.id, old.content, old.heading_path);
END;

CREATE TRIGGER chunks_au AFTER UPDATE ON chunks BEGIN
    INSERT INTO chunks_fts(chunks_fts, rowid, content, heading_path)
    VALUES('delete', old.id, old.content, old.heading_path);
    INSERT INTO chunks_fts(rowid, content, heading_path)
    VALUES (new.id, new.content, new.heading_path);
END;

-- ─── Lookups exacts (équivalent des modèles Prisma de wa-docs) ──────────
-- Ce projet n'a pas de base SQL : son « schéma » est l'ensemble des clés
-- Upstash Redis (lib/store.ts) et des endpoints Meta Graph appelés (lib/ig.ts).
CREATE TABLE redis_keys (
    key         TEXT PRIMARY KEY,        -- ex: "events:{mediaId}", "rules"
    commands    TEXT NOT NULL,           -- JSON array: '["lpush","ltrim","lrange"]'
    functions   TEXT NOT NULL,           -- JSON array des fonctions exportées qui y touchent
    ttl         TEXT,                    -- expression du TTL si posé (ex "WEEK", "ttl") ou NULL
    source_path TEXT NOT NULL
);

CREATE TABLE meta_endpoints (
    id          INTEGER PRIMARY KEY,
    method      TEXT NOT NULL,           -- GET / POST
    path        TEXT NOT NULL,           -- ex: "/{igId}/media"
    query       TEXT,                    -- ex: "fields=..." (template brut)
    function    TEXT,                    -- fonction exportée qui fait l'appel
    source_path TEXT NOT NULL,
    line        INTEGER NOT NULL
);
