"""In-memory lecture slide parsing and per-session storage."""

from dataclasses import dataclass, field
from io import BytesIO
from pathlib import Path
from uuid import uuid4

from docx import Document
from pptx import Presentation
from pypdf import PdfReader

MAX_FILE_BYTES = 50 * 1024 * 1024
MAX_TOTAL_BYTES = 150 * 1024 * 1024
MAX_FILES = 5
MAX_FILE_CHARS = 100_000
MAX_TOTAL_CHARS = 200_000
ALLOWED_EXTENSIONS = {".pdf", ".pptx", ".docx", ".txt", ".md"}


class SlideError(Exception):
    """A user-facing slide upload failure."""

    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message


@dataclass(frozen=True)
class SlideFile:
    file_id: str
    name: str
    size: int
    chars: int
    text: str


@dataclass
class SessionSlides:
    """Parsed slide text that lives only for one lecture session."""

    max_file_bytes: int = MAX_FILE_BYTES
    max_total_bytes: int = MAX_TOTAL_BYTES
    max_files: int = MAX_FILES
    max_file_chars: int = MAX_FILE_CHARS
    max_total_chars: int = MAX_TOTAL_CHARS
    _files: list[SlideFile] = field(default_factory=list)

    @property
    def files(self) -> tuple[SlideFile, ...]:
        return tuple(self._files)

    def add(self, filename: str, data: bytes) -> SlideFile:
        name = Path(filename or "slides").name
        extension = Path(name).suffix.lower()
        if extension not in ALLOWED_EXTENSIONS:
            raise SlideError(415, "Поддерживаются PDF, PPTX, DOCX, TXT и MD.")
        if len(data) > self.max_file_bytes:
            raise SlideError(413, "Файл больше 50 МБ.")
        if len(self._files) >= self.max_files:
            raise SlideError(400, "На сессию можно загрузить не больше 5 файлов.")
        if self._total_size() + len(data) > self.max_total_bytes:
            raise SlideError(413, "Суммарный размер слайдов больше 150 МБ.")

        text = _extract_text(extension, data)
        if len(text) > self.max_file_chars:
            text = text[: self.max_file_chars] + "\n(текст обрезан)"
        if not text.strip():
            raise SlideError(400, "В файле не найден текст.")

        file = SlideFile(
            file_id=uuid4().hex,
            name=name,
            size=len(data),
            chars=len(text),
            text=text,
        )
        self._files.append(file)
        return file

    def remove(self, file_id: str) -> bool:
        for index, file in enumerate(self._files):
            if file.file_id == file_id:
                del self._files[index]
                return True
        return False

    def clear(self) -> None:
        self._files.clear()

    def prompt_excerpt(self) -> str:
        if not self._files:
            return ""

        remaining = self.max_total_chars
        parts: list[str] = []
        for file in self._files:
            if remaining <= 0:
                break
            text = file.text[:remaining]
            if not text:
                continue
            parts.append(f"Файл: {file.name}\n{text}")
            remaining -= len(text)

        excerpt = "\n\n".join(parts)
        if sum(len(file.text) for file in self._files) > self.max_total_chars:
            excerpt += "\n(текст слайдов обрезан)"
        return excerpt

    def _total_size(self) -> int:
        return sum(file.size for file in self._files)


def _extract_text(extension: str, data: bytes) -> str:
    try:
        if extension == ".pdf":
            return _extract_pdf(data)
        if extension == ".pptx":
            return _extract_pptx(data)
        if extension == ".docx":
            return _extract_docx(data)
        return data.decode("utf-8-sig", errors="replace")
    except SlideError:
        raise
    except Exception as exc:
        raise SlideError(400, "Не удалось прочитать файл слайдов.") from exc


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
