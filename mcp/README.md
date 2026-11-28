# sc-docs MCP Server

Serveur MCP qui indexe le code source de Simplechat / InstaAutoDM (`lib/`,
`app/`, `tests/`, README, `.env.example`, `vercel.json`) dans une base
SQLite+FTS5, et l'expose via des outils IA (Claude Code, Cursor). Objectif :
éviter de relire des fichiers entiers à chaque question — Claude interroge
l'index à la place.

Même architecture que `wa-docs` (watch-advisor) : indexeur → SQLite/FTS5 →
tools MCP. Les lookups exacts sont adaptés à ce repo : pas de Prisma ici, le
« schéma » de l'app ce sont ses clés Upstash Redis et ses appels Meta Graph.

## Installation

Python 3.12+ requis.

```bash
cd mcp
python3.12 -m venv .venv
source .venv/bin/activate
pip install -e .
```

**Construire l'index** (une fois, puis après chaque changement de code
notable — pas de watcher) :

```bash
python -m sc_docs_mcp.indexer
```

**Enregistrer le serveur auprès de Claude Code** : le fichier `.mcp.json` à
la racine du repo déclare le serveur `sc-docs`. Relance Claude Code après
l'installation et accepte le serveur quand il le propose.

## Outils disponibles

| Outil | Utilisation |
|-------|-------------|
| `sc_search` | Recherche fulltext dans le code indexé : « page token cache », « follow gate »… |
| `sc_redis_key` | Clés Upstash Redis (`lib/store.ts`) : commandes, fonctions qui y touchent, TTL. Ex `events`, `rules`, vide = toutes. |
| `sc_meta_endpoint` | Appels Meta Graph API (`lib/ig.ts`) : méthode, chemin, champs, fonction, ligne. Ex `messages`, `media`. |
| `sc_module_overview` | Vue d'ensemble d'un module ou d'un type (`lib`, `pages`, `components`, `api-route`…). |
| `sc_doc_for_file` | Contenu indexé d'un fichier précis, par chemin ou nom (`bot.ts`). |
| `sc_usage_stats` | Stats d'utilisation des tools eux-mêmes (appels, erreurs, durée). |

Tu n'as pas à les appeler toi-même : Claude Code les choisit selon la question.

### Exemples de questions

- *« Quelles clés Redis ont un TTL ? »* → `sc_redis_key()`
- *« Où est-ce qu'on envoie les DM ? »* → `sc_meta_endpoint("messages")`
- *« Comment marche le cache de la liste des reels ? »* → `sc_search("videos cache")`
- *« Résume-moi toutes les pages du dashboard »* → `sc_module_overview("pages")`

## Ce qui est indexé

- `README.md`, `AGENTS.md`, `mcp/README.md`, `.env.example`, `vercel.json`, `next.config.ts`
- `lib/**/*.ts`, `app/**/*.ts(x)`, `tests/**/*.ts`

Types (`kind`) : `lib`, `page` (page/layout/loading), `component`,
`server-action` (`app/actions.ts`), `api-route`, `test`, `readme`, `config`.
Pour une page, `domain` est la route servie (ex `/automations/[mediaId]`).

Chaque fichier TS/TSX est découpé sur son commentaire de tête, ses dividers
`// ─── Titre ───` s'il y en a, plus un chunk par déclaration exportée
documentée en JSDoc.

## Variables d'environnement

| Variable | Défaut | Rôle |
|---|---|---|
| `SC_DOCS_DB_PATH` | `mcp/index.db` | Chemin de l'index SQLite |
| `SC_DOCS_STATS_DB_PATH` | `mcp/stats.db` | Chemin de la base de stats d'usage |
| `SC_DOCS_AUTO_REBUILD` | `false` | Rebuild auto au démarrage si l'index est absent |
| `SC_DOCS_MAX_AGE_DAYS` | `7` | Seuil (jours) avant WARNING d'index périmé |
| `SC_DOCS_LOG_LEVEL` | `INFO` | Niveau de log (sur stderr, jamais stdout) |

`mcp` est figé en `<2` : le code utilise `FastMCP`, renommé `MCPServer` en 2.x.
