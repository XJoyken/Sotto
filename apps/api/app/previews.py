"""First-page material previews rendered through headless LibreOffice."""

import logging
import subprocess
import tempfile
from pathlib import Path
from typing import Protocol

CONVERTIBLE_EXTENSIONS = frozenset({".pdf", ".pptx", ".docx"})

logger = logging.getLogger(__name__)


class PreviewConverter(Protocol):
    """Turns the first page of a document into a PNG."""

    def first_page_png(self, extension: str, data: bytes) -> bytes | None: ...


class LibreOfficePreviewConverter:
    """Runs headless LibreOffice against a temporary copy of the document."""

    def __init__(self, binary: str = "soffice", timeout_seconds: float = 60.0) -> None:
        self._binary = binary
        self._timeout_seconds = timeout_seconds

    def first_page_png(self, extension: str, data: bytes) -> bytes | None:
        try:
            with tempfile.TemporaryDirectory(prefix="sotto-preview-") as directory:
                return self._convert(Path(directory), extension, data)
        except OSError:
            logger.warning("preview temporary directory failed", exc_info=True)
            return None

    def _convert(self, directory: Path, extension: str, data: bytes) -> bytes | None:
        source = directory / f"material{extension}"
        source.write_bytes(data)
        command = [
            self._binary,
            "--headless",
            "--norestore",
            "--convert-to",
            "png",
            "--outdir",
            str(directory),
            str(source),
        ]
        try:
            completed = subprocess.run(
                command,
                check=False,
                capture_output=True,
                timeout=self._timeout_seconds,
            )
        except (OSError, subprocess.SubprocessError):
            logger.warning("LibreOffice preview conversion failed", exc_info=True)
            return None

        outputs = sorted(directory.glob("material*.png"))
        if completed.returncode != 0 or not outputs:
            logger.warning(
                "LibreOffice produced no preview (exit=%s, outputs=%d)",
                completed.returncode,
                len(outputs),
            )
            return None
        return outputs[0].read_bytes()
