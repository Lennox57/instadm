import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path

DB_PATH = Path(
    os.environ.get("SC_DOCS_DB_PATH", Path(__file__).parents[2] / "index.db")
)


def connect_readonly() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row  # pour accéder aux colonnes par nom
    conn.execute("PRAGMA query_only = ON")
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row  # pour accéder aux colonnes par nom
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


@contextmanager
def cursor():
    """Usage: `with db.cursor() as cur: cur.execute(...)`"""
    conn = connect_readonly()
    try:
        yield conn.cursor()
    finally:
        conn.close()


@contextmanager
def cursor_write():
    """Usage: `with db.cursor() as cur: cur.execute(...)`"""
    conn = connect()
    try:
        yield conn.cursor()
    finally:
        conn.close()
