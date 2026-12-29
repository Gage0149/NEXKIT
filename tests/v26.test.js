// v2.6: admin-session opens never count in stats; stats reset.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker.js';

const root = new URL('..', import.meta.url);
const read = (n) => readFileSync(new URL(n, root), 'utf8');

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
    INSERT INTO resources(id,title,code,cover,enabled,created_at)
      VALUES('r1','测试资源','VES-00001','',1,'2026-01-01 00:00:00');
    INSERT INTO resource_links VALUES('r1','quark','quark111','qq11',1);
    INSERT INTO resource_links VALUES('r1','baidu','baidu222','bb22',1);
    INSERT INTO resource_aliases VALUES('testalias','r1','');
    INSERT OR REPLACE INTO site_settings(key,value) VALUES
      ('group_show','1'),('group_url','https://example.com/group'),
      ('promo_show','1'),('promo_url','https://example.com/promo');
  `);
  const env = {
    DB: mockD1(db),
    ASSETS: { async fetch() { return new Response('asset'); } },
    ADMIN_PASSWORD: 'test-password',
    VISITOR_SECRET: 'test-visitor-secret',
    BRAND: 'NEXKIT',
  };
  return { db, env };
}

const pending = [];
const ctx = { waitUntil(p) { pending.push(Promise.resolve(p).catch(() => {})); } };
const flush = async () => { await Promise.all(pending.splice(0)); };
const call = (env, path, init = {}) =>
  worker.fetch(new Request('https://pan.example.com' + path, init), env, ctx);
const counts = (db) => Object.fromEntries(
  db.prepare('SELECT kind,COUNT(*) n FROM events_v3 GROUP BY kind').all()
    .map((r) => [r.kind, r.n]));

async function login(env) {
  const res = await call(env, '/admin/login', {
    method: 'POST',
    headers: { Origin: 'https://pan.example.com',
      'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: 'admin', password: 'test-password' }),
  });
  assert.equal(res.status, 303);
  return res.headers.get('set-cookie').split(';')[0];
}

test('v2.6 admin exclusion + stats reset', async (t) => {
  const { db, env } = makeEnv();
  const cookie = await login(env);
  const auth = { Cookie: cookie, Origin: 'https://pan.example.com' };
  const pub = { Origin: 'https://pan.example.com' };

  await t.test('public visitor view/open/copy/group count', async () => {
    assert.equal((await call(env, '/r/testalias')).status, 200);
    assert.equal((await call(env, '/r/testalias?action=open&p=quark')).status, 303);
    assert.equal((await call(env, '/r/testalias?action=copy&p=baidu',
      { method: 'POST', headers: pub })).status, 200);
    assert.equal((await call(env, '/r/testalias?action=group')).status, 303);
    await flush();
    assert.deepEqual(counts(db), { view: 1, open: 1, copy: 1, group: 1 });
  });

  await t.test('admin session never counts, with or without preview marker', async () => {
    // plain short link while logged in (Carter testing his own link)
    assert.equal((await call(env, '/r/testalias', { headers: auth })).status, 200);
    assert.equal((await call(env, '/r/testalias?action=open&p=quark',
      { headers: auth })).status, 303);
    assert.equal((await call(env, '/r/testalias?action=copy&p=quark',
      { method: 'POST', headers: auth })).status, 200);
    assert.equal((await call(env, '/r/testalias?action=group',
      { headers: auth })).status, 303);
    assert.equal((await call(env, '/r/testalias?action=promo',
      { headers: auth })).status, 303);
    // admin preview route + explicit marker
    assert.equal((await call(env, '/admin/preview/testalias',
      { headers: auth })).status, 200);
    assert.equal((await call(env, '/r/testalias?preview=1',
      { headers: auth })).status, 200);
    await flush();
    assert.deepEqual(counts(db), { view: 1, open: 1, copy: 1, group: 1 },
      'admin testing added nothing');
  });

  await t.test('preview marker alone (no session) still counts', async () => {
    assert.equal((await call(env, '/r/testalias?preview=1')).status, 200);
    await flush();
    assert.equal(counts(db).view, 2, 'visitors cannot dodge stats');
  });

  await t.test('reset requires auth and same origin', async () => {
    const noAuth = await call(env, '/api/pan/stats/reset',
      { method: 'POST', headers: pub, body: '{}' });
    assert.equal(noAuth.status, 401);
    const badOrigin = await call(env, '/api/pan/stats/reset',
      { method: 'POST', body: '{}',
        headers: { Cookie: cookie, Origin: 'https://evil.example.com' } });
    assert.equal(badOrigin.status, 403);
    assert.equal(counts(db).view, 2, 'nothing deleted');
  });

  await t.test('reset clears all stats, resources/links untouched', async () => {
    db.exec(`INSERT INTO events(platform,share_id,kind)
      VALUES('quark','quark111','view'),('quark','quark111','open')`);
    const res = await call(env, '/api/pan/stats/reset',
      { method: 'POST', headers: auth, body: '{}' });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.deleted, 7); // 5 events_v3 + 2 legacy events
    assert.deepEqual(counts(db), {});
    assert.equal(db.prepare('SELECT COUNT(*) n FROM events').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM resources').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM resource_aliases').get().n, 1);
    const analytics = await (await call(env, '/api/pan/analytics?days=7',
      { headers: auth })).json();
    assert.equal(analytics.counts.view || 0, 0);
    assert.equal(analytics.counts.open || 0, 0);
    // counting starts fresh: one public view = exactly 1
    await call(env, '/r/testalias');
    await flush();
    assert.deepEqual(counts(db), { view: 1 });
  });

  await t.test('frontend hooks: reset button, double confirm, admin note', () => {
    const app = read('public/assets/app.js');
    assert.match(app, /清零全部统计/);
    assert.match(app, /pan\/stats\/reset/);
    assert.match(app, /requireText: "清零"/); // v2.7 自定义弹窗替代原生 prompt
    assert.match(app, /管理员登录状态下打开分享页不计入统计/);
    const pub2 = read('src/public.js');
    assert.match(pub2, /const preview=await authorized\(req,e\)/);
  });
});
