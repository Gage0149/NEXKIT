// Merged-edition tests: mock D1 (node:sqlite) + mock Feishu fetch.
// No real Cloudflare / Feishu credentials are used or needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker.js';

const root = new URL('..', import.meta.url);
const read = (name) => readFileSync(new URL(name, root), 'utf8');

/* ---------------- mock D1 ---------------- */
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

/* ---------------- mock Feishu ---------------- */
const feishuState = {
  records: [
    {
      record_id: 'rec_dual',
      fields: {
        '资源编号': 'VES-00015',
        '资源名称': '双盘测试资源',
        '资源简介': '简介',
        '资源分类': '教程',
        '标签': ['AI', '提示词'],
        '夸克网盘链接': { link: 'https://pan.quark.cn/s/quark111?pwd=qq11', text: '夸克' },
        '百度网盘链接': { link: 'https://pan.baidu.com/s/baidu222?pwd=bb22', text: '百度' },
        '资源封面': [{ file_token: 'tok123', url: 'https://example.com/x?extra=abc' }],
        '🍠小红书': '🟠未发布',
        '🐟咸鱼': '🟢已发布',
        '✖︎ Twitter': '🟠未发布',
        'NEXKIT状态': '',
      },
    },
    {
      record_id: 'rec_archived',
      fields: {
        '资源编号': 'VES-00016',
        '资源名称': '已归档资源',
        '夸克网盘链接': { link: 'https://pan.quark.cn/s/quark333', text: '夸克' },
        'NEXKIT状态': '已归档',
      },
    },
  ],
};

function installFeishuMock() {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (!url.startsWith('https://open.feishu.cn/')) return realFetch(input, init);
    const jsonRes = (data) =>
      new Response(JSON.stringify({ code: 0, data }), {
        headers: { 'Content-Type': 'application/json' },
      });
    if (url.includes('/auth/v3/tenant_access_token/internal'))
      return new Response(JSON.stringify({
        code: 0, tenant_access_token: 'mock-token', expire: 7200,
      }), { headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/drive/v1/medias/') && url.includes('/download'))
      return new Response('JPEGDATA', { headers: { 'Content-Type': 'image/jpeg' } });
    if (url.includes('/fields'))
      return jsonRes({ items: [
        { field_name: '资源分类', property: { options: [{ name: '教程' }] } },
        { field_name: '标签', property: { options: [{ name: 'AI' }] } },
      ] });
    const recordMatch = url.match(/\/records\/([^/?]+)/);
    if (recordMatch) {
      const id = decodeURIComponent(recordMatch[1]);
      const rec = feishuState.records.find((r) => r.record_id === id);
      if (!rec) return new Response(JSON.stringify({ code: 404, msg: 'not found' }), { status: 404 });
      if ((init.method || 'GET') === 'PUT') {
        const body = JSON.parse(init.body);
        Object.assign(rec.fields, body.fields);
        return jsonRes({ record: rec });
      }
      return jsonRes({ record: rec });
    }
    if (url.includes('/records')) {
      if ((init.method || 'GET') === 'POST') {
        const body = JSON.parse(init.body);
        const rec = { record_id: 'rec_created', fields: { ...body.fields } };
        feishuState.records.push(rec);
        return jsonRes({ record: rec });
      }
      return jsonRes({ items: feishuState.records, has_more: false });
    }
    return new Response(JSON.stringify({ code: 404, msg: 'mock miss: ' + url }), { status: 404 });
  };
  return () => { globalThis.fetch = realFetch; };
}

/* ---------------- harness ---------------- */
function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec(read('schema.sql'));
  // Pre-existing Pan data: old short link + legacy route + stats must survive.
  db.exec(`
    INSERT INTO resources(id,title,cover,enabled,created_at) VALUES('old1','旧资源','',1,'2026-01-01 00:00:00');
    INSERT INTO resource_links VALUES('old1','quark','oldquark','1111',1);
    INSERT INTO resource_links VALUES('old1','baidu','oldbaidu','',1);
    INSERT INTO resource_aliases VALUES('oldalias','old1','');
    INSERT INTO resource_aliases VALUES('oldxhs','old1','小红书');
    INSERT INTO legacy_routes VALUES('quark','oldquark','old1');
    INSERT INTO events_v3(resource_id,platform,kind,channel,visitor,source,device,country)
      VALUES('old1','','view','','v','直接/未知','桌面端','CN');
  `);
  const env = {
    DB: mockD1(db),
    ASSETS: {
      async fetch(req) {
        const { pathname } = new URL(req.url);
        if (pathname === '/index.html')
          return new Response('<html><title>NEXKIT 资源管理</title>app</html>',
            { headers: { 'Content-Type': 'text/html' } });
        return new Response('asset:' + pathname, { status: 200 });
      },
    },
    ADMIN_PASSWORD: 'test-password',
    VISITOR_SECRET: 'test-visitor-secret',
    FEISHU_APP_ID: 'mock-app',
    FEISHU_APP_SECRET: 'mock-secret',
    FEISHU_APP_TOKEN: 'mock-app-token',
    FEISHU_TABLE_ID: 'mock-table',
    FEISHU_ARCHIVE_FIELD: 'NEXKIT状态',
    BRAND: 'NEXKIT',
  };
  return { db, env };
}

const ctx = { waitUntil(p) { this.pending = Promise.resolve(p).catch(() => {}); } };
const call = (env, path, init = {}) =>
  worker.fetch(new Request('https://pan.example.com' + path, init), env, ctx);

async function login(env) {
  const res = await call(env, '/admin/login', {
    method: 'POST',
    headers: { Origin: 'https://pan.example.com', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: 'admin', password: 'test-password' }),
  });
  assert.equal(res.status, 303);
  const cookie = res.headers.get('set-cookie');
  assert.ok(cookie?.includes('__Host-nexkit_session='));
  return cookie.split(';')[0];
}

test('merged worker end-to-end (mock D1 + mock Feishu)', async (t) => {
  const restore = installFeishuMock();
  const { db, env } = makeEnv();
  try {
    await t.test('root redirects straight to login when signed out', async () => {
      const root = await call(env, '/');
      assert.equal(root.status, 303);
      assert.equal(root.headers.get('location'), '/admin/login');
    });

    await t.test('admin and api require the unified login', async () => {
      const admin = await call(env, '/admin');
      assert.equal(admin.status, 303);
      assert.match(admin.headers.get('location'), /\/admin\/login/);
      const api = await call(env, '/api/resources');
      assert.equal(api.status, 401);
      const pan = await call(env, '/admin/pan');
      assert.equal(pan.status, 303);
    });

    const cookie = await login(env);
    const auth = { Cookie: cookie, Origin: 'https://pan.example.com' };

    await t.test('root redirects to admin when signed in', async () => {
      const root = await call(env, '/', { headers: auth });
      assert.equal(root.status, 303);
      assert.equal(root.headers.get('location'), '/admin');
    });

    await t.test('old Pan alias and legacy route still work, dual-pan page', async () => {
      const page = await call(env, '/r/oldalias');
      assert.equal(page.status, 200);
      const body = await page.text();
      assert.match(body, /夸克网盘/);
      assert.match(body, /百度网盘/);
      assert.match(body, /<img class="panLogo" src="\/assets\/quark-logo\.png\?v=[\d.]+" alt="夸克网盘 logo"/);
      assert.match(body, /<img class="panLogo" src="\/assets\/baidu-logo\.png\?v=[\d.]+" alt="百度网盘 logo"/);
      assert.match(body, /max-width:600px/);
      assert.match(body, /class="diskGrid"/);
      assert.match(body, /grid-template-columns:1fr 1fr/);
      assert.doesNotMatch(body, /提取码|codeCopy/);
      // copy target carries ?pwd= so the pan page auto-fills the code
      assert.match(body, /data-value="https:\/\/pan\.quark\.cn\/s\/oldquark\?pwd=1111"/);
      assert.match(body, /src="\/assets\/logo\.png\?v=[\d.]+"/);
      assert.match(body, /rel="icon" href="\/assets\/favicon\.png\?v=[\d.]+"/);
      assert.doesNotMatch(body, /第三方|非网盘官方/);
      const legacy = await call(env, '/s/oldquark');
      assert.equal(legacy.status, 200);
      const missing = await call(env, '/s/never-registered');
      assert.equal(missing.status, 404);
    });

    await t.test('sync creates resources, random alias + code legacy, links; archived disabled', async () => {
      const res = await call(env, '/api/sync', { method: 'POST', headers: auth, body: '{}' });
      assert.equal(res.status, 200);
      const summary = await res.json();
      assert.equal(summary.total, 2);
      assert.equal(summary.created, 2);
      assert.equal(summary.disabled, 1);
      assert.deepEqual(summary.errors, []);

      const row = db.prepare("SELECT * FROM resources WHERE code='VES-00015'").get();
      assert.ok(row);
      assert.equal(row.feishu_record_id, 'rec_dual');
      assert.equal(row.cover_file_token, 'tok123');
      const aliasRow = db.prepare(
        "SELECT alias FROM resource_aliases WHERE resource_id=? AND channel=''").get(row.id);
      assert.match(aliasRow.alias, /^[abcdefghjkmnpqrstuvwxyz23456789]{8}$/, 'primary is random code');
      assert.equal(db.prepare("SELECT resource_id FROM alias_history WHERE alias='VES-00015'").get().resource_id, row.id, 'code parked as legacy');

      const page = await call(env, '/r/VES-00015');
      assert.equal(page.status, 200);
      const body = await page.text();
      assert.match(body, /双盘测试资源/);
      assert.match(body, /\/cover\/VES-00015/);
      assert.match(body, /pwd=qq11/);
      assert.match(body, /pwd=bb22/);
      assert.doesNotMatch(body, /提取码/);

      const archived = await call(env, '/r/VES-00016');
      assert.match(await archived.text(), /暂时无法访问/);
    });

    await t.test('public cover proxy serves Feishu attachment', async () => {
      const res = await call(env, '/cover/VES-00015');
      assert.equal(res.status, 200);
      assert.equal(await res.text(), 'JPEGDATA');
      assert.match(res.headers.get('cache-control'), /max-age=86400/);
      const disabled = await call(env, '/cover/VES-00016');
      assert.equal(disabled.status, 404);
    });

    await t.test('re-sync is idempotent', async () => {
      const before = db.prepare('SELECT COUNT(*) n FROM resources').get().n;
      const aliasesBefore = db.prepare('SELECT COUNT(*) n FROM resource_aliases').get().n;
      const res = await call(env, '/api/sync', { method: 'POST', headers: auth, body: '{}' });
      const summary = await res.json();
      assert.equal(summary.created, 0);
      assert.equal(summary.updated, 2);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM resources').get().n, before);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM resource_aliases').get().n, aliasesBefore);
    });

    await t.test('/api/share returns generic + channel links', async () => {
      const res = await call(env, '/api/share', {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ record_id: 'rec_dual', code: 'VES-00015' }),
      });
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.match(data.url, /^https:\/\/pan\.example\.com\/r\/[abcdefghjkmnpqrstuvwxyz23456789]{8}$/);
      assert.equal(data.legacyUrl, 'https://pan.example.com/r/VES-00015');
      for (const ch of ['小红书', '闲鱼', 'X', '微信'])
        assert.match(data.channels[ch], /^https:\/\/pan\.example\.com\/r\/[\w-]+$/);
    });

    await t.test('link change in Feishu keeps the same short link', async () => {
      feishuState.records[0].fields['夸克网盘链接'] =
        { link: 'https://pan.quark.cn/s/quark999?pwd=zz99', text: '夸克' };
      await call(env, '/api/sync', { method: 'POST', headers: auth, body: '{}' });
      const page = await call(env, '/r/VES-00015');
      const body = await page.text();
      assert.match(body, /quark999/);
      assert.match(body, /zz99/);
    });

    await t.test('archive via API disables share; restore re-enables', async () => {
      const del = await call(env, '/api/resources/rec_dual', { method: 'DELETE', headers: auth });
      assert.equal(del.status, 200);
      let page = await call(env, '/r/VES-00015');
      assert.match(await page.text(), /暂时无法访问/);
      const restoreRes = await call(env, '/api/resources/rec_dual/restore',
        { method: 'POST', headers: auth, body: '{}' });
      assert.equal(restoreRes.status, 200);
      page = await call(env, '/r/VES-00015');
      assert.match(await page.text(), /双盘测试资源/);
    });

    await t.test('create via API syncs single record into D1', async () => {
      const res = await call(env, '/api/resources', {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: {
          '资源编号': 'VES-00020',
          '资源名称': '新建资源',
          '夸克网盘链接': { link: 'https://pan.quark.cn/s/newquark1', text: 'x' },
        } }),
      });
      assert.equal(res.status, 201);
      const row = db.prepare("SELECT * FROM resources WHERE code='VES-00020'").get();
      assert.ok(row, 'created record synced to D1');
      const page = await call(env, '/r/VES-00020');
      assert.equal(page.status, 200);
    });

    await t.test('unified admin pages render with one login', async () => {
      const home = await call(env, '/admin', { headers: { Cookie: cookie } });
      assert.equal(home.status, 200);
      assert.match(await home.text(), /资源管理/);
      const pan = await call(env, '/admin/pan', { headers: { Cookie: cookie } });
      assert.equal(pan.status, 303);
      assert.equal(pan.headers.get('location'), '/admin#pan');
      const overview = await call(env, '/api/pan/overview', { headers: { Cookie: cookie } });
      assert.equal(overview.status, 200);
      const me = await call(env, '/api/me', { headers: { Cookie: cookie } });
      assert.equal(me.status, 200);
    });
  } finally {
    restore();
  }
});

test('migration-merge.sql applies on a v3.1.1-shaped DB and preserves rows', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE resources (id TEXT PRIMARY KEY,title TEXT NOT NULL,cover TEXT DEFAULT '',enabled INTEGER DEFAULT 1,created_at TEXT NOT NULL DEFAULT '2026-01-01 00:00:00',deleted_at TEXT);
    CREATE TABLE site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');
    CREATE TABLE alias_history (alias TEXT PRIMARY KEY,resource_id TEXT NOT NULL,channel TEXT NOT NULL DEFAULT '',retired_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE resource_aliases (alias TEXT PRIMARY KEY,resource_id TEXT NOT NULL,channel TEXT NOT NULL DEFAULT '',UNIQUE(resource_id,channel));
    INSERT INTO resources(id,title,enabled) VALUES('a','旧一',1),('b','旧二',1);
    INSERT INTO resource_aliases VALUES('aaa','a',''),('bbb','b','');
    INSERT INTO site_settings VALUES('brand','NEXKIT Pan');
  `);
  db.exec(read('migration-merge.sql'));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM resources').get().n, 2);
  assert.equal(db.prepare("SELECT value FROM site_settings WHERE key='brand'").get().value, 'NEXKIT Pan');
  const cols = db.prepare('PRAGMA table_info(resources)').all().map((c) => c.name);
  for (const col of ['code', 'feishu_record_id', 'category', 'tags', 'cover_file_token', 'synced_at'])
    assert.ok(cols.includes(col), 'missing column ' + col);
  // Partial unique index: multiple empty codes OK, duplicate real code rejected.
  db.exec("INSERT INTO resources(id,title,enabled) VALUES('c','旧三',1)");
  db.exec("UPDATE resources SET code='VES-1' WHERE id='a'");
  assert.throws(() => db.exec("UPDATE resources SET code='VES-1' WHERE id='b'"));
});
