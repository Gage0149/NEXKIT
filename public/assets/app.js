"use strict";
/* NEXKIT v1.5
   飞书字段类型（已与表主确认）：
   - 资源分类：单选（字符串）
   - 标签：多选（字符串数组）
   - 夸克/百度网盘链接：超链接（{ link, text }）
   - 无提取码列；资源几百条，电脑为主、手机频繁使用。 */
const $ = (s) => document.querySelector(s);
const PAGE_SIZE = 120;
const UNCATEGORIZED = "__uncategorized__";
const state = {
  resources: [],        // 当前列表（归档视图时为已归档记录）
  statsBase: [],        // 未归档全量，用于待办统计
  view: "all",          // all | recent | archived
  category: "",
  layout: "grid",
  editing: null,
  detail: null,
  limit: PAGE_SIZE,
  categoryOptions: [],  // 来自飞书单选字段选项（/api/meta），失败时从数据推导
  tagOptions: [],
};
const esc = (v = "") => String(v ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function toast(msg, ms = 2600) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("show"), ms);
}

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch("/api/" + path, {
      credentials: "same-origin",
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    });
  } catch {
    throw new Error("网络请求失败，请检查网络后重试");
  }
  const text = await res.text().catch(() => "");
  let data = null;
  try { data = JSON.parse(text); } catch { /* non-JSON body handled below */ }
  if (res.status === 401) {
    location.href = "/admin/login";
    throw new Error(data?.error || "请重新登录");
  }
  if (!data)
    throw new Error(`服务器错误（HTTP ${res.status}），请查看 Worker 日志`);
  if (!res.ok)
    throw new Error(data.error || `请求失败（HTTP ${res.status}）`);
  return data;
}
function showApp() { $("#appView").classList.remove("hidden"); }

/* ---------- 飞书字段值归一化 ---------- */
// 文本/单选：字符串；个别文本字段可能返回富文本片段数组
function textVal(v) {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.map(textVal).filter(Boolean).join("");
  if (typeof v === "object") return v.text || v.name || "";
  return "";
}
// 超链接字段：{ link, text }（兼容历史纯字符串）
function linkVal(v) {
  if (!v) return "";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return linkVal(v[0]);
  if (typeof v === "object") return v.link || v.url || "";
  return "";
}
// 多选字段：字符串数组（兼容历史逗号文本）
function tagsVal(v) {
  if (!v) return [];
  if (Array.isArray(v)) return v.map(textVal).map((s) => s.trim()).filter(Boolean);
  return String(v).split(/[,，、]/).map((s) => s.trim()).filter(Boolean);
}
function coverInfo(value) {
  if (!value) return null;
  if (typeof value === "string") return /^https?:\/\//i.test(value) ? { url: value } : null;
  const x = Array.isArray(value) ? value[0] : value;
  if (!x) return null;
  if (x.file_token) {
    let extra = "";
    try { if (x.url) extra = new URL(x.url).searchParams.get("extra") || ""; } catch {}
    return { token: x.file_token, extra };
  }
  const url = x.url || x.tmp_url || x.download_url;
  return url ? { url } : null;
}
function coverSrc(cover) {
  if (!cover) return "";
  if (cover.token) return `/api/covers/${encodeURIComponent(cover.token)}${cover.extra ? "?extra=" + encodeURIComponent(cover.extra) : ""}`;
  return cover.url || "";
}
function toMs(v) {
  if (v == null || v === "") return 0;
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) return n > 1e11 ? n : n * 1000; // 秒 -> 毫秒
  const d = new Date(v).getTime();
  return Number.isFinite(d) ? d : 0;
}
function dateText(ms) {
  if (!ms) return "—";
  return new Date(ms).toLocaleDateString("zh-CN");
}
function normalizeRecord(r) {
  const f = r.fields || {};
  const g = (k) => f[k] ?? "";
  return {
    id: r.record_id,
    resourceId: textVal(g("资源编号")),
    name: textVal(g("资源名称")),
    category: textVal(g("资源分类")),
    tags: tagsVal(g("标签")),
    description: textVal(g("资源简介")),
    quark: linkVal(g("夸克网盘链接")),
    baidu: linkVal(g("百度网盘链接")),
    linkStatus: textVal(g("网盘链接状态")),
    xhs: textVal(g("🍠小红书")),
    xianyu: textVal(g("🐟咸鱼")),
    twitter: textVal(g("✖︎ Twitter")),
    cover: coverInfo(g("资源封面")),
    updatedMs: toMs(g("更新时间")) || toMs(r.last_modified_time) || toMs(r.created_time),
  };
}
const isPublished = (v) => String(v || "").includes("已发布");
const hasLinkIssue = (r) => /失效|异常|过期|待检查|无法|打不开/.test(r.linkStatus || "");
const isIncomplete = (r) => !r.cover || !r.category;

/* ---------- 数据加载 ---------- */
async function loadMeta() {
  try {
    const meta = await api("meta");
    if (Array.isArray(meta.categories) && meta.categories.length) state.categoryOptions = meta.categories;
    if (Array.isArray(meta.tags) && meta.tags.length) state.tagOptions = meta.tags;
  } catch { /* meta 失败不阻塞列表，选项改为从数据推导 */ }
}
async function loadResources() {
  $("#loading").classList.remove("hidden");
  try {
    const archived = state.view === "archived";
    const [data] = await Promise.all([
      api(archived ? "resources?archived=1" : "resources"),
      state.categoryOptions.length ? Promise.resolve() : loadMeta(),
    ]);
    state.resources = (data.items || []).map(normalizeRecord);
    if (!archived) state.statsBase = state.resources;
    deriveOptions();
    if (!archived && state.resources.length === 0) {
      // Connected but empty almost always means the Feishu secrets point
      // at the wrong/empty table — say so instead of silently showing 0.
      $("#syncState").textContent = "飞书返回 0 条";
      $("#syncDot").style.background = "#e8a13a";
      toast("飞书返回 0 条资源，请检查 FEISHU_TABLE_ID / FEISHU_APP_TOKEN 是否指向正确表格（可在浏览器打开 /api/diagnostics 查看诊断）", 8000);
    } else {
      $("#syncState").textContent = "已连接 " + new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
      $("#syncDot").style.background = "#24c987";
    }
    renderCategories();
    render();
  } catch (e) {
    toast(e.message);
    $("#syncState").textContent = "连接异常";
    $("#syncDot").style.background = "#d64a5c";
  } finally {
    $("#loading").classList.add("hidden");
  }
}
function deriveOptions() {
  const cats = [...new Set(state.statsBase.map((r) => r.category).filter(Boolean))];
  if (!state.categoryOptions.length) state.categoryOptions = cats;
  else state.categoryOptions = [...new Set([...state.categoryOptions, ...cats])];
  const tags = [...new Set(state.statsBase.flatMap((r) => r.tags))];
  state.tagOptions = [...new Set([...state.tagOptions, ...tags])];
  $("#tagOptions").innerHTML = state.tagOptions.map((t) => `<option value="${esc(t)}"></option>`).join("");
  fillCategorySelect($("#fieldCategory").value);
}
function fillCategorySelect(current = "") {
  const opts = [...state.categoryOptions];
  if (current && !opts.includes(current)) opts.push(current);
  $("#fieldCategory").innerHTML =
    `<option value="">未分类</option>` + opts.map((c) => `<option ${c === current ? "selected" : ""}>${esc(c)}</option>`).join("");
}

/* ---------- 分类导航（只显示真实存在的分类 + 数量） ---------- */
function renderCategories() {
  const counts = new Map();
  for (const r of state.statsBase) counts.set(r.category || UNCATEGORIZED, (counts.get(r.category || UNCATEGORIZED) || 0) + 1);
  const entries = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const nav = $("#categoryNav");
  nav.innerHTML = "";
  for (const [cat, n] of entries) {
    const label = cat === UNCATEGORIZED ? "未分类" : cat;
    const b = document.createElement("button");
    b.className = "nav-item" + (state.category === cat && state.view !== "archived" ? " active" : "");
    b.innerHTML = `<span>◇</span>${esc(label)}<span class="nav-count">${n}</span>`;
    b.onclick = () => {
      state.category = state.category === cat ? "" : cat;
      if (state.view === "archived") state.view = "all";
      syncViewNav();
      $("#pageTitle").textContent = state.category ? label : "全部资源";
      state.limit = PAGE_SIZE;
      renderCategories(); render(); writeUrlState();
    };
    nav.appendChild(b);
  }
}
function syncViewNav() {
  document.querySelectorAll("[data-view]").forEach((b) =>
    b.classList.toggle("active", b.dataset.view === state.view && !state.category));
}

/* ---------- 筛选 ---------- */
function filtered() {
  const q = $("#searchInput").value.trim().toLowerCase();
  const pf = $("#platformFilter").value;
  const sf = $("#statusFilter").value;
  const now = Date.now();
  const a = state.resources.filter((r) => {
    if (state.category === UNCATEGORIZED ? r.category : state.category && r.category !== state.category) return false;
    if (state.view === "recent" && (!r.updatedMs || now - r.updatedMs > 30 * 86400000)) return false;
    if (pf === "夸克" && !r.quark) return false;
    if (pf === "百度" && !r.baidu) return false;
    if (pf === "both" && !(r.quark && r.baidu)) return false;
    if (pf === "none" && (r.quark || r.baidu)) return false;
    if (sf === "xianyu-unpub" && isPublished(r.xianyu)) return false;
    if (sf === "xhs-unpub" && isPublished(r.xhs)) return false;
    if (sf === "twitter-unpub" && isPublished(r.twitter)) return false;
    if (sf === "link-issue" && !hasLinkIssue(r)) return false;
    if (sf === "missing-cover" && r.cover) return false;
    if (sf === "uncategorized" && r.category) return false;
    if (sf === "incomplete" && !isIncomplete(r)) return false;
    if (q) {
      const hay = [r.resourceId, r.name, r.category, r.tags.join(" "), r.description,
        r.linkStatus, r.xhs, r.xianyu, r.twitter].join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const sort = $("#sortSelect").value;
  if (sort === "name") a.sort((x, y) => x.name.localeCompare(y.name, "zh-CN"));
  else if (sort === "resourceId") a.sort((x, y) => x.resourceId.localeCompare(y.resourceId, "zh-CN", { numeric: true }));
  else a.sort((x, y) => y.updatedMs - x.updatedMs);
  return a;
}

/* ---------- 渲染 ---------- */
function publishBadges(r) {
  const badge = (icon, label, v) =>
    `<span class="pub-badge ${isPublished(v) ? "on" : "off"}" title="${label}：${esc(v || "未设置")}">${icon}${isPublished(v) ? "已发布" : "未发布"}</span>`;
  return `<div class="pub-badges">${badge("🍠", "小红书", r.xhs)}${badge("🐟", "闲鱼", r.xianyu)}${badge("✖︎", "Twitter", r.twitter)}</div>`;
}
function linkButtons(r) {
  const btns = [];
  if (r.quark) btns.push(`<button class="mini-btn" data-act="open" data-id="${esc(r.id)}" data-p="quark">夸克 ↗</button>
    <button class="mini-btn" data-act="copy" data-id="${esc(r.id)}" data-p="quark">复制夸克</button>`);
  if (r.baidu) btns.push(`<button class="mini-btn" data-act="open" data-id="${esc(r.id)}" data-p="baidu">百度 ↗</button>
    <button class="mini-btn" data-act="copy" data-id="${esc(r.id)}" data-p="baidu">复制百度</button>`);
  if (r.quark || r.baidu) btns.push(`<button class="mini-btn accent" data-act="delivery" data-id="${esc(r.id)}">复制发货文案</button>`);
  else btns.push(`<span class="chip warn">无网盘链接</span>`);
  btns.push(`<button class="mini-btn accent" data-act="share" data-id="${esc(r.id)}">🔗 分享链接</button>`);
  return `<div class="link-btns">${btns.join("")}</div>`;
}
function rowActions(r) {
  if (state.view === "archived")
    return `<button class="text-btn" data-act="restore" data-id="${esc(r.id)}">恢复</button>`;
  return `<button class="text-btn" data-act="edit" data-id="${esc(r.id)}">编辑</button>
          <button class="text-btn danger" data-act="archive" data-id="${esc(r.id)}">归档</button>`;
}
function renderStats() {
  const base = state.statsBase;
  $("#statTotal").textContent = base.length.toLocaleString();
  $("#navTotal").textContent = base.length;
  $("#statXianyuUnpub").textContent = base.filter((r) => !isPublished(r.xianyu)).length;
  $("#statNoLink").textContent = base.filter((r) => !r.quark && !r.baidu).length;
  $("#statIncomplete").textContent = base.filter(isIncomplete).length;
}
function render() {
  renderStats();
  const items = filtered();
  const shown = items.slice(0, state.limit);
  $("#resultCount").textContent = items.length > shown.length
    ? `显示 ${shown.length} / ${items.length} 条` : `${items.length} 条结果`;
  $("#emptyState").classList.toggle("hidden", items.length !== 0);
  $("#loadMoreBtn").classList.toggle("hidden", items.length <= shown.length);
  $("#resourceGrid").classList.toggle("hidden", state.layout !== "grid");
  $("#resourceTableWrap").classList.toggle("hidden", state.layout !== "table");

  $("#resourceGrid").innerHTML = shown.map((r) => `
    <article class="resource-card">
      <div class="cover" data-act="detail" data-id="${esc(r.id)}" role="button" title="查看详情">
        ${r.cover ? `<img src="${esc(coverSrc(r.cover))}" alt="${esc(r.name)}" width="800" height="600" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.remove()">` : "◇"}
      </div>
      <div class="card-body">
        <h3 class="card-title" data-act="detail" data-id="${esc(r.id)}">${esc(r.name || "未命名资源")}</h3>
        <p class="card-desc">${esc(r.description || "暂无简介")}</p>
        <div class="chips">
          <span class="chip">${esc(r.resourceId || "无编号")}</span>
          <span class="chip">${esc(r.category || "未分类")}</span>
          ${r.tags.slice(0, 3).map((t) => `<button class="chip chip-btn" data-act="tag" data-tag="${esc(t)}">${esc(t)}</button>`).join("")}
          ${hasLinkIssue(r) ? `<span class="chip warn">${esc(r.linkStatus)}</span>` : ""}
        </div>
        ${publishBadges(r)}
        ${linkButtons(r)}
        <div class="card-foot">
          <span class="muted tiny">${esc(dateText(r.updatedMs))}</span>
          <div class="card-actions">${rowActions(r)}</div>
        </div>
      </div>
    </article>`).join("");

  $("#resourceTable").innerHTML = shown.map((r) => `
    <tr>
      <td class="table-name" data-act="detail" data-id="${esc(r.id)}">${esc(r.resourceId)} · ${esc(r.name)}</td>
      <td>${esc(r.category || "未分类")}</td>
      <td>${linkButtons(r)}</td>
      <td>${publishBadges(r)}</td>
      <td>${esc(dateText(r.updatedMs))}</td>
      <td>${rowActions(r)}</td>
    </tr>`).join("");
}

/* ---------- 复制 / 打开链接 / 发货文案 ---------- */
async function copyText(text, okMsg) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement("textarea");
    ta.value = text; document.body.appendChild(ta); ta.select();
    document.execCommand("copy"); ta.remove();
  }
  toast(okMsg);
}
function deliveryText(r) {
  const lines = [r.name || "资源"];
  if (r.quark) lines.push(`夸克网盘：${r.quark}`);
  if (r.baidu) lines.push(`百度网盘：${r.baidu}`);
  return lines.join("\n");
}
const findRes = (id) => state.resources.find((r) => r.id === id) || state.statsBase.find((r) => r.id === id);

/* ---------- 分享链接 / 同步飞书（合并版新增） ---------- */
const shareCache = new Map();
async function openShare(r) {
  if (!r.quark && !r.baidu) { toast("这个资源还没有网盘链接，先编辑补上链接再分享"); return; }
  $("#shareTitle").textContent = (r.resourceId ? r.resourceId + " · " : "") + (r.name || "分享链接");
  const dlg = $("#shareDialog");
  const renderShare = (data) => {
    const row = (label, url) => url
      ? `<div class="detail-row"><span>${esc(label)}</span><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>
         <button class="mini-btn" data-share-copy="${esc(url)}">复制</button></div>` : "";
    $("#shareBody").innerHTML =
      (data.enabled ? "" : `<p class="error">注意：这个资源当前处于停用/归档状态，访客打开会看到“暂时无法访问”。</p>`) +
      row("通用链接", data.url) +
      Object.entries(data.channels || {}).map(([ch, url]) => row(ch, url)).join("") +
      (data.warning ? `<p class="form-note">${esc(data.warning)}</p>` : "");
  };
  // Open instantly; cached results render immediately on repeat clicks.
  const cached = shareCache.get(r.id);
  if (cached) renderShare(cached);
  else $("#shareBody").innerHTML = `<p class="share-loading">正在生成分享链接…</p>`;
  if (!dlg.open) dlg.showModal();
  try {
    const data = cached || await api("share", {
      method: "POST",
      body: JSON.stringify({ record_id: r.id, code: r.resourceId }),
    });
    shareCache.set(r.id, data);
    renderShare(data);
    await copyText(data.url, "通用分享链接已复制");
  } catch (e) {
    $("#shareBody").innerHTML = `<p class="error">${esc(e.message)}</p>`;
    toast(e.message);
  }
}
async function syncFeishu() {
  const btns = [$("#syncFeishuBtn"), $("#syncFeishuBtnTop")].filter(Boolean);
  const labels = btns.map((b) => b.textContent);
  btns.forEach((b) => { b.disabled = true; b.textContent = "同步中…"; });
  toast("正在同步飞书资源到分享系统，资源多时请稍候…", 15000);
  try {
    const d = await api("sync", { method: "POST", body: "{}" });
    const parts = [`共 ${d.total} 条`, `新增 ${d.created}`, `更新 ${d.updated}`];
    if (d.disabled) parts.push(`停用 ${d.disabled}`);
    if (d.skipped) parts.push(`跳过 ${d.skipped}`);
    if (d.vanished?.length) parts.push(`飞书已消失 ${d.vanished.length} 条（未删除）`);
    let msg = "同步完成：" + parts.join("，");
    if (d.errors?.length) {
      console.warn("同步提示", d.errors);
      msg += `；提示 ${d.errors.length} 条：${String(d.errors[0]).slice(0, 120)}`;
    }
    if (d.total === 0)
      msg += "。飞书返回 0 条，请检查 FEISHU_TABLE_ID / FEISHU_APP_TOKEN（打开 /api/diagnostics 查看诊断）";
    toast(msg, 9000);
    await loadResources();
  } catch (e) { toast(e.message, 9000); }
  finally {
    btns.forEach((b, i) => { b.disabled = false; b.textContent = labels[i]; });
  }
}

/* ---------- 详情 ---------- */
function openDetail(r) {
  if (!r) return;
  state.detail = r;
  $("#detailTitle").textContent = r.name || "未命名资源";
  const linkRow = (label, url) => url
    ? `<div class="detail-row"><span>${label}</span><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>
       <button class="mini-btn" data-act="copy" data-id="${esc(r.id)}" data-p="${label === "夸克网盘" ? "quark" : "baidu"}">复制</button></div>`
    : `<div class="detail-row"><span>${label}</span><em class="muted">未提供</em></div>`;
  $("#detailBody").innerHTML = `
    ${r.cover ? `<img class="detail-cover" src="${esc(coverSrc(r.cover))}" alt="${esc(r.name)}" referrerpolicy="no-referrer" onerror="this.remove()">` : ""}
    <div class="chips">
      <span class="chip">${esc(r.resourceId || "无编号")}</span>
      <span class="chip">${esc(r.category || "未分类")}</span>
      ${r.tags.map((t) => `<span class="chip">${esc(t)}</span>`).join("")}
    </div>
    <p class="detail-desc">${esc(r.description || "暂无简介")}</p>
    ${publishBadges(r)}
    ${linkRow("夸克网盘", r.quark)}
    ${linkRow("百度网盘", r.baidu)}
    <div class="detail-row"><span>链接状态</span><em>${esc(r.linkStatus || "未填写")}</em></div>
    <div class="detail-row"><span>更新时间</span><em>${esc(dateText(r.updatedMs))}</em></div>`;
  $("#detailDialog").showModal();
}

/* ---------- 编辑表单 ---------- */
function setCoverPreview(src, hint) {
  const wrap = $("#coverPreviewWrap");
  if (src) {
    $("#coverPreview").src = src;
    $("#coverPreviewHint").textContent = hint || "";
    wrap.classList.remove("hidden");
  } else wrap.classList.add("hidden");
}
function openEditor(r = null) {
  state.editing = r;
  $("#dialogTitle").textContent = r ? "编辑资源" : "新增资源";
  $("#fieldResourceId").value = r?.resourceId || "";
  $("#fieldResourceId").readOnly = !!r;
  fillCategorySelect(r?.category || "");
  $("#fieldName").value = r?.name || "";
  $("#fieldTags").value = r ? r.tags.join(", ") : "";
  $("#fieldQuarkUrl").value = r?.quark || "";
  $("#fieldBaiduUrl").value = r?.baidu || "";
  $("#fieldLinkStatus").value = r?.linkStatus || "";
  $("#fieldDescription").value = r?.description || "";
  $("#fieldXhs").value = r?.xhs || "";
  $("#fieldXianyu").value = r?.xianyu || "";
  $("#fieldTwitter").value = r?.twitter || "";
  $("#fieldCoverFile").value = "";
  $("#fieldClearCover").checked = false;
  $("#clearCoverWrap").classList.toggle("hidden", !(r && r.cover));
  setCoverPreview(r?.cover ? coverSrc(r.cover) : "", r?.cover ? "当前封面" : "");
  $("#formError").textContent = "";
  $("#resourceDialog").showModal();
}
async function saveResource(e) {
  e.preventDefault();
  const r = state.editing;
  const resourceId = $("#fieldResourceId").value.trim();
  const name = $("#fieldName").value.trim();
  const quark = $("#fieldQuarkUrl").value.trim();
  const baidu = $("#fieldBaiduUrl").value.trim();
  // 按真实字段类型组装：单选=字符串，多选=数组，超链接={link,text}
  const fields = {
    "资源编号": resourceId,
    "资源名称": name,
    "资源分类": $("#fieldCategory").value,
    "标签": tagsVal($("#fieldTags").value),
    "资源简介": $("#fieldDescription").value.trim(),
    "夸克网盘链接": quark ? { link: quark, text: quark } : "",
    "百度网盘链接": baidu ? { link: baidu, text: baidu } : "",
    "网盘链接状态": $("#fieldLinkStatus").value.trim(),
    "🍠小红书": $("#fieldXhs").value,
    "🐟咸鱼": $("#fieldXianyu").value,
    "✖︎ Twitter": $("#fieldTwitter").value,
  };
  if (!resourceId || !name) { $("#formError").textContent = "资源编号和资源名称为必填项"; return; }
  for (const [label, url] of [["夸克网盘链接", quark], ["百度网盘链接", baidu]]) {
    if (url && !/^https?:\/\//i.test(url)) { $("#formError").textContent = label + "必须以 http:// 或 https:// 开头"; return; }
  }
  const file = $("#fieldCoverFile").files[0];
  if (file && file.size > 20 * 1024 * 1024) { $("#formError").textContent = "封面图片超过 20 MB，请选择较小的图片"; return; }
  // 编号查重（新增时；编辑时编号锁定）
  if (!r && state.statsBase.some((x) => x.resourceId === resourceId)) {
    $("#formError").textContent = `资源编号 ${resourceId} 已存在，请换一个编号`;
    return;
  }
  const btn = $("#saveBtn");
  btn.disabled = true; btn.textContent = "正在同步…";
  try {
    let recordId = r?.id;
    let syncWarning = "";
    if (r) {
      const updated = await api("resources/" + encodeURIComponent(r.id), { method: "PUT", body: JSON.stringify({ fields }) });
      syncWarning = updated.sync_warning || "";
    } else {
      const created = await api("resources", { method: "POST", body: JSON.stringify({ fields }) });
      syncWarning = created.sync_warning || "";
      recordId = created.record?.record_id;
      if (!recordId) throw new Error("资源已提交，但飞书未返回记录 ID；请刷新确认后再操作封面。");
      // 关键：记录已创建后把 editing 指向它，封面失败重试时走更新，不会重复创建
      state.editing = { id: recordId, resourceId, name, cover: null, tags: fields["标签"] };
    }
    if (file) {
      const fd = new FormData(); fd.append("file", file);
      const up = await fetch("/api/resources/" + encodeURIComponent(recordId) + "/cover",
        { method: "POST", body: fd, credentials: "same-origin" });
      const ud = await up.json().catch(() => ({ error: "封面上传响应无法解析" }));
      if (!up.ok) throw new Error("资源字段已保存，但封面上传失败：" + (ud.error || "未知错误") + "。修正后再次保存即可，不会重复创建。");
    } else if ($("#fieldClearCover").checked && r) {
      await api("resources/" + encodeURIComponent(recordId) + "/cover", { method: "DELETE" });
    }
    $("#resourceDialog").close();
    toast(syncWarning || "已成功同步到飞书，分享链接已更新", syncWarning ? 9000 : undefined);
    await loadResources();
  } catch (err) {
    $("#formError").textContent = err.message;
  } finally {
    btn.disabled = false; btn.textContent = "保存并同步飞书";
  }
}
async function archiveResource(r) {
  if (!confirm(`确定归档「${r.name}」？\n之后可在「已归档」里恢复，不会删除原始网盘文件。`)) return;
  try {
    const d = await api("resources/" + encodeURIComponent(r.id), { method: "DELETE" });
    toast(d.sync_warning || "已归档，分享页已停用，可在「已归档」中恢复");
    await loadResources();
  } catch (e) { toast(e.message); }
}
async function restoreResource(r) {
  try {
    const d = await api("resources/" + encodeURIComponent(r.id) + "/restore", { method: "POST", body: "{}" });
    toast(d.sync_warning || "已恢复到全部资源，分享页已重新启用");
    await loadResources();
  } catch (e) { toast(e.message); }
}

/* ---------- URL 状态（刷新不丢筛选） ---------- */
function writeUrlState() {
  const p = new URLSearchParams();
  if (state.view !== "all") p.set("view", state.view);
  if (state.category) p.set("cat", state.category === UNCATEGORIZED ? "未分类" : state.category);
  const q = $("#searchInput").value.trim(); if (q) p.set("q", q);
  if ($("#statusFilter").value) p.set("status", $("#statusFilter").value);
  if ($("#platformFilter").value) p.set("platform", $("#platformFilter").value);
  if (state.layout !== "grid") p.set("layout", state.layout);
  history.replaceState(null, "", p.toString() ? "?" + p.toString() : location.pathname);
}
function readUrlState() {
  const p = new URLSearchParams(location.search);
  if (["all", "recent", "archived"].includes(p.get("view"))) state.view = p.get("view");
  const cat = p.get("cat");
  if (cat) state.category = cat === "未分类" ? UNCATEGORIZED : cat;
  if (p.get("q")) $("#searchInput").value = p.get("q");
  if (p.get("status")) $("#statusFilter").value = p.get("status");
  if (p.get("platform")) $("#platformFilter").value = p.get("platform");
  if (p.get("layout") === "table") setLayout("table");
  $("#pageTitle").textContent = state.category
    ? (state.category === UNCATEGORIZED ? "未分类" : state.category)
    : state.view === "recent" ? "最近更新" : state.view === "archived" ? "已归档" : "全部资源";
  syncViewNav();
}
function setLayout(layout) {
  state.layout = layout;
  $("#gridTab").classList.toggle("active", layout === "grid");
  $("#listTab").classList.toggle("active", layout === "table");
}
function resetLimitAndRender() { state.limit = PAGE_SIZE; render(); writeUrlState(); }

/* ---------- 事件 ---------- */
document.addEventListener("click", (e) => {
  const copyBtn = e.target.closest("[data-share-copy]");
  if (copyBtn) { copyText(copyBtn.dataset.shareCopy, "链接已复制"); return; }
  const el = e.target.closest("[data-act]");
  if (!el) return;
  const r = el.dataset.id ? findRes(el.dataset.id) : null;
  const act = el.dataset.act;
  if (act === "tag") { $("#searchInput").value = el.dataset.tag; resetLimitAndRender(); return; }
  if (!r) return;
  if (act === "detail") openDetail(r);
  else if (act === "edit") { if ($("#detailDialog").open) $("#detailDialog").close(); openEditor(r); }
  else if (act === "archive") archiveResource(r);
  else if (act === "restore") restoreResource(r);
  else if (act === "open") window.open(r[el.dataset.p], "_blank", "noopener");
  else if (act === "copy") copyText(r[el.dataset.p], "链接已复制");
  else if (act === "delivery") copyText(deliveryText(r), "发货文案已复制");
  else if (act === "share") openShare(r);
});
document.querySelectorAll("[data-stat]").forEach((card) => {
  card.onclick = async () => {
    const key = card.dataset.stat;
    if (state.view === "archived") { state.view = "all"; await loadResources(); }
    state.category = "";
    $("#statusFilter").value = key === "all" ? "" : key === "no-link" ? "" : key;
    $("#platformFilter").value = key === "no-link" ? "none" : "";
    $("#pageTitle").textContent = key === "all" ? "全部资源" : card.querySelector("span").textContent;
    syncViewNav(); renderCategories(); resetLimitAndRender();
  };
});
document.querySelectorAll("[data-view]").forEach((b) => {
  b.onclick = async () => {
    const wasArchived = state.view === "archived";
    state.view = b.dataset.view;
    state.category = "";
    $("#pageTitle").textContent = state.view === "recent" ? "最近更新" : state.view === "archived" ? "已归档" : "全部资源";
    syncViewNav(); renderCategories(); writeUrlState();
    if (wasArchived !== (state.view === "archived")) await loadResources();
    else resetLimitAndRender();
  };
});
$("#syncFeishuBtn").onclick = syncFeishu;
$("#syncFeishuBtnTop").onclick = syncFeishu;
$("#closeShare").onclick = $("#closeShare2").onclick = () => $("#shareDialog").close();
$("#refreshBtn").onclick = loadResources;
$("#addBtn").onclick = () => openEditor();
$("#resourceForm").addEventListener("submit", saveResource);
$("#closeDialog").onclick = $("#cancelDialog").onclick = () => $("#resourceDialog").close();
$("#closeDetail").onclick = () => $("#detailDialog").close();
$("#detailEdit").onclick = () => { $("#detailDialog").close(); openEditor(state.detail); };
$("#detailCopyDelivery").onclick = () => { if (state.detail) copyText(deliveryText(state.detail), "发货文案已复制"); };
$("#fieldCoverFile").addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (file) setCoverPreview(URL.createObjectURL(file), "新封面预览（保存后上传）");
});
let searchTimer;
$("#searchInput").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(resetLimitAndRender, 150);
});
$("#platformFilter").onchange = resetLimitAndRender;
$("#statusFilter").onchange = resetLimitAndRender;
$("#sortSelect").onchange = resetLimitAndRender;
$("#gridTab").onclick = () => { setLayout("grid"); render(); writeUrlState(); };
$("#listTab").onclick = () => { setLayout("table"); render(); writeUrlState(); };
$("#loadMoreBtn").onclick = () => { state.limit += PAGE_SIZE; render(); };

(async () => {
  try {
    await api("me");
    showApp(); readUrlState(); await loadResources();
  } catch { location.href = "/admin/login"; }
})();
