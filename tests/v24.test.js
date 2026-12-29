// v2.4: category back to <select>, cover paste/drag upload,
// 网盘链接状态 multi-select chips (text-compatible storage, real
// select/multi conversion on save), detail cover 4/3, 复制文案
// button, share page without display cover + direct-jump buttons.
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
      _sql: sql, get _args() { return args; },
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

const ctx = { waitUntil(p) { this.pending = Promise.resolve(p).catch(() => {}); } };

test('share page: no display cover, direct-jump button per pan counts as open', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(read('schema.sql'));
  db.exec(`
    INSERT INTO resources(id,title,code,cover,cover_file_token,enabled,created_at)
      VALUES('r1','熊孩子国学','VES-00001','','tok123',1,'2026-01-01 00:00:00');
    INSERT INTO resource_links VALUES('r1','quark','quark111','qq11',1);
    INSERT INTO resource_links VALUES('r1','baidu','baidu222','bb22',1);
    INSERT INTO resource_aliases VALUES('k7x9p2qm','r1','');
  `);
  const env = {
    DB: mockD1(db), ADMIN_PASSWORD: 'pw123', VISITOR_SECRET: 'vs',
    ASSETS: { async fetch() { return new Response('asset'); } },
  };
  const pending = [];
  const c = { waitUntil(p) { pending.push(Promise.resolve(p)); } };
  const call = (path, init = {}) => worker.fetch(
    new Request('https://nex.example.com' + path, init), env, c);
  const res = await call('/r/k7x9p2qm');
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.doesNotMatch(body, /<img class="cover"/, 'display cover removed');
  assert.doesNotMatch(body, /第三方分享服务|非网盘官方/, 'red line: no disclaimer');
  assert.match(body, /直接打开夸克链接 ↗/);
  assert.match(body, /直接打开百度链接 ↗/);
  assert.match(body, /class="btn secondary direct" href="\?action=open&p=quark" target="_blank"/);
  assert.match(body, /打开夸克 App/);
  assert.match(body, /复制夸克链接/);
  assert.match(body, /diskGrid/, 'dual square boxes kept');
  // direct jump = action=open: redirects to pan URL with ?pwd= and
  // records exactly one open
  const jump = await call('/r/k7x9p2qm?action=open&p=quark');
  assert.equal(jump.status, 303);
  assert.match(jump.headers.get('location') || '', /pan\.quark\.cn\/s\/quark111\?pwd=qq11/);
  await Promise.all(pending.splice(0));
  const opens = db.prepare(
    "SELECT COUNT(*) n FROM events_v3 WHERE kind='open'").get().n;
  assert.equal(opens, 1, 'direct jump counted as one open');
});

test('link status chips value converts to Feishu multi-select array on save', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(read('schema.sql'));
  db.exec(`INSERT INTO resources(id,title,cover,enabled,created_at,code,feishu_record_id)
    VALUES('r1','旧标题','',1,'2026-01-01 00:00:00','VES-00001','rec_1');`);
  const env = {
    DB: mockD1(db),
    ASSETS: { async fetch() { return new Response('asset'); } },
    ADMIN_PASSWORD: 'test-password', VISITOR_SECRET: 'vs',
    FEISHU_APP_ID: 'mock-app', FEISHU_APP_SECRET: 'mock-secret',
    FEISHU_APP_TOKEN: 'mock-token', FEISHU_TABLE_ID: 'mock-table',
    FEISHU_ARCHIVE_FIELD: 'NEXKIT状态', BRAND: 'NEXKIT',
  };
  const FIELDS = [
    { field_name: '资源编号', type: 1 },
    { field_name: '资源名称', type: 1 },
    { field_name: '资源简介', type: 1 },
    { field_name: '资源分类', type: 3, property: { options: [{ name: '教程' }] } },
    { field_name: '标签', type: 4, property: { options: [{ name: 'AI' }] } },
    { field_name: '夸克网盘链接', type: 15 },
    { field_name: '百度网盘链接', type: 15 },
    // 网盘链接状态 in this table is really a multi-select
    { field_name: '网盘链接状态', type: 4, ui_type: 'MultiSelect',
      property: { options: [{ name: '夸克正常' }, { name: '百度正常' },
                            { name: '夸克失效' }, { name: '百度失效' }] } },
    { field_name: '🍠小红书', type: 3, property: { options: [{ name: '已发布' }] } },
    { field_name: '🐟咸鱼', type: 3, property: { options: [{ name: '已发布' }] } },
    { field_name: '✖︎ Twitter', type: 3, property: { options: [{ name: '已发布' }] } },
    { field_name: '资源封面', type: 17 },
  ];
  const writes = [];
  const realFetch = globalThis.fetch;
  const jsonRes = (data, code = 0, msg = 'ok', status = 200) => new Response(
    JSON.stringify({ code, data, msg }),
    { status, headers: { 'Content-Type': 'application/json' } });
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes('/auth/v3/tenant_access_token/internal'))
      return jsonRes({ tenant_access_token: 'tok', expire: 7200 });
    if (url.includes('/fields')) return jsonRes({ items: FIELDS });
    if (url.includes('/records/rec_1') && (init.method || 'GET') === 'PUT') {
      const f = JSON.parse(init.body).fields;
      // strict multi-select: a plain string is rejected
      if ('网盘链接状态' in f && !Array.isArray(f['网盘链接状态']) &&
          f['网盘链接状态'] !== null)
        return jsonRes({}, 1254063, 'MultiSelectFieldConvFail', 400);
      writes.push(f);
      return jsonRes({ record: { record_id: 'rec_1', fields: f } });
    }
    if (url.includes('/records/rec_1'))
      return jsonRes({ record: { record_id: 'rec_1', fields: {
        '资源编号': 'VES-00001', '资源名称': '新标题' } } });
    return jsonRes({}, 404, 'not found', 404);
  };
  try {
    const call = (path, init = {}) => worker.fetch(
      new Request('https://pan.example.com' + path, init), env, ctx);
    const loginRes = await call('/admin/login', {
      method: 'POST',
      headers: { Origin: 'https://pan.example.com',
                 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username: 'admin', password: 'test-password' }),
    });
    assert.equal(loginRes.status, 303);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];
    const res = await call('/api/resources/rec_1', {
      method: 'PUT',
      headers: { Cookie: cookie, Origin: 'https://pan.example.com',
                 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: {
        '资源编号': 'VES-00001', '资源名称': '新标题', '资源分类': '教程',
        '标签': ['AI'], '资源简介': '简介',
        '夸克网盘链接': { link: 'https://pan.quark.cn/s/new', text: 'x' },
        '百度网盘链接': '',
        // chips joined as text by the frontend, one unknown value
        '网盘链接状态': '夸克正常，百度失效，夸克待检查',
        '🍠小红书': '', '🐟咸鱼': '', '✖︎ Twitter': '',
      } }),
    });
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    const saved = writes[writes.length - 1];
    assert.deepEqual(saved['网盘链接状态'], ['夸克正常', '百度失效'],
      'converted to exact multi-select options');
    assert.ok(data.skipped_fields.some((s) => s.includes('夸克待检查')),
      'unknown status reported, not silently lost');
    assert.equal(saved['资源名称'], '新标题', 'core edit landed');
  } finally { globalThis.fetch = realFetch; }
});

test('admin hooks: category select, paste/drop cover, status chips, 4/3 detail, promo copy', () => {
  const html = read('public/index.html');
  assert.match(html, /<select id="fieldCategory">/, 'category back to dropdown');
  assert.doesNotMatch(html, /categoryChips/, 'category chips gone');
  assert.match(html, /id="linkStatusChips"/);
  assert.match(html, /网盘链接状态（多选）/);
  assert.doesNotMatch(html, /id="fieldLinkStatus"/, 'status text input gone');
  assert.match(html, /id="coverDropZone"/);
  assert.match(html, /可点击选择、拖拽或 Ctrl\+V 粘贴图片/);
  assert.match(html, /id="detailCopyPromo">复制文案</);
  assert.match(html, /id="detailCopyDelivery">复制发货文案</);
  const app = read('public/assets/app.js');
  assert.match(app, /function fillCategorySelect/);
  assert.doesNotMatch(app, /data-category-chip/);
  assert.match(app, /LINK_STATUS_OPTIONS/);
  assert.match(app, /parseLinkStatus/);
  assert.match(app, /selectedLinkStatus\.join\("，"\)/, 'text-compatible storage');
  assert.match(app, /addEventListener\("paste"/, 'paste upload');
  assert.match(app, /clipboardData\?\.files/);
  assert.match(app, /t\.tagName === "INPUT"/, 'never hijack text-input paste');
  assert.match(app, /addEventListener\("drop"/, 'drag-drop upload');
  assert.match(app, /state\.pendingCoverFile/, 'paste/drop feed the save path');
  assert.match(app, /1200 \/ Math\.max\(bmp\.width, bmp\.height\)/,
    'same 1200px compression');
  assert.match(app, /function promoText/);
  assert.match(app, /获取链接：/);
  assert.match(app, /data-act="promo"/);
  assert.match(app, /data-share-promo/, 'promo copy in share modal too');
  const css = read('public/assets/style.css');
  assert.match(css, /\.detail-cover\{[^}]*aspect-ratio:4\/3[^}]*object-fit:cover/);
  assert.match(css, /\.status-chips\{[^}]*flex-wrap:wrap/);
  assert.match(css, /\.cover-drop\.drag-over/);
});
