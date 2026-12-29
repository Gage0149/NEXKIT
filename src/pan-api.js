// /api/pan/* — share/stats/settings JSON API for the single-page admin.
// Ports every feature of the former server-rendered /admin/pan pages:
// overview, create wizard, resource list/edit, bulk import, analytics,
// settings, channel aliases. Auth/origin checks happen in api.js.
import { json, safeURL } from './common.js';
import {
  query, first, run, create, alias, aliasTaken, parse, getResource,
  getLinks, getAliases, updateResource, softDelete, rotateAlias, settings,
  invalidateSettings,
  migrateRandomPrimaries, ensureRandomPrimary,
} from './data.js';

export const PAN_CHANNELS = ['闲鱼', '小红书', '抖音', 'X', '微信', 'Telegram'];
const short = (origin, a) => origin + '/r/' + a;

async function stats(env, days) {
  const since = new Date(Date.now() + 28800000 - (days - 1) * 86400000)
    .toISOString().slice(0, 10);
  const rows = await query(env,
    `SELECT kind,COUNT(*) n FROM events_v3 WHERE date(created,'+8 hours') >= ? GROUP BY kind`, since);
  const old = await query(env,
    `SELECT kind,COUNT(*) n FROM events WHERE date(created,'+8 hours') >= ? GROUP BY kind`, since);
  const counts = {};
  for (const r of [...rows, ...old]) counts[r.kind] = (counts[r.kind] || 0) + r.n;
  return { counts, since };
}

async function overview(env, origin) {
  await migrateRandomPrimaries(env).catch(() => {});
  const [total, stat, recent, config] = await Promise.all([
    first(env, 'SELECT COUNT(*) n FROM resources WHERE deleted_at IS NULL'),
    stats(env, 1),
    query(env, `SELECT r.id,r.title,r.code,r.created_at,
      (SELECT alias FROM resource_aliases WHERE resource_id=r.id AND channel='') alias
      FROM resources r WHERE deleted_at IS NULL
      ORDER BY created_at DESC,rowid DESC LIMIT 5`),
    settings(env),
  ]);
  return {
    total: total?.n || 0,
    today: stat.counts,
    recent: recent.map((r) => ({ ...r, url: r.alias ? short(origin, r.alias) : '' })),
    config: {
      brand: config.brand || env.BRAND || 'NEXKIT',
      group_show: config.group_show || '0',
      promo_show: config.promo_show || '0',
    },
  };
}

async function resourceList(env, origin, url) {
  await migrateRandomPrimaries(env).catch(() => {});
  const q = (url.searchParams.get('q') || '').trim().slice(0, 100);
  const filter = url.searchParams.get('filter') || 'all';
  const page = Math.max(1, Math.min(99999, Number(url.searchParams.get('page')) || 1));
  const pattern = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
  const clauses = ['r.deleted_at IS NULL',
    `(r.title LIKE ? ESCAPE '\\' OR r.code LIKE ? ESCAPE '\\' OR r.id LIKE ? ESCAPE '\\'
      OR EXISTS(SELECT 1 FROM resource_aliases a WHERE a.resource_id=r.id AND a.alias LIKE ? ESCAPE '\\')
      OR EXISTS(SELECT 1 FROM alias_history h WHERE h.resource_id=r.id AND h.alias LIKE ? ESCAPE '\\'))`];
  const args = [pattern, pattern, pattern, pattern, pattern];
  if (filter === 'off') clauses.push('r.enabled=0');
  if (filter === 'quark') clauses.push(
    `EXISTS(SELECT 1 FROM resource_links l WHERE l.resource_id=r.id AND l.platform='quark' AND l.enabled=1)
     AND NOT EXISTS(SELECT 1 FROM resource_links l WHERE l.resource_id=r.id AND l.platform='baidu' AND l.enabled=1)`);
  if (filter === 'baidu') clauses.push(
    `EXISTS(SELECT 1 FROM resource_links l WHERE l.resource_id=r.id AND l.platform='baidu' AND l.enabled=1)
     AND NOT EXISTS(SELECT 1 FROM resource_links l WHERE l.resource_id=r.id AND l.platform='quark' AND l.enabled=1)`);
  if (filter === 'both') clauses.push(
    `EXISTS(SELECT 1 FROM resource_links l WHERE l.resource_id=r.id AND l.platform='quark' AND l.enabled=1)
     AND EXISTS(SELECT 1 FROM resource_links l WHERE l.resource_id=r.id AND l.platform='baidu' AND l.enabled=1)`);
  const rows = await query(env,
    `SELECT r.id,r.title,r.code,r.cover,r.cover_file_token,r.enabled,r.created_at,r.feishu_record_id,
     (SELECT alias FROM resource_aliases a WHERE a.resource_id=r.id AND a.channel='') alias,
     (SELECT alias FROM alias_history h WHERE h.resource_id=r.id AND h.channel=''
        ORDER BY (h.alias=r.code) DESC LIMIT 1) legacy_alias,
     ((SELECT COUNT(*) FROM events_v3 v WHERE v.resource_id=r.id AND kind='view')
      +(SELECT COUNT(*) FROM events e JOIN legacy_routes lr
        ON lr.platform=e.platform AND lr.share_id=e.share_id
        WHERE lr.resource_id=r.id AND e.kind='view')) pv,
     ((SELECT COUNT(*) FROM events_v3 v WHERE v.resource_id=r.id AND kind='open')
      +(SELECT COUNT(*) FROM events e JOIN legacy_routes lr
        ON lr.platform=e.platform AND lr.share_id=e.share_id
        WHERE lr.resource_id=r.id AND e.kind='open')) opens
     FROM resources r WHERE ${clauses.join(' AND ')}
     ORDER BY r.created_at DESC,r.rowid DESC LIMIT 18 OFFSET ?`,
    ...args, (page - 1) * 18);
  const ids = rows.map((x) => x.id);
  const links = ids.length
    ? await query(env,
        `SELECT resource_id,platform,enabled FROM resource_links
         WHERE resource_id IN (${ids.map(() => '?').join(',')})`, ...ids)
    : [];
  return {
    page, pageSize: 18, hasMore: rows.length === 18,
    items: rows.map((r) => {
      const sub = links.filter((l) => l.resource_id === r.id);
      return {
        ...r,
        url: r.alias ? short(origin, r.alias) : '',
        legacyUrl: r.legacy_alias ? short(origin, r.legacy_alias) : '',
        quark: sub.some((l) => l.platform === 'quark' && l.enabled),
        baidu: sub.some((l) => l.platform === 'baidu' && l.enabled),
        coverUrl: safeURL(r.cover) ? r.cover
          : r.cover_file_token && r.code ? `/cover/${encodeURIComponent(r.code)}` : '',
      };
    }),
  };
}

async function resourceDetail(env, origin, id) {
  const r = await getResource(env, id);
  if (!r) return null;
  const primary = await ensureRandomPrimary(env, id).catch(() => ({}));
  const [links, aliases] = await Promise.all([getLinks(env, id), getAliases(env, id)]);
  const generic = aliases.find((a) => !a.channel)?.alias || '';
  const net = (p) => {
    const l = links.find((x) => x.platform === p);
    return {
      url: l ? 'https://' + (p === 'quark' ? 'pan.quark.cn/s/' : 'pan.baidu.com/s/') + l.share_id : '',
      pwd: l?.pwd || '',
      enabled: l ? Boolean(l.enabled) : true,
      present: Boolean(l),
    };
  };
  return {
    id: r.id, title: r.title, code: r.code || '', cover: r.cover || '',
    enabled: Boolean(r.enabled), feishu: Boolean(r.feishu_record_id),
    alias: primary.alias || generic,
    url: (primary.alias || generic) ? short(origin, primary.alias || generic) : '',
    legacyAlias: primary.legacyAlias || '',
    legacyUrl: primary.legacyAlias ? short(origin, primary.legacyAlias) : '',
    quark: net('quark'), baidu: net('baidu'),
    channels: PAN_CHANNELS.map((ch) => {
      const a = aliases.find((x) => x.channel === ch);
      return { name: ch, alias: a?.alias || '', url: a ? short(origin, a.alias) : '' };
    }),
  };
}

async function analytics(env, url) {
  const days = [1, 7, 30].includes(Number(url.searchParams.get('days')))
    ? Number(url.searchParams.get('days')) : 7;
  const { counts, since } = await stats(env, days);
  const trend = await query(env,
    `SELECT date(created,'+8 hours') day,kind,COUNT(*) n FROM events_v3
     WHERE date(created,'+8 hours')>=? AND kind IN ('view','open') GROUP BY day,kind`, since);
  const old = await query(env,
    `SELECT date(created,'+8 hours') day,kind,COUNT(*) n FROM events
     WHERE date(created,'+8 hours')>=? AND kind IN ('view','open') GROUP BY day,kind`, since);
  const byDay = new Map();
  for (const r of [...trend, ...old]) {
    const k = r.day + ':' + r.kind;
    byDay.set(k, (byDay.get(k) || 0) + r.n);
  }
  const dates = Array.from({ length: days }, (_, i) =>
    new Date(Date.now() + 28800000 - (days - 1 - i) * 86400000).toISOString().slice(0, 10));
  const rankSql = (where) => `SELECT v.resource_id id,r.title,r.code,
      SUM(v.kind='view') pv,SUM(v.kind='open') opened,
      SUM(v.kind='open' AND v.platform='quark') quark_opened,
      SUM(v.kind='open' AND v.platform='baidu') baidu_opened,
      SUM(v.kind='copy') copied,
      MAX(CASE WHEN v.kind='open' THEN datetime(v.created,'+8 hours') END) last_open_at,
      MAX(CASE WHEN v.kind='view' THEN datetime(v.created,'+8 hours') END) last_view_at
    FROM events_v3 v LEFT JOIN resources r ON r.id=v.resource_id
    WHERE date(v.created,'+8 hours')>=? AND ${where}
    GROUP BY v.resource_id ORDER BY opened DESC,pv DESC LIMIT ?`;
  const [top, channels, devices, visitors, panOpens, douyinTop, douyinDetected] =
    await Promise.all([
    query(env, rankSql(`v.kind IN ('view','open')`), since, 10),
    query(env, `SELECT COALESCE(NULLIF(channel,''),'通用/未知') name,
      SUM(kind='view') pv,SUM(kind='open') opened FROM events_v3
      WHERE date(created,'+8 hours')>=? GROUP BY name ORDER BY pv DESC`, since),
    query(env, `SELECT device name,SUM(kind='view') pv,SUM(kind='open') opened
      FROM events_v3 WHERE date(created,'+8 hours')>=?
      GROUP BY device ORDER BY pv DESC`, since),
    first(env, `SELECT COUNT(DISTINCT visitor) n FROM events_v3
      WHERE date(created,'+8 hours')>=? AND kind='view' AND visitor<>''`, since),
    query(env, `SELECT platform name,COUNT(*) n FROM events_v3
      WHERE date(created,'+8 hours')>=? AND kind='open'
      GROUP BY platform ORDER BY n DESC`, since),
    // 渠道链接归因：用抖音渠道短链打开的资源
    query(env, rankSql(`v.channel='抖音'`), since, 20),
    // 识别来源归因：通用链接在抖音 App 内打开（UA 识别，非渠道链接）
    query(env, rankSql(`v.source='抖音App' AND COALESCE(v.channel,'')<>'抖音'`), since, 10),
  ]);
  const rankRow = (r) => ({
    id: r.id, name: r.title || '旧版资源', code: r.code || '',
    pv: r.pv || 0, opened: r.opened || 0,
    quarkOpened: r.quark_opened || 0, baiduOpened: r.baidu_opened || 0,
    copied: r.copied || 0,
    lastOpenAt: r.last_open_at || '', lastViewAt: r.last_view_at || '',
  });
  // Always list every known channel (0 when unused) so the chart is stable.
  const chMap = new Map(channels.map((r) => [r.name, r]));
  const channelRows = ['通用/未知', ...PAN_CHANNELS,
    ...channels.map((r) => r.name).filter(
      (n) => n !== '通用/未知' && !PAN_CHANNELS.includes(n))]
    .map((name) => ({ name, pv: chMap.get(name)?.pv || 0,
      opened: chMap.get(name)?.opened || 0 }));
  return {
    days, counts: { ...counts, visitors: visitors?.n || 0 },
    trend: dates.map((d) => ({
      day: d, view: byDay.get(d + ':view') || 0, open: byDay.get(d + ':open') || 0,
    })),
    top: top.map(rankRow),
    channels: channelRows,
    devices: devices.map((r) => ({ name: r.name || '未知', pv: r.pv || 0, opened: r.opened || 0 })),
    panOpens: panOpens.map((r) => ({
      name: r.name === 'quark' ? '夸克' : r.name === 'baidu' ? '百度' : (r.name || '其他'),
      n: r.n || 0 })),
    douyinTop: douyinTop.map(rankRow),
    douyinDetected: douyinDetected.map(rankRow),
  };
}
/**
 * Per-resource stats (v1.8): total / today / yesterday / 7d / 30d /
 * last hour （实时） + 14-day daily series, Beijing-time boundaries.
 * Merges events_v3 with pre-merge legacy events (via legacy_routes).
 * :id may be the D1 id, the resource code, or any alias (random,
 * legacy code, channel) so Carter can look a resource up by whatever
 * link he has at hand.
 */
async function resourceStats(env, origin, key) {
  let r = await first(env,
    'SELECT * FROM resources WHERE id=? AND deleted_at IS NULL', key);
  if (!r) r = await first(env,
    "SELECT * FROM resources WHERE code=? AND code<>'' AND deleted_at IS NULL", key);
  if (!r) {
    const route = await first(env,
      `SELECT resource_id FROM resource_aliases WHERE alias=?
       UNION ALL SELECT resource_id FROM alias_history WHERE alias=? LIMIT 1`,
      key, key);
    if (route) r = await getResource(env, route.resource_id);
  }
  if (!r) return null;
  const primary = await ensureRandomPrimary(env, r.id).catch(() => ({}));
  // Unified event stream: new events + legacy events for this resource.
  const stream = `
    SELECT kind, platform, created FROM events_v3 WHERE resource_id=?
    UNION ALL
    SELECT e.kind, e.platform, e.created FROM events e
      JOIN legacy_routes lr ON lr.platform=e.platform AND lr.share_id=e.share_id
      WHERE lr.resource_id=?`;
  const agg = await first(env, `
    SELECT
      SUM(kind='view') total_views, SUM(kind='open') total_opens,
      SUM(kind='copy') total_copies,
      SUM(kind='open' AND platform='quark') quark_opens,
      SUM(kind='open' AND platform='baidu') baidu_opens,
      SUM(kind='view' AND date(created,'+8 hours')=date('now','+8 hours')) today_views,
      SUM(kind='open' AND date(created,'+8 hours')=date('now','+8 hours')) today_opens,
      SUM(kind='view' AND date(created,'+8 hours')=date('now','+8 hours','-1 day')) yesterday_views,
      SUM(kind='open' AND date(created,'+8 hours')=date('now','+8 hours','-1 day')) yesterday_opens,
      SUM(kind='view' AND date(created,'+8 hours')>=date('now','+8 hours','-6 days')) d7_views,
      SUM(kind='open' AND date(created,'+8 hours')>=date('now','+8 hours','-6 days')) d7_opens,
      SUM(kind='view' AND date(created,'+8 hours')>=date('now','+8 hours','-29 days')) d30_views,
      SUM(kind='open' AND date(created,'+8 hours')>=date('now','+8 hours','-29 days')) d30_opens,
      SUM(kind='view' AND created>=datetime('now','-1 hour')) hour_views,
      SUM(kind='open' AND created>=datetime('now','-1 hour')) hour_opens,
      MAX(CASE WHEN kind='view' THEN datetime(created,'+8 hours') END) last_view_at,
      MAX(CASE WHEN kind='open' THEN datetime(created,'+8 hours') END) last_open_at
    FROM (${stream})`, r.id, r.id).catch(() => null);
  const dailyRows = await query(env, `
    SELECT date(created,'+8 hours') day,
      SUM(kind='view') views, SUM(kind='open') opens
    FROM (${stream})
    WHERE date(created,'+8 hours')>=date('now','+8 hours','-13 days')
    GROUP BY day`, r.id, r.id).catch(() => []);
  const byDay = new Map(dailyRows.map((x) => [x.day, x]));
  const daily = Array.from({ length: 14 }, (_, i) => {
    const day = new Date(Date.now() + 28800000 - (13 - i) * 86400000)
      .toISOString().slice(0, 10);
    const row = byDay.get(day);
    return { day, views: row?.views || 0, opens: row?.opens || 0 };
  });
  const win = (v, o) => ({ views: agg?.[v] || 0, opens: agg?.[o] || 0 });
  return {
    id: r.id, title: r.title, code: r.code || '',
    alias: primary.alias || '',
    url: primary.alias ? short(origin, primary.alias) : '',
    legacyAlias: primary.legacyAlias || '',
    legacyUrl: primary.legacyAlias ? short(origin, primary.legacyAlias) : '',
    total: {
      ...win('total_views', 'total_opens'),
      copies: agg?.total_copies || 0,
      quarkOpens: agg?.quark_opens || 0,
      baiduOpens: agg?.baidu_opens || 0,
    },
    today: win('today_views', 'today_opens'),
    yesterday: win('yesterday_views', 'yesterday_opens'),
    last7: win('d7_views', 'd7_opens'),
    last30: win('d30_views', 'd30_opens'),
    lastHour: win('hour_views', 'hour_opens'),
    lastViewAt: agg?.last_view_at || '',
    lastOpenAt: agg?.last_open_at || '',
    daily,
    generatedAt: new Date(Date.now() + 28800000).toISOString().slice(0, 19).replace('T', ' '),
  };
}
async function createShare(env, origin, body) {
  const cover = String(body.cover || '').trim();
  if (cover && !safeURL(cover)) throw Error('封面图片必须是 HTTPS 地址');
  const z = await create(env, String(body.raw || ''),
    String(body.title || ''), String(body.alias || ''));
  if (cover) await run(env, 'UPDATE resources SET cover=? WHERE id=?', cover, z.id);
  const channels = [];
  for (const ch of PAN_CHANNELS) {
    const a = await alias(env, z.id, ch);
    channels.push({ name: ch, url: short(origin, a) });
  }
  return {
    ok: true, id: z.id, existing: z.existing,
    alias: z.alias, url: short(origin, z.alias),
    legacyAlias: z.legacyAlias || '',
    legacyUrl: z.legacyAlias ? short(origin, z.legacyAlias) : '',
    channels,
  };
}

async function bulkImport(env, origin, body) {
  const lines = String(body.raw || '').split(/\r?\n/).filter((x) => x.trim());
  if (lines.length > 200) throw Error('每次最多导入200条');
  if (!lines.length) throw Error('请先粘贴要导入的内容');
  const rows = [];
  for (const [i, line] of lines.entries()) {
    try {
      const cols = line.split('|').map((v) => v.trim()).filter(Boolean);
      if (cols.length < 2) throw Error('需要填写资源名称和链接');
      const title = cols[0];
      if (!title || title.includes('http')) throw Error('请把资源名称放在第一列');
      const z = await create(env, cols.slice(1).join(' '), title);
      const dy = await alias(env, z.id, '抖音');
      rows.push({ title, url: short(origin, z.alias),
        douyinUrl: short(origin, dy),
        result: z.existing ? '已存在，复用短链' : '成功' });
    } catch (error) {
      rows.push({ title: `第 ${i + 1} 行：${line}`, url: '',
        result: error.message || '格式错误' });
    }
  }
  return { ok: true, rows, good: rows.filter((r) => r.url).length };
}

async function saveSettings(env, body) {
  const values = {
    brand: String(body.brand || 'NEXKIT').slice(0, 100),
    group_url: String(body.group_url || '').trim(),
    group_text: String(body.group_text || '').slice(0, 100),
    group_show: body.group_show ? '1' : '0',
    promo_url: String(body.promo_url || '').trim(),
    promo_text: String(body.promo_text || '').slice(0, 100),
    promo_show: body.promo_show ? '1' : '0',
  };
  for (const key of ['group_url', 'promo_url'])
    if (values[key] && !safeURL(values[key]))
      throw Error('群组或推广地址必须是 HTTPS 链接');
  await env.DB.batch(Object.entries(values).map(([key, value]) =>
    env.DB.prepare(
      'INSERT INTO site_settings(key,value) VALUES(?,?) ' +
      'ON CONFLICT(key) DO UPDATE SET value=excluded.value').bind(key, value)));
  invalidateSettings(); // share pages pick up new settings at once
  return values;
}

async function resourceAction(env, origin, id, body) {
  const action = String(body.action || '');
  if (action === 'save') {
    // updateResource reads a FormData-like .get(); adapt JSON body.
    const form = { get: (k) => body[k] ?? null };
    await updateResource(env, id, form);
    return { ok: true, message: '资源修改已保存，旧短链接保持不变',
      resource: await resourceDetail(env, origin, id) };
  }
  if (action === 'toggle') {
    const r = await getResource(env, id);
    if (!r) throw Error('资源不存在');
    await run(env, 'UPDATE resources SET enabled=? WHERE id=?', r.enabled ? 0 : 1, id);
    return { ok: true, enabled: !r.enabled,
      message: r.enabled ? '已停用资源' : '已启用资源' };
  }
  if (action === 'delete') {
    await softDelete(env, id);
    return { ok: true, message: '资源已删除，历史统计已保留' };
  }
  if (action === 'channel' || action === 'rotate') {
    const ch = String(body.channel || '');
    if (!PAN_CHANNELS.includes(ch)) throw Error('发布渠道无效');
    const a = action === 'rotate'
      ? await rotateAlias(env, id, ch) : await alias(env, id, ch);
    return { ok: true, channel: ch, url: short(origin, a),
      message: action === 'rotate'
        ? '已生成新渠道链接，之前发布的旧链接仍然可以访问' : '渠道链接已生成' };
  }
  throw Error('不支持此操作');
}

/**
 * v2.6 stats reset: wipe ALL visit/open/copy history (events_v3 +
 * legacy events) so counting starts fresh. Resources, short links,
 * aliases and settings are untouched. Auth + origin checks happen in
 * api.js before panApi is reached. Returns deleted row counts.
 * Missing stats tables (partial fresh install) count as 0, not error.
 */
async function resetStats(env) {
  let deleted = 0;
  const detail = {};
  for (const table of ['events_v3', 'events']) {
    try {
      const row = await first(env, `SELECT COUNT(*) n FROM ${table}`);
      detail[table] = row?.n || 0;
      await run(env, `DELETE FROM ${table}`);
      deleted += detail[table];
    } catch {
      detail[table] = 0; // table absent: nothing to clear
    }
  }
  return { ok: true, deleted, detail,
    message: `统计已清零，共删除 ${deleted} 条历史记录，从现在开始重新计数` };
}

export async function panApi(req, env, url, readJson) {
  const path = url.pathname.replace(/^\/api\/pan\/?/, '');
  const method = req.method;
  try {
    if (path === 'overview' && method === 'GET')
      return json(await overview(env, url.origin));
    if (path === 'resources' && method === 'GET')
      return json(await resourceList(env, url.origin, url));
    if (path === 'analytics' && method === 'GET')
      return json(await analytics(env, url));
    if (path === 'stats/reset' && method === 'POST')
      return json(await resetStats(env));
    if (path === 'settings' && method === 'GET') {
      const s = await settings(env);
      return json({
        brand: s.brand || env.BRAND || 'NEXKIT',
        group_url: s.group_url || '', group_text: s.group_text || '加入群组立即获取资料',
        group_show: s.group_show === '1',
        promo_url: s.promo_url || '', promo_text: s.promo_text || '新用户保存成功，立享 1TB 空间',
        promo_show: s.promo_show === '1',
      });
    }
    if (path === 'settings' && method === 'POST')
      return json({ ok: true, settings: await saveSettings(env, await readJson(req)),
        message: '设置已保存，分享页立即生效' });
    if (path === 'check' && method === 'GET') {
      const code = url.searchParams.get('alias') || '';
      return json({ taken: !code || await aliasTaken(env, code) });
    }
    if (path === 'parse' && method === 'POST') {
      const body = await readJson(req);
      const links = parse(String(body.raw || ''));
      return json({ ok: true, links: links.map((l) => ({
        platform: l.p, name: l.p === 'quark' ? '夸克' : l.p === 'baidu' ? '百度' : l.p,
        pwd: l.pwd || '',
      })) });
    }
    if (path === 'create' && method === 'POST')
      return json(await createShare(env, url.origin, await readJson(req)));
    if (path === 'bulk' && method === 'POST')
      return json(await bulkImport(env, url.origin, await readJson(req)));
    const statsMatch = path.match(/^resource\/([^/]+)\/stats$/);
    if (statsMatch && method === 'GET') {
      const r = await resourceStats(
        env, url.origin, decodeURIComponent(statsMatch[1]));
      return r ? json(r) : json({ error: '资源不存在或已经删除' }, 404);
    }
    const detail = path.match(/^resource\/([^/]+)$/);
    if (detail && method === 'GET') {
      const r = await resourceDetail(env, url.origin, decodeURIComponent(detail[1]));
      return r ? json(r) : json({ error: '资源不存在或已经删除' }, 404);
    }
    const action = path.match(/^resource\/([^/]+)\/action$/);
    if (action && method === 'POST')
      return json(await resourceAction(
        env, url.origin, decodeURIComponent(action[1]), await readJson(req)));
    return json({ error: '接口不存在' }, 404);
  } catch (e) {
    const msg = String(e?.message || '操作失败');
    return json({
      error: msg.startsWith('D1_') || msg.includes('SQLITE')
        ? '操作未完成，请检查数据库表是否完整' : msg,
    }, 400);
  }
}
