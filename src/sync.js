// Feishu -> D1 sync. Feishu Bitable is the master for resource data;
// D1 keeps short links, channel aliases, stats, settings and this sync cache.
// Matching order: feishu_record_id first, then resource code (资源编号).
// Generic alias prefers the resource code so short links look like /r/VES-00015.

import { first, query, run, parse, alias, aliasTaken, getLinks, CHANNELS } from './data.js';
import { listAllRecords, getRecord, recordData } from './feishu.js';

const CODE_ALIAS = /^[\w-]{3,64}$/;

async function findExisting(env, data) {
  if (data.recordId) {
    const byRecord = await first(
      env, 'SELECT * FROM resources WHERE feishu_record_id=?', data.recordId);
    if (byRecord) return byRecord;
  }
  if (data.code) {
    const byCode = await first(
      env, "SELECT * FROM resources WHERE code=? AND code<>''", data.code);
    if (byCode) return byCode;
  }
  return null;
}

/** Upsert one pan link; returns an error string or '' on success. */
async function syncLink(env, resourceId, platform, url, warnings) {
  const current = await first(
    env, 'SELECT * FROM resource_links WHERE resource_id=? AND platform=?', resourceId, platform);
  if (!url) {
    // Link removed in Feishu: disable (keep row + legacy route + stats).
    if (current && current.enabled)
      await run(env,
        'UPDATE resource_links SET enabled=0 WHERE resource_id=? AND platform=?',
        resourceId, platform);
    return;
  }
  let parsed;
  try {
    parsed = parse(url);
  } catch (e) {
    warnings.push(`${platform === 'quark' ? '夸克' : '百度'}链接无法识别：${e.message}`);
    return;
  }
  const link = parsed.find((l) => l.p === platform) || parsed[0];
  if (!link || link.p !== platform) {
    warnings.push(`${platform === 'quark' ? '夸克' : '百度'}链接平台不匹配，已跳过`);
    return;
  }
  const belongs = await first(
    env, 'SELECT resource_id FROM resource_links WHERE platform=? AND share_id=?',
    platform, link.id);
  if (belongs && belongs.resource_id !== resourceId) {
    warnings.push(
      `${platform === 'quark' ? '夸克' : '百度'}链接已绑定到另一条资源，已跳过`);
    return;
  }
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO resource_links(resource_id,platform,share_id,pwd,enabled)
       VALUES(?,?,?,?,1)
       ON CONFLICT(resource_id,platform) DO UPDATE SET
         share_id=excluded.share_id, pwd=excluded.pwd, enabled=1`,
    ).bind(resourceId, platform, link.id, link.pwd || ''),
    env.DB.prepare(
      `INSERT INTO legacy_routes(platform,share_id,resource_id) VALUES(?,?,?)
       ON CONFLICT(platform,share_id) DO UPDATE SET resource_id=excluded.resource_id`,
    ).bind(platform, link.id, resourceId),
  ]);
}

async function ensureGenericAlias(env, resourceId, code, warnings) {
  const existing = await first(
    env, "SELECT alias FROM resource_aliases WHERE resource_id=? AND channel=''", resourceId);
  if (existing) return existing.alias;
  if (code && CODE_ALIAS.test(code)) {
    if (!(await aliasTaken(env, code))) return alias(env, resourceId, '', code);
    warnings.push(`编号 ${code} 已被用作其他短码，已改用随机短码`);
  }
  return alias(env, resourceId, '');
}

/**
 * Sync one Feishu record into D1.
 * Returns { id, alias, created, disabled, warnings[] }.
 */
export async function syncRecord(env, record) {
  const data = recordData(env, record);
  if (!data.recordId && !data.code) throw new Error('飞书记录缺少 record_id 和资源编号');
  const warnings = [];
  const existing = await findExisting(env, data);
  const title = data.title || data.code || data.recordId;
  const enabled = data.archived ? 0 : 1;
  // Feishu cover wins; a manually-set https cover in Pan is kept only
  // when Feishu has no attachment cover.
  const cover = data.coverToken ? '' : (data.coverUrl || existing?.cover || '');

  let id;
  let created = false;
  if (existing) {
    id = existing.id;
    await run(env,
      `UPDATE resources SET title=?, cover=?, enabled=?, deleted_at=NULL,
         code=?, feishu_record_id=?, category=?, tags=?, description=?,
         cover_file_token=?, cover_extra=?, publish_xhs=?, publish_xianyu=?,
         publish_twitter=?, link_status=?, synced_at=CURRENT_TIMESTAMP
       WHERE id=?`,
      title, cover, enabled,
      data.code, data.recordId, data.category, JSON.stringify(data.tags),
      data.description, data.coverToken, data.coverExtra,
      data.xhs, data.xianyu, data.twitter, data.linkStatus, id);
  } else {
    id = crypto.randomUUID();
    created = true;
    await run(env,
      `INSERT INTO resources
         (id,title,cover,enabled,created_at,code,feishu_record_id,category,tags,
          description,cover_file_token,cover_extra,publish_xhs,publish_xianyu,
          publish_twitter,link_status,synced_at)
       VALUES(?,?,?,?,CURRENT_TIMESTAMP,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)`,
      id, title, cover, enabled,
      data.code, data.recordId, data.category, JSON.stringify(data.tags),
      data.description, data.coverToken, data.coverExtra,
      data.xhs, data.xianyu, data.twitter, data.linkStatus);
  }

  await syncLink(env, id, 'quark', data.quark, warnings);
  await syncLink(env, id, 'baidu', data.baidu, warnings);
  const generic = await ensureGenericAlias(env, id, data.code, warnings);
  return { id, alias: generic, created, disabled: !enabled, code: data.code, warnings };
}

/** Pull every Feishu record and upsert. Vanished records are reported, never deleted. */
export async function syncAll(env) {
  const records = await listAllRecords(env);
  const summary = {
    total: records.length, created: 0, updated: 0, disabled: 0,
    skipped: 0, vanished: [], errors: [],
  };
  const seen = new Set();
  for (const record of records) {
    const data = recordData(env, record);
    if (data.recordId) seen.add(data.recordId);
    try {
      const r = await syncRecord(env, record);
      if (r.created) summary.created++; else summary.updated++;
      if (r.disabled) summary.disabled++;
      for (const w of r.warnings)
        summary.errors.push(`${data.code || data.title || data.recordId}：${w}`);
    } catch (e) {
      summary.skipped++;
      summary.errors.push(`${data.code || data.title || data.recordId || '未知记录'}：${e.message}`);
    }
  }
  const known = await query(
    env, "SELECT code, feishu_record_id FROM resources WHERE feishu_record_id<>''");
  summary.vanished = known
    .filter((r) => !seen.has(r.feishu_record_id))
    .map((r) => r.code || r.feishu_record_id);
  return summary;
}

/** Best-effort single-record sync after a Feishu write. Returns warning or ''. */
export async function syncOneByRecordId(env, recordId) {
  try {
    const record = await getRecord(env, recordId);
    if (!record) return '飞书已保存，但同步分享链接时未找到该记录';
    const r = await syncRecord(env, record);
    return r.warnings.join('；');
  } catch (e) {
    return `飞书已保存，但同步分享链接失败：${e.message}。可稍后点「同步飞书资源」重试`;
  }
}

/**
 * Ensure a resource is synced and has generic + channel short links.
 * Accepts { record_id } and/or { code } from the resource-manager UI.
 */
export async function ensureShare(env, origin, { record_id = '', code = '' } = {}) {
  let row = null;
  if (record_id) {
    const warning = await syncOneByRecordId(env, record_id);
    row = await first(env, 'SELECT * FROM resources WHERE feishu_record_id=?', record_id);
    if (!row && warning) throw new Error(warning);
  }
  if (!row && code)
    row = await first(env, "SELECT * FROM resources WHERE code=? AND code<>''", code);
  if (!row && code) {
    // Not synced yet: find it in Feishu by code and sync just that one.
    const records = await listAllRecords(env);
    const match = records.find((r) => recordData(env, r).code === code);
    if (match) {
      const r = await syncRecord(env, match);
      row = await first(env, 'SELECT * FROM resources WHERE id=?', r.id);
    }
  }
  if (!row) throw new Error('没有找到这个资源，请先点「同步飞书资源」再试');
  if (row.deleted_at) throw new Error('这个资源已删除，无法生成分享链接');

  const warnings = [];
  const generic = await ensureGenericAlias(env, row.id, row.code, warnings);
  const channels = {};
  for (const ch of CHANNELS) {
    const a = await alias(env, row.id, ch);
    channels[ch] = `${origin}/r/${a}`;
  }
  const links = await getLinks(env, row.id, true);
  return {
    ok: true,
    id: row.id,
    code: row.code || '',
    title: row.title,
    enabled: Boolean(row.enabled),
    hasLinks: links.length > 0,
    alias: generic,
    url: `${origin}/r/${generic}`,
    channels,
    warning: warnings.join('；'),
  };
}
