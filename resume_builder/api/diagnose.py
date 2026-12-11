"""简历诊断 API（纯本地规则，不调用 AI）。"""
from __future__ import annotations

from flask import Blueprint, jsonify, request

from ..services import diagnose as diagnose_svc

bp = Blueprint("diagnose", __name__, url_prefix="/api/v1")


@bp.post("/diagnose")
def run_diagnose():
    """体检一份简历。body: {document: {...}} 或直接传文档对象。"""
    body = request.get_json(silent=True) or {}
    doc = body.get("document") if isinstance(body.get("document"), dict) else body
    if not isinstance(doc, dict) or not isinstance(doc.get("content"), dict):
        return jsonify({"error": "请提供简历文档（document）"}), 400
    try:
        return jsonify(diagnose_svc.diagnose(doc))
    except Exception as e:  # noqa: BLE001
        return jsonify({"error": f"诊断失败：{e}"}), 500
