"""简历诊断：纯本地规则体检，输出评分 + 分维度问题清单。

不调用 AI、不依赖 Chromium，毫秒级返回。带 content.* 路径的问题
可被前端一键定位到对应表单字段。

评分维度（加权 100 分）：
- 基本信息 20：姓名 / 求职意向 / 电话 / 邮箱
- 时间线   20：日期可解析、无倒挂 / 重叠 / 未来时间
- 量化成果 25：要点里带数字或结果的比例（HR 最看重）
- 要点质量 20：空条目 / 过长 / 标点残留 / 重复 / 弱动词
- 结构完整 15：工作/项目/教育/技能是否齐全、页眉杂质、模板 ATS 友好度
"""
from __future__ import annotations

import json
import re
from datetime import date
from typing import Any

from ..schema import normalize_document

# ---------------------------------------------------------------- 日期解析

_YM_RE = re.compile(r"(20\d{2})\D{0,3}(\d{1,2})")
_PRESENT_RE = re.compile(r"至今|现在|目前|今|present|now", re.I)


def _now_ym() -> int:
    today = date.today()
    return today.year * 12 + today.month


def _parse_range(text: Any) -> tuple[int | None, int | None]:
    """把「2021-03 ~ 2023-06 / 至今」解析为月份序号 (start, end)。

    end=None 表示「至今」；解析失败返回 (None, None)。
    """
    s = str(text or "").strip()
    if not s:
        return None, None
    present = bool(_PRESENT_RE.search(s))
    months = [(int(y), max(1, min(12, int(m)))) for y, m in _YM_RE.findall(s)]
    if not months:
        return None, None
    start = months[0][0] * 12 + months[0][1]
    if present:
        return start, None
    end = months[1][0] * 12 + months[1][1] if len(months) >= 2 else start
    return start, end


# ---------------------------------------------------------------- 条目遍历


def _iter_entries(content: dict):
    """遍历工作/项目经历条目：(section, idx, entry)。"""
    for sec in ("workExperiences", "projects"):
        for i, e in enumerate(content.get(sec) or []):
            if isinstance(e, dict):
                yield sec, i, e


def _iter_bullets(content: dict):
    """遍历全部要点：(section, entry_idx, field, bullet_idx, text)。"""
    for sec in ("workExperiences", "projects"):
        for i, e in enumerate(content.get(sec) or []):
            if not isinstance(e, dict):
                continue
            for f in ("descriptions", "achievements"):
                vals = e.get(f)
                if not isinstance(vals, list):
                    continue
                for j, v in enumerate(vals):
                    if isinstance(v, str) and v.strip():
                        yield sec, i, f, j, v.strip()


_NUM_RE = re.compile(r"\d|％|%|万|亿|千|[kK](?![a-zA-Z])")
_WEAK_START_RE = re.compile(r"^(负责|协助|参与|配合|帮助|支持)")
_TRAILING_PUNCT_RE = re.compile(r"[,，、;；]$")
_DUP_NORM_RE = re.compile(r"[\s,，。.;；、:：「」\"'“”‘’()（）]+")


def _issue(level: str, message: str, hint: str = "", path: str = "") -> dict:
    return {"level": level, "message": message, "hint": hint, "path": path}


def _deduct(score: int, issues: list[dict]) -> int:
    cost = {"error": 25, "warning": 15, "info": 5}
    for it in issues:
        score -= cost.get(it["level"], 5)
    return max(0, score)


# ---------------------------------------------------------------- 各维度检查


def _check_basic(content: dict) -> tuple[int, list[dict]]:
    p = content.get("profile") or {}
    checks = [("name", "姓名"), ("title", "求职意向"), ("phone", "电话"), ("email", "邮箱")]
    issues = []
    ok = 0
    for key, label in checks:
        if str(p.get(key) or "").strip():
            ok += 1
        else:
            issues.append(_issue(
                "warning", f"缺少{label}",
                "HR 靠它判断意向、联系你，务必补上",
                f"content.profile.{key}",
            ))
    return round(ok / len(checks) * 100), issues


def _check_timeline(content: dict) -> tuple[int, list[dict]]:
    issues = []
    spans: list[tuple[int, int | None, int, dict]] = []
    entries = list(_iter_entries(content))
    for sec, i, e in entries:
        if sec != "workExperiences":
            continue
        raw = str(e.get("date") or "").strip()
        start, end = _parse_range(raw)
        if start is None:
            if raw:
                issues.append(_issue(
                    "info", f"第 {i + 1} 段经历的时间无法识别",
                    "建议格式：2021-03 ~ 2023-06 或 至今",
                    f"content.workExperiences.{i}.date",
                ))
            else:
                issues.append(_issue(
                    "info", f"第 {i + 1} 段经历没有填时间", "建议补上起止时间",
                    f"content.workExperiences.{i}.date",
                ))
            continue
        spans.append((start, end, i, e))

    now = _now_ym()
    for start, end, i, _e in spans:
        if end is not None and end < start:
            issues.append(_issue(
                "error", f"第 {i + 1} 段经历结束时间早于开始时间",
                "检查日期是否填反", f"content.workExperiences.{i}.date",
            ))
        if start > now + 1 or (end is not None and end > now + 1):
            issues.append(_issue(
                "warning", f"第 {i + 1} 段经历包含未来时间", "确认是否笔误",
                f"content.workExperiences.{i}.date",
            ))

    ordered = sorted(spans, key=lambda x: x[0])
    for a, b in zip(ordered, ordered[1:]):
        s1, e1, i1, _ = a
        s2, e2, i2, _ = b
        end1 = e1 if e1 is not None else now
        if s2 < end1 - 1:
            issues.append(_issue(
                "warning", f"第 {i1 + 1} 段与第 {i2 + 1} 段经历时间重叠",
                "除非是兼职/并行项目，建议核对", f"content.workExperiences.{i2}.date",
            ))
        elif e1 is not None and s2 - e1 > 12:
            issues.append(_issue(
                "info", f"第 {i1 + 1} 段与第 {i2 + 1} 段之间约有 {s2 - e1} 个月空窗",
                "如有空窗，可提前准备一句合理解释（学习/考证/家庭）",
            ))
    return _deduct(100, issues), issues


def _check_quantify(content: dict) -> tuple[int, list[dict], dict]:
    bullets = list(_iter_bullets(content))
    issues: list[dict] = []
    if not bullets:
        return 50, [_issue("info", "没有可检查的要点", "先完善工作 / 项目经历")], {
            "bullets": 0, "quantified": 0, "ratio": 0.0,
        }
    quantified = [b for b in bullets if _NUM_RE.search(b[4])]
    ratio = len(quantified) / len(bullets)
    score = round(min(100.0, ratio / 0.5 * 100))
    if ratio < 0.2:
        issues.append(_issue(
            "warning", f"只有 {len(quantified)}/{len(bullets)} 条要点带数字（{ratio:.0%}）",
            "成果量化是 HR 最看重的信号：补上人数、金额、耗时、百分比等真实数据",
        ))
    elif ratio < 0.4:
        issues.append(_issue(
            "info", f"{len(quantified)}/{len(bullets)} 条要点带数字（{ratio:.0%}）",
            "再量化一两条会更稳，目标是 ≥40%",
        ))
    work_ach = sum(
        len(e.get("achievements") or [])
        for sec, _i, e in _iter_entries(content) if sec == "workExperiences"
    )
    if work_ach == 0:
        issues.append(_issue(
            "info", "还没有单独的「工作成果」分组",
            "可在每条工作经历里补一两条量化业绩（表单里「工作成果」字段）",
        ))
    return score, issues, {"bullets": len(bullets), "quantified": len(quantified),
                           "ratio": round(ratio, 3)}


def _check_quality(content: dict) -> tuple[int, list[dict], dict]:
    issues: list[dict] = []
    seen: dict[str, str] = {}
    weak = 0
    long_count = 0
    for sec, i, e in _iter_entries(content):
        descs = e.get("descriptions") if isinstance(e.get("descriptions"), list) else []
        achs = e.get("achievements") if isinstance(e.get("achievements"), list) else []
        label = "工作经历" if sec == "workExperiences" else "项目经历"
        if not any(str(x).strip() for x in descs + achs):
            issues.append(_issue(
                "warning", f"{label}第 {i + 1} 条没有任何要点",
                "至少写 1-3 条职责或成果",
                f"content.{sec}.{i}.descriptions",
            ))
        n = len([x for x in descs if str(x).strip()]) + len([x for x in achs if str(x).strip()])
        if n > 8:
            issues.append(_issue(
                "info", f"{label}第 {i + 1} 条要点过多（{n} 条）",
                "精简到 3-6 条，把最相关的留下",
                f"content.{sec}.{i}.descriptions",
            ))

    for sec, i, f, j, text in _iter_bullets(content):
        label = "工作经历" if sec == "workExperiences" else "项目经历"
        path = f"content.{sec}.{i}.{f}.{j}"
        if _TRAILING_PUNCT_RE.search(text):
            issues.append(_issue(
                "warning", f"{label}第 {i + 1} 条第 {j + 1} 条要点结尾有多余标点",
                "删除结尾的逗号 / 顿号", path,
            ))
        if len(text) > 100:
            long_count += 1
            issues.append(_issue(
                "info", f"要点过长（{len(text)} 字）",
                "建议拆成两条或删到 60 字内", path,
            ))
        key = _DUP_NORM_RE.sub("", text)
        if len(key) >= 8:
            if key in seen:
                issues.append(_issue(
                    "warning", f"{label}第 {i + 1} 条第 {j + 1} 条要点与别处重复",
                    f"与 {seen[key]} 内容相同，删掉一条", path,
                ))
            else:
                seen[key] = f"{label}第 {i + 1} 条第 {j + 1} 条"
        if _WEAK_START_RE.match(text) and not _NUM_RE.search(text):
            weak += 1

    if weak >= 3:
        issues.append(_issue(
            "info", f"有 {weak} 条要点以「负责/协助/参与」开头且没有量化结果",
            "改用「主导/推动/搭建 + 结果数字」开头，说服力更强",
        ))
    return _deduct(100, issues), issues, {"weakStart": weak, "longBullets": long_count}


def _template_ats_safe(template_id: Any) -> bool | None:
    """读取模板元信息里的 ATS 友好标记；读不到返回 None。"""
    try:
        from ..config import TEMPLATES_DIR

        tid = str(template_id or "").strip()
        if not tid or "/" in tid or "\\" in tid or ".." in tid:
            return None
        meta = TEMPLATES_DIR / tid / "template.json"
        if not meta.is_file():
            return None
        data = json.loads(meta.read_text(encoding="utf-8"))
        value = data.get("atsSafe")
        return bool(value) if isinstance(value, bool) else None
    except Exception:  # noqa: BLE001 模板元信息异常不应影响诊断
        return None


def _check_structure(content: dict, template_id: Any) -> tuple[int, list[dict]]:
    issues: list[dict] = []
    work = [e for e in (content.get("workExperiences") or []) if isinstance(e, dict)]
    projects = [e for e in (content.get("projects") or []) if isinstance(e, dict)]
    educations = [e for e in (content.get("educations") or []) if isinstance(e, dict)]
    if not work and not projects:
        issues.append(_issue("warning", "既没有工作经历也没有项目经历", "这是简历的主体，至少要有一块"))
    if not educations:
        issues.append(_issue("warning", "没有教育背景", "补上学校 / 学历 / 时间"))
    skills = content.get("skills") or {}
    if not (skills.get("descriptions") or skills.get("featuredSkills")):
        issues.append(_issue("warning", "技能区为空", "至少列 3-5 项与目标岗位相关的技能"))
    self_eval = content.get("selfEvaluation") or {}
    if not [x for x in (self_eval.get("descriptions") or []) if str(x).strip()]:
        issues.append(_issue("info", "没有自我评价（可选）", "1-2 句概括核心优势即可"))

    custom = content.get("custom") or {}
    for j, line in enumerate(custom.get("descriptions") or []):
        text = str(line or "")
        if (re.fullmatch(r"(?i)\s*(r\s*e\s*s\s*u\s*m\s*e|简\s*历)\s*", text)
                or (re.search(r"联系电话", text) and re.search(r"邮箱", text))):
            issues.append(_issue(
                "warning", "「其他信息」里像页眉杂质（RESUME / 联系方式行）",
                "这些信息已在个人信息里，删掉即可", f"content.custom.descriptions.{j}",
            ))

    if _template_ats_safe(template_id) is False:
        issues.append(_issue(
            "info", "当前模板视觉元素较多，机器解析（ATS）友好度一般",
            "投递到招聘系统时，建议用「经典通排 / 极简 / ATS 纯文本」模板",
        ))
    return _deduct(100, issues), issues


# ---------------------------------------------------------------- 文字校对


# 常见错别字（错 → 对），只收录低歧义、高频的
_COMMON_TYPOS = {
    "按装": "安装", "按排": "安排", "以经": "已经", "在次": "再次",
    "尽然": "竟然", "竟争": "竞争", "部暑": "部署", "做为": "作为",
    "帐号": "账号", "帐户": "账户", "成份": "成分", "分岐": "分歧",
    "其它": "其他",
}

# 正常的叠词，不当作重复字误报
_DOUBLE_CHAR_WHITELIST = set("""
人人 天天 年年 月月 岁岁 刚刚 常常 渐渐 慢慢 好好 多多 看看 想想 说说 试试 走走
个个 家家 处处 时时 层层 步步 一一 万万 统统 通通 纷纷 匆匆 悄悄 偷偷 默默
屡屡 频频 事事 件件 条条 种种 样样 双双 遥遥 徐徐 缓缓 轻轻 紧紧 深深 短短
长长 高高 大大 小小 少少 真真 切切 满满 空空 白白 红红 黑黑 早早 久久 种种
""".split())

_WORD_REPEAT_RE = re.compile(r"([\u4e00-\u9fa5]{2,4})\1")
_DOUBLE_CHAR_RE = re.compile(r"([\u4e00-\u9fa5])\1")
_DOUBLE_PUNCT_RE = re.compile(r"([，。；、])\1")
_MULTI_SPACE_RE = re.compile(r" {2,}|　{2,}")
_SPACE_BEFORE_PUNCT_RE = re.compile(r"\s+[，。；、,.;]")


def _iter_texts(content: dict):
    """遍历可校对文本：(路径, 文本, 是否长文本)。"""
    profile = content.get("profile") or {}
    for k in ("name", "title", "summary"):
        v = str(profile.get(k) or "").strip()
        if v:
            yield f"content.profile.{k}", v, k == "summary"
    for sec in ("workExperiences", "projects"):
        for i, e in enumerate(content.get(sec) or []):
            if not isinstance(e, dict):
                continue
            for f in ("descriptions", "achievements"):
                vals = e.get(f)
                if not isinstance(vals, list):
                    continue
                for j, v in enumerate(vals):
                    if isinstance(v, str) and v.strip():
                        yield f"content.{sec}.{i}.{f}.{j}", v.strip(), True
            for f in ("company", "jobTitle", "project"):
                v = str(e.get(f) or "").strip()
                if v:
                    yield f"content.{sec}.{i}.{f}", v, False
    for i, e in enumerate(content.get("educations") or []):
        if not isinstance(e, dict):
            continue
        for j, v in enumerate(e.get("descriptions") or []):
            if isinstance(v, str) and v.strip():
                yield f"content.educations.{i}.descriptions.{j}", v.strip(), True
    for sec in ("skills", "selfEvaluation", "custom"):
        for j, v in enumerate((content.get(sec) or {}).get("descriptions") or []):
            if isinstance(v, str) and v.strip():
                yield f"content.{sec}.descriptions.{j}", v.strip(), True


def _check_typos(content: dict) -> list[dict]:
    """文字校对：错别字词典 / 重复字词 / 连续标点 / 多余空格。

    这些是「建议」而非结构错误，不计入评分维度，单独返回。
    """
    issues: list[dict] = []
    for path, text, long_text in _iter_texts(content):
        for wrong, right in _COMMON_TYPOS.items():
            if wrong in text:
                issues.append(_issue("warning", f"疑似错别字「{wrong}」",
                                     f"建议改为「{right}」", path))
        for m in _WORD_REPEAT_RE.finditer(text):
            issues.append(_issue("warning", f"重复词「{m.group(0)}」",
                                 "删掉重复的一半", path))
        if long_text:
            for m in _DOUBLE_CHAR_RE.finditer(text):
                rep = m.group(0)
                if rep in _DOUBLE_CHAR_WHITELIST:
                    continue
                issues.append(_issue("info", f"连续重复字「{rep}」",
                                     "确认是否多打了一个字", path))
        for m in _DOUBLE_PUNCT_RE.finditer(text):
            issues.append(_issue("info", f"连续标点「{m.group(0)}」",
                                 "删掉多余的一个", path))
        if _MULTI_SPACE_RE.search(text) or _SPACE_BEFORE_PUNCT_RE.search(text):
            issues.append(_issue("info", "有多余空格（含标点前空格）",
                                 "用单空格或无空格", path))

    seen = set()
    out = []
    for it in issues:
        key = (it["path"], it["message"])
        if key in seen:
            continue
        seen.add(key)
        out.append(it)
    return out[:30]


# ---------------------------------------------------------------- 汇总


DIMENSIONS = [
    ("basic", "基本信息", 20),
    ("timeline", "时间线", 20),
    ("quantify", "量化成果", 25),
    ("quality", "要点质量", 20),
    ("structure", "结构完整", 15),
]

_LEVEL_ORDER = {"error": 0, "warning": 1, "info": 2}


def _grade(score: int) -> tuple[str, str]:
    if score >= 90:
        return "优秀", "这份简历已经很能打了，检查一下错别字就可以投了"
    if score >= 75:
        return "良好", "结构完整，把标出的几处短板补上会更有竞争力"
    if score >= 60:
        return "及格", "主干没问题，但量化与细节还有明显提升空间"
    return "待改进", "先把标红的问题补齐，再考虑投递"


def diagnose(document: dict[str, Any]) -> dict[str, Any]:
    """对一份 v2 文档做本地体检，返回评分、维度明细与问题清单。"""
    doc = normalize_document(document)
    content = doc.get("content") or {}
    template_id = doc.get("templateId")

    basic_score, basic_issues = _check_basic(content)
    timeline_score, timeline_issues = _check_timeline(content)
    quantify_score, quantify_issues, quantify_stats = _check_quantify(content)
    quality_score, quality_issues, quality_stats = _check_quality(content)
    structure_score, structure_issues = _check_structure(content, template_id)
    typos = _check_typos(content)

    raw = {
        "basic": (basic_score, basic_issues),
        "timeline": (timeline_score, timeline_issues),
        "quantify": (quantify_score, quantify_issues),
        "quality": (quality_score, quality_issues),
        "structure": (structure_score, structure_issues),
    }

    dimensions = []
    total = 0.0
    for key, label, weight in DIMENSIONS:
        score, issues = raw[key]
        issues.sort(key=lambda it: _LEVEL_ORDER.get(it["level"], 3))
        dimensions.append({
            "key": key, "label": label, "weight": weight,
            "score": score, "issues": issues,
        })
        total += score * weight

    final = int(round(total / 100))
    grade, summary = _grade(final)
    return {
        "score": max(0, min(100, final)),
        "grade": grade,
        "summary": summary,
        "dimensions": dimensions,
        "typos": typos,
        "stats": {
            "bullets": quantify_stats["bullets"],
            "quantified": quantify_stats["quantified"],
            "quantifiedRatio": quantify_stats["ratio"],
            "weakStart": quality_stats["weakStart"],
            "longBullets": quality_stats["longBullets"],
            "issueCount": sum(len(it["issues"]) for it in dimensions),
            "typoCount": len(typos),
        },
    }
