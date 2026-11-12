"""Material parsing, storage and REST upload behavior."""

import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from io import BytesIO
from pathlib import Path
from urllib.parse import quote, unquote

import pytest
from docx import Document
from fastapi.testclient import TestClient
from httpx2 import Response
from pptx import Presentation
from reportlab.pdfgen import canvas
from starlette.testclient import WebSocketTestSession

from app.events import (
    AnswerDoneEvent,
    AnswerHistoryEvent,
    SessionPausedEvent,
    SessionStartedEvent,
    server_event_adapter,
)
from app.llm import FakeLLM
from app.materials import MaterialError, SessionMaterials
from tests.support import TEST_USER_ID, create_test_app

PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"fake png body"
JPEG_BYTES = b"\xff\xd8\xff\xe0" + b"fake jpeg body"
WEBP_BYTES = b"RIFF\x00\x00\x00\x00WEBP" + b"fake webp body"
GIF_BYTES = b"GIF89a" + b"fake gif body"
PREVIEW_PNG = b"\x89PNG\r\n\x1a\n" + b"converted first page"


class FakePreviewConverter:
    def __init__(self, png: bytes | None = PREVIEW_PNG) -> None:
        self.png = png
        self.calls: list[tuple[str, bytes]] = []

    def first_page_png(self, extension: str, data: bytes) -> bytes | None:
        self.calls.append((extension, data))
        return self.png


class ExplodingPreviewConverter:
    def first_page_png(self, extension: str, data: bytes) -> bytes | None:
        raise RuntimeError("LibreOffice crashed")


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
    app = create_test_app(sweeper_interval_seconds=None, llm_provider=llm)
    with TestClient(app) as client, client.websocket_connect("/ws") as socket:
        socket.send_json({"type": "session.start", "context": "Контекст лекции"})
        started = server_event_adapter.validate_python(socket.receive_json())
        assert isinstance(started, SessionStartedEvent)
        yield client, socket, started.session_id


def upload(
    client: TestClient,
    session_id: str,
    filename: str,
    data: bytes,
    path: str = "/api/materials",
) -> Response:
    return client.post(
        path,
        headers={
            "X-Session-Id": session_id,
            "X-Filename": quote(filename),
        },
        content=data,
    )


def test_all_supported_document_materials_are_parsed() -> None:
    materials = SessionMaterials(preview_converter=FakePreviewConverter())

    cases = [
        ("notes.txt", b"Plain lecture notes"),
        ("outline.md", b"# Machine learning"),
        ("slides.pdf", pdf_bytes("PDF lecture text")),
        ("deck.pptx", pptx_bytes("Lecture slide", "Supervised learning")),
        ("notes.docx", docx_bytes("DOCX lecture text")),
    ]
    for name, data in cases:
        materials.add(name, data)

    assert [file.name for file in materials.files] == [name for name, _ in cases]
    assert all(file.kind == "slides" for file in materials.files)
    assert "Plain lecture notes" in materials.files[0].text
    assert "PDF lecture text" in materials.files[2].text
    assert "Supervised learning" in materials.files[3].text
    assert "DOCX lecture text" in materials.files[4].text


def test_photo_formats_are_stored_without_text() -> None:
    materials = SessionMaterials()

    cases = [
        ("board.jpg", JPEG_BYTES, "image/jpeg"),
        ("board.jpeg", JPEG_BYTES, "image/jpeg"),
        ("board.png", PNG_BYTES, "image/png"),
        ("board.webp", WEBP_BYTES, "image/webp"),
        ("board.gif", GIF_BYTES, "image/gif"),
    ]
    for name, data, mime in cases:
        stored = materials.add(name, data)
        assert stored.kind == "photo"
        assert stored.mime == mime
        assert stored.data == data
        assert stored.size == len(data)
        assert stored.chars == 0
        assert stored.text == ""

    assert materials.prompt_excerpt() == ""


def test_material_store_finds_documents_and_photos_by_id() -> None:
    materials = SessionMaterials(preview_converter=FakePreviewConverter())
    document = materials.add("notes.txt", b"Lecture notes")
    photo = materials.add("board.png", PNG_BYTES)

    assert materials.get(document.file_id) is document
    assert materials.get(photo.file_id) is photo
    assert materials.get("missing") is None
    assert materials.photos == (photo,)


def test_unsupported_extension_is_rejected() -> None:
    with pytest.raises(MaterialError) as error:
        SessionMaterials().add("malware.exe", b"data")

    assert error.value.status_code == 415
    assert "JPEG" in error.value.message
    assert "GIF" in error.value.message


def test_size_file_count_and_total_limits_are_enforced() -> None:
    with pytest.raises(MaterialError) as too_large:
        SessionMaterials(max_file_bytes=5).add("notes.txt", b"123456")
    assert too_large.value.status_code == 413
    assert "5" in too_large.value.message

    one_file = SessionMaterials(max_files=1)
    one_file.add("one.txt", b"one")
    with pytest.raises(MaterialError) as too_many:
        one_file.add("two.txt", b"two")
    assert too_many.value.status_code == 400
    assert "1 файл" in too_many.value.message

    limited_total = SessionMaterials(max_total_bytes=10)
    limited_total.add("one.txt", b"123456")
    with pytest.raises(MaterialError) as total_too_large:
        limited_total.add("two.txt", b"123456")
    assert total_too_large.value.status_code == 413
    assert "10" in total_too_large.value.message

    with pytest.raises(MaterialError):
        SessionMaterials().add("empty.txt", b"   ")


def test_prompt_excerpt_truncates_and_labels_files() -> None:
    materials = SessionMaterials(max_file_chars=20, max_total_chars=15)
    materials.add("one.txt", b"abcdefghijklm")
    materials.add("two.txt", b"nopqrstuvwxyz")

    excerpt = materials.prompt_excerpt()

    assert "Файл: one.txt" in excerpt
    assert "Файл: two.txt" in excerpt
    assert "текст материалов обрезан" in excerpt
    assert "Файл: two.txt\nno" in excerpt


def test_upload_list_delete_and_missing_session() -> None:
    app = create_test_app(sweeper_interval_seconds=None, llm_provider=FakeLLM())
    session = app.state.session_manager.start("Контекст", TEST_USER_ID)

    with TestClient(app) as client:
        missing = client.post(
            "/api/materials",
            headers={"X-Filename": "notes.txt"},
            content=b"notes",
        )
        assert missing.status_code == 400

        unknown = upload(client, "unknown", "notes.txt", b"notes")
        assert unknown.status_code == 404

        response = upload(client, session.session_id, "лекция.txt", "Текст лекции".encode())
        assert response.status_code == 200
        files = response.json()["files"]
        assert files[0]["name"] == "лекция.txt"
        assert files[0]["size"] > 0
        assert files[0]["kind"] == "slides"
        assert files[0]["mime"] == "text/plain"

        listed = client.get(
            "/api/materials",
            headers={"X-Session-Id": session.session_id},
        )
        assert listed.status_code == 200
        assert listed.json()["files"] == files

        deleted = client.delete(
            f"/api/materials/{files[0]['id']}",
            headers={"X-Session-Id": session.session_id},
        )
        assert deleted.status_code == 200
        assert deleted.json()["files"] == []

        missing_file = client.delete(
            "/api/materials/not-there",
            headers={"X-Session-Id": session.session_id},
        )
        assert missing_file.status_code == 404


def test_photo_upload_returns_metadata_and_keeps_bytes() -> None:
    app = create_test_app(sweeper_interval_seconds=None, llm_provider=FakeLLM())
    session = app.state.session_manager.start(None, TEST_USER_ID)

    with TestClient(app) as client:
        response = upload(client, session.session_id, "доска.png", PNG_BYTES)

    assert response.status_code == 200
    file = response.json()["files"][0]
    assert file["name"] == "доска.png"
    assert file["kind"] == "photo"
    assert file["mime"] == "image/png"
    assert file["size"] == len(PNG_BYTES)
    stored = session.materials.files[0]
    assert stored.data == PNG_BYTES


def test_legacy_slides_endpoint_still_lists_materials() -> None:
    app = create_test_app(sweeper_interval_seconds=None, llm_provider=FakeLLM())
    session = app.state.session_manager.start(None, TEST_USER_ID)

    with TestClient(app) as client:
        response = upload(
            client,
            session.session_id,
            "notes.txt",
            b"legacy client",
            path="/api/slides",
        )
        listed = client.get("/api/slides", headers={"X-Session-Id": session.session_id})
        deleted = client.delete(
            f"/api/slides/{response.json()['files'][0]['id']}",
            headers={"X-Session-Id": session.session_id},
        )

    assert response.status_code == 200
    assert [file["name"] for file in listed.json()["files"]] == ["notes.txt"]
    assert deleted.json()["files"] == []


def test_upload_errors_for_bad_type() -> None:
    app = create_test_app(sweeper_interval_seconds=None, llm_provider=FakeLLM())
    session = app.state.session_manager.start(None, TEST_USER_ID)

    with TestClient(app) as client:
        response = upload(client, session.session_id, "slides.exe", b"data")

    assert response.status_code == 415
    assert "PDF" in response.json()["detail"]
    assert "JPEG" in response.json()["detail"]


def test_ten_files_are_allowed_and_the_eleventh_is_rejected() -> None:
    app = create_test_app(sweeper_interval_seconds=None, llm_provider=FakeLLM())
    session = app.state.session_manager.start(None, TEST_USER_ID)

    with TestClient(app) as client:
        for number in range(10):
            response = upload(
                client,
                session.session_id,
                f"file-{number}.txt",
                f"material {number}".encode(),
            )
            assert response.status_code == 200

        eleventh = upload(client, session.session_id, "file-10.txt", b"one too many")

    assert eleventh.status_code == 400
    assert "10" in eleventh.json()["detail"]


def test_upload_and_delete_work_before_during_and_after_recording() -> None:
    app = create_test_app(sweeper_interval_seconds=None, llm_provider=FakeLLM())
    session = app.state.session_manager.start(None, TEST_USER_ID)

    with TestClient(app) as client:
        before = upload(client, session.session_id, "before.txt", b"before")
        assert before.status_code == 200

        with client.websocket_connect("/ws") as socket:
            socket.send_json({"type": "session.restore", "sessionId": session.session_id})
            restored = server_event_adapter.validate_python(socket.receive_json())
            assert isinstance(restored, SessionStartedEvent)
            history = server_event_adapter.validate_python(socket.receive_json())
            assert isinstance(history, AnswerHistoryEvent)

            during = upload(client, session.session_id, "during.txt", b"during")
            assert during.status_code == 200

            socket.send_json({"type": "session.stop"})
            paused = server_event_adapter.validate_python(socket.receive_json())
            assert isinstance(paused, SessionPausedEvent)

            after = upload(client, session.session_id, "after.txt", b"after")
            assert after.status_code == 200

            removed = client.delete(
                f"/api/materials/{before.json()['files'][0]['id']}",
                headers={"X-Session-Id": session.session_id},
            )
            assert removed.status_code == 200

    names = [file.name for file in session.materials.files]
    assert names == ["during.txt", "after.txt"]


def test_material_text_reaches_the_llm_prompt() -> None:
    llm = FakeLLM()
    with websocket_session(llm) as (client, socket, session_id):
        response = upload(
            client,
            session_id,
            "deck.pptx",
            pptx_bytes("Лекция", "Обучение с учителем использует метки"),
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


def test_photos_do_not_reach_the_llm_prompt() -> None:
    llm = FakeLLM()
    with websocket_session(llm) as (client, socket, session_id):
        assert upload(client, session_id, "board.png", PNG_BYTES).status_code == 200
        assert upload(client, session_id, "notes.txt", "Текст слайда".encode()).status_code == 200

        socket.send_json({"type": "answer.request", "question": "Что на доске?"})
        while True:
            event = server_event_adapter.validate_python(socket.receive_json())
            if isinstance(event, AnswerDoneEvent):
                break

    assert len(llm.calls) == 1
    assert "Текст слайда" in llm.calls[0].lecture_context
    assert "board.png" not in llm.calls[0].lecture_context


def test_every_photo_reaches_each_answer_request_as_an_image() -> None:
    llm = FakeLLM()
    with websocket_session(llm) as (client, socket, session_id):
        assert upload(client, session_id, "board.jpg", JPEG_BYTES).status_code == 200
        assert upload(client, session_id, "notes.txt", "Текст слайда".encode()).status_code == 200
        assert upload(client, session_id, "board.png", PNG_BYTES).status_code == 200

        for question in ("Что на доске?", "Что ещё на доске?"):
            socket.send_json({"type": "answer.request", "question": question})
            while True:
                event = server_event_adapter.validate_python(socket.receive_json())
                if isinstance(event, AnswerDoneEvent):
                    break

    assert len(llm.calls) == 2
    expected = [
        ("image/jpeg", JPEG_BYTES),
        ("image/png", PNG_BYTES),
    ]
    for call in llm.calls:
        assert [(image.mime, image.data) for image in call.images] == expected


def test_answer_request_without_photos_sends_no_images() -> None:
    llm = FakeLLM()
    with websocket_session(llm) as (client, socket, session_id):
        assert upload(client, session_id, "notes.txt", "Текст слайда".encode()).status_code == 200

        socket.send_json({"type": "answer.request", "question": "Что такое лекция?"})
        while True:
            event = server_event_adapter.validate_python(socket.receive_json())
            if isinstance(event, AnswerDoneEvent):
                break

    assert llm.calls[0].images == ()


def test_upload_does_not_create_files_on_disk(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    before = {str(path.relative_to(tmp_path)) for path in tmp_path.rglob("*") if path.is_file()}

    app = create_test_app(sweeper_interval_seconds=None, llm_provider=FakeLLM())
    session = app.state.session_manager.start(None, TEST_USER_ID)
    with TestClient(app) as client:
        response = upload(client, session.session_id, "notes.txt", b"no disk")
        photo = upload(client, session.session_id, "board.gif", GIF_BYTES)
    assert response.status_code == 200
    assert photo.status_code == 200

    after = {str(path.relative_to(tmp_path)) for path in tmp_path.rglob("*") if path.is_file()}
    assert after == before


def test_materials_survive_pause_and_reset_clears_them() -> None:
    llm = FakeLLM()
    with websocket_session(llm) as (client, socket, session_id):
        upload_response = upload(client, session_id, "notes.txt", "Материал лекции".encode())
        assert upload_response.status_code == 200

        socket.send_json({"type": "session.stop"})
        paused = server_event_adapter.validate_python(socket.receive_json())
        assert isinstance(paused, SessionPausedEvent)

        listed = client.get(
            "/api/materials",
            headers={"X-Session-Id": session_id},
        )
        assert listed.status_code == 200
        assert [file["name"] for file in listed.json()["files"]] == ["notes.txt"]

        socket.send_json({"type": "session.reset"})
        ended = server_event_adapter.validate_python(socket.receive_json())
        fresh = server_event_adapter.validate_python(socket.receive_json())
        assert ended.type == "session.ended"
        assert isinstance(fresh, SessionStartedEvent)

        old_session = client.get(
            "/api/materials",
            headers={"X-Session-Id": session_id},
        )
        assert old_session.status_code == 404

        new_session = client.get(
            "/api/materials",
            headers={"X-Session-Id": fresh.session_id},
        )
        assert new_session.status_code == 200
        assert new_session.json()["files"] == []


def test_materials_list_after_restore_includes_photo_metadata() -> None:
    llm = FakeLLM()
    with websocket_session(llm) as (client, socket, session_id):
        assert upload(client, session_id, "board.webp", WEBP_BYTES).status_code == 200

        socket.send_json({"type": "session.stop"})
        assert isinstance(
            server_event_adapter.validate_python(socket.receive_json()),
            SessionPausedEvent,
        )

        socket.send_json({"type": "session.restore", "sessionId": session_id})
        restored = server_event_adapter.validate_python(socket.receive_json())
        assert isinstance(restored, SessionStartedEvent)
        assert restored.restored is True

        listed = client.get(
            "/api/materials",
            headers={"X-Session-Id": session_id},
        )

    assert listed.status_code == 200
    file = listed.json()["files"][0]
    assert file["name"] == "board.webp"
    assert file["size"] == len(WEBP_BYTES)
    assert file["kind"] == "photo"
    assert file["mime"] == "image/webp"


def test_endpoint_rejects_oversized_body(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("app.main.MAX_FILE_BYTES", 5)
    app = create_test_app(sweeper_interval_seconds=None, llm_provider=FakeLLM())
    session = app.state.session_manager.start(None, TEST_USER_ID)

    with TestClient(app) as client:
        response = upload(client, session.session_id, "notes.txt", b"123456")

    assert response.status_code == 413


def test_photo_preview_serves_stored_bytes_with_the_photo_mime_type() -> None:
    converter = FakePreviewConverter()
    app = create_test_app(
        sweeper_interval_seconds=None,
        llm_provider=FakeLLM(),
        preview_converter=converter,
    )
    session = app.state.session_manager.start(None, TEST_USER_ID)

    with TestClient(app) as client:
        uploaded = upload(client, session.session_id, "доска.png", PNG_BYTES)
        file = uploaded.json()["files"][0]
        preview = client.get(
            f"/api/materials/{file['id']}/preview",
            headers={"X-Session-Id": session.session_id},
        )

    assert uploaded.status_code == 200
    assert file["has_preview"] is True
    assert preview.status_code == 200
    assert preview.content == PNG_BYTES
    assert preview.headers["content-type"] == "image/png"
    assert converter.calls == []


@pytest.mark.parametrize(
    ("filename", "data"),
    [
        ("slides.pdf", pdf_bytes("PDF lecture text")),
        ("deck.pptx", pptx_bytes("Lecture slide", "Supervised learning")),
        ("notes.docx", docx_bytes("DOCX lecture text")),
    ],
)
def test_document_preview_is_converted_once_at_upload(filename: str, data: bytes) -> None:
    converter = FakePreviewConverter()
    app = create_test_app(
        sweeper_interval_seconds=None,
        llm_provider=FakeLLM(),
        preview_converter=converter,
    )
    session = app.state.session_manager.start(None, TEST_USER_ID)

    with TestClient(app) as client:
        uploaded = upload(client, session.session_id, filename, data)
        file = uploaded.json()["files"][0]
        preview = client.get(
            f"/api/materials/{file['id']}/preview",
            headers={"X-Session-Id": session.session_id},
        )

    assert uploaded.status_code == 200
    assert converter.calls == [(Path(filename).suffix, data)]
    assert file["has_preview"] is True
    assert preview.status_code == 200
    assert preview.content == PREVIEW_PNG
    assert preview.headers["content-type"] == "image/png"


@pytest.mark.parametrize("filename", ["notes.txt", "outline.md"])
def test_text_materials_have_no_preview(filename: str) -> None:
    converter = FakePreviewConverter()
    app = create_test_app(
        sweeper_interval_seconds=None,
        llm_provider=FakeLLM(),
        preview_converter=converter,
    )
    session = app.state.session_manager.start(None, TEST_USER_ID)

    with TestClient(app) as client:
        uploaded = upload(client, session.session_id, filename, b"lecture text")
        file = uploaded.json()["files"][0]
        preview = client.get(
            f"/api/materials/{file['id']}/preview",
            headers={"X-Session-Id": session.session_id},
        )

    assert uploaded.status_code == 200
    assert file["has_preview"] is False
    assert converter.calls == []
    assert preview.status_code == 404
    assert preview.json()["detail"] == "Превью материала недоступно."


@pytest.mark.parametrize(
    "converter",
    [FakePreviewConverter(png=None), ExplodingPreviewConverter()],
    ids=["unavailable", "crashed"],
)
def test_upload_succeeds_without_a_preview_when_conversion_fails(
    converter: FakePreviewConverter | ExplodingPreviewConverter,
) -> None:
    app = create_test_app(
        sweeper_interval_seconds=None,
        llm_provider=FakeLLM(),
        preview_converter=converter,
    )
    session = app.state.session_manager.start(None, TEST_USER_ID)

    with TestClient(app) as client:
        uploaded = upload(client, session.session_id, "notes.docx", docx_bytes("Текст"))
        file = uploaded.json()["files"][0]
        preview = client.get(
            f"/api/materials/{file['id']}/preview",
            headers={"X-Session-Id": session.session_id},
        )
        listed = client.get(
            "/api/materials",
            headers={"X-Session-Id": session.session_id},
        )

    assert uploaded.status_code == 200
    assert file["name"] == "notes.docx"
    assert file["has_preview"] is False
    assert preview.status_code == 404
    assert [item["name"] for item in listed.json()["files"]] == ["notes.docx"]


def test_material_content_serves_the_original_pdf_for_viewing() -> None:
    data = pdf_bytes("PDF lecture text")
    app = create_test_app(
        sweeper_interval_seconds=None,
        llm_provider=FakeLLM(),
        preview_converter=FakePreviewConverter(),
    )
    session = app.state.session_manager.start(None, TEST_USER_ID)

    with TestClient(app) as client:
        uploaded = upload(client, session.session_id, "лекция.pdf", data)
        file = uploaded.json()["files"][0]
        content = client.get(
            f"/api/materials/{file['id']}/content",
            headers={"X-Session-Id": session.session_id},
        )

    assert content.status_code == 200
    assert content.content == data
    assert content.headers["content-type"] == "application/pdf"
    disposition = unquote(content.headers["content-disposition"])
    assert disposition.startswith("inline;")
    assert "лекция.pdf" in disposition


def test_preview_and_content_reject_unknown_files_and_sessions() -> None:
    app = create_test_app(
        sweeper_interval_seconds=None,
        llm_provider=FakeLLM(),
        preview_converter=FakePreviewConverter(),
    )
    session = app.state.session_manager.start(None, TEST_USER_ID)

    with TestClient(app) as client:
        no_header = client.get(f"/api/materials/{'x'}/preview")
        missing_file = client.get(
            "/api/materials/not-there/preview",
            headers={"X-Session-Id": session.session_id},
        )
        missing_content = client.get(
            "/api/materials/not-there/content",
            headers={"X-Session-Id": session.session_id},
        )

    assert no_header.status_code == 400
    assert missing_file.status_code == 404
    assert missing_file.json()["detail"] == "Файл не найден."
    assert missing_content.status_code == 404


def test_legacy_slides_alias_serves_preview_and_content() -> None:
    app = create_test_app(
        sweeper_interval_seconds=None,
        llm_provider=FakeLLM(),
        preview_converter=FakePreviewConverter(),
    )
    session = app.state.session_manager.start(None, TEST_USER_ID)

    with TestClient(app) as client:
        uploaded = upload(
            client,
            session.session_id,
            "deck.pptx",
            pptx_bytes("Лекция", "Материал"),
            path="/api/slides",
        )
        file = uploaded.json()["files"][0]
        preview = client.get(
            f"/api/slides/{file['id']}/preview",
            headers={"X-Session-Id": session.session_id},
        )
        content = client.get(
            f"/api/slides/{file['id']}/content",
            headers={"X-Session-Id": session.session_id},
        )

    assert preview.status_code == 200
    assert preview.content == PREVIEW_PNG
    assert content.status_code == 200
    assert content.headers["content-type"] == (
        "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    )
