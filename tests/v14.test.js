// v1.4: category chips / grid / modals CSS hooks, share fast path,
// unknown-tag save retry, cover cache headers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker.js';
import { ensureShare } from '../src/sync.js';

const root = new URL('..', import.meta.url);
const read = (name) => readFileSync(new URL(name, root), 'utf8');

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

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec(read('schema.sql'));
  db.exec(`
    INSERT INTO resources(id,title,cover,enabled,created_at,code,feishu_record_id,cover_file_token)
      VALUES('r1','测试资源','',1,'2026-01-01 00:00:00','VES-00001','rec_1','tok_cover');
    INSERT INTO resource_links VALUES('r1','quark','quark111','qq11',1);
  `);
  const env = {
    DB: mockD1(db),
    ASSETS: { async fetch() { return new Response('asset'); } },
    ADMIN_PASSWORD: 'test-password',
    VISITOR_SECRET: 'test-secret',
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
  return res.headers.get('set-cookie').split(';')[0];
}

test('v1.4 CSS: chips, menubar, 4-5 col grid, 4:3 covers, centered wide modals', () => {
  const css = read('public/assets/style.css');
  assert.match(css, /#categoryNav \.nav-item\{[^}]*border:1\.5px solid var\(--accent-border\)/);
  assert.match(css, /#categoryNav \.nav-item\.active\{[^}]*background:var\(--blue\)/);
  assert.match(css, /\.menubar \.brand\{flex:none;min-width:max-content\}/);
  assert.match(css, /@media\(min-width:1200px\)\{\.resource-grid\{grid-template-columns:repeat\(4/);
  assert.match(css, /@media\(min-width:1600px\)\{\.resource-grid\{grid-template-columns:repeat\(5/);
  assert.match(css, /\.cover\{height:auto;aspect-ratio:4\/3/);
  assert.match(css, /dialog\.modal\{margin:auto;inset:0/);
  assert.match(css, /#shareDialog\{width:min\(640px/);
  assert.match(css, /#resourceDialog\{width:min\(880px/);
  const app = read('public/assets/app.js');
  assert.match(app, /width="800" height="600" loading="lazy" decoding="async"/);
  assert.match(app, /shareCache/);
  assert.match(app, /正在生成分享链接/);
});

test('ensureShare fast path: synced resource needs no Feishu call, idempotent', async () => {
  const { db, env } = makeEnv();
  const realFetch = globalThis.fetch;
  let feishuCalls = 0;
  globalThis.fetch = async (...a) => { feishuCalls++; return realFetch(...a); };
  try {
    const a = await ensureShare(env, 'https://nex.example.com',
      { record_id: 'rec_1', code: 'VES-00001' });
    assert.equal(feishuCalls, 0, 'no Feishu round-trip for synced resource');
    assert.match(a.url, /^https:\/\/nex\.example\.com\/r\/[abcdefghjkmnpqrstuvwxyz23456789]{8}$/);
    assert.equal(a.legacyUrl, 'https://nex.example.com/r/VES-00001');
    assert.deepEqual(Object.keys(a.channels).sort(),
      ['X', '微信', '小红书', '闲鱼', '抖音'].sort());
    const b = await ensureShare(env, 'https://nex.example.com',
      { record_id: 'rec_1', code: 'VES-00001' });
    assert.deepEqual(b.channels, a.channels, 'channel aliases stable');
    assert.equal(b.url, a.url);
    const n = db.prepare('SELECT COUNT(*) n FROM resource_aliases').get().n;
    assert.equal(n, 6, 'generic + 5 channels, no duplicates');
  } finally { globalThis.fetch = realFetch; }
});

test('save with unknown tag retries without it, Chinese warning, no raw code', async () => {
  const { env } = makeEnv();
  const realFetch = globalThis.fetch;
  const created = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const jsonRes = (data, code = 0, status = 200) => new Response(
      JSON.stringify({ code, data, msg: code ? 'MultiSelectFieldConvFail' : 'ok' }),
      { status, headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/auth/v3/tenant_access_token/internal'))
      return new Response(JSON.stringify(
        { code: 0, tenant_access_token: 'mock', expire: 7200 }),
        { headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/fields'))
      return jsonRes({ items: [
        { field_name: '标签', property: { options: [{ name: 'AI' }] } },
      ] });
    if (url.includes('/records') && (init.method || 'GET') === 'POST') {
      const body = JSON.parse(init.body);
      if ((body.fields['标签'] || []).some((t) => t !== 'AI'))
        return jsonRes({}, 1254061, 400);
      created.push(body.fields);
      return jsonRes({ record: { record_id: 'rec_new', fields: body.fields } });
    }
    if (url.includes('/records/rec_new'))
      return jsonRes({ record: { record_id: 'rec_new', fields: created[0] || {} } });
    return jsonRes({}, 404, 404);
  };
  try {
    const cookie = await login(env);
    const res = await call(env, '/api/resources', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: 'https://pan.example.com',
                 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: {
        '资源编号': 'VES-00099', '资源名称': '新资源', '标签': ['AI', '妆造'],
      } }),
    });
    assert.equal(res.status, 201);
    const data = await res.json();
    assert.deepEqual(created[0]['标签'], ['AI'], 'unknown tag dropped on retry');
    assert.match(data.sync_warning, /妆造/);
    assert.match(data.sync_warning, /飞书.*标签.*选项/);
    assert.doesNotMatch(JSON.stringify(data), /MultiSelectFieldConvFail/);
  } finally { globalThis.fetch = realFetch; }
});

test('cover proxy: cache headers + Cache API hit on second view', async () => {
  const { env } = makeEnv();
  const realFetch = globalThis.fetch;
  let downloads = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes('/auth/v3/tenant_access_token/internal'))
      return new Response(JSON.stringify(
        { code: 0, tenant_access_token: 'mock', expire: 7200 }),
        { headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/download')) {
      downloads++;
      return new Response('JPEGDATA', { headers: { 'Content-Type': 'image/jpeg' } });
    }
    return realFetch(input, init);
  };
  const store = new Map();
  globalThis.caches = { default: {
    async match(req) { const r = store.get(req.url); return r ? r.clone() : undefined; },
    async put(req, res) { store.set(req.url, res.clone()); },
  } };
  try {
    const first = await call(env, '/cover/VES-00001');
    assert.equal(first.status, 200);
    assert.match(first.headers.get('cache-control'), /public, max-age=86400/);
    assert.match(first.headers.get('cache-control'), /stale-while-revalidate/);
    assert.equal(first.headers.get('x-cover-cache'), 'MISS');
    await ctx.pending;
    const second = await call(env, '/cover/VES-00001');
    assert.equal(second.headers.get('x-cover-cache'), 'HIT');
    assert.equal(downloads, 1, 'second view served from edge cache');
    assert.equal(await second.text(), 'JPEGDATA');
  } finally {
    globalThis.fetch = realFetch;
    delete globalThis.caches;
  }
});

test('share page has no display cover image (v2.4)', () => {
  const pub = read('src/public.js');
  assert.doesNotMatch(pub, /<img class="cover"/);
  assert.match(pub, /og:image/, 'link-preview image kept');
});
