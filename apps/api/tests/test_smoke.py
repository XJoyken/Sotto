"""Tests for the public smoke URL and access-header helpers."""

import pytest

from app.smoke import access_headers, health_url, spa_url, websocket_url


def test_https_urls() -> None:
    base = "https://sotto.xjoyken.dev"
    assert health_url(base) == "https://sotto.xjoyken.dev/api/health"
    assert spa_url(base) == "https://sotto.xjoyken.dev/"
    assert websocket_url(base) == "wss://sotto.xjoyken.dev/ws"


def test_http_urls_and_trailing_slash() -> None:
    base = "http://localhost:8080/"
    assert health_url(base) == "http://localhost:8080/api/health"
    assert spa_url(base) == "http://localhost:8080/"
    assert websocket_url(base) == "ws://localhost:8080/ws"


def test_path_prefix_is_preserved() -> None:
    base = "https://example.test/sotto"
    assert health_url(base) == "https://example.test/sotto/api/health"
    assert spa_url(base) == "https://example.test/sotto/"
    assert websocket_url(base) == "wss://example.test/sotto/ws"


def test_invalid_base_url_is_rejected() -> None:
    with pytest.raises(ValueError, match="absolute"):
        health_url("sotto.xjoyken.dev")


def test_access_headers_are_optional() -> None:
    assert access_headers(None, None) == {}
    assert access_headers("", "  ") == {}


def test_access_headers_require_both_values() -> None:
    with pytest.raises(ValueError, match="together"):
        access_headers("client-id", None)
    with pytest.raises(ValueError, match="together"):
        access_headers(None, "client-secret")


def test_access_headers_are_returned_when_complete() -> None:
    assert access_headers("id", "secret") == {
        "CF-Access-Client-Id": "id",
        "CF-Access-Client-Secret": "secret",
    }
