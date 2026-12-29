// v2.0 performance pack (share-page cache removed again in v2.1 —
// see v21.test.js): immutable versioned assets, cover width variants.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker.js';
import { coverResponse } from '../src/feishu.js';
import { settings, invalidateSettings, isBot } from '../src/data.js';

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
    INSERT INTO resources(id,title,code,cover,cover_file_token,enabled,created_at)
      VALUES('r1','性能资源','VES-00001','','tok123',1,'2026-01-01 00:00:00');
    INSERT INTO resource_links VALUES('r1','quark','quark111','qq11',1);
    INSERT INTO resource_links VALUES('r1','baidu','baidu222','bb22',1);
    INSERT INTO resource_aliases VALUES('k7x9p2qm','r1','');
    INSERT INTO resource_aliases VALUES('chanxhs1','r1','小红书');
  `);
  const env = {
    DB: mockD1(db), ADMIN_PASSWORD: 'pw123', VISITOR_SECRET: 'vs',
    ASSETS: { async fetch() { return new Response('<html>资源管理</html>'); } },
  };
  const pending = [];
  const ctx = { waitUntil(p) { pending.push(Promise.resolve(p)); } };
  const call = (path, init = {}) => worker.fetch(
    new Request('https://nex.example.com' + path, init), env, ctx);
  const flush = async () => { await Promise.all(pending.splice(0)); };
  const views = () => db.prepare(
    "SELECT COUNT(*) n FROM events_v3 WHERE kind='view'").get().n;
  return { db, env, ctx, call, flush, views };
}

function mockCache() {
  const store = new Map();
  return {
    store,
    async match(req) {
      const hit = store.get(req.url);
      return hit ? hit.clone() : undefined;
    },
    async put(req, res) { store.set(req.url, res.clone()); },
  };
}

test('share page: no page cache (v2.1), server-side view counting', async () => {
  const { call, flush, views } = seed();
  const cache = mockCache();
  globalThis.caches = { default: cache };
  try {
    const first = await call('/r/k7x9p2qm');
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('Cache-Control'), 'no-store');
    assert.equal(first.headers.get('X-Share-Cache'), null);
    const body = await first.text();
    assert.doesNotMatch(body, /sendBeacon/, 'no beacon in page');
    assert.match(body, /rel="preconnect" href="https:\/\/pan\.quark\.cn"/);
    assert.match(body, /rel="preconnect" href="https:\/\/pan\.baidu\.com"/);
    assert.doesNotMatch(body, /<img class="cover"/, 'v2.4: no display cover image');
    assert.match(body, /og:image[^>]*\/cover\/VES-00001\?w=800/, 'og:image kept for link previews');
    assert.match(body, /\/assets\/logo\.png\?v=2.4.0/, 'versioned logo');
    assert.match(first.headers.get('Link') || '', /rel=preload; as=image/);
    await flush();
    assert.equal(views(), 1, 'GET counts the view server-side, once');
    assert.equal(cache.store.size, 0, 'share HTML never put in Cache API');

    const second = await call('/r/k7x9p2qm');
    assert.match(await second.text(), /性能资源/);
    await flush();
    assert.equal(views(), 2, 'each fresh render counts once, no double');

    // bot GET filtered; legacy beacon endpoint still counts once
    await call('/r/k7x9p2qm', { headers: { 'User-Agent': 'Googlebot/2.1' } });
    await flush();
    assert.equal(views(), 2, 'bot view not counted');
    const beacon = await call('/r/k7x9p2qm?action=view', {
      method: 'POST', headers: { Origin: 'https://nex.example.com' } });
    assert.equal(beacon.status, 204);
    const evil = await call('/r/k7x9p2qm?action=view', {
      method: 'POST', headers: { Origin: 'https://evil.example' } });
    assert.equal(evil.status, 403);
    await flush();
    assert.equal(views(), 3, 'legacy beacon counts, cross-origin rejected');
  } finally {
    delete globalThis.caches;
  }
});

test('isBot: crawlers filtered, real browsers and apps kept', () => {
  assert.ok(isBot('Mozilla/5.0 (compatible; Googlebot/2.1)'));
  assert.ok(isBot('facebookexternalhit/1.1'));
  assert.ok(!isBot('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1'));
  assert.ok(!isBot('Mozilla/5.0 MicroMessenger/8.0'));
  assert.ok(!isBot(''));
});

test('assets: immutable cache headers + versioned references + small logo', () => {
  const headers = read('public/_headers');
  assert.match(headers, /\/assets\/\*\s*\n\s*Cache-Control: public, max-age=31536000, immutable/);
  const index = read('public/index.html');
  for (const a of ['style.css', 'app.js', 'logo.png', 'favicon.png'])
    assert.match(index, new RegExp(`/assets/${a.replace('.', '\\.')}\\?v=2\\.4\\.0`), a);
  assert.match(index, /<script src="\/assets\/app\.js\?v=2.4.0" defer>/);
  const logo = statSync(new URL('public/assets/logo.png', root)).size;
  assert.ok(logo < 8192, `logo.png optimized: ${logo} bytes (was 55753)`);
  const app = read('public/assets/app.js');
  assert.match(app, /compressCover/, 'client-side cover compression');
  assert.match(app, /coverSrc\(r\.cover, 800\)/, 'detail cover width');
});

test('cover width variant: cf.image attempted, falls back to original', async () => {
  const env = { FEISHU_APP_ID: 'id', FEISHU_APP_SECRET: 'secret' };
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('tenant_access_token'))
      return Response.json({ code: 0, tenant_access_token: 't', expire: 7200 });
    if (init.cf?.image)
      return new Response('transformations disabled', { status: 403 });
    return new Response(new Uint8Array([0xff, 0xd8, 0xff, 1]),
      { headers: { 'Content-Type': 'image/jpeg' } });
  };
  try {
    const res = await coverResponse(env, 'tok123', '', null,
      { publicCache: true, width: 800 });
    assert.equal(res.status, 200, 'fallback serves original');
    assert.equal(res.headers.get('Content-Type'), 'image/jpeg');
    const media = calls.filter((c) => c.url.includes('/medias/'));
    assert.equal(media.length, 2, 'resize attempt then plain fetch');
    assert.equal(media[0].init.cf.image.width, 800);
    assert.equal(media[1].init.cf, undefined);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('settings read fresh every time (v2.1, no cache)', async () => {
  const { db, env } = seed();
  db.exec("INSERT OR REPLACE INTO site_settings(key,value) VALUES('group_text','旧群组')");
  assert.equal((await settings(env)).group_text, '旧群组');
  db.exec("UPDATE site_settings SET value='新群组' WHERE key='group_text'");
  assert.equal((await settings(env)).group_text, '新群组',
    'edit visible immediately, no 60s cache');
  invalidateSettings(); // no-op, kept for callers
  assert.equal((await settings(env)).group_text, '新群组');
});
