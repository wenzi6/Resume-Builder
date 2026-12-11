"""照片上传与 PDF 资源路径回归。"""
from __future__ import annotations

import base64
import io

from resume_builder import config
from resume_builder.api import uploads

# 1x1 透明 PNG
PNG_1PX = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
)


def _post(client, data: bytes, name: str = "photo.png"):
    return client.post(
        "/api/v1/uploads/photo",
        data={"file": (io.BytesIO(data), name)},
        content_type="multipart/form-data",
    )


def test_upload_photo_png(client):
    r = _post(client, PNG_1PX)
    assert r.status_code == 200, r.get_data(as_text=True)[:200]
    url = r.get_json()["url"]
    assert url.startswith("/data/uploads/") and url.endswith(".png")
    saved = config.DATA_DIR / url.removeprefix("/data/")
    assert saved.is_file() and saved.read_bytes() == PNG_1PX


def test_upload_photo_rejects_non_image(client):
    r = _post(client, b"<html>not an image</html>", "fake.png")
    assert r.status_code == 400
    assert "PNG" in r.get_json()["error"]


def test_upload_photo_rejects_oversize(client, monkeypatch):
    monkeypatch.setattr(uploads, "MAX_PHOTO_BYTES", 16)
    r = _post(client, PNG_1PX)
    assert r.status_code == 413


def test_upload_photo_jpeg_magic(client):
    jpeg = b"\xff\xd8\xff\xe0" + b"\x00" * 32
    r = _post(client, jpeg, "p.jpg")
    assert r.status_code == 200
    assert r.get_json()["url"].endswith(".jpg")


def test_photo_path_rewritten_for_pdf_only():
    """预览用站内路径；PDF（file://）必须有绝对路径，否则头像丢失。"""
    from resume_builder.engine import renderer
    from resume_builder.sample import sample_general

    doc = sample_general()
    doc["templateId"] = "classic"
    doc["content"]["profile"]["photo"] = "/data/uploads/x.png"
    doc["design"]["showPhoto"] = True

    html_preview = renderer.render_preview(doc)
    assert 'src="/data/uploads/x.png"' in html_preview

    html_pdf = renderer.render_for_pdf(doc)
    assert 'src="/data/uploads/x.png"' not in html_pdf
    assert "src=\"file:///" in html_pdf
    assert "/data/uploads/x.png" in html_pdf
