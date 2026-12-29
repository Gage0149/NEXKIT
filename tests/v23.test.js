// v2.3: bulletproof Feishu save (bisect/drop field groups on ANY
// field error, core edit always lands, skipped fields + Feishu error
// code reported), category chips + full-width tag field, hard modal
// scroll lock (position:fixed + wheel guard over backdrop).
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

// Strict Feishu: publish options are PLAIN （已发布/未发布， no emoji),
// 网盘链接状态 is really a single-select, hyperlink must be {link}
// only, 资源编号 is formula (write rejected). Meta knows the truth.
const FIELDS = [
  { field_name: '资源编号', type: 20 },
  { field_name: '资源名称', type: 1 },
  { field_name: '资源简介', type: 1 },
  { field_name: '资源分类', type: 3, property: { options: [{ name: '教程' }, { name: '游戏' }] } },
  { field_name: '标签', type: 4, property: { options: [{ name: 'AI' }, { name: '教程' }] } },
  { field_name: '夸克网盘链接', type: 15 },
  { field_name: '百度网盘链接', type: 15 },
  { field_name: '网盘链接状态', type: 3, property: { options: [{ name: '正常' }, { name: '失效' }] } },
  { field_name: '🍠小红书', type: 3, property: { options: [{ name: '已发布' }, { name: '未发布' }] } },
  { field_name: '🐟咸鱼', type: 3, property: { options: [{ name: '已发布' }, { name: '未发布' }] } },
  { field_name: '✖︎ Twitter', type: 3, property: { options: [{ name: '已发布' }, { name: '未发布' }] } },
  { field_name: '资源封面', type: 17 },
];

function mockStrictFeishu({ metaFails = false } = {}) {
  const writes = [];
  let saved = null;
  const jsonRes = (data, code = 0, msg = 'ok', status = 200) => new Response(
    JSON.stringify({ code, data, msg }),
    { status, headers: { 'Content-Type': 'application/json' } });
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes('/auth/v3/tenant_access_token/internal'))
      return jsonRes({ tenant_access_token: 'mock', expire: 7200 });
    if (url.includes('/fields'))
      return metaFails
        ? jsonRes({}, 999, 'internal error', 500)
        : jsonRes({ items: FIELDS });
    if (url.includes('/records/rec_1') && (init.method || 'GET') === 'PUT') {
      const f = JSON.parse(init.body).fields;
      const reject = (code, msg) => jsonRes({}, code, msg, 400);
      if ('资源编号' in f) return reject(1254060, 'TextFieldConvFail');
      if (Array.isArray(f['标签']) &&
          f['标签'].some((t) => !['AI', '教程'].includes(t)))
        return reject(1254063, 'MultiSelectFieldConvFail');
      if (f['网盘链接状态'] && !['正常', '失效'].includes(f['网盘链接状态']))
        return reject(1254062, 'SingleSelectFieldConvFail');
      for (const k of ['🍠小红书', '🐟咸鱼', '✖︎ Twitter'])
        if (f[k] && !['已发布', '未发布'].includes(f[k]))
          return reject(1254062, 'SingleSelectFieldConvFail');
      for (const k of ['夸克网盘链接', '百度网盘链接']) {
        const v = f[k];
        if (v && typeof v === 'object' && 'text' in v)
          return reject(1254064, 'URLFieldConvFail');
        if (typeof v === 'string' && v)
          return reject(1254064, 'URLFieldConvFail');
      }
      writes.push(f);
      saved = f;
      return jsonRes({ record: { record_id: 'rec_1', fields: f } });
    }
    if (url.includes('/records/rec_1'))
      return jsonRes({ record: { record_id: 'rec_1', fields: {
        '资源编号': 'VES-00001',
        '资源名称': saved?.['资源名称'] || '旧标题',
        ...(saved || {}),
      } } });
    return jsonRes({}, 404, 'not found', 404);
  };
  return { writes };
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

const EDIT = {
  '资源编号': 'VES-00001',
  '资源名称': '新标题',
  '资源分类': '教程',
  '标签': ['AI', '妆造'],
  '资源简介': '新简介',
  '夸克网盘链接': { link: 'https://pan.quark.cn/s/new', text: 'https://pan.quark.cn/s/new' },
  '百度网盘链接': { link: 'https://pan.baidu.com/s/new', text: 'https://pan.baidu.com/s/new' },
  '网盘链接状态': '🟢夸克正常 🟢百度正常',
  '🍠小红书': '🟢已发布',
  '🐟咸鱼': '🟠未发布',
  '✖︎ Twitter': '🟢已发布',
};

test('strict Feishu: unknown tag + status select + hyperlink + formula code, core still lands', async () => {
  const { db, env } = makeEnv();
  const realFetch = globalThis.fetch;
  const mock = mockStrictFeishu();
  try {
    const cookie = await login(env);
    const { res, data } = await putResource(env, cookie, EDIT);
    assert.equal(res.status, 200, JSON.stringify(data));
    assert.ok(mock.writes.length >= 1, 'accepted writes');
    const saved = mock.writes[mock.writes.length - 1];
    assert.equal(saved['资源名称'], '新标题', 'core title landed');
    assert.equal(saved['资源简介'], '新简介');
    assert.deepEqual(saved['夸克网盘链接'], { link: 'https://pan.quark.cn/s/new' },
      'hyperlink format variant landed');
    assert.deepEqual(saved['标签'], ['AI'], 'unknown tag dropped, known kept');
    assert.equal(saved['🍠小红书'], '已发布', 'emoji status mapped to plain option');
    assert.equal(saved['资源分类'], '教程');
    assert.ok(!('资源编号' in saved), 'formula code dropped by bisect');
    assert.ok(!('网盘链接状态' in saved), 'bad link-status dropped by bisect');
    assert.ok(data.skipped_fields.some((s) => s.includes('妆造')));
    assert.ok(data.skipped_fields.includes('网盘链接状态'));
    assert.ok(data.skipped_fields.includes('资源编号'));
    assert.ok(data.feishu_error.code, 'feishu error code reported');
    assert.match(data.sync_warning, /已保存/);
    assert.match(data.sync_warning, /错误码/);
    const row = db.prepare("SELECT title FROM resources WHERE id='r1'").get();
    assert.equal(row.title, '新标题', 'D1 synced');
  } finally { globalThis.fetch = realFetch; }
});

test('meta fetch failure: bisect alone still lands core edit', async () => {
  const { env } = makeEnv();
  const realFetch = globalThis.fetch;
  const mock = mockStrictFeishu({ metaFails: true });
  try {
    const cookie = await login(env);
    const { res, data } = await putResource(env, cookie, EDIT);
    assert.equal(res.status, 200, JSON.stringify(data));
    const saved = mock.writes[mock.writes.length - 1];
    assert.equal(saved['资源名称'], '新标题');
    assert.deepEqual(saved['夸克网盘链接'], { link: 'https://pan.quark.cn/s/new' });
    assert.ok(data.skipped_fields.length >= 3, 'dropped groups reported');
    assert.ok(data.feishu_error.code);
  } finally { globalThis.fetch = realFetch; }
});

test('total Feishu rejection: error carries code + attempts note', async () => {
  const { env } = makeEnv();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const jsonRes = (data, code = 0, msg = 'ok', status = 200) => new Response(
      JSON.stringify({ code, data, msg }),
      { status, headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/auth/v3/tenant_access_token/internal'))
      return jsonRes({ tenant_access_token: 'mock', expire: 7200 });
    if (url.includes('/fields')) return jsonRes({ items: FIELDS });
    return jsonRes({}, 1254060, 'TextFieldConvFail', 400);
  };
  try {
    const cookie = await login(env);
    const { res, data } = await putResource(env, cookie, EDIT);
    assert.equal(res.status, 502);
    assert.equal(data.code, 1254060);
    assert.equal(data.feishu_msg, 'TextFieldConvFail');
    assert.match(data.error, /截图/);
  } finally { globalThis.fetch = realFetch; }
});

test('category chips + full-width tag field + hard scroll lock hooks', () => {
  const html = read('public/index.html');
  assert.match(html, /id="categoryChips"/);
  assert.match(html, /<input type="hidden" id="fieldCategory"/);
  assert.doesNotMatch(html, /<select id="fieldCategory">/);
  assert.match(html, /class="wide tag-field"/);
  assert.match(html, /class="wide category-field"/);
  const app = read('public/assets/app.js');
  assert.match(app, /function renderCategoryChips/);
  assert.match(app, /data-category-chip/);
  assert.match(app, /skipped_fields/);
  assert.match(app, /飞书错误码/);
  assert.match(app, /position:fixed|modal-open/);
  assert.match(app, /modalScrollGuard/);
  assert.match(app, /addEventListener\("wheel", modalScrollGuard, \{ passive: false, capture: true \}\)/);
  assert.match(app, /lockedScrollY/);
  const css = read('public/assets/style.css');
  assert.match(css, /\.form-grid>\.wide\{grid-column:1\/-1\}/);
  assert.match(css, /\.category-chips\{[^}]*flex-wrap:wrap/);
  assert.match(css, /body\.modal-open\{overflow:hidden;position:fixed/);
  assert.match(css, /html\.modal-open\{overflow:hidden\}/);
});
