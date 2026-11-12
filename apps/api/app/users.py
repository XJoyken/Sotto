"""User accounts and the SQLite adapter behind the user store seam."""

import sqlite3
from dataclasses import dataclass
from datetime import datetime
from os import chmod
from pathlib import Path
from threading import RLock
from typing import Protocol
from uuid import uuid4


class UserStoreError(RuntimeError):
    """Raised when stored user data cannot be read or written."""


@dataclass(frozen=True)
class GoogleIdentity:
    """Verified profile fields returned by Google."""

    google_sub: str
    email: str
    name: str | None
    picture_url: str | None


@dataclass(frozen=True)
class User:
    id: str
    google_sub: str
    email: str
    name: str | None
    picture_url: str | None
    tariff: str
    subscription_expires_at: datetime | None
    created_at: datetime
    updated_at: datetime
    last_login_at: datetime


class UserStore(Protocol):
    """The only persistence seam for user accounts."""

    def get(self, user_id: str) -> User | None: ...

    def upsert_google_user(self, identity: GoogleIdentity, now: datetime) -> User: ...

    def close(self) -> None: ...


_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    google_sub TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL,
    name TEXT,
    picture_url TEXT,
    tariff TEXT NOT NULL DEFAULT 'free'
        CHECK (tariff IN ('free', 'pro', 'team', 'group')),
    subscription_expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_login_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
"""


class SQLiteUserStore:
    """Lazy SQLite implementation of :class:`UserStore`.

    The connection is opened on the first read or write, so importing the app
    or collecting tests never creates a database file. A single process and a
    small lock are enough for the pilot scale; Postgres replaces this adapter
    later without changing the auth code.
    """

    def __init__(self, path: str | Path) -> None:
        self._path = str(path)
        self._lock = RLock()
        self._connection: sqlite3.Connection | None = None

    def get(self, user_id: str) -> User | None:
        with self._lock:
            connection = self._connect_locked()
            row = connection.execute(
                "SELECT * FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
        return None if row is None else _row_to_user(row)

    def upsert_google_user(self, identity: GoogleIdentity, now: datetime) -> User:
        stamp = now.isoformat()
        with self._lock:
            connection = self._connect_locked()
            row = connection.execute(
                """
                INSERT INTO users (
                    id,
                    google_sub,
                    email,
                    name,
                    picture_url,
                    tariff,
                    subscription_expires_at,
                    created_at,
                    updated_at,
                    last_login_at
                )
                VALUES (?, ?, ?, ?, ?, 'free', NULL, ?, ?, ?)
                ON CONFLICT(google_sub) DO UPDATE SET
                    email = excluded.email,
                    name = excluded.name,
                    picture_url = excluded.picture_url,
                    updated_at = excluded.updated_at,
                    last_login_at = excluded.last_login_at
                RETURNING *
                """,
                (
                    uuid4().hex,
                    identity.google_sub,
                    identity.email,
                    identity.name,
                    identity.picture_url,
                    stamp,
                    stamp,
                    stamp,
                ),
            ).fetchone()
            connection.commit()
        if row is None:
            raise UserStoreError("Не удалось сохранить пользователя.")
        return _row_to_user(row)

    def close(self) -> None:
        with self._lock:
            if self._connection is not None:
                self._connection.close()
                self._connection = None

    def _connect_locked(self) -> sqlite3.Connection:
        if self._connection is not None:
            return self._connection

        if self._path == ":memory:":
            connection = sqlite3.connect(":memory:", check_same_thread=False)
        else:
            path = Path(self._path)
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            connection = sqlite3.connect(path, check_same_thread=False)
            chmod(path, 0o600)
            connection.execute("PRAGMA journal_mode=WAL")

        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA busy_timeout=5000")
        connection.execute("PRAGMA foreign_keys=ON")
        connection.executescript(_SCHEMA)
        connection.commit()
        self._connection = connection
        return connection


def _row_to_user(row: sqlite3.Row) -> User:
    return User(
        id=str(row["id"]),
        google_sub=str(row["google_sub"]),
        email=str(row["email"]),
        name=_optional_text(row["name"]),
        picture_url=_optional_text(row["picture_url"]),
        tariff=str(row["tariff"]),
        subscription_expires_at=_optional_datetime(row["subscription_expires_at"]),
        created_at=_datetime(row["created_at"]),
        updated_at=_datetime(row["updated_at"]),
        last_login_at=_datetime(row["last_login_at"]),
    )


def _datetime(value: object) -> datetime:
    if not isinstance(value, str):
        raise UserStoreError("В базе повреждена дата пользователя.")
    return datetime.fromisoformat(value)


def _optional_datetime(value: object) -> datetime | None:
    if value is None:
        return None
    return _datetime(value)


def _optional_text(value: object) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise UserStoreError("В базе повреждено текстовое поле пользователя.")
    return value
