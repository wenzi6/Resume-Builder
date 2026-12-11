"""上传 API：简历照片（本地存储，仅接受常见图片格式）。"""
from __future__ import annotations

import uuid

from flask import Blueprint, jsonify, request

from .. import config

bp = Blueprint("uploads", __name__, url_prefix="/api/v1/uploads")

MAX_PHOTO_BYTES = 5 * 1024 * 1024
_EXT_BY_MAGIC = (
    (b"\x89PNG\r\n\x1a\n", ".png"),
    (b"\xff\xd8\xff", ".jpg"),
)


def _sniff_image_ext(head: bytes) -> str | None:
    for magic, ext in _EXT_BY_MAGIC:
        if head.startswith(magic):
            return ext
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return ".webp"
    return None


@bp.post("/photo")
def upload_photo():
    f = request.files.get("file")
    if f is None:
        return jsonify({"error": "请选择要上传的图片"}), 400
    data = f.read(MAX_PHOTO_BYTES + 1)
    if not data:
        return jsonify({"error": "图片内容为空"}), 400
    if len(data) > MAX_PHOTO_BYTES:
        return jsonify({"error": "图片不能超过 5MB"}), 413
    ext = _sniff_image_ext(data[:16])
    if ext is None:
        return jsonify({"error": "仅支持 PNG / JPG / WebP 图片"}), 400

    uploads = config.DATA_DIR / "uploads"
    uploads.mkdir(parents=True, exist_ok=True)
    name = f"{uuid.uuid4().hex}{ext}"
    (uploads / name).write_bytes(data)
    return jsonify({"url": f"/data/uploads/{name}", "bytes": len(data)})
