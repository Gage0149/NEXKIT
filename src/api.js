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
    version: '3.0.0',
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
 * Write a record to Feishu, surviving ANY field Feishu rejects.
 *
 * v2.2 pre-validated select options and retried with selects nulled /
 * omitted, yet Carter still saw 「标签里有飞书多选字段中不存在的选项」
 * and nothing changed in Feishu. Audit findings (v2.3):
 *   - The retry only triggered on select-conversion errors and only
 *     ever dropped select fields. If another field is also rejected
 *     （网盘链接状态 if it is really a single-select, hyperlink format,
 *     资源编号 if it is formula/auto-number, a renamed emoji field…),
 *     every attempt fails and the whole edit is lost.
 *   - Nulling a select can itself be rejected; omitting preserves the
 *     old Feishu value and is safer.
 *   - Publish-status values carry emoji (🟢已发布） while the table
 *     option may be plain 已发布 (or vice versa); exact matching then
 *     needlessly clears them. Option matching now normalizes emoji /
 *     whitespace and writes back the table's exact option name.
 *
 * Strategy: pre-validate against real table meta (drop fields that do
 * not exist in the table, drop/map unknown options), then attempt the
 * full write; on ANY Feishu field error, progressively bisect/drop
 * optional field groups — 标签 → 发布状态 → 资源分类 → 网盘链接状态 →
 * 封面 — then hyperlink format variants ({link,text} → {link} → plain
 * string), then drop 资源编号 / 资源简介， ending with a core-only
 * write （名称 + 网盘链接）. The core edit therefore lands unless
 * Feishu itself is unreachable / permission-denied. Every skipped
 * field and the Feishu error code/msg are reported to the UI; a save
 * is never silently lost.
 */
const SELECT_FIELDS = [
  ['资源分类', 'categories', '分类'],
  ['🍠小红书', 'xhs', '小红书发布状态'],
  ['🐟咸鱼', 'xianyu', '闲鱼发布状态'],
  ['✖︎ Twitter', 'twitter', 'Twitter 发布状态'],
];
const FIELD_LABELS = {
  '资源编号': '资源编号', '资源名称': '资源名称', '资源简介': '资源简介',
  '资源分类': '分类', '标签': '标签', '夸克网盘链接': '夸克网盘链接',
  '百度网盘链接': '百度网盘链接', '网盘链接状态': '网盘链接状态',
  '资源封面': '封面', '🍠小红书': '小红书发布状态',
  '🐟咸鱼': '闲鱼发布状态', '✖︎ Twitter': 'Twitter 发布状态',
};
// Optional groups dropped cumulatively, in this order, when Feishu
// rejects a write. Core fields （编号/名称/简介/双盘链接） are only
// touched by the format-variant / last-resort attempts below.
const DROP_GROUPS = [
  ['标签'],
  ['🍠小红书', '🐟咸鱼', '✖︎ Twitter'],
  ['资源分类'],
  ['网盘链接状态'],
  ['资源封面'],
];

/** Normalize an option name for matching: strip emoji/symbols/spaces. */
function normOption(v) {
  return String(v || '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F\s]/gu, '')
    .toLowerCase();
}
/** Return the table's exact option name matching `value`, or ''. */
function matchOption(options, value) {
  if (!value || !options?.length) return '';
  if (options.includes(value)) return value;
  const n = normOption(value);
  return options.find((o) => normOption(o) === n) || '';
}

/** Errors no field-dropping can fix: fail fast with a clear message. */
function isFatalFeishuError(e) {
  const raw = `${e?.feishuCode || ''} ${e?.message || ''}`;
  return /permission|forbidden|unauthorized|invalid.*token|token.*invalid|not exist|record.*not found|rate limit|too many/i
    .test(raw);
}

async function writeRecord(env, method, path, fields) {
  const skipped = [];   // human labels of fields/values not written
  const notes = [];     // detailed Chinese notes for the UI
  let out = { ...fields };
  let meta = null;
  let metaError = null;
  try { meta = await fieldOptions(env); } catch (e) { metaError = e; }
  if (meta) {
    // Drop fields that do not exist in the table at all (renamed
    // emoji fields are the classic case) instead of failing the write.
    // Only trust the inventory if it looks complete (contains the
    // core title field); a partial list must not drop real fields.
    if (Array.isArray(meta.fields) && meta.fields.length &&
        meta.fields.some((f) => f.name === '资源名称')) {
      const present = new Set(meta.fields.map((f) => f.name));
      for (const key of Object.keys(out)) {
        if (!present.has(key)) {
          delete out[key];
          skipped.push(FIELD_LABELS[key] || key);
          notes.push(`飞书表格里没有「${key}」字段，这一项未写入`);
        }
      }
    }
    // v2.4 网盘链接状态在后台是多选 chips，提交为「，」拼接文本
    // （与历史文本格式兼容）。若飞书里该字段其实是多选/单选，
    // 按真实类型转换：多选写选项数组，单选写第一个匹配选项；
    // 匹配不上的值跳过并提示，不整单失败。
    if (typeof out['网盘链接状态'] === 'string' && Array.isArray(meta.fields)) {
      const f = meta.fields.find((x) => x.name === '网盘链接状态');
      const ui = String(f?.ui_type || '');
      const isMulti = f?.type === 4 || /multi/i.test(ui);
      const isSingle = f?.type === 3 || /single/i.test(ui);
      if (f && (isMulti || isSingle)) {
        const options = (f.options || []).map((o) => o.name).filter(Boolean);
        const values = out['网盘链接状态'].split(/[,，、;；\s]+/)
          .map((s) => s.trim()).filter(Boolean);
        const kept = [];
        const dropped = [];
        for (const v of values) {
          const hit = options.length ? matchOption(options, v) : v;
          if (hit) { if (!kept.includes(hit)) kept.push(hit); }
          else dropped.push(v);
        }
        if (isMulti) out['网盘链接状态'] = kept.length ? kept : null;
        else if (kept.length) out['网盘链接状态'] = kept[0];
        else delete out['网盘链接状态'];
        const notWritten = isSingle ? [...dropped, ...kept.slice(1)] : dropped;
        if (notWritten.length) {
          skipped.push(`网盘链接状态「${notWritten.join('、')}」`);
          notes.push(
            `网盘链接状态「${notWritten.join('、')}」不在飞书该字段选项中` +
            (isSingle ? '（或单选只能保留一个）' : '') + '，未能写入');
        }
      }
    }
    const tags = out['标签'];
    if (Array.isArray(tags) && meta.tags?.length) {
      const kept = [];
      const dropped = [];
      for (const t of tags) {
        const hit = matchOption(meta.tags, t);
        if (hit) { if (!kept.includes(hit)) kept.push(hit); }
        else dropped.push(t);
      }
      out['标签'] = kept;
      if (dropped.length) {
        skipped.push(`标签「${dropped.join('、')}」`);
        notes.push(
          `标签「${dropped.join('、')}」不在飞书「标签」多选选项中，未能写入。` +
          '请先在飞书表格的「标签」字段里添加这些选项，再编辑这条资源补上');
      }
    }
    for (const [field, key, label] of SELECT_FIELDS) {
      const value = out[field];
      if (value && meta[key]?.length) {
        const hit = matchOption(meta[key], value);
        if (hit) out[field] = hit; // write the table's exact option name
        else {
          skipped.push(label);
          notes.push(
            `${label}「${value}」不在飞书「${field}」选项中，未能写入` +
            '（飞书里保留原值）。请先在飞书表格里添加该选项');
          delete out[field];
        }
      }
    }
  }
  // Feishu rejects an empty array for multi-select; null clears it.
  if (Array.isArray(out['标签']) && !out['标签'].length) out['标签'] = null;

  // Build the attempt ladder: full write, cumulative optional-group
  // drops, hyperlink format variants, then core-only last resorts.
  const attempts = [];
  const pushAttempt = (label, f) => {
    const sig = JSON.stringify(f);
    if (!attempts.some((a) => a.sig === sig)) attempts.push({ label, fields: f, sig });
  };
  pushAttempt('完整写入', out);
  let cur = { ...out };
  for (const group of DROP_GROUPS) {
    if (!group.some((k) => k in cur)) continue;
    cur = { ...cur };
    for (const k of group) delete cur[k];
    pushAttempt(`去掉${group.map((k) => FIELD_LABELS[k] || k).join('/')}`, cur);
  }
  // Format variants and core-field drops cross-combine: a variant
  // that fails for an unrelated reason （编号 formula) must not poison
  // later attempts, so each branch starts from the post-group base.
  const linkKeys = ['夸克网盘链接', '百度网盘链接'].filter((k) => cur[k]);
  const withLinks = (base, mode) => {
    const f = { ...base };
    for (const k of linkKeys) {
      if (!f[k] || typeof f[k] !== 'object') continue;
      f[k] = mode === 'link' ? { link: f[k].link } : f[k].link;
    }
    return f;
  };
  const without = (base, ...keys) => {
    const f = { ...base };
    for (const k of keys) delete f[k];
    return f;
  };
  if (linkKeys.length) {
    pushAttempt('超链接只写 link', withLinks(cur, 'link'));
    pushAttempt('超链接写纯文本', withLinks(cur, 'string'));
  }
  const noCode = without(cur, '资源编号');
  pushAttempt('去掉资源编号', noCode);
  if (linkKeys.length) {
    pushAttempt('去掉编号+超链接只写 link', withLinks(noCode, 'link'));
    pushAttempt('去掉编号+超链接纯文本', withLinks(noCode, 'string'));
  }
  const noCodeDesc = without(noCode, '资源简介');
  pushAttempt('去掉编号/简介', noCodeDesc);
  if (linkKeys.length) {
    pushAttempt('去掉编号/简介+超链接只写 link', withLinks(noCodeDesc, 'link'));
    pushAttempt('去掉编号/简介+超链接纯文本', withLinks(noCodeDesc, 'string'));
  }
  const coreOf = (base) => {
    const core = {};
    for (const k of ['资源名称', '夸克网盘链接', '百度网盘链接'])
      if (k in base) core[k] = base[k];
    return core;
  };
  pushAttempt('只写核心字段', coreOf(noCodeDesc));
  if (linkKeys.length) {
    pushAttempt('核心字段+超链接只写 link', coreOf(withLinks(noCodeDesc, 'link')));
    pushAttempt('核心字段+超链接纯文本', coreOf(withLinks(noCodeDesc, 'string')));
  }
  if ('资源名称' in cur) pushAttempt('只写资源名称', { '资源名称': cur['资源名称'] });

  let lastError = null;
  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i];
    try {
      let data = await feishuRequest(env, method, path, { fields: attempt.fields });
      // Build back up: bisecting may have dropped groups that were
      // actually fine (the real culprit was a later field). Re-add
      // each dropped group on top of the successful write; keep the
      // ones Feishu accepts, leave the rest skipped.
      let finalFields = attempt.fields;
      if (i > 0) {
        for (const group of [...DROP_GROUPS, ['资源编号'], ['资源简介']]) {
          const add = group.filter((k) => k in out && !(k in finalFields));
          if (!add.length) continue;
          const trial = { ...finalFields };
          for (const k of add) trial[k] = out[k];
          try {
            data = await feishuRequest(env, method, path, { fields: trial });
            finalFields = trial;
          } catch (e) {
            if (!lastError) lastError = e;
          }
        }
      }
      // Fields present in the request but absent from the final
      // successful write were skipped to make the save land.
      for (const key of Object.keys(out)) {
        if (!(key in finalFields) &&
            !skipped.some((s) => s === (FIELD_LABELS[key] || key)))
          skipped.push(FIELD_LABELS[key] || key);
      }
      const feishuError = lastError ? {
        code: lastError.feishuErrCode || 0,
        msg: lastError.feishuCode || lastError.message || '',
      } : null;
      let warning = '';
      if (skipped.length) {
        warning = `已保存，但以下内容未写入飞书：${skipped.join('、')}。` +
          (notes.length ? notes.join('；') + '。' : '') +
          (feishuError
            ? `飞书报错（错误码 ${feishuError.code || '未知'}：${feishuError.msg}），` +
              '已自动去掉被拒字段后保存其余内容，飞书里这几项保留原值。'
            : '其余内容已保存。');
      } else if (metaError) {
        warning = '';
      }
      return { data, warning, skipped, feishu_error: feishuError,
               attempts: i + 1 };
    } catch (e) {
      lastError = e;
      if (isFatalFeishuError(e)) break;
      // else: fall through to the next, smaller attempt
    }
  }
  const err = lastError || new Error('飞书保存失败');
  err.message = `${err.message}（已尝试 ${attempts.length} 种字段组合仍被飞书拒绝，` +
    '请把这条提示截图发出来排查）';
  throw err;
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
      const w = await writeRecord(
        env, 'POST', `${await basePath(env)}/records`, fields);
      const record = w.data.record || null;
      const sync_warning = [w.warning, record?.record_id
        ? await syncOneByRecordId(env, record.record_id) : '']
        .filter(Boolean).join('；');
      return json({ record, skipped_fields: w.skipped,
        feishu_error: w.feishu_error,
        ...(sync_warning ? { sync_warning } : {}) }, 201);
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
        const w = await writeRecord(env, 'PUT',
          `${await basePath(env)}/records/${encodeURIComponent(recordId)}`,
          { '资源封面': [{ file_token: fileToken }] });
        const sync_warning = [w.warning, await syncOneByRecordId(env, recordId)]
          .filter(Boolean).join('；');
        return json({ ok: true, file_token: fileToken,
          skipped_fields: w.skipped, feishu_error: w.feishu_error,
          ...(sync_warning ? { sync_warning } : {}) });
      }
      if (method === 'DELETE') {
        await writeRecord(env, 'PUT',
          `${await basePath(env)}/records/${encodeURIComponent(recordId)}`,
          { '资源封面': [] });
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
        const w = await writeRecord(env, 'PUT',
          `${await basePath(env)}/records/${encodeURIComponent(recordId)}`, fields);
        const sync_warning = [w.warning, await syncOneByRecordId(env, recordId)]
          .filter(Boolean).join('；');
        return json({ record: w.data.record || null,
          skipped_fields: w.skipped, feishu_error: w.feishu_error,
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
    // Include the Feishu numeric code + raw msg so the UI (and a
    // screenshot of it) can pinpoint the failure.
    return json({ error: e.message || '服务器内部错误',
      code: e.feishuErrCode || 0,
      feishu_msg: e.feishuCode || '' }, 502);
  }
}
