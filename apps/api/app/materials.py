"""In-memory lecture material parsing and per-session storage."""

import logging
from dataclasses import dataclass, field
from io import BytesIO
from pathlib import Path
from typing import Literal
from uuid import uuid4

from docx import Document
from pptx import Presentation
from pypdf import PdfReader

from app.previews import CONVERTIBLE_EXTENSIONS, LibreOfficePreviewConverter, PreviewConverter

MAX_FILE_BYTES = 50 * 1024 * 1024
MAX_TOTAL_BYTES = 150 * 1024 * 1024
MAX_FILES = 10
MAX_FILE_CHARS = 100_000
MAX_TOTAL_CHARS = 200_000

logger = logging.getLogger(__name__)

MATERIAL_MIME_TYPES = {
    ".pdf": "application/pdf",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".txt": "text/plain",
    ".md": "text/markdown",
}

PHOTO_MIME_TYPES = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".gif": "image/gif",
}

MIME_TYPES = {**MATERIAL_MIME_TYPES, **PHOTO_MIME_TYPES}

type MaterialKind = Literal["slides", "photo"]


class MaterialError(Exception):
    """A user-facing material upload failure."""

    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message


@dataclass(frozen=True)
class MaterialFile:
    file_id: str
    name: str
    size: int
    mime: str
    kind: MaterialKind
    chars: int
    text: str
    data: bytes
    preview: bytes | None = None

    @property
    def has_preview(self) -> bool:
        return self.kind == "photo" or self.preview is not None


@dataclass
class SessionMaterials:
    """Lecture materials that live only for one session."""

    max_file_bytes: int = MAX_FILE_BYTES
    max_total_bytes: int = MAX_TOTAL_BYTES
    max_files: int = MAX_FILES
    max_file_chars: int = MAX_FILE_CHARS
    max_total_chars: int = MAX_TOTAL_CHARS
    preview_converter: PreviewConverter = field(default_factory=LibreOfficePreviewConverter)
    _files: list[MaterialFile] = field(default_factory=list)

    @property
    def files(self) -> tuple[MaterialFile, ...]:
        return tuple(self._files)

    @property
    def photos(self) -> tuple[MaterialFile, ...]:
        return tuple(file for file in self._files if file.kind == "photo")

    def get(self, file_id: str) -> MaterialFile | None:
        for file in self._files:
            if file.file_id == file_id:
                return file
        return None

    def add(self, filename: str, data: bytes) -> MaterialFile:
        name = Path(filename or "material").name
        extension = Path(name).suffix.lower()
        mime = MIME_TYPES.get(extension)
        if mime is None:
            raise MaterialError(
                415,
                "Поддерживаются PDF, PPTX, DOCX, TXT, MD и фото JPEG, PNG, WebP, GIF.",
            )
        if len(data) > self.max_file_bytes:
            raise MaterialError(
                413,
                f"Файл больше {_format_bytes(self.max_file_bytes)}.",
            )
        if len(self._files) >= self.max_files:
            raise MaterialError(
                400,
                f"На сессию можно загрузить не больше {self.max_files} "
                f"{_files_word(self.max_files)}.",
            )
        if self._total_size() + len(data) > self.max_total_bytes:
            raise MaterialError(
                413,
                f"Суммарный размер материалов больше {_format_bytes(self.max_total_bytes)}.",
            )

        kind: MaterialKind = "photo" if extension in PHOTO_MIME_TYPES else "slides"
        if kind == "photo":
            text = ""
        else:
            text = _extract_text(extension, data)
            if len(text) > self.max_file_chars:
                text = text[: self.max_file_chars] + "\n(текст обрезан)"
            if not text.strip():
                raise MaterialError(400, "В файле не найден текст.")

        preview: bytes | None = None
        if kind == "slides" and extension in CONVERTIBLE_EXTENSIONS:
            try:
                preview = self.preview_converter.first_page_png(extension, data)
            except Exception:
                logger.exception("material preview conversion failed name=%s", name)

        file = MaterialFile(
            file_id=uuid4().hex,
            name=name,
            size=len(data),
            mime=mime,
            kind=kind,
            chars=len(text),
            text=text,
            data=data,
            preview=preview,
        )
        self._files.append(file)
        return file

    def remove(self, file_id: str) -> bool:
        for index, file in enumerate(self._files):
            if file.file_id == file_id:
                del self._files[index]
                return True
        return False

    def prompt_excerpt(self) -> str:
        if not self._files:
            return ""

        remaining = self.max_total_chars
        parts: list[str] = []
        for file in self._files:
            if remaining <= 0:
                break
            if file.kind != "slides":
                continue
            text = file.text[:remaining]
            if not text:
                continue
            parts.append(f"Файл: {file.name}\n{text}")
            remaining -= len(text)

        excerpt = "\n\n".join(parts)
        if sum(len(file.text) for file in self._files) > self.max_total_chars:
            excerpt += "\n(текст материалов обрезан)"
        return excerpt

    def _total_size(self) -> int:
        return sum(file.size for file in self._files)


def _format_bytes(value: int) -> str:
    if value >= 1024 * 1024 and value % (1024 * 1024) == 0:
        return f"{value // (1024 * 1024)} МБ"
    if value >= 1024 and value % 1024 == 0:
        return f"{value // 1024} КБ"
    return f"{value} Б"


def _files_word(count: int) -> str:
    if count % 10 == 1 and count % 100 != 11:
        return "файл"
    if count % 10 in {2, 3, 4} and count % 100 not in {12, 13, 14}:
        return "файла"
    return "файлов"


def _extract_text(extension: str, data: bytes) -> str:
    try:
        if extension == ".pdf":
            return _extract_pdf(data)
        if extension == ".pptx":
            return _extract_pptx(data)
        if extension == ".docx":
            return _extract_docx(data)
        return data.decode("utf-8-sig", errors="replace")
    except MaterialError:
        raise
    except Exception as exc:
        raise MaterialError(400, "Не удалось прочитать файл материала.") from exc


def _extract_pdf(data: bytes) -> str:
    reader = PdfReader(BytesIO(data))
    pages = []
    for number, page in enumerate(reader.pages, start=1):
        text = page.extract_text() or ""
        pages.append(f"--- Страница {number} ---\n{text}")
    return "\n\n".join(pages)


def _extract_pptx(data: bytes) -> str:
    presentation = Presentation(BytesIO(data))
    slides = []
    for number, slide in enumerate(presentation.slides, start=1):
        parts = [f"--- Слайд {number} ---"]
        for shape in slide.shapes:
            if getattr(shape, "has_text_frame", False) and shape.text_frame is not None:
                text = shape.text_frame.text.strip()
                if text:
                    parts.append(text)
            if getattr(shape, "has_table", False):
                for row in shape.table.rows:
                    cells = [cell.text.strip() for cell in row.cells]
                    if any(cells):
                        parts.append(" | ".join(cells))
        slides.append("\n".join(parts))
    return "\n\n".join(slides)


def _extract_docx(data: bytes) -> str:
    document = Document(BytesIO(data))
    parts = [paragraph.text for paragraph in document.paragraphs if paragraph.text.strip()]
    for table in document.tables:
        for row in table.rows:
            cells = [cell.text.strip() for cell in row.cells]
            if any(cells):
                parts.append(" | ".join(cells))
    return "\n".join(parts)
