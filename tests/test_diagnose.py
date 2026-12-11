"""简历诊断回归：纯本地规则，覆盖各维度判定与评分边界。"""
from __future__ import annotations

from resume_builder.sample import sample_general
from resume_builder.services import diagnose as diag


def _doc(**content_overrides):
    """最小文档：结构化内容 + 可覆盖字段。"""
    doc = sample_general()
    doc["content"].update(content_overrides)
    return doc


def _issues(result, dim_key):
    for d in result["dimensions"]:
        if d["key"] == dim_key:
            return d["issues"]
    return []


def test_diagnose_shape_and_bounds():
    result = diag.diagnose(sample_general())
    assert 0 <= result["score"] <= 100
    assert result["grade"] in ("优秀", "良好", "及格", "待改进")
    assert len(result["dimensions"]) == 5
    assert sum(d["weight"] for d in result["dimensions"]) == 100
    assert isinstance(result["summary"], str) and result["summary"]
    for d in result["dimensions"]:
        assert 0 <= d["score"] <= 100
        assert isinstance(d["issues"], list)


def test_missing_email_flagged_with_path():
    doc = _doc(profile={"name": "张三", "title": "前端", "phone": "13800000000",
                        "email": "", "location": "北京"})
    result = diag.diagnose(doc)
    issues = _issues(result, "basic")
    assert any("邮箱" in it["message"] and it["path"] == "content.profile.email"
               for it in issues)


def test_reversed_and_overlapping_dates():
    doc = _doc(workExperiences=[
        {"company": "A", "jobTitle": "工程师", "date": "2024-06~2024-01",
         "descriptions": ["负责系统开发，交付 3 个项目。"]},
        {"company": "B", "jobTitle": "工程师", "date": "2022-01~2023-06",
         "descriptions": ["负责平台维护，故障率降低 40%。"]},
        {"company": "C", "jobTitle": "工程师", "date": "2023-03~2024-08",
         "descriptions": ["负责数据治理，覆盖 12 个业务线。"]},
    ])
    result = diag.diagnose(doc)
    msgs = [it["message"] for it in _issues(result, "timeline")]
    assert any("早于开始时间" in m for m in msgs)
    assert any("重叠" in m for m in msgs)


def test_low_quantification_scores_low():
    doc = _doc(workExperiences=[{
        "company": "A", "jobTitle": "工程师", "date": "2022-01~2023-01",
        "descriptions": ["负责系统开发与日常维护。", "协助团队完成版本发布。",
                         "参与需求评审与排期。", "配合测试完成验收。"],
        "achievements": [],
    }], projects=[])
    result = diag.diagnose(doc)
    dim = next(d for d in result["dimensions"] if d["key"] == "quantify")
    assert dim["score"] < 40
    assert any("带数字" in it["message"] for it in dim["issues"])
    assert result["stats"]["quantified"] == 0


def test_quality_trailing_punct_duplicates_and_weak_verbs():
    doc = _doc(workExperiences=[{
        "company": "A", "jobTitle": "工程师", "date": "2022-01~2023-01",
        "descriptions": [
            "负责用户增长策略与渠道投放，",
            "负责用户增长策略与渠道投放，",
            "协助完成日常报表整理。",
            "参与数据平台迁移工作。",
            "配合完成季度复盘材料。",
        ],
    }])
    result = diag.diagnose(doc)
    issues = _issues(result, "quality")
    assert any("多余的标点" in it["message"] or "结尾" in it["message"] for it in issues)
    assert any("重复" in it["message"] for it in issues)
    assert any("负责/协助" in it["message"] for it in issues)


def test_structure_flags_header_junk_and_missing_parts():
    doc = _doc(
        educations=[],
        skills={"descriptions": []},
        selfEvaluation={"descriptions": []},
        custom={"descriptions": ["RESUME", "年龄:25岁 联系电话:13800000000 邮箱:a@b.com"]},
    )
    result = diag.diagnose(doc)
    issues = _issues(result, "structure")
    assert any("教育背景" in it["message"] for it in issues)
    assert any("技能区为空" in it["message"] for it in issues)
    assert any("页眉杂质" in it["message"] for it in issues)
    assert any(it["path"] == "content.custom.descriptions.0" for it in issues)


def test_diagnose_api_endpoint(client):
    r = client.post("/api/v1/diagnose", json={"document": sample_general()})
    assert r.status_code == 200
    data = r.get_json()
    assert 0 <= data["score"] <= 100
    assert len(data["dimensions"]) == 5


def test_diagnose_api_rejects_empty(client):
    r = client.post("/api/v1/diagnose", json={})
    assert r.status_code == 400


def test_typos_repeated_word_and_char():
    doc = _doc(workExperiences=[{
        "company": "A", "jobTitle": "工程师", "date": "2022-01~2023-01",
        "descriptions": ["负责负责用户增长策略。", "我们们一起完成了任务。", "刚刚上线了新版本。"],
    }])
    result = diag.diagnose(doc)
    msgs = [t["message"] for t in result["typos"]]
    assert any("重复词「负责负责」" in m for m in msgs)
    assert any("重复字「们们」" in m for m in msgs)
    assert not any("刚刚" in m for m in msgs)  # 正常叠词不误报


def test_typos_common_dict_and_punctuation():
    doc = _doc(profile={
        "name": "张三", "title": "运维工程师", "phone": "13800000000",
        "email": "a@b.com", "summary": "按装部署经验，，熟悉 Linux。",
    })
    result = diag.diagnose(doc)
    typos = result["typos"]
    assert any(t["message"].endswith("「按装」") and "安装" in t["hint"] for t in typos)
    assert any("连续标点「，，」" in t["message"] for t in typos)
    assert all(t["path"].startswith("content.") for t in typos)


def test_typos_clean_sample():
    assert diag.diagnose(sample_general())["typos"] == []


def test_diagnose_api_includes_typos(client):
    doc = sample_general()
    doc["content"]["profile"]["summary"] = "按装部署经验。"
    r = client.post("/api/v1/diagnose", json={"document": doc})
    assert r.status_code == 200
    data = r.get_json()
    assert isinstance(data.get("typos"), list)
    assert any("按装" in t["message"] for t in data["typos"])
    assert data["stats"]["typoCount"] == len(data["typos"])
