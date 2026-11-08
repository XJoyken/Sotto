"""Slide parsing, storage and REST upload behavior."""

import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from io import BytesIO
from pathlib import Path
from urllib.parse import quote

import pytest
from docx import Document
from fastapi.testclient import TestClient
from pptx import Presentation
from reportlab.pdfgen import canvas
from starlette.testclient import WebSocketTestSession

from app.events import (
    AnswerDoneEvent,
    SessionPausedEvent,
    SessionStartedEvent,
    server_event_adapter,
)
from app.llm import FakeLLM
from app.main import create_app
from app.slides import SessionSlides, SlideError


def pdf_bytes(text: str) -> bytes:
    buffer = BytesIO()
    pdf = canvas.Canvas(buffer)
    pdf.drawString(72, 720, text)
    pdf.save()
    return buffer.getvalue()


def pptx_bytes(title: str, body: str) -> bytes:
    presentation = Presentation()
    slide = presentation.slides.add_slide(presentation.slide_layouts[1])
    slide.shapes.title.text = title
    slide.placeholders[1].text = body
    buffer = BytesIO()
    presentation.save(buffer)
    return buffer.getvalue()


def docx_bytes(text: str) -> bytes:
    document = Document()
    document.add_paragraph(text)
    buffer = BytesIO()
    document.save(buffer)
    return buffer.getvalue()


@contextmanager
def websocket_session(llm: FakeLLM) -> Iterator[tuple[TestClient, WebSocketTestSession, str]]:
    app = create_app(sweeper_interval_seconds=None, llm_provider=llm)
    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_json({"type": "session.start", "context": "Контекст лекции"})
        started = server_event_adapter.validate_python(socket.receive_json())
        assert isinstance(started, SessionStartedEvent)
        yield client, socket, started.session_id


def test_all_supported_formats_are_parsed() -> None:
    slides = SessionSlides()

    cases = [
        ("notes.txt", b"Plain lecture notes"),
        ("outline.md", b"# Machine learning"),
        ("slides.pdf", pdf_bytes("PDF lecture text")),
        ("deck.pptx", pptx_bytes("Lecture slide", "Supervised learning")),
        ("notes.docx", docx_bytes("DOCX lecture text")),
    ]
    for name, data in cases:
        slides.add(name, data)

    assert [file.name for file in slides.files] == [name for name, _ in cases]
    assert "Plain lecture notes" in slides.files[0].text
    assert "PDF lecture text" in slides.files[2].text
    assert "Supervised learning" in slides.files[3].text
    assert "DOCX lecture text" in slides.files[4].text


def test_unsupported_extension_is_rejected() -> None:
    with pytest.raises(SlideError) as error:
        SessionSlides().add("malware.exe", b"data")

    assert error.value.status_code == 415


def test_size_file_count_and_empty_files_are_rejected() -> None:
    with pytest.raises(SlideError) as too_large:
        SessionSlides(max_file_bytes=5).add("notes.txt", b"123456")
    assert too_large.value.status_code == 413

    one_file = SessionSlides(max_files=1)
    one_file.add("one.txt", b"one")
    with pytest.raises(SlideError) as too_many:
        one_file.add("two.txt", b"two")
    assert too_many.value.status_code == 400

    with pytest.raises(SlideError):
        SessionSlides().add("empty.txt", b"   ")


def test_prompt_excerpt_truncates_and_labels_files() -> None:
    slides = SessionSlides(max_file_chars=20, max_total_chars=15)
    slides.add("one.txt", b"abcdefghijklm")
    slides.add("two.txt", b"nopqrstuvwxyz")

    excerpt = slides.prompt_excerpt()

    assert "Файл: one.txt" in excerpt
    assert "Файл: two.txt" in excerpt
    assert "текст слайдов обрезан" in excerpt
    assert "Файл: two.txt\nno" in excerpt


def test_upload_list_delete_and_missing_session() -> None:
    app = create_app(sweeper_interval_seconds=None, llm_provider=FakeLLM())
    session = app.state.session_manager.start("Контекст")

    with TestClient(app) as client:
        missing = client.post("/api/slides", headers={"X-Filename": "notes.txt"}, content=b"notes")
        assert missing.status_code == 400

        unknown = client.post(
            "/api/slides",
            headers={"X-Session-Id": "unknown", "X-Filename": "notes.txt"},
            content=b"notes",
        )
        assert unknown.status_code == 404

        response = client.post(
            "/api/slides",
            headers={
                "X-Session-Id": session.session_id,
                "X-Filename": quote("лекция.txt"),
            },
            content="Текст лекции".encode(),
        )
        assert response.status_code == 200
        files = response.json()["files"]
        assert files[0]["name"] == "лекция.txt"
        assert files[0]["size"] > 0

        listed = client.get("/api/slides", headers={"X-Session-Id": session.session_id})
        assert listed.status_code == 200
        assert listed.json()["files"] == files

        deleted = client.delete(
            f"/api/slides/{files[0]['id']}",
            headers={"X-Session-Id": session.session_id},
        )
        assert deleted.status_code == 200
        assert deleted.json()["files"] == []

        missing_file = client.delete(
            "/api/slides/not-there",
            headers={"X-Session-Id": session.session_id},
        )
        assert missing_file.status_code == 404


def test_upload_errors_for_bad_type() -> None:
    app = create_app(sweeper_interval_seconds=None, llm_provider=FakeLLM())
    session = app.state.session_manager.start(None)

    with TestClient(app) as client:
        response = client.post(
            "/api/slides",
            headers={
                "X-Session-Id": session.session_id,
                "X-Filename": "slides.exe",
            },
            content=b"data",
        )

    assert response.status_code == 415
    assert "PDF" in response.json()["detail"]


def test_slide_text_reaches_the_llm_prompt() -> None:
    llm = FakeLLM()
    with websocket_session(llm) as (client, socket, session_id):
        response = client.post(
            "/api/slides",
            headers={
                "X-Session-Id": session_id,
                "X-Filename": quote("deck.pptx"),
            },
            content=pptx_bytes("Лекция", "Обучение с учителем использует метки"),
        )
        assert response.status_code == 200

        socket.send_json({"type": "answer.request", "question": "Что такое обучение?"})
        while True:
            event = server_event_adapter.validate_python(socket.receive_json())
            if isinstance(event, AnswerDoneEvent):
                break

    assert len(llm.calls) == 1
    assert "Слайды лекции:" in llm.calls[0].lecture_context
    assert "Обучение с учителем использует метки" in llm.calls[0].lecture_context


def test_upload_does_not_create_files_on_disk(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    before = {str(path.relative_to(tmp_path)) for path in tmp_path.rglob("*") if path.is_file()}

    app = create_app(sweeper_interval_seconds=None, llm_provider=FakeLLM())
    session = app.state.session_manager.start(None)
    with TestClient(app) as client:
        response = client.post(
            "/api/slides",
            headers={
                "X-Session-Id": session.session_id,
                "X-Filename": "notes.txt",
            },
            content=b"no disk",
        )
    assert response.status_code == 200

    after = {str(path.relative_to(tmp_path)) for path in tmp_path.rglob("*") if path.is_file()}
    assert after == before


def test_materials_survive_pause_and_reset_clears_them() -> None:
    llm = FakeLLM()
    with websocket_session(llm) as (client, socket, session_id):
        upload = client.post(
            "/api/slides",
            headers={
                "X-Session-Id": session_id,
                "X-Filename": "notes.txt",
            },
            content="Материал лекции".encode(),
        )
        assert upload.status_code == 200

        socket.send_json({"type": "session.stop"})
        paused = server_event_adapter.validate_python(socket.receive_json())
        assert isinstance(paused, SessionPausedEvent)

        listed = client.get("/api/slides", headers={"X-Session-Id": session_id})
        assert listed.status_code == 200
        assert [file["name"] for file in listed.json()["files"]] == ["notes.txt"]

        socket.send_json({"type": "session.reset"})
        ended = server_event_adapter.validate_python(socket.receive_json())
        fresh = server_event_adapter.validate_python(socket.receive_json())
        assert ended.type == "session.ended"
        assert isinstance(fresh, SessionStartedEvent)

        old_session = client.get("/api/slides", headers={"X-Session-Id": session_id})
        assert old_session.status_code == 404

        new_session = client.get(
            "/api/slides",
            headers={"X-Session-Id": fresh.session_id},
        )
        assert new_session.status_code == 200
        assert new_session.json()["files"] == []


def test_endpoint_rejects_oversized_body(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.main.MAX_FILE_BYTES", 5)
    app = create_app(sweeper_interval_seconds=None, llm_provider=FakeLLM())
    session = app.state.session_manager.start(None)

    with TestClient(app) as client:
        response = client.post(
            "/api/slides",
            headers={
                "X-Session-Id": session.session_id,
                "X-Filename": "notes.txt",
            },
            content=b"123456",
        )

    assert response.status_code == 413
