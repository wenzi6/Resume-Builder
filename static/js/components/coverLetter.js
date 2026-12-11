/**
 * AI 求职信面板：按当前简历 + 目标岗位（可选 JD）生成求职信，
 * 结果可编辑、复制，或导出 Word / TXT。
 */
import { store } from "../store.js";
import { api, postDownload } from "../api.js";
import { toastSuccess, toastError } from "./toast.js";

let busy = false;

export function bindCoverLetter() {
  const overlay = document.getElementById("coverOverlay");
  document.getElementById("btnCover")?.addEventListener("click", openCover);
  document.getElementById("btnCloseCover")?.addEventListener("click", closeCover);
  overlay?.addEventListener("click", (e) => {
    if (e.target === overlay) closeCover();
  });
  document.getElementById("btnCoverGenerate")?.addEventListener("click", generate);
  document.getElementById("btnCoverCopy")?.addEventListener("click", copyText);
  document.getElementById("btnCoverDocx")?.addEventListener("click", downloadDocx);
  document.getElementById("btnCoverTxt")?.addEventListener("click", downloadTxt);
}

function openCover() {
  const overlay = document.getElementById("coverOverlay");
  if (!overlay) return;
  const job = document.getElementById("coverJob");
  if (job && !job.value.trim()) {
    job.value = String(store.doc?.content?.profile?.title || "");
  }
  overlay.hidden = false;
  document.getElementById("coverCompany")?.focus();
}

function closeCover() {
  const overlay = document.getElementById("coverOverlay");
  if (overlay) overlay.hidden = true;
}

function resultText() {
  return String(document.getElementById("coverResult")?.value || "").trim();
}

async function generate() {
  if (busy) return;
  if (!store.doc) {
    toastError("没有打开的简历");
    return;
  }
  busy = true;
  const btn = document.getElementById("btnCoverGenerate");
  const hint = document.getElementById("coverHint");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "生成中，请稍候…";
  }
  if (hint) hint.textContent = "AI 正在撰写…";
  try {
    const data = await api.postJson("/api/v1/llm/cover-letter", {
      document: store.doc,
      options: {
        company: String(document.getElementById("coverCompany")?.value || "").trim(),
        jobTitle: String(document.getElementById("coverJob")?.value || "").trim(),
        jd: String(document.getElementById("coverJd")?.value || "").trim(),
        style: String(document.getElementById("coverStyle")?.value || "formal"),
        length: String(document.getElementById("coverLength")?.value || "medium"),
      },
    });
    const wrap = document.getElementById("coverResultWrap");
    const result = document.getElementById("coverResult");
    if (result) result.value = String(data.text || "");
    if (wrap) wrap.hidden = false;
    toastSuccess("求职信已生成，可直接修改后导出");
  } catch (e) {
    toastError(e.message || "生成失败");
  } finally {
    busy = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = "生成求职信";
    }
    if (hint) hint.textContent = "使用「AI 设置」里配置的模型";
  }
}

async function copyText() {
  const text = resultText();
  if (!text) {
    toastError("还没有可复制的内容");
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    toastSuccess("已复制到剪贴板");
  } catch {
    toastError("复制失败，请手动选中文本复制");
  }
}

async function downloadDocx() {
  const text = resultText();
  if (!text) {
    toastError("还没有可导出的内容");
    return;
  }
  const name = String(store.doc?.content?.profile?.name || "我").trim() || "我";
  try {
    await postDownload(
      "/api/v1/export/cover-letter",
      { text, title: `${name}-求职信` },
      `${name}-求职信.docx`,
    );
    toastSuccess("已下载 Word");
  } catch (e) {
    toastError(e.message || "下载失败");
  }
}

function downloadTxt() {
  const text = resultText();
  if (!text) {
    toastError("还没有可导出的内容");
    return;
  }
  const name = String(store.doc?.content?.profile?.name || "我").trim() || "我";
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}-求职信.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
