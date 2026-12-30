"use strict";
/* NEXKIT v1.7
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
  tagOptions: [],       // 标签选择面板选项（优先飞书真实选项）
  feishuTagOptions: null, // /api/meta 返回的飞书标签选项；null=未取到
  feishuCategoryOptions: null, // /api/meta 返回的飞书分类选项；null=未取到
  selectedTags: [],     // 编辑表单当前选中的标签
  selectedLinkStatus: [], // 编辑表单网盘链接状态（多选 chips）
  pendingCoverFile: null, // 选择/拖拽/粘贴待上传的封面文件
  mainTab: "resources", // resources | pan | settings | usage（单页后台）
  panTab: "home",       // home | create | resources | bulk | analytics | edit
  panEditId: "",
  formDirty: false,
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

/* ---------- 自定义确认弹窗（v2.7：替代浏览器原生 confirm/prompt） ----------
   居中显示、与后台同风格；danger 红色、普通蓝色；
   requireText 时必须输入指定文字才能点确认（如清零统计）。
   返回 Promise<boolean>：确认 true，取消/点空白/Esc false。 */
let confirmPending = null;
function settleConfirm(value) {
  const dlg = $("#confirmDialog");
  const pending = confirmPending;
  confirmPending = null;
  if (dlg && dlg.open) dlg.close();
  if (pending) pending(value);
}
function confirmModal({ title = "请确认", message = "", confirmText = "确定",
  cancelText = "取消", danger = false, requireText = "" } = {}) {
  const dlg = $("#confirmDialog");
  if (!dlg) return Promise.resolve(false);
  if (confirmPending) settleConfirm(false); // 上一个还没处理，先按取消
  const okBtn = $("#confirmOk"), cancelBtn = $("#confirmCancel");
  const inputWrap = $("#confirmInputWrap"), input = $("#confirmInput");
  $("#confirmTitle").textContent = title;
  $("#confirmMessage").textContent = message;
  $("#confirmIcon").textContent = danger ? "!" : "?";
  dlg.classList.toggle("is-danger", !!danger);
  okBtn.textContent = confirmText;
  okBtn.className = "btn " + (danger ? "confirm-btn-danger" : "primary");
  cancelBtn.textContent = cancelText;
  inputWrap.classList.toggle("hidden", !requireText);
  input.value = "";
  if (requireText) {
    $("#confirmInputLabel").textContent = `请输入「${requireText}」两个字确认`;
    input.placeholder = requireText;
    okBtn.disabled = true;
  } else {
    okBtn.disabled = false;
  }
  return new Promise((resolve) => {
    confirmPending = resolve;
    lockBodyScroll();
    if (!dlg.open) dlg.showModal();
    // 危险操作默认聚焦取消/输入框，防误按回车
    (requireText ? input : danger ? cancelBtn : okBtn).focus();
  });
}
function setupConfirmDialog() {
  const dlg = $("#confirmDialog");
  if (!dlg) return;
  const okBtn = $("#confirmOk"), input = $("#confirmInput");
  okBtn.onclick = () => { if (!okBtn.disabled) settleConfirm(true); };
  $("#confirmCancel").onclick = () => settleConfirm(false);
  input.addEventListener("input", () => {
    // requireText 模式：输入一致才启用确认按钮
    const label = $("#confirmInputLabel").textContent;
    const m = label.match(/「(.+?)」/);
    okBtn.disabled = !(m && input.value.trim() === m[1]);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !okBtn.disabled) { e.preventDefault(); settleConfirm(true); }
  });
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) settleConfirm(false); // 点空白取消
  });
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault(); // Esc 取消，不走原生关闭
    settleConfirm(false);
  });
  dlg.addEventListener("close", () => {
    if (confirmPending) { const p = confirmPending; confirmPending = null; p(false); }
    unlockBodyScroll();
  });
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
  if (!res.ok) {
    const code = data.code ? `（飞书错误码 ${data.code}${data.feishu_msg ? "：" + data.feishu_msg : ""}）` : "";
    throw new Error((data.error || `请求失败（HTTP ${res.status}）`) + code);
  }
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
function coverSrc(cover, width = 480) {
  // v2.0: request a width-limited variant (grid 480 / detail 800) so
  // multi-MB original covers don't cross a slow link at full size.
  if (!cover) return "";
  if (cover.token) return `/api/covers/${encodeURIComponent(cover.token)}?w=${width}${cover.extra ? "&extra=" + encodeURIComponent(cover.extra) : ""}`;
  return cover.url || "";
}
/* v2.0: shrink covers in the browser before upload (max 1200px,
   JPEG q0.82) so the copy stored in Feishu is ~100-200KB instead of
   several MB. Falls back to the original file on any failure. */
async function compressCover(file) {
  try {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size < 300 * 1024) return file;
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.type === "image/jpeg") return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.82));
    if (!blob || blob.size >= file.size) return file;
    const base = (file.name || "cover").replace(/\.\w+$/, "") || "cover";
    return new File([blob], base + ".jpg", { type: "image/jpeg" });
  } catch { return file; }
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
function normalizeRecord(r, shareInfo = {}) {
  const f = r.fields || {};
  const g = (k) => f[k] ?? "";
  return {
    // v1.7 短链接 + 打开次数（来自 /api/resources 的 D1 联表）
    d1Id: shareInfo.d1Id || "",
    alias: shareInfo.alias || "",
    shortUrl: shareInfo.shortUrl || "",
    legacyAlias: shareInfo.legacyAlias || "",
    legacyUrl: shareInfo.legacyUrl || "",
    views: shareInfo.views || 0,
    opens: shareInfo.opens || 0,
    quarkOpens: shareInfo.quarkOpens || 0,
    baiduOpens: shareInfo.baiduOpens || 0,
    copies: shareInfo.copies || 0,
    todayViews: shareInfo.todayViews || 0,
    todayOpens: shareInfo.todayOpens || 0,
    lastOpenAt: shareInfo.lastOpenAt || "",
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
const isLinkDead = (r) => /失效|过期|无效/.test(r.linkStatus || "");
const isIncomplete = (r) => !r.cover || !r.category;

/* ---------- 数据加载 ---------- */
async function loadMeta() {
  try {
    const meta = await api("meta");
    if (Array.isArray(meta.categories)) {
      state.feishuCategoryOptions = meta.categories;
      if (meta.categories.length) state.categoryOptions = meta.categories;
    }
    if (Array.isArray(meta.tags)) {
      state.feishuTagOptions = meta.tags;
      if (meta.tags.length) state.tagOptions = meta.tags;
    }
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
    state.resources = (data.items || []).map((r) => normalizeRecord(r,
      (data.share || {})[r.record_id] ||
      (data.shareByCode || {})[textVal((r.fields || {})["资源编号"]).trim()] || {}));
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
  // 标签面板只列飞书真实存在的选项（从资源里推导会把已失效的旧标签
  // 也列出来，选中后保存又被飞书拒绝）；meta 没取到时才用数据推导兜底。
  if (!state.feishuTagOptions) {
    const tags = [...new Set(state.statsBase.flatMap((r) => r.tags))];
    state.tagOptions = [...new Set([...state.tagOptions, ...tags])];
  } else state.tagOptions = [...state.feishuTagOptions];
  renderTagOptions();
  fillCategorySelect($("#fieldCategory").value);
}
/* v2.4 分类回到下拉选框（Carter 要求）；标签仍是选择面板。
   选项来自飞书单选字段；当前值不在选项里时也列出来并标注，
   保存时由后端校验跳过并提示，不会整单失败。 */
function fillCategorySelect(current = "") {
  const sel = $("#fieldCategory");
  if (!sel) return;
  const opts = [...state.categoryOptions];
  if (current && !opts.includes(current)) opts.push(current);
  sel.innerHTML = `<option value="">未分类</option>` + opts.map((c) => {
    const unknown = state.feishuCategoryOptions &&
      !state.feishuCategoryOptions.includes(c);
    return `<option value="${esc(c)}"${c === current ? " selected" : ""}>` +
      `${esc(c)}${unknown ? "（飞书无此选项）" : ""}</option>`;
  }).join("");
  sel.value = current || "";
}

/* ---------- 网盘链接状态多选 chips ----------
   飞书里该字段是文本（历史值如「夸克正常，百度待检查」），
   保存仍按「，」拼接成文本，与旧数据格式兼容；若表格里其实
   是单选/多选字段，后端会按真实字段类型转换写入。 */
const LINK_STATUS_OPTIONS = [
  "夸克正常", "百度正常", "夸克失效", "百度失效", "夸克待检查", "百度待检查",
];
function parseLinkStatus(value) {
  const raw = String(value || "").replace(/[🟢🟠🔴✅⚠️]/g, " ").trim();
  if (!raw) return [];
  const parts = raw.split(/[,，、;；\s]+/).map((s) => s.trim()).filter(Boolean);
  if (parts.length > 1 || LINK_STATUS_OPTIONS.includes(parts[0])) return parts;
  // 多选字段读回时可能无分隔拼接（如「夸克正常百度正常」）：
  // 按已知选项逐个摘出来，剩下的保留为未知项不丢失。
  const found = [];
  let rest = parts[0] || "";
  for (const opt of LINK_STATUS_OPTIONS) {
    if (rest.includes(opt)) { found.push(opt); rest = rest.replace(opt, ""); }
  }
  if (rest.trim()) found.push(rest.trim());
  return found.length ? found : parts;
}
function renderLinkStatusChips() {
  const box = $("#linkStatusChips");
  if (!box) return;
  const opts = [...LINK_STATUS_OPTIONS];
  for (const v of state.selectedLinkStatus)
    if (!opts.includes(v)) opts.push(v);
  box.innerHTML = opts.map((v) => {
    const selected = state.selectedLinkStatus.includes(v);
    const unknown = !LINK_STATUS_OPTIONS.includes(v);
    return `<button type="button" class="tag-chip${selected ? " selected" : ""}${unknown ? " unknown" : ""}"` +
      ` data-link-status-chip="${esc(v)}" aria-pressed="${selected}"` +
      (unknown ? ` title="历史填写的状态，点一下取消"` : "") +
      `>${selected ? "✓ " : ""}${esc(v)}</button>`;
  }).join("");
}
function setLinkStatus(value) {
  state.selectedLinkStatus = parseLinkStatus(value);
  renderLinkStatusChips();
}
function setupLinkStatusChips() {
  const box = $("#linkStatusChips");
  if (!box) return;
  box.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-link-status-chip]");
    if (!chip) return;
    const value = chip.dataset.linkStatusChip;
    state.selectedLinkStatus = state.selectedLinkStatus.includes(value)
      ? state.selectedLinkStatus.filter((v) => v !== value)
      : [...state.selectedLinkStatus, value];
    state.formDirty = true;
    renderLinkStatusChips();
  });
}
setupLinkStatusChips();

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
        r.linkStatus, r.xhs, r.xianyu, r.twitter, r.alias, r.shortUrl, r.legacyAlias, r.legacyUrl].join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const sort = $("#sortSelect").value;
  if (sort === "name") a.sort((x, y) => x.name.localeCompare(y.name, "zh-CN"));
  else if (sort === "resourceId") a.sort((x, y) => x.resourceId.localeCompare(y.resourceId, "zh-CN", { numeric: true }));
  else if (sort === "opens") a.sort((x, y) => y.opens - x.opens || y.views - x.views);
  else if (sort === "views") a.sort((x, y) => y.views - x.views || y.opens - x.opens);
  else a.sort((x, y) => y.updatedMs - x.updatedMs);
  return a;
}

/* ---------- 渲染 ---------- */
function publishBadges(r) {
  const badge = (icon, label, v) =>
    `<span class="pub-badge ${isPublished(v) ? "on" : "off"}" title="${label}：${esc(v || "未设置")}">${icon}${isPublished(v) ? "已发布" : "未发布"}</span>`;
  return `<div class="pub-badges">${badge("🍠", "小红书", r.xhs)}${badge("🐟", "闲鱼", r.xianyu)}${badge("✖︎", "Twitter", r.twitter)}</div>`;
}
/* v1.8 卡片精简：发布状态只留小圆点，详情里看完整徽标 */
function publishDots(r) {
  const dot = (label, v) =>
    `<span class="pub-dot ${isPublished(v) ? "on" : "off"}" title="${label}：${esc(v || "未设置")}">${label}</span>`;
  return `<span class="pub-dots">${dot("小红书", r.xhs)}${dot("闲鱼", r.xianyu)}${dot("X", r.twitter)}</span>`;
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
/* v1.7 短链接行：卡片/表格直接显示短链，可复制、可预览；
   还没同步生成时显示「未生成短链」+ 生成按钮。 */
function shortDisplay(r) {
  return r.shortUrl ? r.shortUrl.replace(/^https?:\/\//, "") : "";
}
function shortRow(r) {
  if (!r.alias)
    return `<div class="short-row"><span class="muted">未生成短链</span>
      <button class="mini-btn accent" data-act="gen-share" data-id="${esc(r.id)}">生成短链接</button></div>`;
  return `<div class="short-row" title="短链接：${esc(r.shortUrl)}">
    <span class="short-ico">🔗</span>
    <a class="short-link" href="/admin/preview/${esc(r.alias)}" target="_blank" rel="noopener noreferrer" title="预览分享页（不计入统计）">${esc(shortDisplay(r))}</a>
    <button class="mini-btn" data-act="copy-short" data-id="${esc(r.id)}" title="复制短链接">复制</button>
    <a class="mini-btn short-open" href="/admin/preview/${esc(r.alias)}" target="_blank" rel="noopener noreferrer" title="打开预览">↗</a>
  </div>`;
}
/* 访问/打开次数行，点击跳到数据统计看板 */
function countsRow(r) {
  const today = r.todayOpens ? ` · 今日打开 ${r.todayOpens.toLocaleString()}` : "";
  return `<button type="button" class="counts-row" data-act="stats" data-id="${esc(r.id)}"
    title="点击查看这个资源的访问数据">👁 访问 ${r.views.toLocaleString()} · 打开 ${r.opens.toLocaleString()}${today}</button>`;
}
function renderStats() {
  const base = state.statsBase;
  animateCountUp($("#statTotal"), base.length);
  $("#navTotal").textContent = base.length;
  animateCountUp($("#statXianyuUnpub"), base.filter((r) => !isPublished(r.xianyu)).length);
  animateCountUp($("#statNoLink"), base.filter((r) => !r.quark && !r.baidu).length);
  animateCountUp($("#statIncomplete"), base.filter(isIncomplete).length);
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
    <article class="resource-card" data-card-id="${esc(r.id)}" title="点击查看详情">
      <div class="cover" data-act="detail" data-id="${esc(r.id)}" role="button" title="查看详情">
        ${r.cover ? `<img src="${esc(coverSrc(r.cover))}" alt="${esc(r.name)}" width="800" height="600" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.remove()">` : "◇"}
      </div>
      <div class="card-body">
        <h3 class="card-title card-title-clamp" data-act="detail" data-id="${esc(r.id)}">${esc(r.name || "未命名资源")}</h3>
        <div class="chips card-chips">
          <span class="chip">${esc(r.resourceId || "无编号")}</span>
          <span class="chip">${esc(r.category || "未分类")}</span>
          ${isLinkDead(r) ? `<span class="chip danger" title="网盘链接已失效，点开详情换新链接，短链接不变">链接失效</span>`
            : hasLinkIssue(r) ? `<span class="chip warn">${esc(r.linkStatus)}</span>` : ""}
        </div>
        ${shortRow(r)}
        ${countsRow(r)}
        <div class="card-foot-simple">
          ${publishDots(r)}
          <span class="card-foot-btns">
            <button class="mini-btn accent" data-act="share" data-id="${esc(r.id)}">🔗 分享链接</button>
            ${state.view === "archived"
              ? `<button class="text-btn" data-act="restore" data-id="${esc(r.id)}">恢复</button>`
              : `<button class="text-btn" data-act="edit" data-id="${esc(r.id)}">编辑</button>`}
          </span>
        </div>
      </div>
    </article>`).join("");

  $("#resourceTable").innerHTML = shown.map((r) => `
    <tr data-card-id="${esc(r.id)}">
      <td class="table-name" data-act="detail" data-id="${esc(r.id)}">${esc(r.resourceId)} · ${esc(r.name)}</td>
      <td>${esc(r.category || "未分类")}</td>
      <td>${shortRow(r)}</td>
      <td>${countsRow(r)}</td>
      <td><button class="mini-btn accent" data-act="share" data-id="${esc(r.id)}">🔗 分享链接</button></td>
      <td>${publishDots(r)}</td>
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
  if (r.shortUrl) lines.push(`短链接：${r.shortUrl}`);
  if (r.quark) lines.push(`夸克网盘：${r.quark}`);
  if (r.baidu) lines.push(`百度网盘：${r.baidu}`);
  return lines.join("\n");
}
/* v2.4 复制文案（发帖用，与发货文案分开）：标题 + 简介 + 随机
   短链接，粘贴到小红书/X 等平台就能直接发布。shareUrl 可传入
   分享弹窗刚生成的通用链接，保证用的是最新随机短链。 */
function promoText(r, shareUrl = "") {
  const lines = [r.name || "资源"];
  if (r.description) lines.push("", r.description);
  const url = shareUrl || r.shortUrl || r.legacyUrl || "";
  if (url) lines.push("", `获取链接：${url}`);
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
      ? `<div class="detail-row"><span>${esc(label)}${label === "抖音"
          ? `<small class="share-hint">用这个链接发抖音，后台能看到打开数据</small>` : ""}</span>
         <a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>
         <button class="mini-btn" data-share-copy="${esc(url)}">复制</button></div>` : "";
    state.sharePromo = { resource: r, url: data.url };
    $("#shareBody").innerHTML =
      (data.enabled ? "" : `<p class="error">注意：这个资源当前处于停用/归档状态，访客打开会看到“暂时无法访问”。</p>`) +
      row("通用链接（随机短链）", data.url) +
      (data.legacyUrl ? row("旧编号链接（仍可用）", data.legacyUrl) : "") +
      Object.entries(data.channels || {}).map(([ch, url]) => row(ch, url)).join("") +
      `<div class="detail-actions">
         <button class="mini-btn accent" data-share-promo="1">复制文案（标题+简介+短链接）</button>
         <button class="mini-btn accent" data-act="delivery" data-id="${esc(r.id)}">复制发货文案</button>
       </div>` +
      (data.warning ? `<p class="form-note">${esc(data.warning)}</p>` : "");
  };
  // Open instantly; cached results render immediately on repeat clicks.
  const cached = shareCache.get(r.id);
  if (cached) renderShare(cached);
  else $("#shareBody").innerHTML = `<p class="share-loading">正在生成分享链接…</p>`;
  if (!dlg.open) openModal(dlg);
  try {
    const data = cached || await api("share", {
      method: "POST",
      body: JSON.stringify({ record_id: r.id, code: r.resourceId }),
    });
    shareCache.set(r.id, data);
    if (data.alias && r.alias !== data.alias) {
      r.alias = data.alias; r.shortUrl = data.url; render();
    }
    if (data.legacyUrl) { r.legacyAlias = data.legacyAlias; r.legacyUrl = data.legacyUrl; }
    if (data.id) r.d1Id = data.id;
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
  const linkRow = (label, url) => {
    const p = label === "夸克网盘" ? "quark" : "baidu";
    return url
      ? `<div class="detail-row"><span>${label}</span><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>
         <button class="mini-btn" data-act="copy" data-id="${esc(r.id)}" data-p="${p}">复制</button>
         <button class="mini-btn accent" data-act="replace" data-id="${esc(r.id)}" data-p="${p}" title="链接失效时换新链接，短链接不变">换链接</button></div>`
      : `<div class="detail-row"><span>${label}</span><em class="muted">未提供</em>
         <button class="mini-btn accent" data-act="replace" data-id="${esc(r.id)}" data-p="${p}">补链接</button></div>`;
  };
  const shortBlock = r.alias
    ? `<div class="detail-short">
         <span class="detail-short-label">短链接（随机短码，发给别人用这个，换网盘链接也不用换它）</span>
         <div class="detail-short-row">
           <a href="/admin/preview/${esc(r.alias)}" target="_blank" rel="noopener noreferrer">${esc(r.shortUrl)}</a>
           <button class="mini-btn accent" data-act="copy-short" data-id="${esc(r.id)}">复制短链接</button>
           <a class="mini-btn" href="/admin/preview/${esc(r.alias)}" target="_blank" rel="noopener noreferrer">预览 ↗</a>
         </div>
         ${r.legacyUrl ? `<div class="detail-legacy">旧编号链接（仍可用）：<a href="${esc(r.legacyUrl)}" target="_blank" rel="noopener noreferrer">${esc(r.legacyUrl)}</a>
           <button class="mini-btn" data-share-copy="${esc(r.legacyUrl)}">复制</button></div>` : ""}
       </div>`
    : `<div class="detail-short">
         <span class="detail-short-label">短链接</span>
         <div class="detail-short-row"><em class="muted">未生成短链</em>
           <button class="mini-btn accent" data-act="gen-share" data-id="${esc(r.id)}">生成短链接</button></div>
       </div>`;
  const statCell = (label, v) =>
    `<div class="detail-stat"><span>${label}</span><strong>${esc(v)}</strong></div>`;
  const countsBlock = `<div class="detail-stats-panel" id="detailStatsPanel">
      <div class="detail-stats-head"><strong>📊 访问数据</strong>
        <span class="muted tiny" id="detailStatsAt"></span>
        <button type="button" class="mini-btn" id="detailStatsRefresh">刷新</button></div>
      <div id="detailStatsBody"><div class="detail-stats">
      ${statCell("总访问", r.views.toLocaleString())}
      ${statCell("总打开", r.opens.toLocaleString())}
      ${statCell("今日打开", r.todayOpens.toLocaleString())}
      ${statCell("打开夸克", r.quarkOpens.toLocaleString())}
      ${statCell("打开百度", r.baiduOpens.toLocaleString())}
      ${statCell("最近打开", r.lastOpenAt ? r.lastOpenAt.slice(0, 16) : "暂无")}
      </div><p class="muted tiny">正在加载今日 / 昨日 / 近7天 / 近30天 / 最近1小时数据…</p></div>
    </div>`;
  $("#detailBody").innerHTML = `
    ${r.cover ? `<img class="detail-cover" src="${esc(coverSrc(r.cover, 800))}" alt="${esc(r.name)}" referrerpolicy="no-referrer" onerror="this.remove()">` : ""}
    <div class="chips">
      <span class="chip">${esc(r.resourceId || "无编号")}</span>
      <span class="chip">${esc(r.category || "未分类")}</span>
      ${r.tags.map((t) => `<span class="chip">${esc(t)}</span>`).join("")}
    </div>
    <p class="detail-desc">${esc(r.description || "暂无简介")}</p>
    ${shortBlock}
    ${countsBlock}
    ${isLinkDead(r) ? `<p class="detail-dead">⚠ 网盘链接状态为「${esc(r.linkStatus)}」，点下方对应网盘的「换链接」补新链接即可，短链接不变。</p>` : ""}
    ${publishBadges(r)}
    ${linkRow("夸克网盘", r.quark)}
    ${linkRow("百度网盘", r.baidu)}
    <div class="detail-actions">
      <button class="mini-btn accent" data-act="promo" data-id="${esc(r.id)}">复制文案</button>
      <button class="mini-btn accent" data-act="delivery" data-id="${esc(r.id)}">复制发货文案</button>
      <button class="mini-btn accent" data-act="share" data-id="${esc(r.id)}">🔗 分享链接</button>
      ${state.view === "archived"
        ? `<button class="mini-btn" data-act="restore" data-id="${esc(r.id)}">恢复资源</button>`
        : `<button class="mini-btn" data-act="edit" data-id="${esc(r.id)}">编辑资源</button>
           <button class="mini-btn danger-btn" data-act="archive" data-id="${esc(r.id)}">归档资源</button>`}
    </div>
    <div class="detail-row"><span>链接状态</span><em>${esc(r.linkStatus || "未填写")}</em></div>
    <div class="detail-row"><span>更新时间</span><em>${esc(dateText(r.updatedMs))}</em></div>`;
  openModal($("#detailDialog"));
  loadDetailStats(r);
}

/* v1.8 单资源访问数据：总/今日/昨日/近7天/近30天/最近1小时 + 14天小图，
   弹窗打开期间每 30 秒自动刷新，也可手动刷新。 */
let detailStatsTimer = null;
function stopDetailStats() {
  if (detailStatsTimer) { clearInterval(detailStatsTimer); detailStatsTimer = null; }
}
function detailStatsHtml(d) {
  const cell = (label, v) =>
    `<div class="detail-stat"><span>${label}</span><strong>${esc(v)}</strong></div>`;
  const win = (label, w) => cell(label, `访问 ${w.views} · 打开 ${w.opens}`);
  const max = Math.max(1, ...d.daily.flatMap((x) => [x.views, x.opens]));
  const bars = d.daily.map((x) => `
    <div class="mini-bar-col" title="${esc(x.day)} 访问 ${x.views} · 打开 ${x.opens}">
      <div class="mini-bar-track">
        <b class="mini-bar-view" style="height:${Math.round(100 * x.views / max)}%"></b>
        <b class="mini-bar-open" style="height:${Math.round(100 * x.opens / max)}%"></b>
      </div>
      <span>${esc(x.day.slice(8))}</span>
    </div>`).join("");
  return `<div class="detail-stats">
      ${win("总计", d.total)}${win("今日", d.today)}${win("昨日", d.yesterday)}
      ${win("近7天", d.last7)}${win("近30天", d.last30)}${win("最近1小时（实时）", d.lastHour)}
      ${cell("打开夸克 / 百度", `${d.total.quarkOpens} / ${d.total.baiduOpens}`)}
      ${cell("复制链接", d.total.copies)}
      ${cell("最近访问", d.lastViewAt ? d.lastViewAt.slice(5, 16) : "暂无")}
    </div>
    <div class="mini-chart">
      <div class="mini-chart-legend"><span><i style="background:#3557d7"></i>访问</span>
        <span><i style="background:#f59e0b"></i>打开</span>
        <span class="muted">近14天（数字为日期）</span></div>
      <div class="mini-bars">${bars}</div>
    </div>`;
}
async function loadDetailStats(r) {
  stopDetailStats();
  const key = r.d1Id || r.resourceId || r.alias;
  const body = $("#detailStatsBody");
  if (!key) {
    if (body) body.innerHTML = `<p class="muted">这个资源还没同步到分享系统，点「同步飞书资源」后就能看到访问数据。</p>`;
    return;
  }
  const refresh = async () => {
    if (!$("#detailDialog").open || state.detail !== r) { stopDetailStats(); return; }
    try {
      const d = await api("pan/resource/" + encodeURIComponent(key) + "/stats");
      const el = $("#detailStatsBody");
      if (!el || state.detail !== r) return;
      el.innerHTML = detailStatsHtml(d);
      const at = $("#detailStatsAt");
      if (at) at.textContent = "更新于 " + (d.generatedAt || "").slice(11, 19) + "（北京时间，每30秒自动刷新）";
      if (d.alias && r.alias !== d.alias) { r.alias = d.alias; r.shortUrl = d.url; }
      if (d.legacyUrl) { r.legacyAlias = d.legacyAlias; r.legacyUrl = d.legacyUrl; }
      r.views = d.total.views; r.opens = d.total.opens;
    } catch (e) {
      const el = $("#detailStatsBody");
      if (el && state.detail === r)
        el.innerHTML = `<p class="muted">访问数据加载失败：${esc(e.message)}（先点「同步飞书资源」再试）</p>`;
      stopDetailStats();
    }
  };
  const btn = $("#detailStatsRefresh");
  if (btn) btn.onclick = refresh;
  await refresh();
  detailStatsTimer = setInterval(refresh, 30000);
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
/* v2.4 封面三种来路统一入口：点击选择 / 拖拽 / Ctrl+V 粘贴。
   文件先存 state.pendingCoverFile 并预览，保存时走同一条
   compressCover（最长边 1200px JPEG）上传路径。 */
function setCoverFile(file, sourceLabel) {
  if (!file) return false;
  if (!/^image\//.test(file.type || "")) {
    toast("封面只能用图片文件");
    return false;
  }
  if (file.size > 20 * 1024 * 1024) {
    $("#formError").textContent = "封面图片超过 20 MB，请选择较小的图片";
    return false;
  }
  state.pendingCoverFile = file;
  state.formDirty = true;
  $("#fieldClearCover").checked = false;
  setCoverPreview(URL.createObjectURL(file),
    `新封面预览（${sourceLabel}，保存后上传）`);
  return true;
}
function setupCoverPasteDrop() {
  const zone = $("#coverDropZone");
  const dlg = $("#resourceDialog");
  if (!zone || !dlg) return;
  // Ctrl+V 粘贴：只在编辑弹窗打开、剪贴板里有图片、且焦点不在
  // 输入框/文本域里时接管，绝不劫持正常文本粘贴。
  document.addEventListener("paste", (e) => {
    if (!dlg.open) return;
    const t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" ||
        t.tagName === "SELECT" || t.isContentEditable)) return;
    const file = [...(e.clipboardData?.files || [])]
      .find((f) => /^image\//.test(f.type || ""));
    if (!file) return;
    e.preventDefault();
    if (setCoverFile(file, "粘贴")) toast("封面已粘贴，保存后上传");
  });
  for (const ev of ["dragenter", "dragover"]) {
    zone.addEventListener(ev, (e) => {
      e.preventDefault();
      zone.classList.add("drag-over");
    });
  }
  for (const ev of ["dragleave", "drop"]) {
    zone.addEventListener(ev, (e) => {
      e.preventDefault();
      zone.classList.remove("drag-over");
    });
  }
  zone.addEventListener("drop", (e) => {
    const file = [...(e.dataTransfer?.files || [])]
      .find((f) => /^image\//.test(f.type || ""));
    if (file && setCoverFile(file, "拖拽")) toast("封面已添加，保存后上传");
    else if (!file) toast("请拖图片文件进来");
  });
}
setupCoverPasteDrop();
/* 新增时自动生成下一个编号：取现有编号里最常见的前缀，
   按该前缀最大数字后缀 +1，保留补零宽度（如 VES-00018 → VES-00019）。 */
function nextResourceCode(codes) {
  const parsed = [];
  for (const code of codes || []) {
    const m = String(code || "").trim().match(/^(.*?)(\d+)$/);
    if (m) parsed.push({ prefix: m[1], num: Number(m[2]), width: m[2].length });
  }
  if (!parsed.length) return "VES-00001";
  const counts = new Map();
  for (const x of parsed) counts.set(x.prefix, (counts.get(x.prefix) || 0) + 1);
  const prefix = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const same = parsed.filter((x) => x.prefix === prefix);
  const max = Math.max(...same.map((x) => x.num));
  const width = Math.max(...same.map((x) => x.width));
  return prefix + String(max + 1).padStart(width, "0");
}
function openEditor(r = null, focusField = "") {
  state.editing = r;
  state.formDirty = false;
  $("#dialogTitle").textContent = r ? "编辑资源" : "新增资源";
  $("#fieldResourceId").value = r?.resourceId || nextResourceCode(
    [...state.statsBase, ...state.resources].map((x) => x.resourceId));
  $("#fieldResourceId").readOnly = !!r;
  fillCategorySelect(r?.category || "");
  $("#fieldName").value = r?.name || "";
  setSelectedTags(r ? r.tags : []);
  closeTagPanel();
  $("#fieldQuarkUrl").value = r?.quark || "";
  $("#fieldBaiduUrl").value = r?.baidu || "";
  setLinkStatus(r?.linkStatus || "");
  $("#fieldDescription").value = r?.description || "";
  $("#fieldXhs").value = r?.xhs || "";
  $("#fieldXianyu").value = r?.xianyu || "";
  $("#fieldTwitter").value = r?.twitter || "";
  $("#fieldCoverFile").value = "";
  state.pendingCoverFile = null;
  $("#fieldClearCover").checked = false;
  $("#clearCoverWrap").classList.toggle("hidden", !(r && r.cover));
  setCoverPreview(r?.cover ? coverSrc(r.cover) : "", r?.cover ? "当前封面" : "");
  $("#formError").textContent = "";
  const shortNote = $("#editorShortLink");
  if (shortNote) {
    shortNote.innerHTML = r?.alias
      ? `短链接 <b>${esc(shortDisplay(r))}</b> 已生成。夸克/百度链接失效时直接在下面换新链接保存，短链接不变，之前发出去的短链照样能打开新链接。`
      : "保存后会自动生成短链接；以后网盘链接失效时在这里换新链接，短链接不变。";
    shortNote.classList.remove("hidden");
  }
  openModal($("#resourceDialog"));
  if (focusField) {
    const input = $(focusField);
    if (input) { input.focus(); input.select(); input.scrollIntoView({ block: "center" }); }
  }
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
    "标签": [...state.selectedTags],
    "资源简介": $("#fieldDescription").value.trim(),
    "夸克网盘链接": quark ? { link: quark, text: quark } : "",
    "百度网盘链接": baidu ? { link: baidu, text: baidu } : "",
    "网盘链接状态": state.selectedLinkStatus.join("，"),
    "🍠小红书": $("#fieldXhs").value,
    "🐟咸鱼": $("#fieldXianyu").value,
    "✖︎ Twitter": $("#fieldTwitter").value,
  };
  if (!resourceId || !name) { $("#formError").textContent = "资源编号和资源名称为必填项"; return; }
  for (const [label, url] of [["夸克网盘链接", quark], ["百度网盘链接", baidu]]) {
    if (url && !/^https?:\/\//i.test(url)) { $("#formError").textContent = label + "必须以 http:// 或 https:// 开头"; return; }
  }
  const file = state.pendingCoverFile || $("#fieldCoverFile").files[0];
  if (file && file.size > 20 * 1024 * 1024) { $("#formError").textContent = "封面图片超过 20 MB，请选择较小的图片"; return; }
  // 编号查重（新增时；编辑时编号锁定）
  if (!r && [...state.statsBase, ...state.resources].some((x) => x.resourceId === resourceId)) {
    $("#formError").textContent = `资源编号 ${resourceId} 已存在，请换一个编号`;
    return;
  }
  const btn = $("#saveBtn");
  btn.disabled = true; btn.textContent = "正在同步…";
  try {
    let recordId = r?.id;
    let syncWarning = "";
    let skippedFields = [];
    if (r) {
      const updated = await api("resources/" + encodeURIComponent(r.id), { method: "PUT", body: JSON.stringify({ fields }) });
      syncWarning = updated.sync_warning || "";
      skippedFields = updated.skipped_fields || [];
    } else {
      const created = await api("resources", { method: "POST", body: JSON.stringify({ fields }) });
      syncWarning = created.sync_warning || "";
      skippedFields = created.skipped_fields || [];
      recordId = created.record?.record_id;
      if (!recordId) throw new Error("资源已提交，但飞书未返回记录 ID；请刷新确认后再操作封面。");
      // 关键：记录已创建后把 editing 指向它，封面失败重试时走更新，不会重复创建
      state.editing = { id: recordId, resourceId, name, cover: null, tags: fields["标签"] };
    }
    if (file) {
      const fd = new FormData(); fd.append("file", await compressCover(file));
      const up = await fetch("/api/resources/" + encodeURIComponent(recordId) + "/cover",
        { method: "POST", body: fd, credentials: "same-origin" });
      const ud = await up.json().catch(() => ({ error: "封面上传响应无法解析" }));
      if (!up.ok) throw new Error("资源字段已保存，但封面上传失败：" + (ud.error || "未知错误") + "。修正后再次保存即可，不会重复创建。");
    } else if ($("#fieldClearCover").checked && r) {
      await api("resources/" + encodeURIComponent(recordId) + "/cover", { method: "DELETE" });
    }
    if (skippedFields.length) {
      // 部分字段被飞书拒绝：核心内容已保存，弹窗保持打开并把
      // 具体跳过项 + 飞书错误码写在表单里，方便截图排查；
      // 不要误以为整单没保存。确认后点 × 关闭即可。
      state.formDirty = false;
      $("#formError").textContent =
        (syncWarning || `已保存，但以下内容未写入飞书：${skippedFields.join("、")}`) +
        "。其余修改已生效，点右上角 × 关闭即可；若仍不对，请把这条提示截图发出来。";
      toast(syncWarning || "已保存，但有字段未写入飞书", 12000);
      await loadResources();
      return;
    }
    $("#resourceDialog").close();
    const linkReplaced = r && (quark !== (r.quark || "") || baidu !== (r.baidu || ""));
    toast(syncWarning || (linkReplaced && r.alias
      ? `已保存，网盘链接已更新，短链接不变：${shortDisplay(r)}`
      : "已成功同步到飞书，分享链接已更新"), syncWarning ? 9000 : undefined);
    await loadResources();
  } catch (err) {
    $("#formError").textContent = err.message;
  } finally {
    btn.disabled = false; btn.textContent = "保存并同步飞书";
  }
}
async function archiveResource(r) {
  if (!await confirmModal({ title: "归档资源", confirmText: "归档",
    message: `确定归档「${r.name}」？之后可在「已归档」里恢复，不会删除原始网盘文件。` })) return;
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
  if (e.target.closest("[data-share-promo]") && state.sharePromo) {
    copyText(promoText(state.sharePromo.resource, state.sharePromo.url),
      "文案已复制，可直接粘贴发布");
    return;
  }
  const gotoTab = e.target.closest("[data-goto-tab]");
  if (gotoTab) { switchMainTab(gotoTab.dataset.gotoTab); return; }
  if (copyBtn) { copyText(copyBtn.dataset.shareCopy, "链接已复制"); return; }
  const el = e.target.closest("[data-act]");
  if (!el) return;
  const r = el.dataset.id ? findRes(el.dataset.id) : null;
  const act = el.dataset.act;
  if (act === "tag") { $("#searchInput").value = el.dataset.tag; resetLimitAndRender(); return; }
  if (!r) return;
  if (act === "detail") openDetail(r);
  else if (act === "edit") { if ($("#detailDialog").open) $("#detailDialog").close(); openEditor(r); }
  else if (act === "archive") { if ($("#detailDialog").open) $("#detailDialog").close(); archiveResource(r); }
  else if (act === "restore") { if ($("#detailDialog").open) $("#detailDialog").close(); restoreResource(r); }
  else if (act === "open") window.open(r[el.dataset.p], "_blank", "noopener");
  else if (act === "copy") copyText(r[el.dataset.p], "链接已复制");
  else if (act === "delivery") copyText(deliveryText(r), "发货文案已复制");
  else if (act === "promo") copyText(promoText(r), "文案已复制，可直接粘贴发布");
  else if (act === "share") openShare(r);
  else if (act === "copy-short") copyText(r.shortUrl, "短链接已复制");
  else if (act === "gen-share") openShare(r);
  else if (act === "stats") openDetail(r);
  else if (act === "replace") {
    if ($("#detailDialog").open) $("#detailDialog").close();
    openEditor(r, el.dataset.p === "baidu" ? "#fieldBaiduUrl" : "#fieldQuarkUrl");
  }
});
/* 卡片任意位置（封面/标题/简介/空白）点击打开详情；
   按钮、链接、标签等交互元素保持原动作，不触发详情。 */
document.addEventListener("click", (e) => {
  if (e.target.closest("button,a,input,select,textarea,label,[data-act]")) return;
  const card = e.target.closest("[data-card-id]");
  if (!card) return;
  const r = findRes(card.dataset.cardId);
  if (r) openDetail(r);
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
$("#closeDialog").onclick = $("#cancelDialog").onclick = async () => {
  if (state.formDirty && !await confirmModal({ title: "放弃修改",
    confirmText: "放弃并关闭", danger: true,
    message: "表单有未保存的修改，确定放弃并关闭吗？" })) return;
  $("#resourceDialog").close();
};
$("#closeDetail").onclick = () => { stopDetailStats(); $("#detailDialog").close(); };
$("#detailDialog").addEventListener("close", stopDetailStats);
$("#detailEdit").onclick = () => { $("#detailDialog").close(); openEditor(state.detail); };
$("#detailCopyDelivery").onclick = () => { if (state.detail) copyText(deliveryText(state.detail), "发货文案已复制"); };
$("#fieldCoverFile").addEventListener("change", (e) => {
  setCoverFile(e.target.files[0], "选择文件");
});
$("#detailCopyPromo").onclick = () => { if (state.detail) copyText(promoText(state.detail), "文案已复制，可直接粘贴发布"); };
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


/* ---------- 单页后台：资源管理 | 分享与统计 | 分享设置 | 免费额度 ---------- */
const PAN_SUBTABS = [
  ["home", "⌂ 工作台"], ["create", "＋ 新建分享"], ["resources", "▦ 分享资源"],
  ["bulk", "⇧ 批量导入"], ["analytics", "▥ 数据统计"],
];
function switchMainTab(tab, panTab = null, editId = "") {
  state.mainTab = tab;
  if (panTab) state.panTab = panTab;
  if (editId) state.panEditId = editId;
  document.querySelectorAll("[data-main-tab]").forEach((b) =>
    b.classList.toggle("active", b.dataset.mainTab === tab));
  $("#resourcesPanel").classList.toggle("hidden", tab !== "resources");
  $("#resourceChrome").classList.toggle("hidden", tab !== "resources");
  $("#panPanel").classList.toggle("hidden", tab !== "pan");
  $("#settingsPanel").classList.toggle("hidden", tab !== "settings");
  $("#usagePanel").classList.toggle("hidden", tab !== "usage");
  const hash = tab === "settings" ? "#settings"
    : tab === "usage" ? "#usage"
    : tab === "pan"
      ? state.panTab === "analytics" ? "#stats"
        : state.panTab === "edit" ? "#pan-edit:" + encodeURIComponent(state.panEditId)
        : state.panTab === "home" ? "#pan" : "#pan-" + state.panTab
      : "#resources";
  if (location.hash !== hash) history.replaceState(null, "", hash);
  if (tab === "pan") renderPan();
  if (tab === "settings") renderSettings();
  if (tab === "usage") renderUsage();
  moveTabIndicator();
}
function applyHashRoute() {
  const h = location.hash || "";
  if (h === "#settings") return switchMainTab("settings");
  if (h === "#usage") return switchMainTab("usage");
  if (h === "#stats") return switchMainTab("pan", "analytics");
  if (h.startsWith("#pan-edit:"))
    return switchMainTab("pan", "edit", decodeURIComponent(h.slice(10)));
  const m = h.match(/^#pan(?:-(create|resources|bulk|analytics))?$/);
  if (m) return switchMainTab("pan", m[1] || "home");
  switchMainTab("resources");
}
document.querySelectorAll("[data-main-tab]").forEach((b) => {
  b.onclick = () => switchMainTab(b.dataset.mainTab);
});
window.addEventListener("hashchange", applyHashRoute);

const panCopyBtn = (url, text = "复制短链接") =>
  `<button class="mini-btn" type="button" data-share-copy="${esc(url)}">${esc(text)}</button>`;
function panShell(title, sub, body) {
  return `<header class="topbar"><div><p class="eyebrow">SHARE &amp; STATS</p>
    <h1>${esc(title)}</h1><p class="muted">${esc(sub)}</p></div></header>
    <nav class="pan-subtabs">${PAN_SUBTABS.map(([k, n]) =>
      `<button type="button" class="pan-subtab ${state.panTab === k || (state.panTab === "edit" && k === "resources") ? "active" : ""}"
        data-pan-tab="${k}">${n}</button>`).join("")}</nav>
    <div id="panBody">${body}</div>`;
}
function metricCards(c) {
  const views = c.view || 0, opens = c.open || 0;
  const items = [["访问次数", views], ["打开网盘次数", opens],
    ["打开率", views ? (opens / views * 100).toFixed(1) + "%" : "0%"],
    ["复制链接次数", c.copy || 0],
    ...(c.visitors !== undefined ? [["独立访客", c.visitors || 0]] : []),
    ["加群点击", c.group || 0], ["推广点击", c.promo || 0]];
  return `<div class="pan-metrics">${items.map(([k, v]) => {
    const pct = typeof v === "string" && v.endsWith("%");
    const num = pct ? parseFloat(v) : v;
    const attrs = typeof num === "number" && Number.isFinite(num)
      ? ` data-countup="${num}"${pct ? ' data-countup-decimals="1" data-countup-suffix="%"' : ""}` : "";
    return `<div class="pan-metric"><span>${k}</span><strong${attrs}>${esc(v)}</strong></div>`;
  }).join("")}</div>`;
}
async function renderPan() {
  const panel = $("#panPanel");
  const titles = { home: "分享工作台", create: "新建分享", resources: "分享资源",
    bulk: "批量导入", analytics: "数据统计", edit: "编辑分享资源" };
  panel.innerHTML = panShell(titles[state.panTab] || "分享与统计",
    "管理短链接、渠道与发布效果（与资源管理同一页）",
    `<p class="share-loading">正在加载…</p>`);
  panel.querySelectorAll("[data-pan-tab]").forEach((b) => {
    b.onclick = () => switchMainTab("pan", b.dataset.panTab);
  });
  const body = $("#panBody");
  try {
    if (state.panTab === "home") await panHome(body);
    else if (state.panTab === "create") panCreate(body);
    else if (state.panTab === "resources") await panResources(body);
    else if (state.panTab === "bulk") panBulk(body);
    else if (state.panTab === "analytics") await panAnalytics(body);
    else if (state.panTab === "edit") await panEdit(body, state.panEditId);
  } catch (e) {
    body.innerHTML = `<div class="pan-card"><p class="error">${esc(e.message)}</p></div>`;
  }
}
async function panHome(body) {
  const d = await api("pan/overview");
  body.innerHTML = `
    <div class="pan-shortcuts">
      ${[["create", "＋ 新建分享", "粘贴网盘链接，快速生成短链"],
         ["bulk", "批量导入", "一次创建多条资源"],
         ["resources", "分享资源", "查找、编辑和复制"],
         ["analytics", "数据统计", "看看发布效果"]].map(([t, n, hint]) =>
        `<button type="button" class="pan-shortcut" data-pan-go="${t}"><strong>${n}</strong><small>${hint}</small></button>`).join("")}
    </div>
    <h2 class="pan-h2">今日概览 <small class="muted">北京时间</small></h2>
    ${metricCards(d.today || {})}
    <div class="pan-split">
      <div class="pan-card"><h2>最近创建</h2>
        ${d.recent.length ? d.recent.map((r) => `<div class="pan-recent">
          <div><b>${esc(r.title)}</b><small>${esc(r.created_at || "")}</small></div>
          ${r.url ? panCopyBtn(r.url) : ""}</div>`).join("")
        : `<p class="muted">暂时没有资源，点击「新建分享」开始使用。</p>`}
      </div>
      <div class="pan-card"><h2>管理提示</h2>
        <p>目前共有 <b>${d.total}</b> 条分享资源</p>
        ${d.config.group_show !== "1" || d.config.promo_show !== "1"
          ? `<p class="muted">还没设置好群组和推广按钮，可以去分享设置一键配置。</p>
             <button type="button" class="btn ghost" data-goto-tab="settings">去设置 →</button>`
          : `<p class="muted">群组和推广按钮已经配置。</p>`}
      </div>
    </div>`;
  animateCountUps(body);
  body.querySelectorAll("[data-pan-go]").forEach((b) => {
    b.onclick = () => switchMainTab("pan", b.dataset.panGo);
  });
}
function panCreate(body) {
  body.innerHTML = `<div class="pan-card">
    <div class="pan-steps"><span class="current" data-step-dot="1">1 粘贴链接</span><span data-step-dot="2">2 确认信息</span><span data-step-dot="3">3 完成</span></div>
    <div data-step="1">
      <h2>第 1 步：粘贴分享链接</h2>
      <p class="muted">把夸克、百度分享链接粘贴进来，可以一次粘贴两个，也可以连提取码一起粘贴。</p>
      <textarea id="panRaw" rows="7" class="pan-textarea" placeholder="夸克网盘：https://pan.quark.cn/s/xxxxx 提取码：abcd&#10;百度网盘：https://pan.baidu.com/s/xxxxx 提取码：1234"></textarea>
      <div id="panParseHint" class="muted">粘贴后自动识别网盘和提取码</div>
      <button type="button" class="btn primary" id="panNext">下一步：确认信息</button>
    </div>
    <div data-step="2" hidden>
      <h2>第 2 步：确认信息</h2>
      <div class="form-grid">
        <label class="wide"><span class="field-label">资源名称 <em class="req">*</em></span>
          <input id="panTitle" placeholder="例如：安卓单机游戏300款"></label>
        <label class="wide">封面图片 HTTPS 链接（选填）<input id="panCover" placeholder="https://example.com/cover.jpg"></label>
        <label class="wide">自定义短码（选填）<input id="panAlias" placeholder="不填自动生成；填写后为 /r/你的短码"></label>
      </div>
      <p id="panAliasStatus" class="muted">建议用简短的英文和数字。</p>
      <p id="panCreateError" class="error"></p>
      <div class="modal-actions" style="justify-content:flex-start">
        <button type="button" class="btn ghost" id="panBack">上一步</button>
        <button type="button" class="btn primary" id="panCreateBtn">创建资源并生成短链</button>
      </div>
    </div>
    <div data-step="3" hidden id="panDone"></div>
  </div>`;
  const show = (n) => {
    body.querySelectorAll("[data-step]").forEach((v) => { v.hidden = +v.dataset.step !== n; });
    body.querySelectorAll("[data-step-dot]").forEach((v) =>
      v.classList.toggle("current", +v.dataset.stepDot === n));
  };
  let parseTimer;
  $("#panRaw").addEventListener("input", () => {
    clearTimeout(parseTimer);
    parseTimer = setTimeout(async () => {
      const raw = $("#panRaw").value.trim();
      const hint = $("#panParseHint");
      if (!raw) { hint.textContent = "粘贴后自动识别网盘和提取码"; return; }
      try {
        const d = await api("pan/parse", { method: "POST", body: JSON.stringify({ raw }) });
        hint.innerHTML = d.links.map((l) =>
          `<span class="chip">${esc(l.name)} ✓${l.pwd ? " · 提取码 " + esc(l.pwd) : ""}</span>`).join(" ");
      } catch (e) { hint.innerHTML = `<span class="error">${esc(e.message)}</span>`; }
    }, 350);
  });
  $("#panNext").onclick = async () => {
    try {
      await api("pan/parse", { method: "POST", body: JSON.stringify({ raw: $("#panRaw").value }) });
      show(2);
    } catch (e) { $("#panParseHint").innerHTML = `<span class="error">${esc(e.message)}</span>`; }
  };
  $("#panBack").onclick = () => show(1);
  let aliasTimer;
  $("#panAlias").addEventListener("input", () => {
    clearTimeout(aliasTimer);
    aliasTimer = setTimeout(async () => {
      const x = $("#panAlias").value.trim();
      const st = $("#panAliasStatus");
      if (!x) { st.textContent = "留空将自动生成短码"; return; }
      if (!/^[\w-]{3,64}$/.test(x)) { st.textContent = "短码须为3至64位英文、数字、下划线或横线"; return; }
      try {
        const d = await api("pan/check?alias=" + encodeURIComponent(x));
        if ($("#panAlias").value.trim() === x)
          st.textContent = d.taken ? "这个短码已被使用" : "这个短码可以使用";
      } catch { st.textContent = "暂时无法验证，保存时会再次检查"; }
    }, 300);
  });
  $("#panCreateBtn").onclick = async () => {
    const btn = $("#panCreateBtn");
    btn.disabled = true;
    try {
      const d = await api("pan/create", { method: "POST", body: JSON.stringify({
        raw: $("#panRaw").value, title: $("#panTitle").value,
        cover: $("#panCover").value, alias: $("#panAlias").value.trim(),
      }) });
      $("#panDone").innerHTML = `
        <h2>${d.existing ? "这个资源之前建过" : "资源创建成功 ✓"}</h2>
        <p class="muted">${d.existing ? "已找到已有资源，原短链接保持不变" : "短链接已经生成，可以直接复制使用。"}</p>
        <div class="pan-biglink">${esc(d.url)}</div>
        <div class="modal-actions" style="justify-content:flex-start">
          ${panCopyBtn(d.url)}
          <button class="mini-btn" type="button" data-share-copy="${esc($("#panTitle").value + "\n" + d.url)}">复制发货文案</button>
          <a class="btn ghost" href="/admin/preview/${esc(d.alias)}" target="_blank" rel="noopener">预览分享页</a>
          <button type="button" class="btn ghost" id="panAgain">再建一个</button>
          <button type="button" class="btn ghost" id="panGoEdit">去编辑</button>
        </div>
        <h3>专属发布渠道链接</h3>
        <p class="muted">发到不同平台用不同链接，就能看出哪个平台带来的人多。</p>
        ${d.channels.map((c) => `<div class="detail-row"><span>${esc(c.name)}</span>
          <a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.url)}</a>${panCopyBtn(c.url, "复制")}</div>`).join("")}`;
      show(3);
      $("#panAgain").onclick = () => switchMainTab("pan", "create");
      $("#panGoEdit").onclick = () => switchMainTab("pan", "edit", d.id);
    } catch (e) { $("#panCreateError").textContent = e.message; }
    finally { btn.disabled = false; }
  };
}
const panListState = { q: "", filter: "all", page: 1 };
async function panResources(body) {
  body.innerHTML = `
    <div class="pan-card pan-filter">
      <input id="panQ" type="search" placeholder="搜索名称、编号或短码" value="${esc(panListState.q)}">
      <select id="panFilter">
        ${[["all", "全部"], ["quark", "只有夸克"], ["baidu", "只有百度"], ["both", "双盘齐全"], ["off", "已停用"]]
          .map(([k, v]) => `<option value="${k}" ${panListState.filter === k ? "selected" : ""}>${v}</option>`).join("")}
      </select>
      <button type="button" class="btn primary" id="panSearchBtn">搜索</button>
      <button type="button" class="btn ghost" id="panNewBtn">＋ 新建分享</button>
    </div>
    <div id="panList"><p class="share-loading">正在加载…</p></div>`;
  const load = async () => {
    const list = $("#panList");
    list.innerHTML = `<p class="share-loading">正在加载…</p>`;
    try {
      const d = await api(`pan/resources?q=${encodeURIComponent(panListState.q)}` +
        `&filter=${encodeURIComponent(panListState.filter)}&page=${panListState.page}`);
      list.innerHTML = `
        <div class="pan-grid">${d.items.map((r) => `
          <article class="pan-res-card">
            <div class="pan-res-head">
              ${r.coverUrl ? `<img class="pan-thumb" src="${esc(r.coverUrl)}" alt="" loading="lazy">`
                : `<div class="pan-thumb pan-thumb-fallback">▣</div>`}
              <div class="min0"><h3>${esc(r.title)}</h3>
                <small class="muted">${esc(r.code || r.id.slice(0, 8))}${r.feishu_record_id ? " · 已同步飞书" : ""}</small>
                <div class="chips">
                  <span class="chip">夸克 ${r.quark ? "✓" : "—"}</span>
                  <span class="chip">百度 ${r.baidu ? "✓" : "—"}</span>
                  <span class="chip ${r.enabled ? "" : "warn"}">${r.enabled ? "正常" : "已停用"}</span>
                </div></div>
            </div>
            <div class="muted small-text">访问 ${Number(r.pv || 0).toLocaleString()} · 打开 ${Number(r.opens || 0).toLocaleString()}</div>
            <div class="link-btns">
              ${r.url ? panCopyBtn(r.url) : ""}
              ${r.alias ? `<a class="mini-btn" href="/admin/preview/${esc(r.alias)}" target="_blank" rel="noopener">预览</a>` : ""}
              <button class="mini-btn" type="button" data-pan-edit="${esc(r.id)}">编辑</button>
              <button class="mini-btn" type="button" data-pan-toggle="${esc(r.id)}" data-enabled="${r.enabled ? 1 : 0}">${r.enabled ? "停用" : "启用"}</button>
            </div>
          </article>`).join("") || `<div class="pan-card muted">没有符合条件的资源。</div>`}
        </div>
        <div class="pan-pager">
          ${d.page > 1 ? `<button type="button" class="btn ghost" id="panPrev">上一页</button>` : ""}
          <span>第 ${d.page} 页</span>
          ${d.hasMore ? `<button type="button" class="btn ghost" id="panNextPage">下一页</button>` : ""}
        </div>`;
      list.querySelectorAll("[data-pan-edit]").forEach((b) => {
        b.onclick = () => switchMainTab("pan", "edit", b.dataset.panEdit);
      });
      list.querySelectorAll("[data-pan-toggle]").forEach((b) => {
        b.onclick = async () => {
          const on = b.dataset.enabled === "1";
          if (!await confirmModal(on
            ? { title: "停用资源", confirmText: "停用", danger: true,
                message: "停用后访客暂时无法打开该资源，确定停用吗？" }
            : { title: "启用资源", confirmText: "启用",
                message: "确定重新启用该资源吗？" })) return;
          try {
            const r = await api(`pan/resource/${encodeURIComponent(b.dataset.panToggle)}/action`,
              { method: "POST", body: JSON.stringify({ action: "toggle" }) });
            toast(r.message); load();
          } catch (e) { toast(e.message); }
        };
      });
      const prev = $("#panPrev"), next = $("#panNextPage");
      if (prev) prev.onclick = () => { panListState.page--; load(); };
      if (next) next.onclick = () => { panListState.page++; load(); };
    } catch (e) {
      list.innerHTML = `<div class="pan-card"><p class="error">${esc(e.message)}</p></div>`;
    }
  };
  $("#panSearchBtn").onclick = () => {
    panListState.q = $("#panQ").value.trim();
    panListState.filter = $("#panFilter").value;
    panListState.page = 1; load();
  };
  $("#panQ").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#panSearchBtn").click(); });
  $("#panNewBtn").onclick = () => switchMainTab("pan", "create");
  await load();
}
async function panEdit(body, id) {
  if (!id) { body.innerHTML = `<div class="pan-card">未指定资源。</div>`; return; }
  const r = await api("pan/resource/" + encodeURIComponent(id));
  const netEditor = (p, name) => `
    <div class="pan-net">
      <h3>${name}</h3>
      <label>分享链接<input id="pan-${p}-url" value="${esc(r[p].url)}" placeholder="粘贴完整${name}分享链接"></label>
      <label>提取码<input id="pan-${p}-pwd" value="${esc(r[p].pwd)}" placeholder="没有可留空"></label>
      <label>状态<select id="pan-${p}-enabled">
        <option value="1" ${r[p].enabled ? "selected" : ""}>启用</option>
        <option value="0" ${r[p].enabled ? "" : "selected"}>停用</option></select></label>
      <small class="muted">清空链接后保存，将停用此网盘；原来发出的资源短链不会改变。</small>
    </div>`;
  body.innerHTML = `
    <p><button type="button" class="text-btn" id="panBackList">← 返回分享资源</button></p>
    ${r.feishu ? `<p class="form-note">此资源已与飞书同步（编号 ${esc(r.code)}）：名称、封面和网盘链接以飞书为准，在这里修改后下次同步会被飞书覆盖；日常请在「资源管理」里编辑。</p>` : ""}
    <div class="pan-card">
      <div class="form-grid">
        <label class="wide"><span class="field-label">资源名称 <em class="req">*</em></span>
          <input id="panEditTitle" value="${esc(r.title)}"></label>
        <label class="wide">封面图片 HTTPS 链接<input id="panEditCover" value="${esc(r.cover)}" placeholder="选填"></label>
        <label>整个资源状态<select id="panEditEnabled">
          <option value="1" ${r.enabled ? "selected" : ""}>正常</option>
          <option value="0" ${r.enabled ? "" : "selected"}>停用</option></select></label>
      </div>
      <div class="pan-net-grid">${netEditor("quark", "夸克网盘")}${netEditor("baidu", "百度网盘")}</div>
      <p id="panEditError" class="error"></p>
      <button type="button" class="btn primary" id="panSaveBtn">保存资源修改</button>
    </div>
    <div class="pan-card">
      <h2>分享短链接</h2>
      <p class="muted">通用链接（随机短链）：${esc(r.url || "尚未生成")}</p>
      ${r.url ? panCopyBtn(r.url) : ""}
      ${r.legacyUrl ? `<p class="muted">旧编号链接（仍可用）：${esc(r.legacyUrl)}</p>${panCopyBtn(r.legacyUrl, "复制旧链接")}` : ""}
      <h3>不同平台的发布链接</h3>
      <p class="muted">在不同平台发布专属链接，就能比较哪个平台带来的访客更多。</p>
      ${r.channels.map((c) => `<div class="detail-row"><span>${esc(c.name)}</span>
        ${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.url)}</a>${panCopyBtn(c.url, "复制")}`
          : `<em class="muted">尚未创建</em>`}
        <button class="mini-btn" type="button" data-pan-channel="${esc(c.name)}" data-rotate="${c.url ? 1 : 0}">
          ${c.url ? "重新生成" : "生成渠道链接"}</button></div>`).join("")}
    </div>
    <div class="pan-card pan-danger">
      <h2>危险操作</h2>
      <p class="muted">删除后短链接无法访问，历史统计保留。此操作无法通过管理页面撤销。</p>
      <button type="button" class="btn pan-btn-danger" id="panDeleteBtn">删除资源</button>
    </div>`;
  $("#panBackList").onclick = () => switchMainTab("pan", "resources");
  $("#panSaveBtn").onclick = async () => {
    if (!await confirmModal({ title: "保存修改", confirmText: "保存",
      message: "确定保存吗？如果替换网盘链接，之前的分享页面将展示新链接。" })) return;
    try {
      const d = await api(`pan/resource/${encodeURIComponent(id)}/action`, {
        method: "POST", body: JSON.stringify({
          action: "save", title: $("#panEditTitle").value, cover: $("#panEditCover").value,
          enabled: $("#panEditEnabled").value,
          quark_url: $("#pan-quark-url").value, quark_pwd: $("#pan-quark-pwd").value,
          quark_enabled: $("#pan-quark-enabled").value,
          baidu_url: $("#pan-baidu-url").value, baidu_pwd: $("#pan-baidu-pwd").value,
          baidu_enabled: $("#pan-baidu-enabled").value,
        }),
      });
      toast(d.message); renderPan();
    } catch (e) { $("#panEditError").textContent = e.message; }
  };
  body.querySelectorAll("[data-pan-channel]").forEach((b) => {
    b.onclick = async () => {
      const rotate = b.dataset.rotate === "1";
      if (rotate && !await confirmModal({ title: "重新生成渠道链接", confirmText: "重新生成",
        message: "重新生成后旧链接仍能访问，但将不再作为当前推荐链接。确定继续吗？" })) return;
      try {
        const d = await api(`pan/resource/${encodeURIComponent(id)}/action`, {
          method: "POST", body: JSON.stringify({
            action: rotate ? "rotate" : "channel", channel: b.dataset.panChannel }),
        });
        toast(d.message); renderPan();
      } catch (e) { toast(e.message); }
    };
  });
  $("#panDeleteBtn").onclick = async () => {
    if (!await confirmModal({ title: "删除资源", confirmText: "删除", danger: true,
      message: "确定删除这条资源吗？删除后全部短链接无法访问，且无法直接恢复。" })) return;
    try {
      const d = await api(`pan/resource/${encodeURIComponent(id)}/action`,
        { method: "POST", body: JSON.stringify({ action: "delete" }) });
      toast(d.message); switchMainTab("pan", "resources");
    } catch (e) { toast(e.message); }
  };
}
function panBulk(body) {
  body.innerHTML = `<div class="pan-card">
    <h2>批量导入</h2>
    <p class="muted">每行一条资源：<code>资源名称 | 夸克链接 | 百度链接</code>，只有一个网盘也可以省略另一项。最多 200 条。</p>
    <textarea id="panBulkText" rows="11" class="pan-textarea" placeholder="安卓单机合集 | https://pan.quark.cn/s/xxxxx | https://pan.baidu.com/s/xxxxx&#10;国学动画 | https://pan.quark.cn/s/yyyyy 提取码：abcd"></textarea>
    <div class="modal-actions" style="justify-content:flex-start">
      <button type="button" class="btn ghost" id="panBulkPreview">预览识别结果</button>
      <button type="button" class="btn primary hidden" id="panBulkGo">确认导入有效资源</button>
    </div>
    <div id="panBulkCheck"></div>
    <div id="panBulkResult"></div>
  </div>`;
  const check = async () => {
    const lines = $("#panBulkText").value.split(/\r?\n/).filter((x) => x.trim());
    const good = [], bad = [];
    if (lines.length > 200) { $("#panBulkCheck").innerHTML = `<p class="error">每次最多导入 200 条</p>`; return; }
    for (const [i, line] of lines.entries()) {
      const parts = line.split("|").map((x) => x.trim()).filter(Boolean);
      if (parts.length < 2 || !parts[0] || parts[0].includes("http")) {
        bad.push(`第 ${i + 1} 行：缺少资源名称或链接`); continue;
      }
      try {
        await api("pan/parse", { method: "POST", body: JSON.stringify({ raw: parts.slice(1).join(" ") }) });
        good.push(line);
      } catch { bad.push(`第 ${i + 1} 行：链接无法识别`); }
    }
    $("#panBulkCheck").innerHTML =
      `<p>识别成功 ${good.length} 条，失败 ${bad.length} 条</p>` +
      bad.map((x) => `<p class="error">${esc(x)}</p>`).join("");
    $("#panBulkGo").classList.toggle("hidden", !good.length);
  };
  $("#panBulkPreview").onclick = check;
  $("#panBulkGo").onclick = async () => {
    const btn = $("#panBulkGo");
    btn.disabled = true;
    try {
      const d = await api("pan/bulk", { method: "POST",
        body: JSON.stringify({ raw: $("#panBulkText").value }) });
      const csvCell = (v) => '"' + String(v ?? "").replace(/^[=+\-@\t\r]/, "'$&").replaceAll('"', '""') + '"';
      const csv = ["资源名称,短链接,抖音渠道链接,结果",
        ...d.rows.map((r) => [r.title, r.url, r.douyinUrl || "", r.result].map(csvCell).join(","))].join("\n");
      $("#panBulkResult").innerHTML = `
        <h3>导入完成：成功 ${d.good} 条，失败 ${d.rows.length - d.good} 条</h3>
        <p class="muted">可一键复制全部结果，或导出 CSV 回填飞书表格。</p>
        <div class="modal-actions" style="justify-content:flex-start">
          <button class="mini-btn" type="button" data-share-copy="${esc(d.rows.filter((r) => r.url).map((r) => r.title + " | " + r.url).join("\n"))}">复制全部成功链接</button>
          <button type="button" class="btn ghost" id="panCsv">导出 CSV</button>
        </div>
        ${d.rows.map((r) => `<div class="detail-row"><span>${esc(r.title)}</span>
          <em class="muted">${esc(r.result)}</em>${r.url ? panCopyBtn(r.url, "复制") : ""}</div>`).join("")}`;
      $("#panCsv").onclick = () => {
        const a = document.createElement("a");
        const blob = new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" });
        a.href = URL.createObjectURL(blob);
        a.download = "NEXKIT-导入结果.csv"; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      };
    } catch (e) { toast(e.message); }
    finally { btn.disabled = false; }
  };
}
/* ---------- 数据统计图表（纯 SVG/CSS，无外部库） ---------- */
const CHART_COLORS = ["#3557d7", "#f59e0b", "#111827", "#22a06b", "#8b5cf6", "#06b6d4", "#ec4899", "#94a3b8"];
function trendChart(trend) {
  if (!trend || !trend.length) return `<p class="muted">暂无趋势数据</p>`;
  const W = 720, H = 240, L = 44, R = 14, T = 16, B = 30;
  const max = Math.max(1, ...trend.flatMap((x) => [x.view, x.open]));
  const step = trend.length > 1 ? (W - L - R) / (trend.length - 1) : 0;
  const X = (i) => trend.length > 1 ? L + i * step : (L + W - R) / 2;
  const Y = (v) => T + (H - T - B) * (1 - v / max);
  const pts = (key) => trend.map((x, i) => [X(i), Y(x[key])]);
  // Catmull-Rom -> cubic Bezier smooth curve; control-point Y clamped to the
  // plot area so smoothing never invents values above max / below zero.
  const smooth = (key) => {
    const p = pts(key), f = (n) => n.toFixed(1);
    if (p.length < 3) return p.map(([x, y], i) => `${i ? "L" : "M"}${f(x)},${f(y)}`).join(" ");
    let d = `M${f(p[0][0])},${f(p[0][1])}`;
    for (let i = 0; i < p.length - 1; i++) {
      const p0 = p[i - 1] || p[i], p1 = p[i], p2 = p[i + 1], p3 = p[i + 2] || p2;
      const cy = (v) => Math.min(H - B, Math.max(T, v));
      d += ` C${f(p1[0] + (p2[0] - p0[0]) / 6)},${f(cy(p1[1] + (p2[1] - p0[1]) / 6))}` +
           ` ${f(p2[0] - (p3[0] - p1[0]) / 6)},${f(cy(p2[1] - (p3[1] - p1[1]) / 6))}` +
           ` ${f(p2[0])},${f(p2[1])}`;
    }
    return d;
  };
  const gid = "trendGrad" + (++trendChart._uid);
  const area = trend.length > 1
    ? `${smooth("view")} L${X(trend.length - 1).toFixed(1)},${H - B} L${X(0).toFixed(1)},${H - B} Z` : "";
  const grid = [0, .5, 1].map((f) => {
    const y = Y(max * f);
    return `<line x1="${L}" y1="${y}" x2="${W - R}" y2="${y}" class="chart-grid"/>
      <text x="${L - 6}" y="${y + 4}" text-anchor="end" class="chart-axis">${Math.round(max * f)}</text>`;
  }).join("");
  const every = Math.max(1, Math.ceil(trend.length / 7));
  const labels = trend.map((x, i) => i % every === 0 || i === trend.length - 1
    ? `<text x="${X(i)}" y="${H - 8}" text-anchor="middle" class="chart-axis">${esc(x.day.slice(5))}</text>` : "").join("");
  const dots = trend.map((x, i) => {
    const last = i === trend.length - 1;
    return `
    <circle class="chart-dot" cx="${X(i)}" cy="${Y(x.view)}" r="12" fill="transparent"
      data-tip="${esc(x.day)} 访问 ${x.view} · 打开 ${x.open}"><title>${esc(x.day)} 访问 ${x.view} · 打开 ${x.open}</title></circle>
    <circle class="chart-point" cx="${X(i)}" cy="${Y(x.view)}" r="${last ? 4.5 : 3.5}" fill="#3557d7" stroke="#fff" stroke-width="1.5" pointer-events="none"/>
    <circle class="chart-point" cx="${X(i)}" cy="${Y(x.open)}" r="${last ? 4.5 : 3.5}" fill="#f59e0b" stroke="#fff" stroke-width="1.5" pointer-events="none"/>`;
  }).join("");
  return `<div class="chart-wrap">
    <div class="chart-legend"><span><i style="background:#3557d7"></i>访问</span>
      <span><i style="background:#f59e0b"></i>打开网盘</span>
      <span class="chart-tip" id="chartTip">点/悬停看每天数值</span></div>
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="访问与打开趋势图">
      <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#3557d7" stop-opacity=".30"/>
        <stop offset="100%" stop-color="#3557d7" stop-opacity="0"/>
      </linearGradient></defs>
      ${grid}${area ? `<path class="chart-area" d="${area}" fill="url(#${gid})"/>` : ""}
      <path class="chart-line" pathLength="1" d="${smooth("view")}" fill="none" stroke="#3557d7" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
      <path class="chart-line" pathLength="1" d="${smooth("open")}" fill="none" stroke="#f59e0b" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
      ${dots}${labels}</svg></div>`;
}
trendChart._uid = 0;
function channelDonut(channels) {
  const total = channels.reduce((a, c) => a + (c.pv || 0), 0);
  const R = 62, C = 2 * Math.PI * R;
  let acc = 0;
  const segs = channels.filter((c) => c.pv > 0).map((c) => {
    const frac = total ? c.pv / total : 0;
    const seg = `<circle cx="80" cy="80" r="${R}" fill="none"
      stroke="${CHART_COLORS[channels.indexOf(c) % CHART_COLORS.length]}" stroke-width="26"
      stroke-dasharray="${(frac * C).toFixed(1)} ${C.toFixed(1)}"
      stroke-dashoffset="${(-acc * C).toFixed(1)}" transform="rotate(-90 80 80)"/>`;
    acc += frac; return seg;
  }).join("");
  const legend = channels.map((c, i) => {
    const pct = total ? (c.pv / total * 100).toFixed(1) : "0.0";
    return `<div class="chart-legend-row">
      <span><i style="background:${CHART_COLORS[i % CHART_COLORS.length]}"></i>${esc(c.name)}</span>
      <span class="chart-legend-bar"><b style="width:${pct}%;background:${CHART_COLORS[i % CHART_COLORS.length]}"></b></span>
      <span>${c.pv || 0} 次 · ${pct}%</span><span class="muted">打开 ${c.opened || 0}</span></div>`;
  }).join("");
  return `<div class="chart-donut">
    <svg viewBox="0 0 160 160" class="chart-donut-svg" role="img" aria-label="渠道占比图">
      <circle cx="80" cy="80" r="${R}" fill="none" stroke="#eef1f6" stroke-width="26"/>${segs}
      <text x="80" y="76" text-anchor="middle" class="chart-donut-num">${total}</text>
      <text x="80" y="96" text-anchor="middle" class="chart-axis">总访问</text></svg>
    <div class="chart-legend-list">${legend}</div></div>`;
}
function hBars(items, { clickable = false } = {}) {
  if (!items.length) return `<p class="muted">暂无统计</p>`;
  const max = Math.max(1, ...items.map((r) => Math.max(r.pv || 0, r.opened || 0)));
  return items.map((r) => `
    <div class="chart-hbar ${clickable && r.id ? "chart-clickable" : ""}"
      ${clickable && r.id ? `data-top-id="${esc(r.id)}" title="点击看这个资源的访问数据"` : ""}>
      <div class="chart-hbar-head"><span>${esc(r.name)}${r.code ? ` <small class="muted">${esc(r.code)}</small>` : ""}</span>
        <span class="muted">访问 ${r.pv || 0} · 打开 ${r.opened || 0}</span></div>
      <div class="chart-hbar-track"><b class="chart-hbar-view" style="width:${Math.round(100 * (r.pv || 0) / max)}%"></b></div>
      <div class="chart-hbar-track"><b class="chart-hbar-open" style="width:${Math.round(100 * (r.opened || 0) / max)}%"></b></div>
    </div>`).join("");
}
function simpleBars(items, unit = "次") {
  if (!items.length) return `<p class="muted">暂无统计</p>`;
  const max = Math.max(1, ...items.map((r) => r.pv ?? r.n ?? 0));
  return items.map((r, i) => {
    const v = r.pv ?? r.n ?? 0;
    return `<div class="chart-legend-row"><span>${esc(r.name)}</span>
      <span class="chart-legend-bar"><b style="width:${Math.round(100 * v / max)}%;background:${CHART_COLORS[i % CHART_COLORS.length]}"></b></span>
      <span>${v} ${unit}</span>${r.opened !== undefined ? `<span class="muted">打开 ${r.opened || 0}</span>` : ""}</div>`;
  }).join("");
}
function douyinPanel(d) {
  const rows = (items) => items.map((r, i) => `
    <div class="pan-rank douyin-rank ${r.id ? "chart-clickable" : ""}"
      ${r.id ? `data-top-id="${esc(r.id)}" title="点击看这个资源的访问数据"` : ""}>
      <span><b>${i + 1}. ${esc(r.name)}</b>${r.code ? ` <small class="muted">${esc(r.code)}</small>` : ""}
        <small class="muted douyin-sub">夸克打开 ${r.quarkOpened || 0} · 百度打开 ${r.baiduOpened || 0} · 复制 ${r.copied || 0}</small></span>
      <span>${r.pv || 0}</span><span>${r.opened || 0}</span>
      <span class="muted">${esc((r.lastOpenAt || r.lastViewAt || "—").slice(5, 16))}</span>
    </div>`).join("");
  const head = `<div class="pan-rank douyin-rank pan-rank-head">
    <span>资源</span><span>访问</span><span>打开</span><span>最近打开</span></div>`;
  return `<div class="pan-card douyin-card">
    <h2>抖音打开排行</h2>
    <p class="muted">下面是<b>用「抖音渠道链接」</b>被打开的资源。发抖音时请用资源卡片「分享链接」里的抖音链接，
      后台才能统计到；直接发夸克/百度原链是统计不到的。</p>
    ${d.douyinTop.length ? head + rows(d.douyinTop)
      : `<p class="muted">这段时间还没有抖音渠道链接的打开记录。先复制一个资源的抖音链接发到抖音，
         有人打开后这里就会出现排行。</p>`}
    ${d.douyinDetected.length ? `<h3 class="douyin-sub-h">识别来源：通用链接在抖音 App 内打开</h3>
      <p class="muted">这些不是抖音渠道链接，而是访客在抖音 App 内点开通用链接时系统自动识别的，仅供参考。</p>
      ${head}${rows(d.douyinDetected)}` : ""}
  </div>`;
}
async function panAnalytics(body, days = 7) {
  const d = await api("pan/analytics?days=" + days);
  body.innerHTML = `
    <div class="pan-period">${[[1, "今天"], [7, "近 7 天"], [30, "近 30 天"]].map(([n, label]) =>
      `<button type="button" class="btn ghost ${n === d.days ? "pan-on" : ""}" data-pan-days="${n}">${label}</button>`).join("")}
      <span class="muted">按北京时间统计；打开率 = 打开网盘次数 ÷ 访问次数；管理员登录状态下打开分享页不计入统计（无痕窗口/未登录浏览器打开会计数）</span></div>
    ${metricCards(d.counts)}
    <div class="pan-card"><h2>访问趋势</h2>${trendChart(d.trend)}</div>
    ${douyinPanel(d)}
    <div class="pan-analytics-grid chart-grid-2">
      <div class="pan-card"><h2>发布渠道占比</h2>${channelDonut(d.channels)}</div>
      <div class="pan-card"><h2>热门资源</h2>
        <p class="muted chart-note">蓝条 = 访问，橙条 = 打开网盘；点资源看它的访问数据</p>
        ${hBars(d.top, { clickable: true })}</div>
      <div class="pan-card"><h2>网盘打开分布</h2>${simpleBars(d.panOpens)}</div>
      <div class="pan-card"><h2>访客设备 / 打开环境</h2>${simpleBars(d.devices)}</div>
    </div>
    <div class="pan-card pan-danger"><h2>清零全部统计</h2>
      <p class="muted">删除全部历史访问 / 打开 / 复制记录，统计从现在开始重新计数。
        资源、短链接、渠道链接都不受影响。此操作不可恢复。</p>
      <button type="button" class="btn pan-btn-danger" id="statsResetBtn">清零全部统计</button>
    </div>`;
  animateCountUps(body);
  animateChartLines(body);
  const resetBtn = body.querySelector("#statsResetBtn");
  if (resetBtn) resetBtn.onclick = async () => {
    if (!await confirmModal({ title: "清零全部统计", confirmText: "清零统计",
      danger: true, requireText: "清零",
      message: "将删除全部历史访问 / 打开 / 复制记录，统计从现在开始重新计数。资源和短链接不受影响，但统计记录删除后不可恢复。" })) return;
    resetBtn.disabled = true;
    try {
      const r = await api("pan/stats/reset", { method: "POST", body: "{}" });
      toast(r.message || "统计已清零，从现在开始重新计数", 6000);
      await panAnalytics(body, d.days);
    } catch (e) {
      resetBtn.disabled = false;
      toast(e.message, 8000);
    }
  };
  body.querySelectorAll("[data-pan-days]").forEach((b) => {
    b.onclick = () => panAnalytics(body, Number(b.dataset.panDays)).catch((e) => toast(e.message));
  });
  body.querySelectorAll("[data-top-id]").forEach((el) => {
    el.onclick = () => {
      const r = state.statsBase.find((x) => x.d1Id === el.dataset.topId);
      if (r) { switchMainTab("resources"); openDetail(r); }
      else switchMainTab("pan", "edit", el.dataset.topId);
    };
  });
  const tip = body.querySelector("#chartTip");
  body.querySelectorAll(".chart-dot").forEach((dot) => {
    const show = () => { if (tip) tip.textContent = dot.dataset.tip; };
    dot.addEventListener("mouseenter", show);
    dot.addEventListener("click", show);
  });
}
async function renderSettings() {
  const panel = $("#settingsPanel");
  panel.innerHTML = `<header class="topbar"><div><p class="eyebrow">SHARE SETTINGS</p>
    <h1>分享设置</h1><p class="muted">站点名称、群组与推广按钮，保存后立即生效</p></div></header>
    <div id="settingsBody"><p class="share-loading">正在加载…</p></div>`;
  const body = $("#settingsBody");
  try {
    const s = await api("pan/settings");
    body.innerHTML = `<div class="pan-card pan-settings">
      <div class="form-grid">
        <label class="wide">站点名称<input id="setBrand" value="${esc(s.brand)}"></label>
      </div>
      <fieldset class="pan-fieldset"><legend>群组按钮</legend>
        <label>群组链接<input id="setGroupUrl" value="${esc(s.group_url)}" placeholder="https://..."></label>
        <label>按钮文字<input id="setGroupText" value="${esc(s.group_text)}"></label>
        <label class="checkbox-label"><input type="checkbox" id="setGroupShow" ${s.group_show ? "checked" : ""}> 显示群组按钮</label>
      </fieldset>
      <fieldset class="pan-fieldset"><legend>推广按钮</legend>
        <label>推广链接<input id="setPromoUrl" value="${esc(s.promo_url)}" placeholder="https://..."></label>
        <label>按钮文字<input id="setPromoText" value="${esc(s.promo_text)}"></label>
        <label class="checkbox-label"><input type="checkbox" id="setPromoShow" ${s.promo_show ? "checked" : ""}> 显示推广按钮</label>
      </fieldset>
      <p id="setError" class="error"></p>
      <button type="button" class="btn primary" id="setSave">保存分享设置</button>
    </div>`;
    $("#setSave").onclick = async () => {
      try {
        const d = await api("pan/settings", { method: "POST", body: JSON.stringify({
          brand: $("#setBrand").value,
          group_url: $("#setGroupUrl").value, group_text: $("#setGroupText").value,
          group_show: $("#setGroupShow").checked,
          promo_url: $("#setPromoUrl").value, promo_text: $("#setPromoText").value,
          promo_show: $("#setPromoShow").checked,
        }) });
        toast(d.message || "设置已保存，分享页立即生效");
      } catch (e) { $("#setError").textContent = e.message; }
    };
  } catch (e) {
    body.innerHTML = `<div class="pan-card"><p class="error">${esc(e.message)}</p></div>`;
  }
}

/* ---------- 免费额度：Cloudflare 用量看板 ---------- */
function fmtCount(n) {
  n = Number(n) || 0;
  if (n >= 100000000) return (n / 100000000).toFixed(2) + " 亿";
  if (n >= 10000) return (n / 10000).toFixed(n >= 100000 ? 1 : 2) + " 万";
  return n.toLocaleString("zh-CN");
}
function fmtBytes(n) {
  n = Number(n) || 0;
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + " GB";
  if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1) + " MB";
  if (n >= 1024) return (n / 1024).toFixed(1) + " KB";
  return n + " B";
}
const fmtMetric = (m, v) => m.unit === "bytes" ? fmtBytes(v) : fmtCount(v);
function usageBar(m) {
  const level = m.pct > 90 ? "danger" : m.pct >= 70 ? "warn" : "ok";
  const width = Math.min(100, m.pct);
  return `<div class="usage-row">
    <div class="usage-row-head"><span>${esc(m.label)}</span>
      <b class="usage-pct ${level}">${m.pct}%</b></div>
    <div class="usage-track"><b class="usage-fill ${level}" style="width:${width}%"></b></div>
    <div class="usage-row-sub">已用 ${fmtMetric(m, m.used)} / 免费 ${fmtMetric(m, m.limit)}${m.note ? ` · ${esc(m.note)}` : ""}</div>
  </div>`;
}
function usageSetupGuide(missing) {
  return `<div class="pan-card usage-setup">
    <h2>还没连接 Cloudflare 用量数据</h2>
    <p class="muted">缺少配置：${missing.map((k) => `<code>${esc(k)}</code>`).join("、")}。
    按下面步骤建一个<b>只读</b> Token 填进 Worker，就能在这里看到所有网站的免费额度用量。Token 只存在 Cloudflare 里，不会发到浏览器，也不要发给任何人。</p>
    <ol class="usage-steps">
      <li>打开 Cloudflare 后台，右上角头像 → <b>My Profile</b> → 左侧 <b>API Tokens</b> → <b>Create Token</b> → 最下面 <b>Create Custom Token</b>。</li>
      <li>Token 名字随便填（如 nexkit-usage），权限加一条：<b>Account · Account Analytics · Read</b>。
        想看 D1 存储大小再加 <b>Account · D1 · Read</b>（可选）。Account Resources 选你的账号。</li>
      <li>点 Continue → Create Token，复制生成的 Token（只显示一次）。</li>
      <li>Account ID 在 Cloudflare 后台首页右侧栏，或任意域名概览页右侧的 <b>Account ID</b>，复制它。</li>
      <li>打开 Worker（nexkit）→ <b>Settings → Variables and Secrets</b> → Add：
        类型选 <b>Secret</b>，加 <code>CF_API_TOKEN</code>（刚复制的 Token）和 <code>CF_ACCOUNT_ID</code>（Account ID）。</li>
      <li>保存后等部署生效（或重新部署一次），回到这里刷新。</li>
    </ol>
  </div>`;
}
async function renderUsage(refresh = false) {
  const panel = $("#usagePanel");
  panel.innerHTML = `<header class="topbar"><div>
      <p class="eyebrow">CLOUDFLARE FREE TIER</p><h1>免费额度</h1>
      <p class="muted">你所有 Cloudflare 网站共用一份免费额度，这里看今日和本月用了多少</p></div>
      <button type="button" class="btn ghost" id="usageRefresh">↻ 刷新</button></header>
    <div id="usageBody"><p class="share-loading">正在查询 Cloudflare 用量…</p></div>`;
  $("#usageRefresh").onclick = () => renderUsage(true);
  const body = $("#usageBody");
  let d;
  try {
    d = await api("usage" + (refresh ? "?refresh=1" : ""));
  } catch (e) {
    body.innerHTML = `<div class="pan-card"><p class="error">${esc(e.message)}</p></div>`;
    return;
  }
  if (!d.configured) { body.innerHTML = usageSetupGuide(d.missing || []); return; }
  const mins = d.windows.resetInMinutes;
  const resetText = mins >= 60
    ? `${Math.floor(mins / 60)} 小时 ${mins % 60} 分` : `${mins} 分钟`;
  const errNotes = Object.entries(d.errors || {}).map(([k, v]) =>
    `<p class="usage-err">⚠ ${esc(k)} 查询失败：${esc(v)}（没用这个产品或 Token 没给对应权限时会出现，不影响其他项）</p>`).join("");
  const byScript = d.workers?.byScript || [];
  const maxScript = Math.max(1, ...byScript.map((r) => r.requests));
  const trend = d.workers?.trend || [];
  const maxTrend = Math.max(1, ...trend.map((r) => r.requests));
  body.innerHTML = `
    <p class="muted usage-meta">数据更新于 ${esc(new Date(d.generatedAt).toLocaleString("zh-CN"))}${d.cached ? "（5 分钟内缓存，点刷新可更新）" : ""} · Cloudflare 统计有几分钟延迟</p>
    ${errNotes}
    <div class="pan-split usage-split">
      <div class="pan-card"><h2>今日额度</h2>
        <p class="muted usage-note">每日额度在 UTC 0 点重置（北京时间早上 8 点），还剩约 ${resetText}重置</p>
        ${d.daily.length ? d.daily.map(usageBar).join("") : `<p class="muted">今日数据查询失败，见上方提示。</p>`}
      </div>
      <div class="pan-card"><h2>本月额度 <small class="muted">${esc(d.windows.monthLabel)}</small></h2>
        <p class="muted usage-note">R2（图床）按月算。注意：R2 超量会<b>开始扣费</b>，Workers / D1 / KV 超量是<b>报错停服</b>到重置，不扣费</p>
        ${d.monthly.length ? d.monthly.map(usageBar).join("") : `<p class="muted">本月数据查询失败，见上方提示。</p>`}
      </div>
    </div>
    <div class="pan-split usage-split">
      <div class="pan-card"><h2>今日每个 Worker 的请求</h2>
        <p class="muted usage-note">看哪个站最吃额度${d.workers ? ` · 合计 ${fmtCount(d.workers.total)} 次，错误 ${fmtCount(d.workers.errors)} 次` : ""}</p>
        ${byScript.length ? byScript.map((r) => `<div class="usage-script">
          <div class="usage-row-head"><span>${esc(r.name)}</span>
            <b>${fmtCount(r.requests)} 次 · ${r.share}%</b></div>
          <div class="usage-track small"><b class="usage-fill ok" style="width:${Math.max(1, r.requests / maxScript * 100)}%"></b></div>
        </div>`).join("") : `<p class="muted">今天还没有 Worker 请求记录。</p>`}
        ${trend.length ? `<h2 class="usage-trend-h">近 30 天 Workers 请求</h2>
        <div class="mini-bars">${trend.map((r) => `<div class="mini-bar-col" title="${esc(r.date)}：${fmtCount(r.requests)} 次">
          <div class="mini-bar-track"><b class="mini-bar-view" style="height:${Math.max(2, r.requests / maxTrend * 100)}%"></b></div>
          <span>${esc(r.date.slice(5))}</span></div>`).join("")}</div>` : ""}
      </div>
      <div class="pan-card"><h2>R2 存储桶（图床）</h2>
        <p class="muted usage-note">每个桶的占用和本月操作次数</p>
        ${d.r2Buckets?.length ? d.r2Buckets.map((b) => `<div class="usage-bucket">
          <div class="usage-row-head"><span>${esc(b.name)}</span><b>${fmtBytes(b.bytes)}</b></div>
          <div class="usage-row-sub">${fmtCount(b.objects)} 个文件 · 本月 A 类 ${fmtCount(b.classA)} 次 · B 类 ${fmtCount(b.classB)} 次</div>
        </div>`).join("") : `<p class="muted">没有查到 R2 存储桶（没开通 R2 或图床不在 R2 上）。</p>`}
      </div>
    </div>`;
}


/* ---------- 标签选择面板（多选下拉，选项按行排列） ---------- */
function setSelectedTags(tags) {
  state.selectedTags = [...new Set((tags || []).map((t) => String(t).trim()).filter(Boolean))];
  renderSelectedTags();
  renderTagOptions();
}
function renderSelectedTags() {
  const box = $("#tagSelected");
  if (!box) return;
  if (!state.selectedTags.length) {
    box.innerHTML = `<span class="tag-placeholder">点击选择标签，可多选</span>`;
    return;
  }
  const known = state.feishuTagOptions;
  box.innerHTML = state.selectedTags.map((t) => {
    const unknown = known && !known.includes(t);
    return `<span class="tag-chip selected${unknown ? " unknown" : ""}"` +
      (unknown ? ` title="飞书「标签」字段里没有这个选项，保存时会被跳过"` : "") +
      `>${esc(t)}<button type="button" class="tag-chip-x" data-tag-remove="${esc(t)}" aria-label="移除标签 ${esc(t)}">×</button></span>`;
  }).join("");
}
function renderTagOptions() {
  const box = $("#tagOptions");
  if (!box) return;
  const q = ($("#tagSearch")?.value || "").trim().toLowerCase();
  const opts = state.tagOptions.filter((t) => !q || t.toLowerCase().includes(q));
  // 已选中但不在飞书选项里的旧标签也列出来，方便取消
  const extra = state.selectedTags.filter((t) =>
    !state.tagOptions.includes(t) && (!q || t.toLowerCase().includes(q)));
  const all = [...opts, ...extra];
  box.innerHTML = all.length ? all.map((t) => {
    const on = state.selectedTags.includes(t);
    const unknown = state.feishuTagOptions && !state.feishuTagOptions.includes(t);
    return `<button type="button" class="tag-chip${on ? " selected" : ""}${unknown ? " unknown" : ""}" data-tag-toggle="${esc(t)}" aria-pressed="${on}">${on ? "✓ " : ""}${esc(t)}</button>`;
  }).join("") : `<p class="tag-empty">没有匹配的标签，输入后按回车可添加新标签</p>`;
}
function toggleTag(tag) {
  const i = state.selectedTags.indexOf(tag);
  if (i >= 0) state.selectedTags.splice(i, 1);
  else {
    if (state.selectedTags.length >= 30) { toast("最多选 30 个标签"); return; }
    state.selectedTags.push(tag);
  }
  state.formDirty = true;
  renderSelectedTags();
  renderTagOptions();
}
function openTagPanel() {
  $("#tagPanel").classList.remove("hidden");
  $("#tagPickerField").setAttribute("aria-expanded", "true");
  renderTagOptions();
}
function closeTagPanel() {
  const panel = $("#tagPanel");
  if (!panel || panel.classList.contains("hidden")) return;
  panel.classList.add("hidden");
  $("#tagPickerField").setAttribute("aria-expanded", "false");
}
function setupTagPicker() {
  const field = $("#tagPickerField");
  if (!field) return;
  field.addEventListener("click", (e) => {
    if (e.target.closest("[data-tag-remove]")) return; // × 单独处理
    $("#tagPanel").classList.contains("hidden") ? openTagPanel() : closeTagPanel();
  });
  $("#tagSelected").addEventListener("click", (e) => {
    const x = e.target.closest("[data-tag-remove]");
    if (!x) return;
    e.stopPropagation();
    toggleTag(x.dataset.tagRemove);
  });
  $("#tagOptions").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-tag-toggle]");
    if (chip) toggleTag(chip.dataset.tagToggle);
  });
  const search = $("#tagSearch");
  search.addEventListener("input", renderTagOptions);
  search.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault(); // 回车是添加标签，不是提交表单
    const value = search.value.trim().replace(/[,，、]+$/g, "").trim();
    if (!value) return;
    if (!state.selectedTags.includes(value)) toggleTag(value);
    search.value = "";
    renderTagOptions();
    if (state.feishuTagOptions && !state.feishuTagOptions.includes(value))
      toast(`新标签「${value}」不在飞书选项中，保存时会被跳过；请先在飞书「标签」字段添加该选项`, 6000);
  });
  // 点面板外关闭面板（不关闭弹窗）；Esc 先关面板再关弹窗
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#tagPicker")) closeTagPanel();
  });
  $("#resourceDialog").addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("#tagPanel").classList.contains("hidden")) {
      e.preventDefault();
      e.stopPropagation();
      closeTagPanel();
    }
  }, true);
}
setupTagPicker();

/* ---------- 弹窗滚动锁定：背景固定，只滚弹窗 ---------- */
let lockedScrollY = 0;
function lockBodyScroll() {
  const body = document.body;
  if (body.classList.contains("modal-open")) return;
  lockedScrollY = window.scrollY || document.documentElement.scrollTop || 0;
  const scrollbar = window.innerWidth - document.documentElement.clientWidth;
  if (scrollbar > 0) body.style.paddingRight = scrollbar + "px";
  // position:fixed 是最硬的锁：overflow:hidden 在部分浏览器里
  // 鼠标停在遮罩上滚轮仍会带动背景页（v2.2 实测）。
  body.style.top = -lockedScrollY + "px";
  document.documentElement.classList.add("modal-open");
  body.classList.add("modal-open");
}
function unlockBodyScroll() {
  if (document.querySelector("dialog.modal[open]")) return; // 还有弹窗开着
  const body = document.body;
  if (!body.classList.contains("modal-open")) return;
  body.classList.remove("modal-open");
  document.documentElement.classList.remove("modal-open");
  body.style.paddingRight = "";
  body.style.top = "";
  window.scrollTo(0, lockedScrollY);
}
/* 滚轮/触摸落在弹窗外（遮罩空白处）时直接拦截，不让它传到背景页；
   落在弹窗内容里正常滚动，overscroll-behavior 防止链式滚动。 */
function modalScrollGuard(e) {
  const open = document.querySelectorAll("dialog.modal[open]");
  const dlg = open[open.length - 1]; // 最上层弹窗（确认弹窗可叠在编辑弹窗上）
  if (!dlg) return;
  if (e.target === dlg || !dlg.contains(e.target)) e.preventDefault();
}
document.addEventListener("wheel", modalScrollGuard, { passive: false, capture: true });
document.addEventListener("touchmove", modalScrollGuard, { passive: false, capture: true });
function openModal(dlg) {
  lockBodyScroll();
  if (!dlg.open) dlg.showModal();
}

/* ---------- 弹窗：固定关闭按钮 / 点空白关闭 / Esc / 未保存确认 ---------- */
function setupDialogs() {
  for (const id of ["detailDialog", "shareDialog", "resourceDialog"]) {
    const dlg = document.getElementById(id);
    if (!dlg) continue;
    dlg.addEventListener("click", async (e) => {
      if (e.target !== dlg) return; // 只响应点在遮罩空白处
      if (id === "resourceDialog" && state.formDirty &&
          !await confirmModal({ title: "放弃修改", confirmText: "放弃并关闭", danger: true,
            message: "表单有未保存的修改，确定放弃并关闭吗？" })) return;
      dlg.close();
    });
    dlg.addEventListener("close", () => {
      if (id === "resourceDialog") closeTagPanel();
      unlockBodyScroll();
    });
    dlg.addEventListener("cancel", async (e) => {
      // Esc：编辑表单有未保存修改时先确认（自定义弹窗是异步的，先拦下原生关闭）
      if (id !== "resourceDialog" || !state.formDirty) return;
      e.preventDefault();
      if (await confirmModal({ title: "放弃修改", confirmText: "放弃并关闭", danger: true,
        message: "表单有未保存的修改，确定放弃并关闭吗？" })) dlg.close();
    });
  }
  const form = $("#resourceForm");
  form.addEventListener("input", () => { state.formDirty = true; });
  form.addEventListener("change", () => { state.formDirty = true; });
}
/* ---------- v3.0 premium: 主题 / 命令面板 / Tab 指示器 / 数字动画 ---------- */
const prefersReducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const btn = $("#themeToggle");
  if (btn) btn.setAttribute("aria-pressed", theme === "dark" ? "true" : "false");
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme === "dark" ? "#0b1120" : "#101827";
}
function toggleTheme() {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(next);
  try { localStorage.setItem("nexkit-theme", next); } catch { /* 隐私模式忽略 */ }
  moveTabIndicator();
}
/* KPI 数字滚动：首次从 0，之后从上次值滚到新值；同值不重播（筛选/搜索时不闪） */
function animateCountUp(el, target, { decimals = 0, suffix = "" } = {}) {
  if (!el || !Number.isFinite(target)) return;
  el.dataset.countup = target;
  const fmt = (v) => (decimals ? v.toFixed(decimals)
    : Math.round(v).toLocaleString()) + suffix;
  const from = el._cuVal ?? 0;
  el._cuVal = target;
  const token = (el._cuToken = (el._cuToken || 0) + 1);
  if (prefersReducedMotion() || from === target) { el.textContent = fmt(target); return; }
  const t0 = performance.now(), dur = 600;
  const frame = (now) => {
    if (el._cuToken !== token) return; // 已被更新的动画接管
    const t = Math.min(1, (now - t0) / dur);
    el.textContent = fmt(from + (target - from) * (1 - Math.pow(1 - t, 3)));
    if (t < 1) requestAnimationFrame(frame);
    else el.textContent = fmt(target); // 落点与真实值完全一致
  };
  requestAnimationFrame(frame);
}
function animateCountUps(scope) {
  (scope || document).querySelectorAll("[data-countup]").forEach((el) =>
    animateCountUp(el, parseFloat(el.dataset.countup), {
      decimals: Number(el.dataset.countupDecimals || 0),
      suffix: el.dataset.countupSuffix || "",
    }));
}
/* 趋势线描边入场（pathLength=1 归一化）；JS 设置 dash，失败时线仍可见 */
function animateChartLines(scope) {
  if (prefersReducedMotion()) return;
  (scope || document).querySelectorAll(".chart-line").forEach((path, i) => {
    path.style.strokeDasharray = "1";
    path.style.strokeDashoffset = "1";
    path.getBoundingClientRect(); // 强制回流，让 transition 生效
    path.style.transition = `stroke-dashoffset .9s ease ${i * 0.12}s`;
    path.style.strokeDashoffset = "0";
    path.addEventListener("transitionend", () => {
      path.style.strokeDasharray = ""; path.style.strokeDashoffset = "";
      path.style.transition = "";
    }, { once: true });
  });
}
/* 滑动 Tab 指示器：定位到 .menu-nav 内当前 active 项下方 */
function moveTabIndicator() {
  const nav = document.querySelector(".menu-nav");
  const ind = nav && nav.querySelector(".tab-indicator");
  const active = nav && nav.querySelector("[data-main-tab].active");
  if (!ind || !active || !active.offsetWidth) return; // 隐藏/未布局时跳过
  ind.style.width = active.offsetWidth + "px";
  ind.style.transform = `translateX(${active.offsetLeft}px)`;
}
/* ---------- 命令面板（Ctrl/Cmd+K） ---------- */
let cmdkItems = [], cmdkActive = 0;
function fuzzyScore(query, text) {
  const q = query.toLowerCase().replace(/\s+/g, "");
  const t = String(text || "").toLowerCase();
  if (!q) return 0;
  const at = t.indexOf(q);
  if (at >= 0) return 100 - at;
  let ti = 0, gaps = 0, last = -1;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    if (last >= 0) gaps += found - last - 1;
    last = found; ti = found + 1;
  }
  return Math.max(1, 60 - gaps);
}
function cmdkActions() {
  const go = (tab) => () => switchMainTab(tab);
  return [
    { group: "操作", icon: "＋", title: "新增资源", sub: "创建一条新资源",
      keywords: "add new create 新增 创建", run: () => $("#addBtn").click() },
    { group: "操作", icon: "⇅", title: "同步飞书资源", sub: "把飞书资源同步到分享系统",
      keywords: "sync feishu 同步 飞书", run: () => syncFeishu() },
    { group: "操作", icon: "↻", title: "刷新列表", sub: "重新读取飞书资源",
      keywords: "refresh reload 刷新 重新加载", run: () => $("#refreshBtn").click() },
    { group: "操作", icon: "▦", title: "资源管理", sub: "切换到资源管理",
      keywords: "resources 资源管理 首页", run: go("resources") },
    { group: "操作", icon: "🔗", title: "分享与统计", sub: "切换到分享与统计",
      keywords: "pan share stats 分享 统计 短链接", run: go("pan") },
    { group: "操作", icon: "⚙", title: "分享设置", sub: "切换到分享设置",
      keywords: "settings 分享设置 站点", run: go("settings") },
    { group: "操作", icon: "▥", title: "免费额度", sub: "切换到免费额度",
      keywords: "usage quota cloudflare 免费额度 用量", run: go("usage") },
    { group: "操作", icon: "◐", title: "切换深色模式", sub: "深色 / 浅色外观",
      keywords: "dark light theme 深色 浅色 主题 夜间", run: () => toggleTheme() },
  ];
}
function cmdkResourceItems() {
  const byId = new Map();
  for (const r of [...state.statsBase, ...state.resources]) byId.set(r.id, r);
  return [...byId.values()]
    .sort((a, b) => (b.updatedMs || 0) - (a.updatedMs || 0))
    .map((r) => ({
      group: "资源", icon: "▦", title: r.name || "未命名资源",
      sub: [r.resourceId, r.alias, r.category].filter(Boolean).join(" · ") || "资源",
      keywords: [r.name, r.resourceId, r.alias, r.legacyAlias, r.category,
        ...(r.tags || [])].join(" "),
      run: () => { if (state.mainTab !== "resources") switchMainTab("resources"); openDetail(r); },
    }));
}
function renderCmdk(query) {
  const scored = (items) => items
    .map((item) => ({ item, score: Math.max(
      fuzzyScore(query, item.title) * 2, fuzzyScore(query, item.keywords)) }))
    .filter((x) => x.score >= 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.item);
  cmdkItems = [...scored(cmdkResourceItems()).slice(0, 8), ...scored(cmdkActions())];
  cmdkActive = 0;
  const list = $("#cmdkList");
  if (!cmdkItems.length) {
    list.innerHTML = `<div class="cmdk-empty">没有找到匹配的资源或操作</div>`;
    return;
  }
  let group = "";
  list.innerHTML = cmdkItems.map((item, i) => {
    const head = item.group !== group
      ? `<div class="cmdk-group-label">${esc(item.group)}</div>` : "";
    group = item.group;
    return head + `<button type="button" class="cmdk-item${i === cmdkActive ? " active" : ""}"
      role="option" aria-selected="${i === cmdkActive}" data-cmdk-idx="${i}">
      <span class="cmdk-item-icon" aria-hidden="true">${esc(item.icon)}</span>
      <span class="cmdk-item-title">${esc(item.title)}</span>
      <span class="cmdk-item-sub">${esc(item.sub)}</span></button>`;
  }).join("");
}
function setCmdkActive(i) {
  if (!cmdkItems.length) return;
  cmdkActive = (i + cmdkItems.length) % cmdkItems.length;
  document.querySelectorAll(".cmdk-item").forEach((el) => {
    const on = Number(el.dataset.cmdkIdx) === cmdkActive;
    el.classList.toggle("active", on);
    el.setAttribute("aria-selected", on ? "true" : "false");
    if (on) el.scrollIntoView({ block: "nearest" });
  });
}
function runCmdkItem(i) {
  const item = cmdkItems[i];
  if (!item) return;
  $("#cmdkDialog").close();
  // 等 close 事件解锁滚动后再执行，动作里打开的弹窗能重新上锁
  setTimeout(() => item.run(), 0);
}
function openCmdk() {
  const dlg = $("#cmdkDialog"), input = $("#cmdkInput");
  input.value = "";
  renderCmdk("");
  openModal(dlg); // 复用现有滚动锁
  input.focus();
}
function setupCmdk() {
  const dlg = $("#cmdkDialog"), input = $("#cmdkInput"), list = $("#cmdkList");
  if (!dlg || !input || !list) return;
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (dlg.open) dlg.close();
      else if (!document.querySelector("dialog.modal[open]")) openCmdk();
    }
  });
  input.addEventListener("input", () => renderCmdk(input.value.trim()));
  dlg.addEventListener("keydown", (e) => {
    if (e.isComposing) return; // 中文输入法选词的回车/方向键不触发命令
    if (e.key === "ArrowDown") { e.preventDefault(); setCmdkActive(cmdkActive + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setCmdkActive(cmdkActive - 1); }
    else if (e.key === "Enter") { e.preventDefault(); runCmdkItem(cmdkActive); }
    // Esc 走 dialog 原生 cancel 关闭
  });
  list.addEventListener("mouseover", (e) => {
    const el = e.target.closest(".cmdk-item");
    if (el && Number(el.dataset.cmdkIdx) !== cmdkActive) setCmdkActive(Number(el.dataset.cmdkIdx));
  });
  list.addEventListener("click", (e) => {
    const el = e.target.closest(".cmdk-item");
    if (el) runCmdkItem(Number(el.dataset.cmdkIdx));
  });
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener("close", unlockBodyScroll);
}
function setupPremium() {
  applyTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
  const btn = $("#themeToggle");
  if (btn) btn.onclick = toggleTheme;
  setupCmdk();
  moveTabIndicator();
  window.addEventListener("resize", moveTabIndicator);
  window.addEventListener("load", moveTabIndicator);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(moveTabIndicator);
}

setupDialogs();
setupConfirmDialog();
setupPremium();

(async () => {
  try {
    await api("me");
    showApp(); readUrlState(); applyHashRoute(); await loadResources();
  } catch { location.href = "/admin/login"; }
})();
