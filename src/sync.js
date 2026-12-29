// Feishu -> D1 sync. Feishu Bitable is the master for resource data;
// D1 keeps short links, channel aliases, stats, settings and this sync cache.
// Matching order: feishu_record_id first, then resource code (资源编号).
// v1.8: primary alias is a random 8-char code (/r/k7x9p2qm); the resource
// code stays working forever as a legacy alias via alias_history.

import { first, query, run, parse, alias, getLinks, CHANNELS, randomCode, ensureRandomPrimary } from './data.js';
import { listAllRecords, getRecord, recordData } from './feishu.js';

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

async function ensureGenericAlias(env, resourceId) {
  // Random primary; code parked in alias_history as legacy (see data.js).
  const { alias: primary } = await ensureRandomPrimary(env, resourceId);
  return primary;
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
  const generic = await ensureGenericAlias(env, id);
  return { id, alias: generic, created, disabled: !enabled, code: data.code, warnings };
}

/**
 * Pull every Feishu record and upsert. Vanished records are reported, never deleted.
 *
 * Bulk implementation: the previous version ran ~10 sequential D1 round
 * trips per record via syncRecord, so a few hundred records meant thousands
 * of sequential queries in one Worker invocation and the request died
 * (Cloudflare HTML error page -> frontend "无法识别的响应").
 * Now: preload D1 state in a handful of queries, plan every statement in
 * memory (updating the in-memory maps as we go so intra-run conflicts are
 * caught exactly like sequential execution), then write with DB.batch in
 * chunks. Semantics match syncRecord: match by feishu_record_id then code,
 * random generic alias (+ code legacy alias), archived -> disabled, removed link ->
 * disable that pan, platform mismatch / link owned by another resource ->
 * warning + skip that link.
 */
export async function syncAll(env) {
  const records = await listAllRecords(env);
  const summary = {
    total: records.length, created: 0, updated: 0, disabled: 0,
    skipped: 0, vanished: [], errors: [],
  };

  const safeQuery = async (sql) => {
    try { return await query(env, sql); } catch { return []; }
  };
  const [resourceRows, linkRows, aliasRows, historyRows, legacyAliasRows] =
    await Promise.all([
      query(env, 'SELECT id, code, feishu_record_id, cover, enabled, deleted_at FROM resources'),
      query(env, 'SELECT resource_id, platform, share_id, enabled FROM resource_links'),
      query(env, 'SELECT alias, resource_id, channel FROM resource_aliases'),
      safeQuery('SELECT alias FROM alias_history'),
      safeQuery('SELECT alias FROM aliases'),
    ]);

  const byId = new Map();
  const byRecord = new Map();
  const byCode = new Map();
  for (const r of resourceRows) {
    const row = { ...r };
    byId.set(row.id, row);
    if (row.feishu_record_id && !byRecord.has(row.feishu_record_id))
      byRecord.set(row.feishu_record_id, row);
    if (row.code && !byCode.has(row.code)) byCode.set(row.code, row);
  }
  const linkOwner = new Map();       // `${platform}:${share_id}` -> resource_id
  const linkByResPlat = new Map();   // `${resource_id}|${platform}` -> row
  for (const l of linkRows) {
    const row = { ...l };
    linkOwner.set(`${row.platform}:${row.share_id}`, row.resource_id);
    linkByResPlat.set(`${row.resource_id}|${row.platform}`, row);
  }
  const genericAlias = new Map();    // resource_id -> alias
  const takenAliases = new Set();
  for (const a of aliasRows) {
    takenAliases.add(a.alias);
    if (a.channel === '') genericAlias.set(a.resource_id, a.alias);
  }
  for (const a of historyRows) takenAliases.add(a.alias);
  for (const a of legacyAliasRows) takenAliases.add(a.alias);

  const statements = [];
  const stmt = (sql, ...args) => statements.push(env.DB.prepare(sql).bind(...args));
  const seenRecordIds = new Set();
  const inputRecordIds = new Set();
  const inputCodes = new Set();

  const planLink = (resourceId, platform, url, warnings) => {
    const label = platform === 'quark' ? '夸克' : '百度';
    const key = `${resourceId}|${platform}`;
    const current = linkByResPlat.get(key);
    if (!url) {
      if (current && current.enabled) {
        stmt('UPDATE resource_links SET enabled=0 WHERE resource_id=? AND platform=?',
          resourceId, platform);
        current.enabled = 0;
      }
      return;
    }
    let parsed;
    try {
      parsed = parse(url);
    } catch (e) {
      warnings.push(`${label}链接无法识别：${e.message}`);
      return;
    }
    const link = parsed.find((l) => l.p === platform) || parsed[0];
    if (!link || link.p !== platform) {
      warnings.push(`${label}链接平台不匹配，已跳过`);
      return;
    }
    const owner = linkOwner.get(`${platform}:${link.id}`);
    if (owner && owner !== resourceId) {
      warnings.push(`${label}链接已绑定到另一条资源，已跳过`);
      return;
    }
    stmt(
      `INSERT INTO resource_links(resource_id,platform,share_id,pwd,enabled)
       VALUES(?,?,?,?,1)
       ON CONFLICT(resource_id,platform) DO UPDATE SET
         share_id=excluded.share_id, pwd=excluded.pwd, enabled=1`,
      resourceId, platform, link.id, link.pwd || '');
    stmt(
      `INSERT INTO legacy_routes(platform,share_id,resource_id) VALUES(?,?,?)
       ON CONFLICT(platform,share_id) DO UPDATE SET resource_id=excluded.resource_id`,
      platform, link.id, resourceId);
    if (current && current.share_id !== link.id &&
        linkOwner.get(`${platform}:${current.share_id}`) === resourceId)
      linkOwner.delete(`${platform}:${current.share_id}`);
    linkByResPlat.set(key, {
      resource_id: resourceId, platform, share_id: link.id, enabled: 1,
    });
    linkOwner.set(`${platform}:${link.id}`, resourceId);
  };

  for (const record of records) {
    const data = recordData(env, record);
    const label = data.code || data.title || data.recordId || '未知记录';
    if (data.recordId) seenRecordIds.add(data.recordId);
    try {
      if (!data.recordId && !data.code)
        throw new Error('飞书记录缺少 record_id 和资源编号');
      if (data.recordId && inputRecordIds.has(data.recordId)) {
        summary.skipped++;
        summary.errors.push(`${label}：飞书里有重复的 record_id，已跳过重复记录`);
        continue;
      }
      if (data.code && inputCodes.has(data.code)) {
        summary.skipped++;
        summary.errors.push(`${label}：飞书里有重复的资源编号 ${data.code}，已跳过重复记录，请检查表格`);
        continue;
      }
      if (data.recordId) inputRecordIds.add(data.recordId);
      if (data.code) inputCodes.add(data.code);

      const existing =
        (data.recordId && byRecord.get(data.recordId)) ||
        (data.code && byCode.get(data.code)) ||
        null;
      // Code/record already owned by a *different* D1 row: updating would
      // violate the partial unique indexes and poison the whole batch chunk.
      const codeOwner = data.code ? byCode.get(data.code) : null;
      if (existing && codeOwner && codeOwner.id !== existing.id) {
        summary.skipped++;
        summary.errors.push(
          `${label}：资源编号 ${data.code} 已属于另一条已同步资源，已跳过，请检查飞书表格编号是否重复`);
        continue;
      }
      const recordOwner = data.recordId ? byRecord.get(data.recordId) : null;
      if (existing && recordOwner && recordOwner.id !== existing.id) {
        summary.skipped++;
        summary.errors.push(`${label}：该飞书记录已同步为另一条资源，已跳过`);
        continue;
      }

      const warnings = [];
      const title = data.title || data.code || data.recordId;
      const enabled = data.archived ? 0 : 1;
      const cover = data.coverToken ? '' : (data.coverUrl || existing?.cover || '');
      let id;
      if (existing) {
        id = existing.id;
        stmt(
          `UPDATE resources SET title=?, cover=?, enabled=?, deleted_at=NULL,
             code=?, feishu_record_id=?, category=?, tags=?, description=?,
             cover_file_token=?, cover_extra=?, publish_xhs=?, publish_xianyu=?,
             publish_twitter=?, link_status=?, synced_at=CURRENT_TIMESTAMP
           WHERE id=?`,
          title, cover, enabled,
          data.code, data.recordId, data.category, JSON.stringify(data.tags),
          data.description, data.coverToken, data.coverExtra,
          data.xhs, data.xianyu, data.twitter, data.linkStatus, id);
        summary.updated++;
        // Keep lookup maps consistent with the planned update.
        if (existing.code && existing.code !== data.code &&
            byCode.get(existing.code) === existing)
          byCode.delete(existing.code);
        if (existing.feishu_record_id &&
            existing.feishu_record_id !== data.recordId &&
            byRecord.get(existing.feishu_record_id) === existing)
          byRecord.delete(existing.feishu_record_id);
        Object.assign(existing, {
          code: data.code, feishu_record_id: data.recordId,
          cover, enabled, deleted_at: null,
        });
      } else {
        id = crypto.randomUUID();
        stmt(
          `INSERT INTO resources
             (id,title,cover,enabled,created_at,code,feishu_record_id,category,tags,
              description,cover_file_token,cover_extra,publish_xhs,publish_xianyu,
              publish_twitter,link_status,synced_at)
           VALUES(?,?,?,?,CURRENT_TIMESTAMP,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)`,
          id, title, cover, enabled,
          data.code, data.recordId, data.category, JSON.stringify(data.tags),
          data.description, data.coverToken, data.coverExtra,
          data.xhs, data.xianyu, data.twitter, data.linkStatus);
        summary.created++;
        byId.set(id, {
          id, code: data.code, feishu_record_id: data.recordId,
          cover, enabled, deleted_at: null,
        });
      }
      const planned = byId.get(id);
      if (data.code) byCode.set(data.code, planned);
      if (data.recordId) byRecord.set(data.recordId, planned);
      if (!enabled) summary.disabled++;

      planLink(id, 'quark', data.quark, warnings);
      planLink(id, 'baidu', data.baidu, warnings);

      // v1.8 random primary; resource code becomes a legacy alias so
      // previously published /r/<code> links keep working.
      const freshCode = () => {
        let c = randomCode();
        while (takenAliases.has(c)) c = randomCode();
        takenAliases.add(c);
        return c;
      };
      const curGeneric = genericAlias.get(id);
      if (!curGeneric) {
        const aliasCode = freshCode();
        stmt('INSERT INTO resource_aliases(alias,resource_id,channel) VALUES(?,?,?)',
          aliasCode, id, '');
        genericAlias.set(id, aliasCode);
      } else if (data.code && curGeneric === data.code) {
        const aliasCode = freshCode();
        stmt("INSERT OR IGNORE INTO alias_history(alias,resource_id,channel) VALUES(?,?,'')",
          data.code, id);
        stmt("UPDATE resource_aliases SET alias=? WHERE resource_id=? AND channel='' AND alias=?",
          aliasCode, id, data.code);
        genericAlias.set(id, aliasCode);
      }
      if (data.code && genericAlias.get(id) !== data.code &&
          !takenAliases.has(data.code)) {
        stmt("INSERT OR IGNORE INTO alias_history(alias,resource_id,channel) VALUES(?,?,'')",
          data.code, id);
        takenAliases.add(data.code);
      }

      for (const w of warnings) summary.errors.push(`${label}：${w}`);
    } catch (e) {
      summary.skipped++;
      summary.errors.push(`${label}：${e.message}`);
    }
  }

  // Chunked batch writes: ~6 statements/record, 100/chunk keeps each D1
  // batch request small; 300 records ≈ 18 batch calls instead of ~3000
  // sequential round trips.
  const CHUNK = 100;
  for (let i = 0; i < statements.length; i += CHUNK)
    await env.DB.batch(statements.slice(i, i + CHUNK));

  summary.vanished = [...byId.values()]
    .filter((r) => r.feishu_record_id && !seenRecordIds.has(r.feishu_record_id))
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
 * Ensure generic + channel aliases in as few D1 round trips as possible:
 * one query for existing aliases, one taken-check for all candidates,
 * one batch insert, one re-query. Idempotent: existing aliases are
 * returned unchanged, so repeat clicks are stable.
 */
async function ensureAllAliases(env, row, warnings) {
  // Rotate a pre-v1.8 code-based primary to random (code -> legacy).
  const primary = await ensureRandomPrimary(env, row.id);
  const existing = await query(
    env, 'SELECT alias, channel FROM resource_aliases WHERE resource_id=?', row.id);
  const byChannel = new Map(existing.map((a) => [a.channel, a.alias]));
  const wanted = ['', ...CHANNELS].filter((ch) => !byChannel.has(ch));
  if (wanted.length) {
    const candidates = new Map();
    for (const ch of wanted) candidates.set(ch, randomCode());
    const codes = [...candidates.values()];
    const takenRows = await query(env,
      `SELECT alias FROM resource_aliases WHERE alias IN (${codes.map(() => '?').join(',')})
       UNION ALL SELECT alias FROM alias_history WHERE alias IN (${codes.map(() => '?').join(',')})
       UNION ALL SELECT alias FROM aliases WHERE alias IN (${codes.map(() => '?').join(',')})`,
      ...codes, ...codes, ...codes).catch(() => []);
    const taken = new Set(takenRows.map((r) => r.alias));
    const inserts = [];
    for (const ch of wanted) {
      let code = candidates.get(ch);
      if (taken.has(code)) {
        do { code = randomCode(); } while (taken.has(code));
      }
      taken.add(code);
      inserts.push(env.DB.prepare(
        `INSERT INTO resource_aliases(alias,resource_id,channel) VALUES(?,?,?)
         ON CONFLICT(resource_id,channel) DO NOTHING`).bind(code, row.id, ch));
    }
    if (inserts.length) await env.DB.batch(inserts);
    const after = await query(
      env, 'SELECT alias, channel FROM resource_aliases WHERE resource_id=?', row.id);
    for (const a of after) byChannel.set(a.channel, a.alias);
  }
  byChannel.legacyAlias = primary.legacyAlias;
  return byChannel;
}

/**
 * Ensure a resource has generic + channel short links.
 * Fast path (v1.4): if the resource is already synced in D1 (the normal
 * case after 同步飞书资源), answer from D1 only — no Feishu round-trip.
 * The old version re-fetched the record from Feishu and re-synced it on
 * every click, then created channel aliases one sequential query at a
 * time, which made the share modal feel slow. Feishu is only consulted
 * when D1 has no row yet.
 */
export async function ensureShare(env, origin, { record_id = '', code = '' } = {}) {
  let row = null;
  if (record_id)
    row = await first(env, 'SELECT * FROM resources WHERE feishu_record_id=?', record_id);
  if (!row && code)
    row = await first(env, "SELECT * FROM resources WHERE code=? AND code<>''", code);
  if (!row && record_id) {
    const warning = await syncOneByRecordId(env, record_id);
    row = await first(env, 'SELECT * FROM resources WHERE feishu_record_id=?', record_id);
    if (!row && warning) throw new Error(warning);
  }
  if (!row && code) {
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
  const [byChannel, links] = await Promise.all([
    ensureAllAliases(env, row, warnings),
    getLinks(env, row.id, true),
  ]);
  const generic = byChannel.get('') || '';
  const channels = {};
  for (const ch of CHANNELS) channels[ch] = `${origin}/r/${byChannel.get(ch)}`;
  return {
    ok: true,
    id: row.id,
    code: row.code || '',
    title: row.title,
    enabled: Boolean(row.enabled),
    hasLinks: links.length > 0,
    alias: generic,
    url: `${origin}/r/${generic}`,
    legacyAlias: byChannel.legacyAlias || '',
    legacyUrl: byChannel.legacyAlias ? `${origin}/r/${byChannel.legacyAlias}` : '',
    channels,
    warning: warnings.join('；'),
  };
}
