// v1.6: 抖音 channel + UA attribution, chart dashboard analytics payload.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker.js';
import { CHANNELS, detectApp } from '../src/data.js';
import { PAN_CHANNELS } from '../src/pan-api.js';
import { ensureShare } from '../src/sync.js';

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

function seed() {
  const db = new DatabaseSync(':memory:');
  db.exec(read('schema.sql'));
  db.exec(`
    INSERT INTO resources(id,title,code,cover,enabled,created_at,feishu_record_id)
      VALUES('r1','抖音热门资源','VES-00001','',1,'2026-01-01 00:00:00','rec1'),
            ('r2','通用被打开','VES-00002','',1,'2026-01-01 00:00:00','rec2');
    INSERT INTO resource_links VALUES('r1','quark','quark111','qq11',1);
    INSERT INTO resource_links VALUES('r1','baidu','baidu222','bb22',1);
    INSERT INTO resource_links VALUES('r2','quark','quark333','qq33',1);
    INSERT INTO resource_aliases VALUES('VES-00001','r1','');
    INSERT INTO resource_aliases VALUES('VES-00002','r2','');
    INSERT INTO events_v3(resource_id,platform,kind,channel,visitor,source,device,country)
      VALUES('r1','','view','抖音','va','抖音App','抖音App内','CN'),
            ('r1','quark','open','抖音','va','抖音App','抖音App内','CN'),
            ('r1','baidu','open','抖音','vb','抖音App','抖音App内','CN'),
            ('r1','','copy','抖音','va','抖音App','抖音App内','CN'),
            ('r2','','view','','vc','抖音App','抖音App内','CN'),
            ('r2','quark','open','','vc','抖音App','抖音App内','CN'),
            ('r1','','view','小红书','vd','x','移动端','CN');
  `);
  const env = {
    DB: mockD1(db), ADMIN_PASSWORD: 'pw123', VISITOR_SECRET: 'vs',
    ASSETS: { async fetch() { return new Response('<html>资源管理</html>'); } },
  };
  return { db, env };
}

test('douyin is a channel everywhere; UA detection', () => {
  assert.ok(CHANNELS.includes('抖音'));
  assert.ok(PAN_CHANNELS.includes('抖音'));
  assert.equal(detectApp('Mozilla/5.0 aweme_2900 JsSdk/1.0'), '抖音App');
  assert.equal(detectApp('Mozilla/5.0 (iPhone) MicroMessenger/8.0'), '微信内');
  assert.equal(detectApp('Mozilla/5.0 Chrome/120'), '');
  const app = read('public/assets/app.js');
  assert.match(app, /用这个链接发抖音，后台能看到打开数据/); // share modal hint
  assert.match(app, /抖音渠道链接/); // bulk CSV column
});

test('ensureShare creates douyin alias lazily and idempotently', async () => {
  const { db, env } = seed();
  const a = await ensureShare(env, 'https://nex.example.com',
    { record_id: 'rec1', code: 'VES-00001' });
  assert.match(a.channels['抖音'], /^https:\/\/nex\.example\.com\/r\/[\w-]+$/);
  const b = await ensureShare(env, 'https://nex.example.com',
    { record_id: 'rec1', code: 'VES-00001' });
  assert.equal(b.channels['抖音'], a.channels['抖音'], 'stable on repeat');
  const n = db.prepare(
    "SELECT COUNT(*) n FROM resource_aliases WHERE resource_id='r1' AND channel='抖音'")
    .get().n;
  assert.equal(n, 1, 'exactly one douyin alias');
});

test('analytics payload: charts data + douyin ranking + detected source', async () => {
  const { env } = seed();
  const call = (path, init = {}) => worker.fetch(
    new Request('https://nex.example.com' + path, init), env,
    { waitUntil() {} });
  const login = await call('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://nex.example.com' },
    body: JSON.stringify({ password: 'pw123' }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const r = await call('/api/pan/analytics?days=7', { headers: { Cookie: cookie } });
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.trend.length, 7);
  assert.ok(d.counts.visitors >= 3, 'unique visitors counted');
  // channels: all known listed, douyin has its views
  const dy = d.channels.find((c) => c.name === '抖音');
  assert.equal(dy.pv, 1); assert.equal(dy.opened, 2);
  assert.ok(d.channels.some((c) => c.name === '通用/未知'));
  // douyin ranking with pan split + last open
  assert.equal(d.douyinTop.length, 1);
  assert.equal(d.douyinTop[0].name, '抖音热门资源');
  assert.equal(d.douyinTop[0].code, 'VES-00001');
  assert.equal(d.douyinTop[0].quarkOpened, 1);
  assert.equal(d.douyinTop[0].baiduOpened, 1);
  assert.ok(d.douyinTop[0].lastOpenAt, 'last_open_at present');
  // generic link opened in Douyin app shown separately
  assert.equal(d.douyinDetected.length, 1);
  assert.equal(d.douyinDetected[0].name, '通用被打开');
  // top + pan split + devices
  assert.ok(d.top[0].id);
  assert.equal(d.panOpens.find((x) => x.name === '夸克').n, 2);
  assert.equal(d.panOpens.find((x) => x.name === '百度').n, 1);
  assert.ok(d.devices.some((x) => x.name === '抖音App内'));
});

test('chart rendering hooks present (SVG trend/donut/bars/douyin panel)', () => {
  const app = read('public/assets/app.js');
  for (const hook of ['trendChart', 'channelDonut', 'hBars', 'douyinPanel',
    '抖音打开排行', '识别来源：通用链接在抖音 App 内打开', 'data-top-id',
    'chart-dot', '独立访客'])
    assert.ok(app.includes(hook), hook);
  const css = read('public/assets/style.css');
  for (const hook of ['.chart-svg', '.chart-donut', '.chart-hbar', '.douyin-rank'])
    assert.ok(css.includes(hook), hook);
});
