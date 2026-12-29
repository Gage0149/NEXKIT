// v1.5: auto code, card click/modal hooks, single-page admin + pan API.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker.js';

const root = new URL('..', import.meta.url);
const read = (name) => readFileSync(new URL(name, root), 'utf8');

test('nextResourceCode: dominant prefix, max+1, padding preserved', () => {
  const app = read('public/assets/app.js');
  const m = app.match(/function nextResourceCode\(codes\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'nextResourceCode exists');
  const nextResourceCode = eval('(' + m[0].replace('function nextResourceCode', 'function') + ')');
  assert.equal(nextResourceCode(['VES-00018']), 'VES-00019');
  assert.equal(nextResourceCode(['VES-00001', 'VES-00018', 'RES-00006']), 'VES-00019');
  assert.equal(nextResourceCode(['RES-00006', 'RES-00007', 'VES-00018']), 'RES-00008');
  assert.equal(nextResourceCode([]), 'VES-00001');
  assert.equal(nextResourceCode(['', '无编号']), 'VES-00001');
  assert.equal(nextResourceCode(['VES-9', 'VES-10']), 'VES-11');
  assert.equal(nextResourceCode(['ABC123']), 'ABC124');
  // add dialog regenerates + field editable + duplicate guard present
  assert.match(app, /nextResourceCode\(\s*\[...state\.statsBase, ...state\.resources\]/);
  assert.match(app, /资源编号 \$\{resourceId\} 已存在，请换一个编号/);
});

test('required asterisk inline, card click, modal close hooks', () => {
  const index = read('public/index.html');
  assert.match(index, /<span class="field-label">资源编号 <em class="req"/);
  assert.match(index, /<span class="field-label">资源名称 <em class="req"/);
  const app = read('public/assets/app.js');
  assert.match(app, /data-card-id="\$\{esc\(r\.id\)\}"/);
  assert.match(app, /closest\("\[data-card-id\]"\)/);
  assert.match(app, /closest\("button,a,input,select,textarea,label,\[data-act\]"\)/);
  assert.match(app, /e\.target !== dlg/); // backdrop click close
  assert.match(app, /addEventListener\("cancel"/); // Esc handling
  assert.match(app, /未保存的修改/);
  const css = read('public/assets/style.css');
  assert.match(css, /\.field-label\{display:inline-flex;align-items:center/);
  assert.match(css, /\.modal-close\{position:sticky;top:12px/, 'v2.1: only × fixed, title scrolls');
  assert.match(css, /\.resource-card\{cursor:pointer\}/);
});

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

test('pan API: overview/list/analytics/settings/create/action + redirects', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(read('schema.sql'));
  db.exec(`
    INSERT INTO resources(id,title,code,cover,enabled,created_at,feishu_record_id)
      VALUES('r1','双盘资源','VES-00001','',1,'2026-01-01 00:00:00','rec1');
    INSERT INTO resource_links VALUES('r1','quark','quark111','qq11',1);
    INSERT INTO resource_links VALUES('r1','baidu','baidu222','bb22',1);
    INSERT INTO resource_aliases VALUES('VES-00001','r1','');
    INSERT INTO events_v3(resource_id,platform,kind,channel,visitor,source,device,country)
      VALUES('r1','','view','小红书','v','x','移动端','CN'),
            ('r1','quark','open','小红书','v','x','移动端','CN');
  `);
  const env = {
    DB: mockD1(db), ADMIN_PASSWORD: 'pw123', VISITOR_SECRET: 'vs',
    ASSETS: { async fetch() { return new Response('<html>资源管理</html>'); } },
  };
  const call = (path, init = {}) => worker.fetch(
    new Request('https://nex.example.com' + path, init), env, {});
  // unauthenticated pan API rejected
  assert.equal((await call('/api/pan/overview')).status, 401);
  const login = await call('/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://nex.example.com' },
    body: JSON.stringify({ password: 'pw123' }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const auth = { Cookie: cookie, Origin: 'https://nex.example.com', 'Content-Type': 'application/json' };
  const get = async (path) => {
    const r = await call(path, { headers: auth });
    assert.equal(r.status, 200, path);
    return r.json();
  };
  const post = async (path, body) => {
    const r = await call(path, { method: 'POST', headers: auth, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };

  const overview = await get('/api/pan/overview');
  assert.equal(overview.total, 1);
  assert.match(overview.recent[0].url, /^https:\/\/nex\.example\.com\/r\/[abcdefghjkmnpqrstuvwxyz23456789]{8}$/, 'overview migrates to random primary');

  const list = await get('/api/pan/resources?filter=both&q=VES');
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].quark, true);
  assert.equal(list.items[0].baidu, true);
  assert.equal(list.items[0].pv, 1);
  assert.equal(list.items[0].opens, 1);

  const detail = await get('/api/pan/resource/r1');
  assert.equal(detail.quark.pwd, 'qq11');
  assert.equal(detail.channels.length, 6);

  const analytics = await get('/api/pan/analytics?days=7');
  assert.equal(analytics.trend.length, 7);
  assert.equal(analytics.top[0].name, '双盘资源');
  assert.equal(analytics.channels.find((c) => c.name === '小红书').pv, 1);

  const settings0 = await get('/api/pan/settings');
  assert.equal(settings0.brand, 'NEXKIT');
  const saved = await post('/api/pan/settings', {
    brand: 'NEXKIT', group_url: 'https://example.com/g', group_text: '加群',
    group_show: true, promo_url: '', promo_text: '推广', promo_show: false,
  });
  assert.equal(saved.status, 200);
  assert.equal((await get('/api/pan/settings')).group_show, true);

  const parsed = await post('/api/pan/parse',
    { raw: 'https://pan.quark.cn/s/newquark9 提取码：ab12' });
  assert.equal(parsed.data.links[0].name, '夸克');
  assert.equal(parsed.data.links[0].pwd, 'ab12');

  const created = await post('/api/pan/create', {
    raw: 'https://pan.quark.cn/s/newquark9?pwd=ab12 https://pan.baidu.com/s/newbaidu9?pwd=cd34',
    title: '新建分享', alias: 'my-share',
  });
  assert.equal(created.status, 200);
  assert.equal(created.data.url, 'https://nex.example.com/r/my-share');
  assert.equal(created.data.channels.length, 6);

  const bulk = await post('/api/pan/bulk', {
    raw: '批量一 | https://pan.quark.cn/s/bulkquark1\n坏行没有链接',
  });
  assert.equal(bulk.data.good, 1);
  assert.equal(bulk.data.rows.length, 2);

  const toggle = await post('/api/pan/resource/r1/action', { action: 'toggle' });
  assert.equal(toggle.data.enabled, false);
  const save = await post('/api/pan/resource/r1/action', {
    action: 'save', title: '双盘资源改名', cover: '', enabled: '1',
    quark_url: 'https://pan.quark.cn/s/quark999', quark_pwd: 'zz99', quark_enabled: '1',
    baidu_url: 'https://pan.baidu.com/s/baidu222', baidu_pwd: 'bb22', baidu_enabled: '1',
  });
  assert.equal(save.status, 200);
  assert.equal(save.data.resource.title, '双盘资源改名');
  assert.match(save.data.resource.quark.url, /quark999/);
  const channel = await post('/api/pan/resource/r1/action',
    { action: 'channel', channel: '微信' });
  assert.match(channel.data.url, /\/r\//);
  const rotate = await post('/api/pan/resource/r1/action',
    { action: 'rotate', channel: '微信' });
  assert.notEqual(rotate.data.url, channel.data.url);
  const del = await post('/api/pan/resource/r1/action', { action: 'delete' });
  assert.equal(del.status, 200);
  assert.equal((await call('/api/pan/resource/r1', { headers: auth })).status, 404);

  // legacy /admin/pan redirects into SPA tabs
  for (const [path, loc] of [
    ['/admin/pan', '/admin#pan'],
    ['/admin/pan?tab=settings', '/admin#settings'],
    ['/admin/pan?tab=analytics', '/admin#stats'],
    ['/admin/pan?tab=create', '/admin#pan-create'],
    ['/admin/pan?tab=edit&id=r1', '/admin#pan-edit:r1'],
  ]) {
    const r = await call(path, { headers: { Cookie: cookie } });
    assert.equal(r.status, 303, path);
    assert.equal(r.headers.get('location'), loc, path);
  }
});
