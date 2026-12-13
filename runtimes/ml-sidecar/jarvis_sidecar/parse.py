"""Document parsing for the JARVIS file module (spec Module 16).

Converts an uploaded file's bytes to plain text / Markdown. MarkItDown is the
light default (fast, broad format coverage); Docling is used when installed for
higher-fidelity PDF/DOCX layout and table extraction. The result matches the
TypeScript `ParsedDocument` port: {text, pageCount?, title?}.

The sidecar binds to 127.0.0.1 only and is spawned by the backend; it receives
no secrets and never reaches the network to parse a local file.
"""
from __future__ import annotations

import io
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Optional


@dataclass
class ParsedDocument:
    text: str
    page_count: Optional[int] = None
    title: Optional[str] = None


# Formats Docling handles best; everything else falls through to MarkItDown.
_DOCLING_MEDIA = {
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",  # docx
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",  # pptx
}

_PLAINTEXT_PREFIXES = ("text/",)


def parse(filename: str, media_type: str, data: bytes) -> ParsedDocument:
    """Parse bytes to text. Chooses an engine by media type, with fallbacks."""
    # Plain text / markdown: decode directly, no engine needed.
    if media_type.startswith(_PLAINTEXT_PREFIXES) or media_type in ("application/json", "application/xml"):
        return ParsedDocument(text=_decode(data))

    if media_type in _DOCLING_MEDIA:
        doc = _try_docling(filename, data)
        if doc is not None:
            return doc

    # Default: MarkItDown handles PDF, Office, HTML, images (OCR), audio, etc.
    doc = _try_markitdown(filename, media_type, data)
    if doc is not None:
        return doc

    # Last resort: best-effort decode so ingestion still stores *something*.
    return ParsedDocument(text=_decode(data))


def _decode(data: bytes) -> str:
    for enc in ("utf-8", "utf-16", "latin-1"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def _try_docling(filename: str, data: bytes) -> Optional[ParsedDocument]:
    try:
        from docling.document_converter import DocumentConverter  # type: ignore
    except Exception:
        return None
    try:
        with tempfile.NamedTemporaryFile(suffix=Path(filename).suffix or ".bin", delete=True) as tmp:
            tmp.write(data)
            tmp.flush()
            result = DocumentConverter().convert(tmp.name)
        doc = result.document
        text = doc.export_to_markdown()
        page_count = len(getattr(doc, "pages", []) or []) or None
        title = getattr(doc, "name", None) or None
        return ParsedDocument(text=text, page_count=page_count, title=title)
    except Exception:
        return None


def _try_markitdown(filename: str, media_type: str, data: bytes) -> Optional[ParsedDocument]:
    try:
        from markitdown import MarkItDown  # type: ignore
    except Exception:
        return None
    try:
        md = MarkItDown()
        stream = io.BytesIO(data)
        # MarkItDown infers type from the extension/content; pass a hint when we can.
        result = md.convert_stream(stream, file_extension=Path(filename).suffix or None)
        text = getattr(result, "text_content", "") or ""
        title = getattr(result, "title", None) or None
        return ParsedDocument(text=text, title=title)
    except Exception:
        return None
