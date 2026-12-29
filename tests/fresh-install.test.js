// Fresh-install test: brand-new empty D1 + ONLY schema.sql (no migrations,
// no pre-existing Pan data), then login → sync 3 mock Feishu records →
// share page → diagnostics → admin-pan stats/settings render.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker.js';

const read = (name) => readFileSync(new URL(name, new URL('..', import.meta.url)), 'utf8');

function mockD1(db) {
  const prepare = (sql) => {
    let args = [];
    const stmt = {
      _sql: sql,
      get _args() { return args; },
      bind(...a) { args = a.map((v) => (v === undefined ? null : v)); return stmt; },
      async first() { return db.prepare(sql).get(...args) ?? null; },
      async all() { return { results: db.prepare(sql).all(...args) }; },
      async run() { db.prepare(sql).run(...args); return { success: true }; },
    };
    return stmt;
  };
  return {
    prepare,
    async batch(statements) {
      db.exec('BEGIN');
      try {
        for (const s of statements) db.prepare(s._sql).run(...s._args);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      return statements.map(() => ({ success: true }));
    },
  };
}

const records = [
  { record_id: 'rec_f1', fields: {
    '资源编号': 'FRESH-001', '资源名称': '全新双盘资源', '资源简介': '简介',
    '资源分类': '教程', '标签': ['AI'],
    '夸克网盘链接': { link: 'https://pan.quark.cn/s/freshq1?pwd=fq11', text: '夸克' },
    '百度网盘链接': { link: 'https://pan.baidu.com/s/freshb1?pwd=fb22', text: '百度' },
    '🍠小红书': '🟠未发布', '🐟咸鱼': '🟢已发布', '✖︎ Twitter': '🟠未发布',
    '网盘链接状态': '正常', 'NEXKIT状态': '',
  } },
  { record_id: 'rec_f2', fields: {
    '资源编号': 'FRESH-002', '资源名称': '只有夸克',
    '夸克网盘链接': { link: 'https://pan.quark.cn/s/freshq2', text: '夸克' },
    'NEXKIT状态': '',
  } },
  { record_id: 'rec_f3', fields: {
    '资源编号': 'FRESH-003', '资源名称': '已归档资源',
    '夸克网盘链接': { link: 'https://pan.quark.cn/s/freshq3', text: '夸克' },
    'NEXKIT状态': '已归档',
  } },
];

function installFeishuMock() {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (!url.startsWith('https://open.feishu.cn/')) return realFetch(input, init);
    const jsonRes = (data) => new Response(JSON.stringify({ code: 0, data }),
      { headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/auth/v3/tenant_access_token/internal'))
      return new Response(JSON.stringify({ code: 0, tenant_access_token: 'mock', expire: 7200 }),
        { headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/fields'))
      return jsonRes({ items: [
        { field_name: '资源分类', property: { options: [{ name: '教程' }] } },
        { field_name: '标签', property: { options: [{ name: 'AI' }] } },
        { field_name: 'NEXKIT状态', property: { options: [{ name: '已归档' }] } },
      ] });
    if (url.includes('/records')) return jsonRes({ items: records, has_more: false });
    return new Response(JSON.stringify({ code: 404, msg: 'mock miss' }), { status: 404 });
  };
  return () => { globalThis.fetch = realFetch; };
}

test('fresh install: schema.sql alone on empty D1 runs core flows', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(read('schema.sql')); // ONLY schema.sql — no migration files

  // Every table/column/index the code references must exist.
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  for (const t of ['resources', 'resource_links', 'resource_aliases', 'legacy_routes',
    'links', 'aliases', 'events', 'events_v3', 'site_settings', 'alias_history'])
    assert.ok(tables.includes(t), 'missing table ' + t);
  const cols = db.prepare('PRAGMA table_info(resources)').all().map((c) => c.name);
  for (const c of ['id', 'title', 'cover', 'enabled', 'created_at', 'deleted_at', 'code',
    'feishu_record_id', 'category', 'tags', 'description', 'cover_file_token', 'cover_extra',
    'publish_xhs', 'publish_xianyu', 'publish_twitter', 'link_status', 'synced_at'])
    assert.ok(cols.includes(c), 'missing resources column ' + c);
  const indexes = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r.name);
  for (const i of ['resources_code_unique', 'resources_feishu_record_unique',
    'resources_created_at', 'resources_synced_at', 'resource_links_active',
    'ev3_date', 'events_date'])
    assert.ok(indexes.includes(i), 'missing index ' + i);
  // Default settings seeded; database otherwise empty.
  assert.equal(db.prepare('SELECT COUNT(*) n FROM resources').get().n, 0);
  assert.ok(db.prepare("SELECT value FROM site_settings WHERE key='brand'").get());

  const env = {
    DB: mockD1(db),
    ASSETS: { async fetch(req) {
      const { pathname } = new URL(req.url);
      return pathname === '/index.html'
        ? new Response('<html><title>NEXKIT 资源管理</title>app</html>',
            { headers: { 'Content-Type': 'text/html' } })
        : new Response('asset:' + pathname);
    } },
    ADMIN_PASSWORD: 'fresh-password',
    VISITOR_SECRET: 'fresh-visitor-secret',
    FEISHU_APP_ID: 'mock-app', FEISHU_APP_SECRET: 'mock-secret',
    FEISHU_APP_TOKEN: 'mock-app-token', FEISHU_TABLE_ID: 'mock-table',
    FEISHU_ARCHIVE_FIELD: 'NEXKIT状态', BRAND: 'NEXKIT',
  };
  const ctx = { waitUntil(p) { this.pending = Promise.resolve(p).catch(() => {}); } };
  const call = (path, init = {}) =>
    worker.fetch(new Request('https://pan.example.com' + path, init), env, ctx);

  const restore = installFeishuMock();
  try {
    // Unauthenticated API is JSON 401 (deploy verification step).
    const me = await call('/api/me');
    assert.equal(me.status, 401);
    assert.match(me.headers.get('content-type'), /json/);

    // Login.
    const loginRes = await call('/admin/login', {
      method: 'POST',
      headers: { Origin: 'https://pan.example.com',
        'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username: 'admin', password: 'fresh-password' }),
    });
    assert.equal(loginRes.status, 303);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];
    const auth = { Cookie: cookie, Origin: 'https://pan.example.com' };

    // Sync 3 records into the empty DB.
    const sync = await call('/api/sync', { method: 'POST', headers: auth, body: '{}' });
    assert.equal(sync.status, 200);
    const summary = await sync.json();
    assert.equal(summary.total, 3);
    assert.equal(summary.created, 3);
    assert.equal(summary.disabled, 1);
    assert.deepEqual(summary.errors, []);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM resource_links').get().n, 4);

    // Share page by code alias, dual-pan, no disclaimer.
    const page = await call('/r/FRESH-001');
    assert.equal(page.status, 200);
    const body = await page.text();
    assert.match(body, /全新双盘资源/);
    assert.match(body, /夸克网盘/);
    assert.match(body, /百度网盘/);
    assert.doesNotMatch(body, /第三方|非网盘官方/);
    const archived = await call('/r/FRESH-003');
    assert.match(await archived.text(), /暂时无法访问/);

    // Diagnostics: healthy fresh DB.
    const diagRes = await call('/api/diagnostics', { headers: auth });
    assert.equal(diagRes.status, 200);
    const diag = await diagRes.json();
    assert.equal(diag.feishu.total, 3);
    assert.equal(diag.d1.resources, 3);
    assert.equal(diag.d1.syncedResources, 3);
    assert.equal(diag.d1.migrationMergeApplied, true);
    assert.equal(diag.d1.siteSettingsPresent, true);

    // Admin pages render (stats queries touch events/events_v3/settings).
    const home = await call('/admin', { headers: { Cookie: cookie } });
    assert.equal(home.status, 200);
    const pan = await call('/admin/pan', { headers: { Cookie: cookie } });
    assert.equal(pan.status, 303);
    assert.equal(pan.headers.get('location'), '/admin#pan');
    const analytics = await call('/admin/pan?tab=analytics', { headers: { Cookie: cookie } });
    assert.equal(analytics.status, 303);
    assert.equal(analytics.headers.get('location'), '/admin#stats');
    const overview = await call('/api/pan/overview', { headers: auth });
    assert.equal(overview.status, 200);
  } finally {
    restore();
  }
});
