// Feishu (Lark) Bitable client, carried over from NEXKIT v1.5
// (functions/api/[[path]].js) with the same field-type handling:
// 资源分类 single-select, 标签 multi-select, 网盘链接 hyperlink {link,text},
// 资源封面 attachment file_token, no extraction-code column.
// Credentials only ever come from Worker secrets; nothing is hard-coded.

export const FEISHU = 'https://open.feishu.cn/open-apis';

/* ---------- tenant token / app_token caches (module level) ---------- */
let tokenCache = { value: '', exp: 0 };
let appTokenCache = '';

export async function feishuToken(env) {
  if (tokenCache.value && Date.now() < tokenCache.exp) return tokenCache.value;
  const r = await fetch(`${FEISHU}/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ app_id: env.FEISHU_APP_ID, app_secret: env.FEISHU_APP_SECRET }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.code !== 0) throw new Error(d.msg || '获取飞书访问令牌失败');
  tokenCache = {
    value: d.tenant_access_token,
    exp: Date.now() + Math.max(60, (d.expire || 7200) - 300) * 1000,
  };
  return tokenCache.value;
}

const FEISHU_ERROR_ZH = [
  [/MultiSelectFieldConvFail/i, '标签里有飞书多选字段中不存在的选项'],
  [/SingleSelectFieldConvFail/i, '单选字段里有飞书中不存在的选项'],
  [/FieldConvFail|field.*convert/i, '有字段格式不符合飞书表格要求'],
  [/permission|forbidden|no permission/i, '飞书应用没有这张表格的权限，请把应用加为表格协作者（可编辑）'],
  [/not found|record.*not exist/i, '飞书里找不到这条记录，可能已被删除'],
  [/rate limit|too many/i, '飞书接口请求太频繁，请稍后再试'],
];

const FEISHU_CODE_ZH = {
  1254060: '文本字段格式不符合飞书表格要求',
  1254062: '单选字段里有飞书中不存在的选项',
  1254063: '标签里有飞书多选字段中不存在的选项',
};

/** Map raw Feishu errors to plain Chinese; raw msg + numeric code kept
 *  on err.feishuCode / err.feishuErrCode (msg alone is not reliable:
 *  it may be the English name or a Chinese description). */
export function feishuError(msg, status, code) {
  const raw = String(msg || '');
  const hit = FEISHU_ERROR_ZH.find(([re]) => re.test(raw));
  const err = new Error(FEISHU_CODE_ZH[code] || (hit ? hit[1]
    : (raw && !/^[A-Za-z]+$/.test(raw)
      ? raw : `飞书接口请求失败${status ? `（HTTP ${status}）` : ''}，请稍后重试`)));
  err.feishuCode = raw;
  err.feishuErrCode = Number(code) || 0;
  err.feishuStatus = status || 0;
  return err;
}

export async function feishuRequest(env, method, path, body) {
  const token = await feishuToken(env);
  const r = await fetch(`${FEISHU}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.code !== 0) throw feishuError(d.msg, r.status, d.code);
  return d.data || {};
}

export async function resolveBitableAppToken(env) {
  if (env.FEISHU_APP_TOKEN) return env.FEISHU_APP_TOKEN;
  if (appTokenCache) return appTokenCache;
  if (!env.FEISHU_WIKI_NODE_TOKEN) throw new Error('请配置 FEISHU_WIKI_NODE_TOKEN 或 FEISHU_APP_TOKEN');
  const token = await feishuToken(env);
  const q = new URLSearchParams({ token: env.FEISHU_WIKI_NODE_TOKEN });
  const r = await fetch(`${FEISHU}/wiki/v2/spaces/get_node?${q.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.code !== 0) throw new Error(d.msg || '无法通过 Wiki 节点解析多维表格 app_token');
  const node = d.data?.node || d.data;
  if (node?.obj_type !== 'bitable') throw new Error(`Wiki 节点类型不是 bitable（当前：${node?.obj_type || '未知'}）`);
  if (!node?.obj_token) throw new Error('Wiki 节点信息中没有 obj_token');
  appTokenCache = node.obj_token;
  return appTokenCache;
}

export async function basePath(env) {
  const appToken = await resolveBitableAppToken(env);
  return `/bitable/v1/apps/${encodeURIComponent(appToken)}/tables/${encodeURIComponent(env.FEISHU_TABLE_ID)}`;
}

export async function listAllRecords(env) {
  const items = [];
  let pageToken = '';
  const bp = await basePath(env);
  for (let i = 0; i < 100; i++) {
    const q = new URLSearchParams({ page_size: '500' });
    if (pageToken) q.set('page_token', pageToken);
    const d = await feishuRequest(env, 'GET', `${bp}/records?${q.toString()}`);
    items.push(...(d.items || []));
    if (!d.has_more) break;
    pageToken = d.page_token;
    if (!pageToken) break;
  }
  return items;
}

export async function getRecord(env, recordId) {
  const d = await feishuRequest(
    env, 'GET', `${await basePath(env)}/records/${encodeURIComponent(recordId)}`);
  return d.record || null;
}

/** Field names of the configured table (diagnostics; names only, no values). */
export async function fieldNames(env) {
  const d = await feishuRequest(env, 'GET', `${await basePath(env)}/fields?page_size=100`);
  return (d.items || []).map((f) => f.field_name).filter(Boolean);
}

export async function fieldOptions(env) {
  const d = await feishuRequest(env, 'GET', `${await basePath(env)}/fields?page_size=100`);
  const optionsOf = (name) => {
    const field = (d.items || []).find((f) => f.field_name === name);
    return (field?.property?.options || []).map((o) => o.name).filter(Boolean);
  };
  return {
    categories: optionsOf('资源分类'),
    tags: optionsOf('标签'),
    xhs: optionsOf('🍠小红书'),
    xianyu: optionsOf('🐟咸鱼'),
    twitter: optionsOf('✖︎ Twitter'),
    // v2.3: full field inventory (name + type + option names/ids) so
    // the save path can drop fields that don't exist in the table
    // (renamed emoji fields) instead of failing the whole write.
    fields: (d.items || []).map((f) => ({
      name: f.field_name,
      type: f.type,
      ui_type: f.ui_type || '',
      options: (f.property?.options || [])
        .map((o) => ({ name: o.name, id: o.id || '' })).filter((o) => o.name),
    })).filter((f) => f.name),
  };
}

/* ---------- write whitelist + type normalization (unchanged from v1.5) ---------- */
const FIELD_TYPES = {
  '资源编号': { type: 'text', max: 40 },
  '资源名称': { type: 'text', max: 200 },
  '资源简介': { type: 'text', max: 3000 },
  '网盘链接状态': { type: 'text', max: 200 },
  '资源分类': { type: 'single', max: 100 },
  '🍠小红书': { type: 'single', max: 50 },
  '🐟咸鱼': { type: 'single', max: 50 },
  '✖︎ Twitter': { type: 'single', max: 50 },
  '标签': { type: 'multi', max: 50, maxItems: 30 },
  '夸克网盘链接': { type: 'url' },
  '百度网盘链接': { type: 'url' },
};

export function sanitizeFields(body, { requireCore = false } = {}) {
  if (!body || !body.fields || typeof body.fields !== 'object' || Array.isArray(body.fields))
    throw new Error('缺少 fields 字段');
  const out = {};
  for (const [key, value] of Object.entries(body.fields)) {
    const spec = FIELD_TYPES[key];
    if (!spec) throw new Error(`不允许写入字段：${key}`);
    if (spec.type === 'text' || spec.type === 'single') {
      const s = value == null ? '' : String(value).trim();
      if (s.length > spec.max) throw new Error(`${key} 超过 ${spec.max} 字`);
      out[key] = spec.type === 'single' && s === '' ? null : s;
    } else if (spec.type === 'multi') {
      const arr = Array.isArray(value)
        ? value.map((v) => String(v).trim()).filter(Boolean)
        : String(value || '').split(/[,，、]/).map((v) => v.trim()).filter(Boolean);
      if (arr.length > spec.maxItems) throw new Error(`${key} 最多 ${spec.maxItems} 个`);
      if (arr.some((v) => v.length > spec.max)) throw new Error(`${key} 单个标签超过 ${spec.max} 字`);
      out[key] = [...new Set(arr)];
    } else if (spec.type === 'url') {
      const link = typeof value === 'string'
        ? value.trim()
        : value && typeof value === 'object' ? String(value.link || '').trim() : '';
      if (!link) { out[key] = null; continue; }
      if (!/^https?:\/\//i.test(link) || link.length > 2000)
        throw new Error(`${key} 必须是 http/https 链接`);
      out[key] = { link, text: link };
    }
  }
  if (requireCore && (!out['资源编号'] || !out['资源名称']))
    throw new Error('资源编号和资源名称为必填项');
  return out;
}

/* ---------- field value normalizers (mirror the frontend) ---------- */
export function textVal(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.map(textVal).filter(Boolean).join('');
  if (typeof v === 'object') return v.text || v.name || '';
  return '';
}

export function linkVal(v) {
  if (!v) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return linkVal(v[0]);
  if (typeof v === 'object') return v.link || v.url || '';
  return '';
}

export function tagsVal(v) {
  if (!v) return [];
  if (Array.isArray(v)) return v.map(textVal).map((s) => s.trim()).filter(Boolean);
  return String(v).split(/[,，、]/).map((s) => s.trim()).filter(Boolean);
}

export function coverInfo(value) {
  if (!value) return null;
  if (typeof value === 'string')
    return /^https?:\/\//i.test(value) ? { url: value } : null;
  const x = Array.isArray(value) ? value[0] : value;
  if (!x) return null;
  if (x.file_token) {
    let extra = '';
    try { if (x.url) extra = new URL(x.url).searchParams.get('extra') || ''; } catch {}
    return { token: x.file_token, extra };
  }
  const url = x.url || x.tmp_url || x.download_url;
  return url ? { url } : null;
}

/** Normalize one Bitable record into the shape the sync layer consumes. */
export function recordData(env, record) {
  const f = record?.fields || {};
  const archiveField = env.FEISHU_ARCHIVE_FIELD || '';
  const cover = coverInfo(f['资源封面']);
  return {
    recordId: record?.record_id || '',
    code: textVal(f['资源编号']).trim(),
    title: textVal(f['资源名称']).trim(),
    description: textVal(f['资源简介']),
    category: textVal(f['资源分类']),
    tags: tagsVal(f['标签']),
    quark: linkVal(f['夸克网盘链接']).trim(),
    baidu: linkVal(f['百度网盘链接']).trim(),
    linkStatus: textVal(f['网盘链接状态']),
    xhs: textVal(f['🍠小红书']),
    xianyu: textVal(f['🐟咸鱼']),
    twitter: textVal(f['✖︎ Twitter']),
    coverToken: cover?.token || '',
    coverExtra: cover?.extra || '',
    coverUrl: cover?.url || '',
    archived: Boolean(archiveField && f[archiveField] === '已归档'),
  };
}

/* ---------- cover attachment proxy / upload ---------- */
export async function downloadCover(env, fileToken, extra = '', width = 0) {
  let url = `${FEISHU}/drive/v1/medias/${encodeURIComponent(fileToken)}/download`;
  if (extra) url += `?extra=${encodeURIComponent(extra)}`;
  const token = await feishuToken(env);
  const init = { headers: { Authorization: `Bearer ${token}` } };
  // Opportunistic edge resize: covers are often multi-MB PNGs shown at
  // ~600px (share page) / ~400px (admin grid). cf.image only takes
  // effect when Image Transformations are enabled on the zone
  // (dashboard → Images → Transformations); when disabled Cloudflare
  // ignores it and returns the original, and coverResponse falls back
  // to a plain fetch if the transformed response is not an image.
  if (width) init.cf = { image: { width, quality: 82, format: 'auto', fit: 'scale-down' } };
  return fetch(url, init);
}

export async function looksLikeImage(file) {
  const buf = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const hex = [...buf].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (hex.startsWith('ffd8ff')) return 'image/jpeg';
  if (hex.startsWith('89504e47')) return 'image/png';
  if (hex.startsWith('47494638')) return 'image/gif';
  if (hex.startsWith('52494646') && hex.slice(16, 24) === '57454250') return 'image/webp';
  return '';
}

export async function uploadCover(env, file) {
  const token = await feishuToken(env);
  const form = new FormData();
  form.set('file_name', file.name || 'nexkit-cover');
  form.set('parent_type', 'bitable_image');
  form.set('parent_node', await resolveBitableAppToken(env));
  form.set('size', String(file.size));
  form.set('file', file, file.name || 'nexkit-cover');
  const res = await fetch(`${FEISHU}/drive/v1/medias/upload_all`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.code !== 0) throw new Error(data.msg || '飞书封面上传失败');
  const fileToken = data.data?.file_token;
  if (!fileToken) throw new Error('飞书上传成功响应中没有 file_token');
  return fileToken;
}

/**
 * Cover image response with edge + browser caching.
 * Why covers were slow: every view proxied the original attachment from
 * Feishu (token check + download of the full-size image). The tenant
 * token is already cached in module memory (feishuToken above); now the
 * image bytes are cached in the Cloudflare Cache API keyed by file_token
 * (token changes when the cover changes, so stale covers can't stick),
 * and browsers/CDN get a day-long Cache-Control with
 * stale-while-revalidate. First view still fetches from Feishu once.
 */
export async function coverResponse(env, fileToken, extra = '', ctx = null,
                                    { publicCache = false, width = 0 } = {}) {
  const cacheControl = publicCache
    ? 'public, max-age=86400, stale-while-revalidate=604800, immutable'
    : 'private, max-age=86400, stale-while-revalidate=604800';
  const cache = globalThis.caches?.default || null;
  const cacheKey = new Request(
    `https://cover-cache.nexkit.internal/${encodeURIComponent(fileToken)}` +
    `?w=${width || 0}` + (extra ? `&e=${encodeURIComponent(extra)}` : ''));
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const headers = new Headers(hit.headers);
        headers.set('Cache-Control', cacheControl);
        headers.set('X-Cover-Cache', 'HIT');
        return new Response(hit.body, { status: 200, headers });
      }
    } catch { /* cache unavailable: fall through to Feishu */ }
  }
  let upstream = await downloadCover(env, fileToken, extra, width);
  const upstreamType = upstream.headers.get('Content-Type') || '';
  if (width && (!upstream.ok || !upstreamType.startsWith('image/')))
    upstream = await downloadCover(env, fileToken, extra); // resize unavailable: original
  if (!upstream.ok) return upstream;
  const headers = new Headers();
  headers.set('Content-Type',
    upstream.headers.get('Content-Type') || 'image/jpeg');
  headers.set('Cache-Control', cacheControl);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('ETag', `"${fileToken}-w${width || 0}"`);
  headers.set('X-Cover-Cache', 'MISS');
  const body = await upstream.arrayBuffer();
  const res = new Response(body, { status: 200, headers });
  if (cache) {
    const put = cache.put(cacheKey, res.clone()).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(put); else await put;
  }
  return res;
}
