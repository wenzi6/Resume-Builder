// @ts-check
/**
 * schema 驱动的表单渲染器。
 *
 * 数据流：渲染结构一次；输入事件只 mutate store.doc.content 并 store.touch()，
 * 不重渲染表单（保住输入焦点）。结构性变化（增删条目 / 上下移 / 换文档）
 * 才局部或整体重渲染。
 */

import { store, contentUtil } from "../store.js";
import { postForm } from "../api.js";
import { toastError, toastSuccess } from "./toast.js";
import { openPolish, openBatchPolish } from "./aiPanel.js";

/* ---------------- 图标 ---------------- */
const ICONS = {
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
  briefcase: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/></svg>',
  folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/></svg>',
  school: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m22 9-10-5L2 9l10 5 10-5Z"/><path d="M6 11.5V16c0 1.1 2.7 3 6 3s6-1.9 6-3v-4.5"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2Z"/></svg>',
  quote: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2-2-2H4c-1.25 0-2 .75-2 2v3c0 1.25.75 2 2 2h1c1 0 1 0 1 1v1c0 1-1 2-2 2s-2 .5-2 1.5S2 21 3 21Z"/></svg>',
  dots: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  layers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m12 2 9 4.5-9 4.5-9-4.5L12 2Z"/><path d="m3 11.5 9 4.5 9-4.5"/></svg>',
};

function iconFor(section) {
  if (section.icon && ICONS[section.icon]) return ICONS[section.icon];
  if (section.type === "array") return ICONS.layers;
  return ICONS.dots;
}

/* ---------------- 路径工具 ---------------- */
function getByPath(obj, path) {
  return path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function setByPath(obj, path, value) {
  const keys = path.split(".");
  let o = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    if (o[keys[i]] == null) o[keys[i]] = {};
    o = o[keys[i]];
  }
  o[keys[keys.length - 1]] = value;
}

/* ---------------- 小控件 ---------------- */
function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

function autoGrow(ta) {
  ta.style.height = "auto";
  ta.style.height = Math.min(ta.scrollHeight, 220) + "px";
}

function fieldLabel(field) {
  const label = el("label", "field-label");
  label.textContent = field.label || field.key;
  if (field.required) {
    const req = el("span", "req", "*");
    label.appendChild(req);
  }
  if (field.type === "textarea") {
    const ai = el("button", "ai-field-btn", "✨");
    ai.type = "button";
    ai.title = "AI 润色这条内容";
    label.appendChild(ai);
    label._aiBtn = ai;
  }
  return label;
}

function hintOf(field) {
  if (!field.hint) return null;
  const p = el("p", "field-hint");
  p.textContent = field.hint;
  return p;
}

/** 单值字段（text / date / textarea）。 */
function renderScalarField(sectionKey, field, container, value, path) {
  if (sectionKey === "profile" && field.key === "photo") {
    container.appendChild(renderPhotoField(field, value, path));
    return;
  }
  const wrap = el("div", "field");
  wrap.appendChild(fieldLabel(field));
  let input;
  if (field.type === "textarea") {
    input = el("textarea", "field-textarea");
    input.rows = 2;
    input.value = value || "";
    requestAnimationFrame(() => autoGrow(input));
  } else {
    input = el("input", "field-input");
    input.type = "text";
    input.value = value || "";
    if (field.type === "date") input.placeholder = "2021-03 – 至今";
  }
  input.dataset.path = path;
  input.addEventListener("input", () => {
    if (input.tagName === "TEXTAREA") autoGrow(input);
    setByPath(store.doc, path, input.value);
    store.touch();
    if (sectionKey && field.type !== "textarea") updateItemCardTitle(wrap, sectionKey, path);
  });
  // textarea 字段：label 上的 ✦ 按钮润色整段
  if (field.type === "textarea") {
    wrap.querySelector(".ai-field-btn")?.addEventListener("click", () => {
      const v = String(getByPath(store.doc, path) || "").trim();
      if (!v) {
        toastError("请先输入内容再润色");
        return;
      }
      openPolish(path, v, `${sectionKey || ""} ${field.label || ""}`.trim());
    });
  }
  wrap.appendChild(input);
  const hint = hintOf(field);
  if (hint) wrap.appendChild(hint);
  container.appendChild(wrap);
  return wrap;
}

/** 照片字段：本地上传（或填链接）+ 缩略图预览。
 *  上传存 data/uploads/，返回 /data/uploads/xxx；显示受「设计 → 显示照片」控制。
 */
function renderPhotoField(field, value, path) {
  const wrap = el("div", "field");
  wrap.appendChild(fieldLabel(field));

  const row = el("div", "photo-row");
  const input = el("input", "field-input");
  input.type = "text";
  input.value = value || "";
  input.placeholder = "上传图片，或填 http(s) 图片链接";
  input.dataset.path = path;

  const upload = el("button", "btn btn-sm", "上传照片");
  upload.type = "button";
  const clear = el("button", "btn btn-sm btn-ghost", "清除");
  clear.type = "button";
  const file = document.createElement("input");
  file.type = "file";
  file.accept = "image/png,image/jpeg,image/webp";
  file.hidden = true;

  const thumb = el("img", "photo-thumb");
  thumb.alt = "照片预览";
  const syncThumb = () => {
    const v = String(input.value || "").trim();
    thumb.hidden = !v;
    if (v) thumb.src = v;
    else thumb.removeAttribute("src");
  };
  const commit = () => {
    setByPath(store.doc, path, String(input.value || "").trim());
    store.touch();
    syncThumb();
  };
  input.addEventListener("input", commit);

  upload.addEventListener("click", () => file.click());
  file.addEventListener("change", async () => {
    const f = file.files && file.files[0];
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) {
      toastError("图片不能超过 5MB");
      return;
    }
    const fd = new FormData();
    fd.append("file", f);
    const label = upload.textContent;
    upload.disabled = true;
    upload.textContent = "上传中…";
    try {
      const data = await postForm("/api/v1/uploads/photo", fd);
      input.value = data.url || "";
      commit();
      toastSuccess("照片已上传；到「设计 → 显示照片」打开开关即可显示");
    } catch (e) {
      toastError(e.message || "上传失败");
    } finally {
      upload.disabled = false;
      upload.textContent = label || "上传照片";
      file.value = "";
    }
  });
  clear.addEventListener("click", () => {
    input.value = "";
    commit();
  });

  row.append(input, upload, clear);
  wrap.appendChild(row);
  wrap.appendChild(file);
  wrap.appendChild(el("p", "field-hint",
    "PNG / JPG / WebP，≤5MB；显示开关在「设计 → 显示照片」"));
  wrap.appendChild(thumb);
  syncThumb();
  return wrap;
}

/** 列表字段：每行一条，可增删、上下移。 */
function renderListField(sectionKey, field, container, items, basePath, opts = {}) {
  const wrap = el("div", "field");
  const label = fieldLabel(field);
  wrap.appendChild(label);
  if (field.hint) wrap.appendChild(hintOf(field));

  const list = el("div", "list-editor");
  const rows = Array.isArray(items) ? items : [];

  const renderRows = (focus) => {
    list.textContent = "";
    rows.forEach((val, i) => {
      const row = el("div", "list-row");
      const ta = el("textarea", "field-textarea");
      ta.rows = 1;
      ta.value = val == null ? "" : String(val);
      ta.placeholder = opts.placeholder || "每行一条内容";
      ta.dataset.path = `${basePath}.${i}`;
      ta.title = "Enter 新建一条 · Shift+Enter 换行 · 多行粘贴自动拆条";
      ta.addEventListener("input", () => {
        autoGrow(ta);
        rows[i] = ta.value;
        setByPath(store.doc, basePath, rows);
        store.touch();
      });
      // Enter：在光标处拆条（中文输入法组词期间不拦截）
      ta.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          const pos = ta.selectionStart ?? ta.value.length;
          rows[i] = ta.value.slice(0, pos);
          rows.splice(i + 1, 0, ta.value.slice(pos));
          setByPath(store.doc, basePath, rows);
          store.touch();
          renderRows({ index: i + 1, caret: 0 });
          return;
        }
        // 空行退格：删除本行并回焦上一条末尾（至少保留一行）
        if (e.key === "Backspace" && ta.value === "" && rows.length > 1
            && (ta.selectionStart ?? 0) === 0 && (ta.selectionEnd ?? 0) === 0) {
          e.preventDefault();
          rows.splice(i, 1);
          setByPath(store.doc, basePath, rows);
          store.touch();
          renderRows({ index: Math.max(0, i - 1), caret: "end" });
        }
      });
      // 多行粘贴：每条非空行拆成独立要点
      ta.addEventListener("paste", (e) => {
        const text = e.clipboardData?.getData("text") || "";
        if (!/[\r\n]/.test(text)) return;
        const lines = text.replace(/\r/g, "").split("\n").map((s) => s.trim()).filter(Boolean);
        if (!lines.length) return;
        e.preventDefault();
        const start = ta.selectionStart ?? ta.value.length;
        const end = ta.selectionEnd ?? start;
        const merged = [ta.value.slice(0, start) + lines[0], ...lines.slice(1)];
        merged[merged.length - 1] += ta.value.slice(end);
        rows.splice(i, 1, ...merged);
        setByPath(store.doc, basePath, rows);
        store.touch();
        renderRows({ index: i + merged.length - 1, caret: "end" });
      });
      row.appendChild(ta);

      // 行内 AI 润色
      const ai = el("button", "ai-field-btn", "✨");
      ai.type = "button";
      ai.title = "AI 润色这一条";
      ai.addEventListener("click", () => {
        const v = String(rows[i] || "").trim();
        if (!v) {
          toastError("请先输入内容再润色");
          return;
        }
        openPolish(`${basePath}.${i}`, v, `${field.label || ""}`.trim());
      });
      row.appendChild(ai);

      const up = el("button", "list-row-act", "↑");
      up.type = "button";
      up.title = "上移";
      up.disabled = i === 0;
      up.style.opacity = i === 0 ? "0.35" : "";
      up.addEventListener("click", () => {
        [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]];
        setByPath(store.doc, basePath, rows);
        store.touch();
        renderRows();
      });
      row.appendChild(up);

      const down = el("button", "list-row-act", "↓");
      down.type = "button";
      down.title = "下移";
      down.disabled = i === rows.length - 1;
      down.style.opacity = i === rows.length - 1 ? "0.35" : "";
      down.addEventListener("click", () => {
        [rows[i + 1], rows[i]] = [rows[i], rows[i + 1]];
        setByPath(store.doc, basePath, rows);
        store.touch();
        renderRows();
      });
      row.appendChild(down);

      const del = el("button", "list-row-act danger", "✕");
      del.type = "button";
      del.title = "删除";
      del.addEventListener("click", () => {
        rows.splice(i, 1);
        setByPath(store.doc, basePath, rows);
        store.touch();
        renderRows();
      });
      row.appendChild(del);

      list.appendChild(row);
      requestAnimationFrame(() => autoGrow(ta));
    });
    // 结构变化后恢复焦点（新建/删行/粘贴拆条时调用）
    if (focus) {
      requestAnimationFrame(() => {
        const tas = list.querySelectorAll("textarea");
        const target = tas[focus.index];
        if (!target) return;
        target.focus();
        const pos = focus.caret === "end"
          ? target.value.length
          : Math.max(0, Number(focus.caret) || 0);
        target.setSelectionRange(pos, pos);
        autoGrow(target);
      });
    }
  };

  renderRows();

  const add = el("button", "add-btn", "+ 添加一行");
  add.type = "button";
  add.addEventListener("click", () => {
    rows.push("");
    setByPath(store.doc, basePath, rows);
    store.touch();
    renderRows({ index: rows.length - 1, caret: "end" });
  });
  wrap.appendChild(list);
  wrap.appendChild(add);
  container.appendChild(wrap);
  return wrap;
}

/** 更新数组条目卡片标题（输入主标题字段时实时同步）。 */
function updateItemCardTitle(inputEl, sectionKey, path) {
  const card = inputEl.closest(".item-card");
  if (!card) return;
  const titleEl = card.querySelector(".item-card-title");
  if (!titleEl) return;
  const m = path.match(new RegExp(`^content\\.${sectionKey}\\.(\\d+)\\.(.+)$`));
  if (!m) return;
  const idx = Number(m[1]);
  const fieldKey = m[2];
  const section = store.doc.sections.find((s) => s.key === sectionKey);
  if (!section) return;
  const titleField = titleFieldOf(section);
  if (!titleField || fieldKey !== titleField) return;
  const item = store.doc.content?.[sectionKey]?.[idx];
  titleEl.textContent = (item && String(item[titleField] || "").trim()) || `第 ${idx + 1} 条`;
}

function titleFieldOf(section) {
  const candidates = ["name", "company", "school", "project", "title"];
  for (const f of section.fields || []) {
    if (candidates.includes(f.key)) return f.key;
  }
  return null;
}

/* ---------------- 区块渲染 ---------------- */

function renderSectionForm(section) {
  const doc = store.doc;
  const sec = el("section", "form-section");
  sec.id = `form-${section.key}`;
  sec.dataset.section = section.key;

  const head = el("header");
  // 折叠开关：点击标题前的小箭头收起/展开本区块（状态记在 localStorage）
  const FOLD_KEY = "rs.fold.";
  const folded = localStorage.getItem(FOLD_KEY + section.key) === "1";
  const fold = el("button", "sec-fold" + (folded ? " closed" : ""), "▾");
  fold.type = "button";
  fold.title = folded ? "展开本区块" : "收起本区块";
  head.appendChild(fold);
  const icon = el("span", "form-sec-icon");
  icon.innerHTML = iconFor(section);
  head.appendChild(icon);
  const title = el("span", "form-sec-title", section.title || section.key);
  head.appendChild(title);

  // 区块级设计覆盖（双列 / 隐藏标题）
  if (section.type !== "object") {
    const gear = el("button", "sec-act", "⚙");
    gear.type = "button";
    gear.title = "区块排版设置";
    gear.addEventListener("click", () => openSectionDesign(section));
    head.appendChild(gear);
  }

  const typeBadge = el("span", "sec-type", {
    object: "单组", array: "列表", skills: "技能", simple: "文本",
  }[section.type] || section.type);
  head.appendChild(typeBadge);

  // 批量润色（有 list 字段的区块）
  const hasList = (section.fields || []).some((f) => f.type === "list") || section.type === "skills";
  if (hasList && section.type !== "object") {
    const batch = el("button", "sec-act", "✨");
    batch.type = "button";
    batch.title = "AI 批量润色本区块所有条目";
    batch.style.color = "#7c3aed";
    batch.addEventListener("click", () => openBatchPolish(section));
    head.appendChild(batch);
  }

  const visBtn = el("button", "sec-act", section.visible === false ? "🚫" : "👁");
  visBtn.type = "button";
  visBtn.title = section.visible === false ? "当前隐藏，点击显示" : "点击在简历中隐藏";
  if (section.visible === false) visBtn.classList.add("off");
  visBtn.addEventListener("click", () => {
    section.visible = section.visible === false;
    store.touch();
    renderForm(document.getElementById("formArea"));
  });
  head.appendChild(visBtn);
  sec.appendChild(head);

  const body = el("div", "form-sec-body");
  body.hidden = folded;
  fold.addEventListener("click", (e) => {
    e.stopPropagation();
    body.hidden = !body.hidden;
    fold.classList.toggle("closed", body.hidden);
    fold.title = body.hidden ? "展开本区块" : "收起本区块";
    localStorage.setItem(FOLD_KEY + section.key, body.hidden ? "1" : "0");
  });
  sec.appendChild(body);

  if (section.visible === false) {
    const tip = el("p", "field-hint", "该区块已在简历中隐藏，内容仍会保留。");
    body.appendChild(tip);
  } else {
    renderSectionBody(section, body);
  }
  return sec;
}

function renderSectionBody(section, body) {
  const doc = store.doc;
  const key = section.key;

  if (section.type === "object") {
    const data = (doc.content[key] = doc.content[key] || {});
    for (const f of section.fields || []) {
      renderScalarField(key, f, body, data[f.key], `content.${key}.${f.key}`);
    }
    return;
  }

  if (section.type === "array") {
    const items = contentUtil.ensureArray(doc.content, key);
    items.forEach((item, idx) => body.appendChild(renderArrayItem(section, item, idx)));
    const add = el("button", "add-btn", `+ 添加${section.itemLabel || "一条记录"}`);
    add.type = "button";
    add.addEventListener("click", () => {
      const blank = {};
      for (const f of section.fields || []) {
        blank[f.key] = f.type === "list" ? [] : "";
      }
      items.push(blank);
      store.touch();
      body.insertBefore(renderArrayItem(section, blank, items.length - 1), add);
      add.scrollIntoView({ block: "nearest" });
    });
    body.appendChild(add);
    return;
  }

  // 文本型区块（技能 / 自我评价 / 其他信息）：一个自由大框，每行一条
  if (section.type === "skills" || section.type === "free" || section.type === "simple") {
    const data = contentUtil.ensureDict(doc.content, key);
    const items = Array.isArray(data.descriptions) ? data.descriptions : [];
    renderFreeTextField(key, section.fields?.[0] || { label: "内容" }, body, items,
                        `content.${key}.descriptions`);
    return;
  }
}

/**
 * 自由文本框：一个多行输入，每行一条内容。
 * 比「一行一个输入框 + 增删按钮」自由得多——想写技能名、熟练度还是整句
 * 描述都行，也方便整段粘贴。
 */
function renderFreeTextField(sectionKey, field, container, items, basePath) {
  const wrap = el("div", "field");
  wrap.appendChild(fieldLabel(field));
  if (field.hint) wrap.appendChild(hintOf(field));

  const ta = el("textarea", "field-textarea free-textarea");
  ta.rows = 8;
  ta.value = (items || []).join("\n");
  ta.placeholder = field.hint || "每行一条内容";
  ta.dataset.path = basePath;
  ta.addEventListener("input", () => {
    autoGrow(ta);
    const lines = ta.value.split("\n").map((s) => s.trim()).filter((s) => s);
    setByPath(store.doc, basePath, lines);
    store.touch();
  });
  wrap.appendChild(ta);

  const tip = el("p", "field-hint", "每行一条；空行会被忽略。可直接整段粘贴。");
  wrap.appendChild(tip);
  container.appendChild(wrap);
}

function renderArrayItem(section, item, idx) {
  const card = el("div", "item-card");
  card.dataset.index = idx;

  const head = el("header");
  const num = el("span", "item-num", String(idx + 1));
  head.appendChild(num);
  const titleField = titleFieldOf(section);
  const cardTitle = el("span", "item-card-title", (titleField && String(item[titleField] || "").trim()) || `第 ${idx + 1} 条`);
  head.appendChild(cardTitle);

  const acts = el("span", "sec-actions");
  const mk = (label, title, fn, danger) => {
    const b = el("button", "sec-act" + (danger ? " danger" : ""), label);
    b.type = "button";
    b.title = title;
    b.addEventListener("click", fn);
    acts.appendChild(b);
    return b;
  };
  const items = contentUtil.ensureArray(store.doc.content, section.key);
  mk("↑", "上移", () => moveItem(section, idx, -1), false).style.opacity = idx === 0 ? "0.35" : "";
  mk("↓", "下移", () => moveItem(section, idx, 1), false).style.opacity =
    idx === items.length - 1 ? "0.35" : "";
  mk("✕", "删除此条", () => {
    items.splice(idx, 1);
    store.touch();
    card.remove();
    // 重新编号
    const body = card.parentElement;
    if (body) {
      body.querySelectorAll(".item-card").forEach((c, i) => {
        c.querySelector(".item-num").textContent = String(i + 1);
        c.dataset.index = i;
      });
    }
  }, true);
  head.appendChild(acts);
  card.appendChild(head);

  const body = el("div", "item-card-body");
  for (const f of section.fields || []) {
    if (f.type === "list") {
      const arr = Array.isArray(item[f.key]) ? item[f.key] : [];
      item[f.key] = arr;
      renderListField(section.key, f, body, arr, `content.${section.key}.${idx}.${f.key}`, {
        placeholder: `${f.label || "内容"}…`,
      });
    } else {
      renderScalarField(section.key, f, body, item[f.key], `content.${section.key}.${idx}.${f.key}`);
    }
  }
  card.appendChild(body);
  return card;
}

function moveItem(section, idx, dir) {
  const items = store.doc.content[section.key];
  const target = idx + dir;
  if (target < 0 || target >= items.length) return;
  [items[idx], items[target]] = [items[target], items[idx]];
  store.touch();
  renderForm(document.getElementById("formArea"));
}

export function renderForm(container) {
  const doc = store.doc;
  container.textContent = "";
  if (!doc) {
    container.appendChild(el("div", "editor-loading", "没有打开的文档"));
    return;
  }
  const sections = (doc.sections || []).filter((s) => s && s.key);
  if (!sections.length) {
    container.appendChild(el("div", "editor-loading", "没有任何区块，请在左侧「添加区块」"));
    return;
  }
  for (const s of sections) container.appendChild(renderSectionForm(s));
}

/** 单个区块的表单重渲染（区块配置变化时）。 */
export function rerenderSectionForm(key) {
  const old = document.getElementById(`form-${CSS.escape(key)}`);
  const doc = store.doc;
  const section = doc?.sections?.find((s) => s.key === key);
  if (!old || !section) {
    renderForm(document.getElementById("formArea"));
    return;
  }
  old.replaceWith(renderSectionForm(section));
}


/* ---------------- 区块排版设置 ---------------- */

let secDesignTarget = null;

export function openSectionDesign(section) {
  secDesignTarget = section;
  const d = section.design || {};
  document.getElementById("secCols").value = String(d.columns || 1);
  document.getElementById("secHideTitle").checked = !!d.hideTitle;
  document.getElementById("secBullet").value = d.bulletStyle || "";
  document.getElementById("secBulletChar").value = d.bulletChar || "•";
  document.getElementById("secBulletCharRow").style.display =
    d.bulletStyle === "custom" ? "" : "none";
  document.getElementById("secDesignOverlay").hidden = false;
}

export function bindSectionDesign() {
  document.getElementById("btnSaveSecDesign").addEventListener("click", () => {
    if (!secDesignTarget) return;
    const cols = parseInt(document.getElementById("secCols").value, 10) || 1;
    const hide = document.getElementById("secHideTitle").checked;
    const bullet = document.getElementById("secBullet").value;
    const bulletChar = document.getElementById("secBulletChar").value.trim();
    const design = {};
    if (cols === 2) design.columns = 2;
    if (hide) design.hideTitle = true;
    if (bullet) {
      design.bulletStyle = bullet;
      if (bullet === "custom") design.bulletChar = bulletChar || "•";
    }
    if (Object.keys(design).length) secDesignTarget.design = design;
    else delete secDesignTarget.design;
    store.touch();
    document.getElementById("secDesignOverlay").hidden = true;
    toastSuccess("区块排版已更新");
  });
  document.getElementById("btnCloseSecDesign").addEventListener("click", () => {
    document.getElementById("secDesignOverlay").hidden = true;
  });
  document.getElementById("secDesignOverlay").addEventListener("click", (e) => {
    if (e.target.id === "secDesignOverlay") e.target.hidden = true;
  });
  const secBulletSel = document.getElementById("secBullet");
  if (secBulletSel && !secBulletSel.dataset.bound) {
    secBulletSel.dataset.bound = "1";
    secBulletSel.addEventListener("change", () => {
      document.getElementById("secBulletCharRow").style.display =
        secBulletSel.value === "custom" ? "" : "none";
    });
  }
}

export function scrollToSection(key) {
  document.getElementById(`form-${CSS.escape(key)}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
}
