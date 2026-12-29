// /api/* — Feishu CRUD with the exact endpoints/shapes the existing
// NEXKIT frontend expects, plus merged sync/share endpoints.
// Auth is the unified Pan session cookie (one login for everything).
// After every Feishu write we best-effort sync that record into D1;
// a sync failure never rolls back the Feishu write, it is reported
// back as `sync_warning`.

import { json, authorized, adminPassword } from './common.js';
import { createSessionCookie, clearSessionCookie, equal } from './login.js';
import {
  basePath, feishuRequest, listAllRecords, fieldOptions, fieldNames,
  recordData, sanitizeFields, coverResponse, looksLikeImage, uploadCover,
} from './feishu.js';
import { syncAll, syncOneByRecordId, ensureShare } from './sync.js';
import { first, query, migrateRandomPrimaries } from './data.js';
import { panApi } from './pan-api.js';
import { usageApi } from './usage.js';

const MERGE_COLUMNS = [
  'code', 'feishu_record_id', 'category', 'tags', 'description',
  'cover_file_token', 'cover_extra', 'publish_xhs', 'publish_xianyu',
  'publish_twitter', 'link_status', 'synced_at',
];

/**
 * GET /api/diagnostics — booleans/counts only, never secret values.
 * Every probe is isolated so the response is always JSON, even when
 * Feishu config or the D1 migration is broken (the two failure modes
 * behind "0 resources" / sync errors).
 */
async function diagnostics(env) {
  const out = {
    ok: true,
    version: '2.2.0',
    env: {
      FEISHU_APP_ID: Boolean(env.FEISHU_APP_ID),
      FEISHU_APP_SECRET: Boolean(env.FEISHU_APP_SECRET),
      FEISHU_APP_TOKEN: Boolean(env.FEISHU_APP_TOKEN),
      FEISHU_WIKI_NODE_TOKEN: Boolean(env.FEISHU_WIKI_NODE_TOKEN),
      FEISHU_TABLE_ID: Boolean(env.FEISHU_TABLE_ID),
      FEISHU_ARCHIVE_FIELD: Boolean(env.FEISHU_ARCHIVE_FIELD),
      ADMIN_PASSWORD: Boolean(env.ADMIN_PASSWORD),
      NEXKIT_PASSWORD: Boolean(env.NEXKIT_PASSWORD),
      VISITOR_SECRET: Boolean(env.VISITOR_SECRET),
      CF_API_TOKEN: Boolean(env.CF_API_TOKEN),
      CF_ACCOUNT_ID: Boolean(env.CF_ACCOUNT_ID),
    },
    archiveField: env.FEISHU_ARCHIVE_FIELD || '',
    feishu: {},
    d1: {},
  };
  try {
    const records = await listAllRecords(env);
    const rows = records.map((r) => recordData(env, r));
    out.feishu.total = rows.length;
    out.feishu.archived = rows.filter((r) => r.archived).length;
    out.feishu.withCode = rows.filter((r) => r.code).length;
    out.feishu.withTitle = rows.filter((r) => r.title).length;
    out.feishu.withQuark = rows.filter((r) => r.quark).length;
    out.feishu.withBaidu = rows.filter((r) => r.baidu).length;
    out.feishu.withCategory = rows.filter((r) => r.category).length;
  } catch (e) {
    out.feishu.error = e.message || String(e);
  }
  try {
    const names = await fieldNames(env);
    out.feishu.fields = names;
    out.feishu.categoryFieldPresent = names.includes('资源分类');
    out.feishu.archiveFieldPresent = out.archiveField
      ? names.includes(out.archiveField) : false;
  } catch (e) {
    out.feishu.fieldsError = e.message || String(e);
  }
  try {
    const total = await first(env, 'SELECT COUNT(*) n FROM resources');
    out.d1.resources = total?.n ?? 0;
  } catch (e) {
    out.d1.resourcesError = e.message || String(e);
  }
  try {
    const synced = await first(
      env, "SELECT COUNT(*) n FROM resources WHERE feishu_record_id<>''");
    out.d1.syncedResources = synced?.n ?? 0;
  } catch (e) {
    out.d1.syncedError = e.message || String(e);
  }
  try {
    const cols = await query(env, 'PRAGMA table_info(resources)');
    const present = new Set(cols.map((c) => c.name));
    out.d1.mergeColumns = Object.fromEntries(
      MERGE_COLUMNS.map((c) => [c, present.has(c)]));
    out.d1.migrationMergeApplied = MERGE_COLUMNS.every((c) => present.has(c));
  } catch (e) {
    out.d1.columnsError = e.message || String(e);
  }
  try {
    const tables = await query(
      env, "SELECT name FROM sqlite_master WHERE type='table'");
    const names = new Set(tables.map((t) => t.name));
    out.d1.siteSettingsPresent = names.has('site_settings');
    out.d1.aliasHistoryPresent = names.has('alias_history');
    out.d1.resourceLinksPresent = names.has('resource_links');
    out.d1.resourceAliasesPresent = names.has('resource_aliases');
  } catch (e) {
    out.d1.tablesError = e.message || String(e);
  }
  return out;
}

async function readJson(req) {
  try { return await req.json(); } catch { return {}; }
}

function originAllowed(req) {
  const origin = req.headers.get('Origin');
  return !origin || origin === new URL(req.url).origin;
}


/**
 * Write a record to Feishu, surviving select values Feishu doesn't know.
 *
 * Root cause of "修改无法保存" (v2.2): the v1.4 path only retried after
 * a MultiSelectFieldConvFail, matching on the English msg text and
 * re-sending the filtered tags (possibly an empty array, which Feishu
 * also rejects) — so the retry failed with the same error and the whole
 * edit was lost. Now we pre-validate every select field against the
 * table's real options BEFORE writing:
 *   - unknown 标签 are dropped (listed in the warning),
 *   - unknown 资源分类 / publish status become empty (未分类/未设置),
 * and if Feishu still rejects a select conversion (options changed
 * under us, meta unavailable), we fall back progressively: filtered
 * values -> select fields nulled -> select fields omitted. The rest of
 * the edit always saves; only a non-select Feishu error fails the save,
 * surfaced in Chinese with the field named.
 */
const SELECT_FIELDS = [
  ['资源分类', 'categories', '分类'],
  ['🍠小红书', 'xhs', '小红书发布状态'],
  ['🐟咸鱼', 'xianyu', '闲鱼发布状态'],
  ['✖︎ Twitter', 'twitter', 'Twitter 发布状态'],
];

function isSelectConvFail(e) {
  return e?.feishuErrCode === 1254062 || e?.feishuErrCode === 1254063 ||
    /MultiSelectFieldConvFail|SingleSelectFieldConvFail/i
      .test(e?.feishuCode || e?.message || '');
}

async function writeRecord(env, method, path, fields) {
  const warnings = [];
  let out = { ...fields };
  let meta = null;
  try { meta = await fieldOptions(env); } catch { /* fallbacks below */ }
  if (meta) {
    const tags = out['标签'];
    if (Array.isArray(tags) && meta.tags?.length) {
      const dropped = tags.filter((t) => !meta.tags.includes(t));
      if (dropped.length) {
        out['标签'] = tags.filter((t) => meta.tags.includes(t));
        warnings.push(
          `标签「${dropped.join('、')}」不在飞书「标签」多选选项中，未能写入。` +
          '请先在飞书表格的「标签」字段里添加这些选项，再编辑这条资源补上。');
      }
    }
    for (const [field, key, label] of SELECT_FIELDS) {
      const value = out[field];
      if (value && meta[key]?.length && !meta[key].includes(value)) {
        warnings.push(
          `${label}「${value}」不在飞书「${field}」选项中，已按未设置保存。` +
          `请先在飞书表格的「${field}」字段里添加该选项。`);
        out[field] = null;
      }
    }
  }
  // Feishu rejects an empty array for multi-select; null clears it.
  if (Array.isArray(out['标签']) && !out['标签'].length) out['标签'] = null;
  try {
    const data = await feishuRequest(env, method, path, { fields: out });
    return { data, warning: warnings.length ? '已保存，但' + warnings.join('；') : '' };
  } catch (e) {
    if (!isSelectConvFail(e)) throw e;
    // Options changed between meta read and write (or meta unavailable):
    // strip select values so the rest of the edit still lands.
    const nulled = { ...out, '标签': null };
    for (const [field] of SELECT_FIELDS) if (field in nulled) nulled[field] = null;
    try {
      const data = await feishuRequest(env, method, path, { fields: nulled });
      return { data, warning: '已保存，但标签/分类/发布状态中有飞书选项不存在的值，' +
        '这几项已清空保存；请在飞书表格里确认选项后再编辑补上。' +
        (warnings.length ? '（' + warnings.join('；') + '）' : '') };
    } catch (e2) {
      if (!isSelectConvFail(e2)) throw e2;
      const omitted = { ...out };
      delete omitted['标签'];
      for (const [field] of SELECT_FIELDS) delete omitted[field];
      const data = await feishuRequest(env, method, path, { fields: omitted });
      return { data, warning: '已保存，但标签/分类/发布状态未能写入飞书' +
        '（选项与表格不一致），其余内容已保存；请检查飞书字段选项后重新编辑。' };
    }
  }
}

export async function apiHandler(req, env, url, ctx = null) {
  const path = url.pathname.replace(/^\/api\/?/, '');
  const method = req.method;
  if (!originAllowed(req) && method !== 'GET')
    return json({ error: '请求来源校验失败' }, 403);

  /* ----- unified login (JSON variant of /admin/login) ----- */
  if (path === 'login' && method === 'POST') {
    if (!adminPassword(env)) return json({ error: '管理员密码尚未配置' }, 503);
    if (env.LOGIN_LIMITER) {
      const result = await env.LOGIN_LIMITER.limit({
        key: req.headers.get('CF-Connecting-IP') || 'unknown',
      });
      if (!result.success) return json({ error: '尝试次数过多，请稍后重试' }, 429);
    }
    const body = await readJson(req);
    if (!await equal(String(body.password || ''), adminPassword(env)))
      return json({ error: '密码不正确' }, 401);
    return json({ ok: true }, 200, {
      'Set-Cookie': await createSessionCookie(env, Boolean(body.remember)),
    });
  }
  if (path === 'logout' && method === 'POST')
    return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie() });
  if (path === 'me' && method === 'GET')
    return await authorized(req, env)
      ? json({ authenticated: true })
      : json({ error: '未登录' }, 401);

  if (!await authorized(req, env))
    return json({ error: '登录已过期，请重新登录' }, 401);

  /* ----- merged endpoints ----- */
  if (path === 'diagnostics' && method === 'GET') {
    try {
      return json(await diagnostics(env));
    } catch (e) {
      return json({ ok: false, error: e.message || '诊断失败' }, 500);
    }
  }
  if (path === 'sync' && method === 'POST') {
    try {
      const summary = await syncAll(env);
      return json({ ok: true, ...summary });
    } catch (e) {
      return json({ error: e.message || '同步失败' }, 502);
    }
  }
  if (path === 'share' && method === 'POST') {
    try {
      const body = await readJson(req);
      const result = await ensureShare(env, url.origin, {
        record_id: String(body.record_id || ''),
        code: String(body.code || ''),
      });
      return json(result);
    } catch (e) {
      return json({ error: e.message || '生成分享链接失败' }, 502);
    }
  }

  /* ----- Cloudflare free-tier usage dashboard ----- */
  if (path === 'usage' && method === 'GET')
    return usageApi(req, env, url);

  /* ----- single-page admin: share/stats/settings JSON API ----- */
  if (path === 'pan' || path.startsWith('pan/'))
    return panApi(req, env, url, readJson);

  /* ----- admin cover proxy (browser never sees Feishu credentials) ----- */
  const coverMatch = path.match(/^covers\/([A-Za-z0-9_-]+)$/);
  if (coverMatch && method === 'GET') {
    try {
      const extra = url.searchParams.get('extra') || '';
      if (extra.length > 4000) return json({ error: '附件权限参数过长' }, 400);
      const w = [480, 800].includes(+url.searchParams.get('w')) ? +url.searchParams.get('w') : 0;
      const res = await coverResponse(env, coverMatch[1], extra, ctx, { width: w });
      if (!res.ok)
        return json({ error: `飞书封面读取失败（HTTP ${res.status}）` }, res.status);
      return res;
    } catch (e) {
      return json({ error: e.message || '封面读取失败' }, 502);
    }
  }

  try {
    if (path === 'meta' && method === 'GET')
      return json(await fieldOptions(env));

    if (path === 'resources' && method === 'GET') {
      const records = await listAllRecords(env);
      const archiveField = env.FEISHU_ARCHIVE_FIELD || '';
      const wantArchived = url.searchParams.get('archived') === '1';
      let items = records;
      if (archiveField) {
        items = records.filter((r) => {
          const archived = r.fields?.[archiveField] === '已归档';
          return wantArchived ? archived : !archived;
        });
      } else if (wantArchived) items = [];
      // v1.7: attach each resource's generic short link + open counts so
      // cards can show 短链接 / 访问 N · 打开 N without extra requests.
      // One joined query: resources + generic alias + one grouped
      // events_v3 aggregate (no N+1). Best-effort: if D1 share tables
      // are missing the Feishu list still loads, cards just show
      // 「未生成短链」.
      const share = {};
      const shareByCode = {};
      // v1.8: rotate code-based primaries to random codes (code stays
      // as legacy alias). Idempotent; no-op after the first pass.
      await migrateRandomPrimaries(env).catch(() => {});
      try {
        const rows = await query(env, `
          SELECT r.id d1_id, r.feishu_record_id, r.code, a.alias,
            (SELECT alias FROM alias_history h
              WHERE h.resource_id=r.id AND h.channel=''
              ORDER BY (h.alias=r.code) DESC LIMIT 1) legacy_alias,
            COALESCE(s.views,0) views, COALESCE(s.opens,0) opens,
            COALESCE(s.quark_opens,0) quark_opens,
            COALESCE(s.baidu_opens,0) baidu_opens,
            COALESCE(s.copies,0) copies,
            COALESCE(s.today_views,0) today_views,
            COALESCE(s.today_opens,0) today_opens,
            s.last_open_at
          FROM resources r
          LEFT JOIN resource_aliases a
            ON a.resource_id=r.id AND a.channel=''
          LEFT JOIN (
            SELECT resource_id,
              SUM(kind='view') views,
              SUM(kind='open') opens,
              SUM(kind='open' AND platform='quark') quark_opens,
              SUM(kind='open' AND platform='baidu') baidu_opens,
              SUM(kind='copy') copies,
              SUM(kind='view' AND date(created,'+8 hours')=date('now','+8 hours')) today_views,
              SUM(kind='open' AND date(created,'+8 hours')=date('now','+8 hours')) today_opens,
              MAX(CASE WHEN kind='open'
                THEN datetime(created,'+8 hours') END) last_open_at
            FROM events_v3 GROUP BY resource_id
          ) s ON s.resource_id=r.id
          WHERE r.deleted_at IS NULL`);
        for (const row of rows) {
          const info = {
            d1Id: row.d1_id || '',
            alias: row.alias || '',
            shortUrl: row.alias ? `${url.origin}/r/${row.alias}` : '',
            legacyAlias: row.legacy_alias || '',
            legacyUrl: row.legacy_alias ? `${url.origin}/r/${row.legacy_alias}` : '',
            views: row.views || 0,
            opens: row.opens || 0,
            quarkOpens: row.quark_opens || 0,
            baiduOpens: row.baidu_opens || 0,
            copies: row.copies || 0,
            todayViews: row.today_views || 0,
            todayOpens: row.today_opens || 0,
            lastOpenAt: row.last_open_at || '',
          };
          if (row.feishu_record_id) share[row.feishu_record_id] = info;
          if (row.code) shareByCode[row.code] = info;
        }
      } catch { /* share info is decorative; never block the list */ }
      return json({ items, share, shareByCode });
    }

    if (path === 'resources' && method === 'POST') {
      const fields = sanitizeFields(await readJson(req), { requireCore: true });
      const { data: d, warning } = await writeRecord(
        env, 'POST', `${await basePath(env)}/records`, fields);
      const record = d.record || null;
      const sync_warning = [warning, record?.record_id
        ? await syncOneByRecordId(env, record.record_id) : '']
        .filter(Boolean).join('；');
      return json({ record, ...(sync_warning ? { sync_warning } : {}) }, 201);
    }

    const coverAction = path.match(/^resources\/([^/]+)\/cover$/);
    if (coverAction) {
      const recordId = decodeURIComponent(coverAction[1]);
      if (method === 'POST') {
        const form = await req.formData();
        const file = form.get('file');
        if (!file || typeof file.arrayBuffer !== 'function')
          return json({ error: '请选择一张图片' }, 400);
        if (file.size <= 0) return json({ error: '图片文件为空' }, 400);
        if (file.size > 20 * 1024 * 1024)
          return json({ error: '单张图片不能超过 20 MB；更大的文件需要分片上传' }, 413);
        if (!await looksLikeImage(file))
          return json({ error: '仅支持 JPG、PNG、WebP、GIF 图片' }, 415);
        const fileToken = await uploadCover(env, file);
        await feishuRequest(env, 'PUT',
          `${await basePath(env)}/records/${encodeURIComponent(recordId)}`,
          { fields: { '资源封面': [{ file_token: fileToken }] } });
        const sync_warning = await syncOneByRecordId(env, recordId);
        return json({ ok: true, file_token: fileToken,
          ...(sync_warning ? { sync_warning } : {}) });
      }
      if (method === 'DELETE') {
        await feishuRequest(env, 'PUT',
          `${await basePath(env)}/records/${encodeURIComponent(recordId)}`,
          { fields: { '资源封面': [] } });
        const sync_warning = await syncOneByRecordId(env, recordId);
        return json({ ok: true, cleared: true,
          ...(sync_warning ? { sync_warning } : {}) });
      }
    }

    const restoreAction = path.match(/^resources\/([^/]+)\/restore$/);
    if (restoreAction && method === 'POST') {
      const archiveField = env.FEISHU_ARCHIVE_FIELD;
      if (!archiveField) return json({ error: '未配置 FEISHU_ARCHIVE_FIELD，无法恢复归档' }, 409);
      const recordId = decodeURIComponent(restoreAction[1]);
      await feishuRequest(env, 'PUT',
        `${await basePath(env)}/records/${encodeURIComponent(recordId)}`,
        { fields: { [archiveField]: '' } });
      const sync_warning = await syncOneByRecordId(env, recordId);
      return json({ ok: true, restored: true,
        ...(sync_warning ? { sync_warning } : {}) });
    }

    const match = path.match(/^resources\/([^/]+)$/);
    if (match) {
      const recordId = decodeURIComponent(match[1]);
      if (method === 'PUT') {
        const fields = sanitizeFields(await readJson(req));
        const { data: d, warning } = await writeRecord(env, 'PUT',
          `${await basePath(env)}/records/${encodeURIComponent(recordId)}`, fields);
        const sync_warning = [warning, await syncOneByRecordId(env, recordId)]
          .filter(Boolean).join('；');
        return json({ record: d.record || null,
          ...(sync_warning ? { sync_warning } : {}) });
      }
      if (method === 'DELETE') {
        const archiveField = env.FEISHU_ARCHIVE_FIELD;
        if (!archiveField)
          return json({
            error: '为防止误删，请先在飞书表格新增一个文本字段（例如 NEXKIT状态），并在 Worker 配置 FEISHU_ARCHIVE_FIELD 后再使用归档功能。',
          }, 409);
        await feishuRequest(env, 'PUT',
          `${await basePath(env)}/records/${encodeURIComponent(recordId)}`,
          { fields: { [archiveField]: '已归档' } });
        const sync_warning = await syncOneByRecordId(env, recordId);
        return json({ ok: true, archived: true,
          ...(sync_warning ? { sync_warning } : {}) });
      }
    }
    return json({ error: '接口不存在' }, 404);
  } catch (e) {
    return json({ error: e.message || '服务器内部错误' }, 502);
  }
}
