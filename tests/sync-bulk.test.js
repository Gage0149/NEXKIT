// v1.1 regression tests: bulk sync efficiency/correctness at 300 records,
// /api/diagnostics shape (no secret values), JSON-only /api errors.
// Mock D1 (node:sqlite) + mock Feishu fetch; no real credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker.js';

const root = new URL('..', import.meta.url);
const read = (name) => readFileSync(new URL(name, root), 'utf8');

function mockD1(db, counters) {
  const prepare = (sql) => {
    counters.prepare++;
    let args = [];
    const stmt = {
      _sql: sql,
      get _args() { return args; },
      bind(...a) { args = a.map((v) => (v === undefined ? null : v)); return stmt; },
      async first() { counters.first++; (counters.firstSql ||= []).push(sql); return db.prepare(sql).get(...args) ?? null; },
      async all() { counters.all++; return { results: db.prepare(sql).all(...args) }; },
      async run() { counters.run++; (counters.runSql ||= []).push(sql); db.prepare(sql).run(...args); return { success: true }; },
    };
    return stmt;
  };
  return {
    prepare,
    async batch(statements) {
      counters.batch++;
      counters.batchSizes.push(statements.length);
      db.exec('BEGIN');
      try {
        for (const s of statements) db.prepare(s._sql).run(...s._args);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      return statements.map(() => ({ success: true }));
    },
  };
}

const feishuState = { records: [] };
for (let i = 1; i <= 300; i++) {
  const code = 'RES-' + String(i).padStart(4, '0');
  feishuState.records.push({
    record_id: 'rec_' + i,
    fields: {
      '资源编号': code,
      '资源名称': '资源' + i,
      '资源分类': '教程',
      '标签': ['AI'],
      '夸克网盘链接': { link: `https://pan.quark.cn/s/q${i}share?pwd=q${i}`, text: '夸克' },
      '百度网盘链接': { link: `https://pan.baidu.com/s/b${i}share?pwd=b${i}`, text: '百度' },
      'NEXKIT状态': i % 100 === 0 ? '已归档' : '',
    },
  });
}

function installFeishuMock() {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (!url.startsWith('https://open.feishu.cn/')) return realFetch(input, init);
    const jsonRes = (data) => new Response(JSON.stringify({ code: 0, data }),
      { headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/auth/v3/tenant_access_token/internal'))
      return new Response(JSON.stringify({
        code: 0, tenant_access_token: 'mock-token', expire: 7200,
      }), { headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/fields'))
      return jsonRes({ items: [
        { field_name: '资源编号' }, { field_name: '资源名称' },
        { field_name: '资源分类', property: { options: [{ name: '教程' }] } },
        { field_name: '标签', property: { options: [{ name: 'AI' }] } },
        { field_name: 'NEXKIT状态' },
      ] });
    if (url.includes('/records'))
      return jsonRes({ items: feishuState.records, has_more: false });
    return new Response(JSON.stringify({ code: 404, msg: 'mock miss: ' + url }),
      { status: 404 });
  };
  return () => { globalThis.fetch = realFetch; };
}

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  db.exec(read('schema.sql'));
  const counters = { prepare: 0, first: 0, all: 0, run: 0, batch: 0, batchSizes: [] };
  const env = {
    DB: mockD1(db, counters),
    ASSETS: { async fetch() { return new Response('asset', { status: 200 }); } },
    ADMIN_PASSWORD: 'test-password',
    VISITOR_SECRET: 'test-visitor-secret',
    FEISHU_APP_ID: 'mock-app',
    FEISHU_APP_SECRET: 'mock-secret',
    FEISHU_APP_TOKEN: 'mock-app-token',
    FEISHU_TABLE_ID: 'mock-table',
    FEISHU_ARCHIVE_FIELD: 'NEXKIT状态',
    BRAND: 'NEXKIT',
  };
  return { db, env, counters };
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

test('bulk sync of 300 records uses chunked batches, stays correct', async () => {
  const restore = installFeishuMock();
  const { db, env, counters } = makeEnv();
  try {
    const cookie = await login(env);
    const auth = { Cookie: cookie, Origin: 'https://pan.example.com' };
    Object.assign(counters, { prepare: 0, first: 0, all: 0, run: 0, batch: 0, batchSizes: [] });

    const res = await call(env, '/api/sync', { method: 'POST', headers: auth, body: '{}' });
    assert.equal(res.status, 200);
    const summary = await res.json();
    assert.equal(summary.total, 300);
    assert.equal(summary.created, 300);
    assert.equal(summary.updated, 0);
    assert.equal(summary.disabled, 3);
    assert.equal(summary.skipped, 0);
    assert.deepEqual(summary.errors, []);
    assert.deepEqual(summary.vanished, []);

    // Efficiency: a handful of preload reads + chunked batch writes,
    // NOT thousands of sequential per-record round trips.
    assert.ok(counters.all <= 6, `preload reads: ${counters.all}`);
    assert.equal(counters.first, 0, 'no per-record first() lookups');
    assert.equal(counters.run, 0, 'no per-record run() writes');
    assert.ok(counters.batch >= 2 && counters.batch <= 25,
      `batch calls: ${counters.batch}`);
    assert.ok(Math.max(...counters.batchSizes) <= 100, 'chunks capped at 100');

    assert.equal(db.prepare('SELECT COUNT(*) n FROM resources').get().n, 300);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM resource_links').get().n, 600);
    assert.equal(db.prepare(
      "SELECT COUNT(*) n FROM resource_aliases WHERE channel=''").get().n, 300);
    const row = db.prepare("SELECT * FROM resources WHERE code='RES-0001'").get();
    assert.equal(row.feishu_record_id, 'rec_1');
    const aliasRow = db.prepare(
      "SELECT alias FROM resource_aliases WHERE resource_id=? AND channel=''").get(row.id);
    assert.match(aliasRow.alias, /^[abcdefghjkmnpqrstuvwxyz23456789]{8}$/);
    assert.ok(db.prepare("SELECT 1 FROM alias_history WHERE alias='RES-0001'").get(), 'code legacy alias');
    const page = await call(env, '/r/RES-0001');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /资源1/);
    await ctx.pending; // flush waitUntil view-event insert before counter reset

    // Re-sync: all updates, no duplicates, still batched.
    Object.assign(counters, { first: 0, run: 0, batch: 0, batchSizes: [], firstSql: [], runSql: [] });
    const res2 = await call(env, '/api/sync', { method: 'POST', headers: auth, body: '{}' });
    const summary2 = await res2.json();
    assert.equal(summary2.created, 0);
    assert.equal(summary2.updated, 300);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM resources').get().n, 300);
    assert.equal(counters.first, 0, JSON.stringify(counters.firstSql));
    assert.equal(counters.run, 0, JSON.stringify(counters.runSql));

    // Duplicate code + duplicate record_id in Feishu: warned + skipped, no crash.
    feishuState.records.push(
      { record_id: 'rec_dup_code', fields: {
        '资源编号': 'RES-0001', '资源名称': '重复编号',
        '夸克网盘链接': { link: 'https://pan.quark.cn/s/otherq1', text: 'x' },
      } },
      { record_id: 'rec_2', fields: {
        '资源编号': 'RES-9999', '资源名称': '重复记录',
      } },
      { record_id: 'rec_link_conflict', fields: {
        '资源编号': 'RES-8888', '资源名称': '链接冲突',
        '夸克网盘链接': { link: 'https://pan.quark.cn/s/q1share', text: 'x' },
      } },
    );
    const res3 = await call(env, '/api/sync', { method: 'POST', headers: auth, body: '{}' });
    assert.equal(res3.status, 200);
    const summary3 = await res3.json();
    assert.equal(summary3.skipped, 2);
    assert.ok(summary3.errors.some((e) => e.includes('重复的资源编号')));
    assert.ok(summary3.errors.some((e) => e.includes('重复的 record_id')));
    assert.ok(summary3.errors.some((e) => e.includes('已绑定到另一条资源')));
    // Original RES-0001 untouched by the duplicate.
    assert.equal(db.prepare(
      "SELECT title FROM resources WHERE code='RES-0001'").get().title, '资源1');
  } finally {
    restore();
  }
});

test('diagnostics returns counts/booleans only, always JSON', async () => {
  const restore = installFeishuMock();
  const { env } = makeEnv();
  try {
    const unauth = await call(env, '/api/diagnostics');
    assert.equal(unauth.status, 401);
    assert.match(unauth.headers.get('content-type'), /application\/json/);

    const cookie = await login(env);
    const res = await call(env, '/api/diagnostics', { headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.ok(!text.includes('mock-secret'), 'no secret values');
    assert.ok(!text.includes('mock-app-token'), 'no token values');
    assert.ok(!text.includes('test-password'), 'no password values');
    const d = JSON.parse(text);
    assert.equal(d.ok, true);
    assert.equal(d.version, '1.8.0');
    assert.equal(d.env.FEISHU_APP_ID, true);
    assert.equal(d.env.FEISHU_TABLE_ID, true);
    assert.equal(d.archiveField, 'NEXKIT状态');
    assert.ok(d.feishu.total >= 300);
    assert.ok(d.feishu.withCode >= 300);
    assert.ok(d.feishu.withQuark >= 300);
    assert.equal(d.feishu.categoryFieldPresent, true);
    assert.equal(d.feishu.archiveFieldPresent, true);
    assert.equal(d.d1.migrationMergeApplied, true);
    assert.equal(d.d1.siteSettingsPresent, true);
    assert.equal(typeof d.d1.resources, 'number');
  } finally {
    restore();
  }
});

test('/api errors are JSON even when a handler throws', async () => {
  const { env } = makeEnv();
  env.LOGIN_LIMITER = { limit: async () => { throw new Error('limiter boom'); } };
  const res = await call(env, '/api/login', {
    method: 'POST',
    headers: { Origin: 'https://pan.example.com', 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'x' }),
  });
  assert.equal(res.status, 500);
  assert.match(res.headers.get('content-type'), /application\/json/);
  const data = await res.json();
  assert.match(data.error, /limiter boom/);
});

test('frontend surfaces HTTP status for non-JSON responses', () => {
  const app = read('public/assets/app.js');
  assert.match(app, /服务器错误（HTTP \$\{res\.status\}）/);
  assert.doesNotMatch(app, /服务器返回了无法识别的响应/);
  assert.match(app, /飞书返回 0 条/);
});
