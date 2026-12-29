// v1.7: short-link display data, open counts on list API,
// replace pan link keeps the same short link (edit dialog + Feishu sync).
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

const feishuState = {
  records: [{
    record_id: 'rec1',
    fields: {
      '资源编号': 'VES-00001',
      '资源名称': '换链接测试资源',
      '资源分类': '教程',
      '标签': ['AI'],
      '夸克网盘链接': { link: 'https://pan.quark.cn/s/old111?pwd=old1', text: '夸克' },
      '百度网盘链接': { link: 'https://pan.baidu.com/s/bbb222?pwd=bb22', text: '百度' },
      '网盘链接状态': '夸克失效',
      'NEXKIT状态': '',
    },
  }],
};

function installFeishuMock() {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (!url.startsWith('https://open.feishu.cn/')) return realFetch(input, init);
    const jsonRes = (data) => new Response(JSON.stringify({ code: 0, data }),
      { headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/auth/v3/tenant_access_token/internal'))
      return new Response(JSON.stringify(
        { code: 0, tenant_access_token: 'mock-token', expire: 7200 }),
        { headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/fields'))
      return jsonRes({ items: [
        { field_name: '资源分类', property: { options: [{ name: '教程' }] } },
        { field_name: '标签', property: { options: [{ name: 'AI' }] } },
      ] });
    const m = url.match(/\/records\/([^/?]+)/);
    if (m) {
      const rec = feishuState.records.find(
        (r) => r.record_id === decodeURIComponent(m[1]));
      if (!rec) return new Response(
        JSON.stringify({ code: 404, msg: 'not found' }), { status: 404 });
      if ((init.method || 'GET') === 'PUT') {
        Object.assign(rec.fields, JSON.parse(init.body).fields);
        return jsonRes({ record: rec });
      }
      return jsonRes({ record: rec });
    }
    if (url.includes('/records'))
      return jsonRes({ items: feishuState.records, has_more: false });
    return new Response(JSON.stringify({ code: 404, msg: 'mock miss' }),
      { status: 404 });
  };
  return () => { globalThis.fetch = realFetch; };
}

test('v1.7 short link + counts + replace-link keeps alias', async () => {
  const restore = installFeishuMock();
  const db = new DatabaseSync(':memory:');
  db.exec(read('schema.sql'));
  const env = {
    DB: mockD1(db), ADMIN_PASSWORD: 'pw123', VISITOR_SECRET: 'vs',
    FEISHU_APP_ID: 'mock-app', FEISHU_APP_SECRET: 'mock-secret',
    FEISHU_APP_TOKEN: 'mock-token', FEISHU_TABLE_ID: 'mock-table',
    FEISHU_ARCHIVE_FIELD: 'NEXKIT状态',
    ASSETS: { async fetch() { return new Response('<html>admin</html>'); } },
  };
  const pending = [];
  const ctx = { waitUntil(p) { pending.push(Promise.resolve(p).catch(() => {})); } };
  const call = (path, init = {}) => worker.fetch(
    new Request('https://nex.example.com' + path, init), env, ctx);
  try {
    const login = await call('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://nex.example.com' },
      body: JSON.stringify({ password: 'pw123' }),
    });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const auth = { Cookie: cookie, Origin: 'https://nex.example.com',
      'Content-Type': 'application/json' };

    // sync from Feishu -> generic alias is random, code is legacy
    const sync = await call('/api/sync', { method: 'POST', headers: auth, body: '{}' });
    assert.equal(sync.status, 200);
    const resId = db.prepare(
      "SELECT id FROM resources WHERE feishu_record_id='rec1'").get().id;

    // channel aliases exist before replacement
    const share1 = await (await call('/api/share', {
      method: 'POST', headers: auth,
      body: JSON.stringify({ record_id: 'rec1', code: 'VES-00001' }),
    })).json();
    assert.match(share1.url, /^https:\/\/nex\.example\.com\/r\/[abcdefghjkmnpqrstuvwxyz23456789]{8}$/);
    assert.equal(share1.legacyUrl, 'https://nex.example.com/r/VES-00001');
    const primaryAlias = share1.alias;
    const douyinUrl = share1.channels['抖音'];
    assert.ok(douyinUrl);

    // seed open/view/copy stats
    db.exec(`INSERT INTO events_v3(resource_id,platform,kind,channel,visitor,source,device,country) VALUES
      ('${resId}','','view','','va','直接/未知','移动端','CN'),
      ('${resId}','','view','','vb','直接/未知','移动端','CN'),
      ('${resId}','','view','','vc','直接/未知','桌面端','CN'),
      ('${resId}','quark','open','','va','直接/未知','移动端','CN'),
      ('${resId}','quark','open','','vb','直接/未知','移动端','CN'),
      ('${resId}','baidu','open','','va','直接/未知','移动端','CN'),
      ('${resId}','','copy','','va','直接/未知','移动端','CN')`);

    // list API carries short link + counts in one response
    const list = await (await call('/api/resources', { headers: auth })).json();
    const info = list.share.rec1;
    assert.ok(info, 'share info keyed by record_id');
    assert.equal(info.alias, primaryAlias);
    assert.equal(info.shortUrl, share1.url);
    assert.equal(info.legacyUrl, 'https://nex.example.com/r/VES-00001');
    assert.equal(info.views, 3);
    assert.equal(info.opens, 3);
    assert.equal(info.quarkOpens, 2);
    assert.equal(info.baiduOpens, 1);
    assert.equal(info.copies, 1);
    assert.equal(info.todayOpens, 3);
    assert.ok(info.lastOpenAt, 'last open time present');
    assert.equal(list.shareByCode['VES-00001'].alias, primaryAlias);

    // share page serves old quark link with auto-filled code
    let page = await (await call('/r/VES-00001')).text();
    await Promise.all(pending.splice(0));
    assert.match(page, /old111/);
    assert.match(page, /pwd=old1/);

    // replace quark link via edit-dialog API path (PUT -> Feishu -> sync)
    const put = await call('/api/resources/rec1', {
      method: 'PUT', headers: auth,
      body: JSON.stringify({ fields: {
        '资源编号': 'VES-00001',
        '资源名称': '换链接测试资源',
        '资源分类': '教程',
        '标签': ['AI'],
        '夸克网盘链接': { link: 'https://pan.quark.cn/s/new999?pwd=new9', text: '夸克' },
        '百度网盘链接': { link: 'https://pan.baidu.com/s/bbb222?pwd=bb22', text: '百度' },
        '网盘链接状态': '夸克正常，百度正常',
      } }),
    });
    assert.equal(put.status, 200);
    const putData = await put.json();
    assert.ok(!putData.sync_warning, putData.sync_warning || '');

    // alias + channel aliases unchanged, stats preserved
    const aliases = db.prepare(
      'SELECT alias,channel FROM resource_aliases WHERE resource_id=?').all(resId);
    assert.equal(aliases.find((a) => a.channel === '').alias, primaryAlias);
    assert.equal('https://nex.example.com/r/' +
      aliases.find((a) => a.channel === '抖音').alias, douyinUrl);
    const opens = db.prepare(
      "SELECT COUNT(*) n FROM events_v3 WHERE resource_id=? AND kind='open'")
      .get(resId).n;
    assert.equal(opens, 3, 'open stats preserved after replace');

    // same short link now serves the NEW quark link + new extraction code
    page = await (await call('/r/VES-00001')).text();
    await Promise.all(pending.splice(0));
    assert.match(page, /new999/);
    assert.match(page, /pwd=new9/);
    assert.doesNotMatch(page, /old111/);

    // replace baidu link in Feishu directly, then bulk sync
    feishuState.records[0].fields['百度网盘链接'] =
      { link: 'https://pan.baidu.com/s/newbaidu777?pwd=nb77', text: '百度' };
    const sync2 = await call('/api/sync', { method: 'POST', headers: auth, body: '{}' });
    assert.equal(sync2.status, 200);
    page = await (await call('/r/VES-00001')).text();
    await Promise.all(pending.splice(0));
    assert.match(page, /newbaidu777/);
    assert.match(page, /pwd=nb77/);
    assert.match(page, /new999/, 'quark link untouched by baidu replace');
    assert.equal(db.prepare(
      "SELECT alias FROM resource_aliases WHERE resource_id=? AND channel=''")
      .get(resId).alias, primaryAlias, 'generic alias still unchanged');
  } finally {
    restore();
  }
});

test('v1.7 frontend hooks: short row, counts, dead badge, replace', () => {
  const app = read('public/assets/app.js');
  for (const hook of ['shortRow', 'countsRow', '未生成短链', '生成短链接',
    '复制短链接', '链接失效', 'isLinkDead', 'data-act="replace"',
    '换链接', 'detail-short', 'detail-stats', '最近打开', '打开夸克',
    '按打开次数', 'shortDisplay', 'editorShortLink'])
    assert.ok(app.includes(hook) || read('public/index.html').includes(hook), hook);
  const index = read('public/index.html');
  assert.match(index, /按打开次数排序/);
  assert.match(index, /<th>短链接<\/th><th>访问\/打开<\/th>/);
  assert.match(index, /链接失效时在这里换新链接，保存后短链接不变/);
  const css = read('public/assets/style.css');
  for (const hook of ['.short-row', '.counts-row', '.chip.danger',
    '.detail-short', '.detail-stats', '.field-hint'])
    assert.ok(css.includes(hook), hook);
});
