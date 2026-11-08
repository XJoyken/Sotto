"""LibreOffice first-page preview conversion and temporary file cleanup."""

import subprocess
import tempfile
from pathlib import Path

import pytest

from app.previews import LibreOfficePreviewConverter

PREVIEW_PNG = b"\x89PNG\r\n\x1a\n" + b"converted first page"


def test_first_page_png_converts_through_a_temporary_file_and_cleans_it_up(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    captured: list[list[str]] = []
    sources: list[Path] = []

    def fake_run(command: list[str], **_: object) -> subprocess.CompletedProcess[bytes]:
        captured.append(command)
        source = Path(command[-1])
        sources.append(source)
        assert source.exists()
        assert source.suffix == ".pdf"
        source.with_suffix(".png").write_bytes(PREVIEW_PNG)
        return subprocess.CompletedProcess(command, 0, b"", b"")

    monkeypatch.setattr(subprocess, "run", fake_run)

    preview = LibreOfficePreviewConverter().first_page_png(".pdf", b"%PDF-1.4 body")

    assert preview == PREVIEW_PNG
    assert len(captured) == 1
    command = captured[0]
    assert command[0] == "soffice"
    assert "--headless" in command
    assert "--convert-to" in command
    assert command[command.index("--convert-to") + 1] == "png"
    assert not sources[0].exists()
    assert list(tmp_path.iterdir()) == []


def test_first_page_png_finds_a_numbered_first_page_output(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))

    def fake_run(command: list[str], **_: object) -> subprocess.CompletedProcess[bytes]:
        source = Path(command[-1])
        (source.parent / "material-1.png").write_bytes(PREVIEW_PNG)
        return subprocess.CompletedProcess(command, 0, b"", b"")

    monkeypatch.setattr(subprocess, "run", fake_run)

    assert LibreOfficePreviewConverter().first_page_png(".pptx", b"pptx") == PREVIEW_PNG
    assert list(tmp_path.iterdir()) == []


def test_first_page_png_returns_none_and_cleans_up_when_conversion_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    sources: list[Path] = []

    def fake_run(command: list[str], **_: object) -> subprocess.CompletedProcess[bytes]:
        sources.append(Path(command[-1]))
        return subprocess.CompletedProcess(command, 1, b"", b"conversion failed")

    monkeypatch.setattr(subprocess, "run", fake_run)

    assert LibreOfficePreviewConverter().first_page_png(".docx", b"docx") is None
    assert sources and not sources[0].exists()
    assert list(tmp_path.iterdir()) == []


def test_first_page_png_returns_none_when_libreoffice_is_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))

    def fake_run(command: list[str], **_: object) -> subprocess.CompletedProcess[bytes]:
        raise FileNotFoundError("soffice")

    monkeypatch.setattr(subprocess, "run", fake_run)

    assert LibreOfficePreviewConverter().first_page_png(".pdf", b"%PDF-1.4") is None
    assert list(tmp_path.iterdir()) == []


def test_first_page_png_returns_none_when_conversion_times_out(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))

    def fake_run(command: list[str], **_: object) -> subprocess.CompletedProcess[bytes]:
        raise subprocess.TimeoutExpired(command, 1.0)

    monkeypatch.setattr(subprocess, "run", fake_run)

    assert LibreOfficePreviewConverter().first_page_png(".pdf", b"%PDF-1.4") is None
    assert list(tmp_path.iterdir()) == []
