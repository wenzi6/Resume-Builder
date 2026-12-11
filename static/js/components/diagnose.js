/**
 * 简历诊断面板：调 /api/v1/diagnose（纯本地规则，不联网），
 * 渲染评分环、分维度进度条与问题清单；带路径的问题可一键定位到表单字段。
 */
import { store } from "../store.js";
import { api } from "../api.js";
import { toastError } from "./toast.js";

const LEVEL_ICON = { error: "❗", warning: "⚠️", info: "💡" };

let busy = false;
let badgeBusy = false;
let badgeTimer = null;

export function bindDiagnose() {
  const overlay = document.getElementById("diagOverlay");
  document.getElementById("btnDiagnose")?.addEventListener("click", openDiagnose);
  document.getElementById("btnCloseDiag")?.addEventListener("click", closeDiagnose);
  document.getElementById("btnDiagRerun")?.addEventListener("click", runDiagnose);
  overlay?.addEventListener("click", (e) => {
    if (e.target === overlay) closeDiagnose();
  });
  document.getElementById("diagDims")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-locate]");
    if (!btn) return;
    const path = btn.getAttribute("data-locate") || "";
    closeDiagnose();
    locateField(path);
  });

  // 顶栏实时分数：文档切换立即刷新；编辑停下 1.8s 后静默重算
  store.on("doc", () => scheduleBadge(400));
  store.on("preview", () => scheduleBadge(1800));
  scheduleBadge(600);
}

function scheduleBadge(delay) {
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(refreshBadge, delay);
}

/** 静默刷新顶栏「🩺 分数」徽标（失败不打扰用户）。 */
async function refreshBadge() {
  if (!store.doc || badgeBusy) return;
  badgeBusy = true;
  try {
    const data = await api.postJson("/api/v1/diagnose", { document: store.doc });
    const btn = document.getElementById("btnDiagnose");
    if (!btn) return;
    const score = Math.max(0, Math.min(100, Number(data.score) || 0));
    const typoCount = Array.isArray(data.typos) ? data.typos.length : 0;
    btn.textContent = `🩺 ${score}`;
    btn.dataset.level = score < 60 ? "bad" : score < 75 ? "warn" : "ok";
    btn.title = `简历诊断：${score} 分（${data.grade}）· ${data.stats?.issueCount || 0} 个问题`
      + (typoCount ? ` · ${typoCount} 处文字建议` : "")
      + " — 点击查看详情";
  } catch {
    /* 徽标失败保持原样，不影响编辑 */
  } finally {
    badgeBusy = false;
  }
}

function openDiagnose() {
  const overlay = document.getElementById("diagOverlay");
  if (!overlay) return;
  overlay.hidden = false;
  runDiagnose();
}

function closeDiagnose() {
  const overlay = document.getElementById("diagOverlay");
  if (overlay) overlay.hidden = true;
}

async function runDiagnose() {
  if (busy) return;
  if (!store.doc) {
    toastError("没有打开的简历");
    return;
  }
  busy = true;
  const rerun = document.getElementById("btnDiagRerun");
  if (rerun) {
    rerun.disabled = true;
    rerun.textContent = "检测中…";
  }
  document.getElementById("diagRing")?.style.setProperty("--pct", 0);
  const scoreEl = document.getElementById("diagScore");
  if (scoreEl) scoreEl.textContent = "--";
  const gradeEl = document.getElementById("diagGrade");
  if (gradeEl) gradeEl.textContent = "检测中…";
  const dimsEl = document.getElementById("diagDims");
  if (dimsEl) dimsEl.textContent = "";
  try {
    const data = await api.postJson("/api/v1/diagnose", { document: store.doc });
    renderResult(data);
  } catch (e) {
    toastError(e.message || "诊断失败");
    if (gradeEl) gradeEl.textContent = "诊断失败，请重试";
  } finally {
    busy = false;
    if (rerun) {
      rerun.disabled = false;
      rerun.textContent = "重新检测";
    }
  }
}

function renderResult(data) {
  const score = Math.max(0, Math.min(100, Number(data.score) || 0));
  const ring = document.getElementById("diagRing");
  if (ring) ring.style.setProperty("--pct", String(score));
  const scoreEl = document.getElementById("diagScore");
  if (scoreEl) scoreEl.textContent = String(score);
  const stats = data.stats || {};
  const typoCount = Array.isArray(data.typos) ? data.typos.length : 0;
  const gradeEl = document.getElementById("diagGrade");
  if (gradeEl) {
    gradeEl.textContent = `${data.grade || ""} · ${stats.issueCount || 0} 个问题`
      + (typoCount ? ` · ${typoCount} 处文字建议` : "");
  }
  const summaryEl = document.getElementById("diagSummary");
  if (summaryEl) summaryEl.textContent = data.summary || "";

  const wrap = document.getElementById("diagDims");
  if (!wrap) return;
  wrap.textContent = "";
  for (const dim of data.dimensions || []) {
    wrap.appendChild(renderDimension(dim));
  }
  wrap.appendChild(renderTypos(data.typos));
}

function renderDimension(dim) {
  const score = Number(dim.score) || 0;
  const state = score < 60 ? " is-bad" : score < 80 ? " is-low" : "";
  const box = el("div", `diag-dim${state}`);
  const head = el("div", "diag-dim-head");
  const name = el("div", "diag-dim-name", String(dim.label || ""));
  name.appendChild(el("span", "diag-weight", `权重 ${dim.weight || 0}%`));
  head.appendChild(name);
  head.appendChild(el("div", "diag-dim-score", `${score} 分`));
  box.appendChild(head);

  const bar = el("div", "diag-bar");
  const fill = document.createElement("i");
  fill.style.width = `${score}%`;
  bar.appendChild(fill);
  box.appendChild(bar);

  const issues = Array.isArray(dim.issues) ? dim.issues : [];
  if (!issues.length) {
    box.appendChild(el("div", "diag-empty", "✓ 这一项没问题"));
    return box;
  }
  const ul = el("ul", "diag-issues");
  for (const it of issues) appendIssue(ul, it);
  box.appendChild(ul);
  return box;
}

/** 单条问题（维度问题与文字校对共用）。 */
function appendIssue(ul, it) {
  const li = el("li", "diag-issue");
  li.appendChild(el("span", "lv", LEVEL_ICON[it.level] || "•"));
  const msg = el("div", "msg");
  msg.appendChild(document.createTextNode(String(it.message || "")));
  if (it.hint) msg.appendChild(el("span", "hint", String(it.hint)));
  li.appendChild(msg);
  if (it.path) {
    const btn = el("button", "btn btn-sm btn-ghost diag-locate", "定位");
    btn.type = "button";
    btn.setAttribute("data-locate", String(it.path));
    li.appendChild(btn);
  }
  ul.appendChild(li);
}

/** 文字校对区块（不计入评分，单列展示）。 */
function renderTypos(typos) {
  const list = Array.isArray(typos) ? typos : [];
  const box = el("div", "diag-dim diag-typos");
  const head = el("div", "diag-dim-head");
  const name = el("div", "diag-dim-name", "文字校对");
  if (list.length) name.appendChild(el("span", "diag-weight", `${list.length} 处建议`));
  head.appendChild(name);
  head.appendChild(el("div", "diag-dim-score", list.length ? "待确认" : "通过"));
  box.appendChild(head);
  if (!list.length) {
    box.appendChild(el("div", "diag-empty", "✓ 未发现明显错别字"));
    return box;
  }
  const ul = el("ul", "diag-issues");
  for (const it of list) appendIssue(ul, it);
  box.appendChild(ul);
  return box;
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function locateField(path) {
  if (!path) return;
  const input = document.querySelector(`[data-path="${CSS.escape(path)}"]`);
  if (!input) {
    toastError("该字段不在当前表单中（可能被隐藏或已删除）");
    return;
  }
  input.scrollIntoView({ behavior: "smooth", block: "center" });
  input.classList.add("field-flash");
  setTimeout(() => input.classList.remove("field-flash"), 1800);
}
