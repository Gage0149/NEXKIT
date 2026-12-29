// v1.8: random primary short codes + legacy code links, per-resource
// stats windows, simplified cards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker.js';
import { randomCode, isRandomCode, migrateRandomPrimaries } from '../src/data.js';
import { ensureShare } from '../src/sync.js';

const root = new URL('..', import.meta.url);
const read = (name) => readFileSync(new URL(name, root), 'utf8');
const RANDOM = /^[abcdefghjkmnpqrstuvwxyz23456789]{8}$/;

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
      VALUES('r1','随机短码资源','VES-00018','',1,'2026-01-01 00:00:00','rec1');
    INSERT INTO resource_links VALUES('r1','quark','quark111','qq11',1);
    INSERT INTO resource_links VALUES('r1','baidu','baidu222','bb22',1);
    -- pre-v1.8 state: generic alias IS the code, channel alias is old hex
    INSERT INTO resource_aliases VALUES('VES-00018','r1','');
    INSERT INTO resource_aliases VALUES('oldchan99','r1','小红书');
    INSERT INTO events_v3(resource_id,platform,kind,channel,visitor,source,device,country,created) VALUES
      ('r1','','view','','v','x','移动端','CN',datetime('now','-10 minutes')),
      ('r1','quark','open','','v','x','移动端','CN',datetime('now','-5 minutes')),
      ('r1','','view','','v','x','移动端','CN',datetime('now','-20 minutes')),
      ('r1','','view','','v','x','移动端','CN',datetime('now','-1 day')),
      ('r1','baidu','open','','v','x','移动端','CN',datetime('now','-1 day')),
      ('r1','','view','','v','x','移动端','CN',datetime('now','-3 days')),
      ('r1','','view','','v','x','移动端','CN',datetime('now','-20 days')),
      ('r1','quark','open','','v','x','移动端','CN',datetime('now','-20 days')),
      ('r1','','view','','v','x','移动端','CN',datetime('now','-60 days')),
      ('r1','','copy','','v','x','移动端','CN',datetime('now','-30 minutes'));
  `);
  const env = {
    DB: mockD1(db), ADMIN_PASSWORD: 'pw123', VISITOR_SECRET: 'vs',
    ASSETS: { async fetch() { return new Response('<html>资源管理</html>'); } },
  };
  return { db, env };
}

test('randomCode: 8 chars, unambiguous alphabet, unique in practice', () => {
  const seen = new Set();
  for (let i = 0; i < 2000; i++) {
    const c = randomCode();
    assert.match(c, RANDOM);
    assert.ok(isRandomCode(c));
    seen.add(c);
  }
  assert.ok(seen.size > 1990, 'collisions vanishingly rare');
  assert.equal(isRandomCode('VES-00018'), false);
});

test('ensureShare rotates code primary to random; legacy + old channel keep working', async () => {
  const { db, env } = seed();
  const pending = [];
  const ctx = { waitUntil(p) { pending.push(p); } };
  const call = (path, init = {}) => worker.fetch(
    new Request('https://nex.example.com' + path, init), env, ctx);

  const share = await ensureShare(env, 'https://nex.example.com',
    { record_id: 'rec1', code: 'VES-00018' });
  assert.match(share.alias, RANDOM, 'primary is random');
  assert.equal(share.url, 'https://nex.example.com/r/' + share.alias);
  assert.equal(share.legacyUrl, 'https://nex.example.com/r/VES-00018');
  assert.equal(share.channels['小红书'],
    'https://nex.example.com/r/oldchan99', 'existing channel alias unchanged');
  for (const ch of ['闲鱼', '抖音', 'X', '微信'])
    assert.match(share.channels[ch], /\/r\/[abcdefghjkmnpqrstuvwxyz23456789]{8}$/,
      ch + ' channel is random');

  // idempotent: second call returns the same random primary
  const again = await ensureShare(env, 'https://nex.example.com',
    { record_id: 'rec1', code: 'VES-00018' });
  assert.equal(again.alias, share.alias);
  assert.deepEqual(again.channels, share.channels);

  // both random and legacy code links resolve to the same resource;
  // v2.1 counts views server-side on the GET itself (no page cache)
  for (const path of ['/r/' + share.alias, '/r/VES-00018', '/r/oldchan99']) {
    const page = await call(path);
    assert.equal(page.status, 200, path);
    assert.match(await page.text(), /随机短码资源/);
  }
  await Promise.all(pending.splice(0));
  const views = db.prepare(
    "SELECT COUNT(*) n FROM events_v3 WHERE resource_id='r1' AND kind='view'")
    .get().n;
  assert.equal(views, 6 + 3, 'views from random+legacy+channel merge on one resource');
});

test('migrateRandomPrimaries: batch rotate, unique, idempotent', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(read('schema.sql'));
  const ins = db.prepare(
    "INSERT INTO resources(id,title,code,enabled,created_at) VALUES(?,?,?,1,'2026-01-01')");
  const insA = db.prepare(
    "INSERT INTO resource_aliases(alias,resource_id,channel) VALUES(?,?,'')");
  for (let i = 1; i <= 50; i++) {
    const code = 'VES-' + String(i).padStart(5, '0');
    ins.run('r' + i, '资源' + i, code);
    insA.run(code, 'r' + i);
  }
  const env = { DB: mockD1(db) };
  assert.equal(await migrateRandomPrimaries(env), 50);
  const primaries = db.prepare(
    "SELECT alias FROM resource_aliases WHERE channel=''").all().map((r) => r.alias);
  assert.equal(new Set(primaries).size, 50, 'all unique');
  for (const a of primaries) assert.match(a, RANDOM);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM alias_history').get().n, 50,
    'every code parked as legacy');
  assert.equal(await migrateRandomPrimaries(env), 0, 'second pass is a no-op');
});

test('per-resource stats: windows, daily 14, lookup by id/code/alias', async () => {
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
  const get = async (key) => {
    const r = await call('/api/pan/resource/' + encodeURIComponent(key) + '/stats',
      { headers: { Cookie: cookie } });
    assert.equal(r.status, 200, key);
    return r.json();
  };
  const d = await get('r1');
  assert.match(d.alias, RANDOM);
  assert.equal(d.legacyUrl, 'https://nex.example.com/r/VES-00018');
  assert.equal(d.total.views, 6);
  assert.equal(d.total.opens, 3);
  assert.equal(d.total.copies, 1);
  assert.equal(d.total.quarkOpens, 2);
  assert.equal(d.total.baiduOpens, 1);
  assert.equal(d.today.views, 2, 'today: -10min and -20min');
  assert.equal(d.today.opens, 1);
  assert.equal(d.yesterday.views, 1);
  assert.equal(d.yesterday.opens, 1);
  assert.equal(d.last7.views, 4);
  assert.equal(d.last30.views, 5);
  assert.equal(d.last30.opens, 3);
  assert.equal(d.lastHour.views, 2);
  assert.equal(d.lastHour.opens, 1);
  assert.equal(d.daily.length, 14);
  assert.equal(d.daily[13].views, d.today.views);
  assert.ok(d.lastViewAt && d.lastOpenAt && d.generatedAt);
  // lookup by code and by random alias returns the same resource
  assert.equal((await get('VES-00018')).id, 'r1');
  assert.equal((await get(d.alias)).id, 'r1');
  const missing = await call('/api/pan/resource/nope/stats',
    { headers: { Cookie: cookie } });
  assert.equal(missing.status, 404);
});

test('v1.8 frontend hooks: simplified card, detail stats panel, legacy link', () => {
  const app = read('public/assets/app.js');
  // card simplified: no description/tags/pan buttons on card
  assert.ok(!app.includes('class="card-desc"'), 'card has no description');
  for (const hook of ['publishDots', 'pub-dots', 'card-foot-simple',
    'card-title-clamp', 'detailStatsPanel', 'loadDetailStats',
    '最近1小时（实时）', '近14天', '旧编号链接（仍可用）',
    '通用链接（随机短链）', 'detail-actions', '归档资源',
    'setInterval(refresh, 30000)', 'legacyUrl', 'r.legacyAlias'])
    assert.ok(app.includes(hook), hook);
  // detail still contains everything removed from the card
  for (const hook of ['detail-desc', 'publishBadges(r)', '复制发货文案',
    'data-act="replace"', 'r.tags.map'])
    assert.ok(app.includes(hook), hook);
  const css = read('public/assets/style.css');
  for (const hook of ['.pub-dot', '.mini-bars', '.detail-stats-panel',
    '.chips .chip,.chips button.chip{font-size:11px'])
    assert.ok(css.includes(hook), hook);
});
