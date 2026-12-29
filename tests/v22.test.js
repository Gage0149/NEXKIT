// v2.2: edit save survives unknown select options (pre-validate +
// progressive fallback), tag picker panel, modal scroll lock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker.js';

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
    INSERT INTO resources(id,title,cover,enabled,created_at,code,feishu_record_id)
      VALUES('r1','旧标题','',1,'2026-01-01 00:00:00','VES-00001','rec_1');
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

const FIELDS = [
  { field_name: '资源分类', property: { options: [{ name: '教程' }, { name: '游戏' }] } },
  { field_name: '标签', property: { options: [{ name: 'AI' }, { name: '教程' }] } },
  { field_name: '🍠小红书', property: { options: [{ name: '🟢已发布' }, { name: '🟠未发布' }] } },
  { field_name: '🐟咸鱼', property: { options: [{ name: '🟢已发布' }, { name: '🟠未发布' }] } },
  { field_name: '✖︎ Twitter', property: { options: [{ name: '🟢已发布' }, { name: '🟠未发布' }] } },
];

/**
 * Mock Feishu. `onWrite(fields, attempt)` returns {code,msg} to fail
 * the write or null to accept. Accepted writes are captured and the
 * record GET (used by D1 sync) echoes the last accepted fields.
 */
function mockFeishu({ metaFails = false, onWrite = () => null } = {}) {
  const writes = [];
  let attempt = 0;
  let saved = null;
  const jsonRes = (data, code = 0, msg = 'ok', status = 200) => new Response(
    JSON.stringify({ code, data, msg }),
    { status, headers: { 'Content-Type': 'application/json' } });
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes('/auth/v3/tenant_access_token/internal'))
      return new Response(JSON.stringify(
        { code: 0, tenant_access_token: 'mock', expire: 7200 }),
        { headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/fields'))
      return metaFails
        ? jsonRes({}, 999, 'internal error', 500)
        : jsonRes({ items: FIELDS });
    if (url.includes('/records/rec_1') && (init.method || 'GET') === 'PUT') {
      const body = JSON.parse(init.body);
      attempt++;
      const fail = onWrite(body.fields, attempt);
      if (fail) return jsonRes({}, fail.code, fail.msg, 400);
      writes.push(body.fields);
      saved = body.fields;
      return jsonRes({ record: { record_id: 'rec_1', fields: body.fields } });
    }
    if (url.includes('/records/rec_1'))
      return jsonRes({ record: { record_id: 'rec_1', fields: {
        '资源编号': 'VES-00001', '资源名称': saved?.['资源名称'] || '旧标题',
        ...(saved || {}),
      } } });
    return jsonRes({}, 404, 'not found', 404);
  };
  return { writes, attempts: () => attempt };
}

async function putResource(env, cookie, fields) {
  const res = await call(env, '/api/resources/rec_1', {
    method: 'PUT',
    headers: { Cookie: cookie, Origin: 'https://pan.example.com',
               'Content-Type': 'application/json' },
    body: JSON.stringify({ fields }),
  });
  return { res, data: await res.json() };
}

test('edit with unknown tag/category/status: rest saves, warning lists them', async () => {
  const { db, env } = makeEnv();
  const realFetch = globalThis.fetch;
  const mock = mockFeishu();
  try {
    const cookie = await login(env);
    const { res, data } = await putResource(env, cookie, {
      '资源编号': 'VES-00001',
      '资源名称': '新标题',
      '资源分类': '不存在的分类',
      '标签': ['AI', '妆造'],
      '🍠小红书': '待发布',
      '夸克网盘链接': { link: 'https://pan.quark.cn/s/new', text: 'x' },
    });
    assert.equal(res.status, 200);
    assert.equal(mock.writes.length, 1, 'pre-validated: single write, no retry');
    const saved = mock.writes[0];
    assert.equal(saved['资源名称'], '新标题');
    assert.deepEqual(saved['标签'], ['AI'], 'unknown tag dropped');
    assert.ok(!('资源分类' in saved), 'unknown category omitted, old value preserved');
    assert.ok(!('🍠小红书' in saved), 'unknown publish status omitted');
    assert.match(data.sync_warning, /已保存/);
    assert.match(data.sync_warning, /妆造/);
    assert.match(data.sync_warning, /不存在的分类/);
    assert.doesNotMatch(JSON.stringify(data), /FieldConvFail/);
    const row = db.prepare("SELECT title FROM resources WHERE id='r1'").get();
    assert.equal(row.title, '新标题', 'D1 synced after Feishu save');
  } finally { globalThis.fetch = realFetch; }
});

test('meta unavailable + numeric 1254063: fallback drops selects, edit lands', async () => {
  const { env } = makeEnv();
  const realFetch = globalThis.fetch;
  const mock = mockFeishu({
    metaFails: true,
    onWrite: (fields) => Array.isArray(fields['标签']) && fields['标签'].length
      ? { code: 1254063, msg: '多选字段错误' } : null,
  });
  try {
    const cookie = await login(env);
    const { res, data } = await putResource(env, cookie, {
      '资源编号': 'VES-00001', '资源名称': '兜底标题', '标签': ['妆造'],
    });
    assert.equal(res.status, 200);
    assert.ok(mock.attempts() >= 2, 'first write rejected, fallback accepted');
    assert.equal(mock.writes[0]['资源名称'], '兜底标题');
    assert.ok(!('标签' in mock.writes[0]), 'v2.3: rejected tags omitted, old value preserved');
    assert.match(data.sync_warning, /已保存/);
  } finally { globalThis.fetch = realFetch; }
});

test('normal edit saves unchanged with no warning', async () => {
  const { env } = makeEnv();
  const realFetch = globalThis.fetch;
  const mock = mockFeishu();
  try {
    const cookie = await login(env);
    const { res, data } = await putResource(env, cookie, {
      '资源编号': 'VES-00001', '资源名称': '正常标题',
      '资源分类': '教程', '标签': ['AI', '教程'], '🍠小红书': '🟢已发布',
    });
    assert.equal(res.status, 200);
    assert.equal(data.sync_warning, undefined);
    assert.deepEqual(mock.writes[0]['标签'], ['AI', '教程']);
    assert.equal(mock.writes[0]['资源分类'], '教程');
  } finally { globalThis.fetch = realFetch; }
});

test('non-select Feishu error surfaces in Chinese, save reports failure', async () => {
  const { env } = makeEnv();
  const realFetch = globalThis.fetch;
  mockFeishu({ onWrite: () => ({ code: 1254036, msg: 'no permission' }) });
  try {
    const cookie = await login(env);
    const { res, data } = await putResource(env, cookie, {
      '资源编号': 'VES-00001', '资源名称': '标题',
    });
    assert.equal(res.status, 502);
    assert.match(data.error, /权限/);
    assert.doesNotMatch(data.error, /permission/i);
  } finally { globalThis.fetch = realFetch; }
});

test('tag picker panel + modal scroll lock hooks', () => {
  const html = read('public/index.html');
  assert.match(html, /id="tagPickerField"/);
  assert.match(html, /id="tagPanel"/);
  assert.match(html, /id="tagSearch"/);
  assert.doesNotMatch(html, /逗号分隔/);
  const app = read('public/assets/app.js');
  assert.match(app, /function setupTagPicker/);
  assert.match(app, /data-tag-toggle/);
  assert.match(app, /data-tag-remove/);
  assert.match(app, /feishuTagOptions/);
  assert.match(app, /"标签": \[\.\.\.state\.selectedTags\]/);
  assert.match(app, /function lockBodyScroll/);
  assert.match(app, /function openModal/);
  assert.match(app, /addEventListener\("close"/);
  assert.doesNotMatch(app, /\.showModal\(\)(?!;)/); // only via openModal
  assert.equal((app.match(/\.showModal\(\)/g) || []).length, 2); // openModal + v2.7 confirmModal
  const css = read('public/assets/style.css');
  assert.match(css, /body\.modal-open\{overflow:hidden;position:fixed/);
  assert.match(css, /dialog\.modal\{overscroll-behavior:contain\}/);
  assert.match(css, /\.tag-options\{[^}]*flex-wrap:wrap[^}]*max-height:196px[^}]*overflow-y:auto/);
});
