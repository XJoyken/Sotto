from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path

from app.users import GoogleIdentity, SQLiteUserStore


def _now() -> datetime:
    return datetime(2026, 1, 1, 10, 0, tzinfo=UTC)


def _identity() -> GoogleIdentity:
    return GoogleIdentity(
        google_sub="google-sub-1",
        email="alice@example.com",
        name="Alice",
        picture_url="https://example.com/alice.png",
    )


def test_upsert_creates_and_updates_one_user() -> None:
    store = SQLiteUserStore(":memory:")
    now = _now()

    created = store.upsert_google_user(_identity(), now)

    assert created.id
    assert created.google_sub == "google-sub-1"
    assert created.email == "alice@example.com"
    assert created.name == "Alice"
    assert created.tariff == "free"
    assert created.subscription_expires_at is None
    assert created.created_at == now
    assert created.updated_at == now
    assert created.last_login_at == now

    later = now + timedelta(hours=1)
    updated = store.upsert_google_user(
        replace(
            _identity(),
            email="alice.new@example.com",
            name="Alice Updated",
            picture_url="https://example.com/new.png",
        ),
        later,
    )

    assert updated.id == created.id
    assert updated.email == "alice.new@example.com"
    assert updated.name == "Alice Updated"
    assert updated.picture_url == "https://example.com/new.png"
    assert updated.created_at == now
    assert updated.updated_at == later
    assert updated.last_login_at == later
    assert updated.tariff == "free"
    assert store.get(created.id) == updated
    assert store.get("missing-user") is None

    store.close()


def test_memory_store_can_be_closed_and_reopened() -> None:
    store = SQLiteUserStore(":memory:")
    created = store.upsert_google_user(_identity(), _now())
    store.close()

    assert store.get(created.id) is None

    store.close()


def test_file_store_is_lazy_private_and_creates_its_directory(tmp_path: Path) -> None:
    path = tmp_path / "nested" / "users.db"
    store = SQLiteUserStore(path)

    assert not path.exists()
    assert store.get("missing-user") is None
    assert path.exists()
    assert path.stat().st_mode & 0o777 == 0o600
    assert path.parent.stat().st_mode & 0o777 == 0o700

    store.close()
