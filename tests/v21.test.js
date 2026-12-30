// v2.1: share-page cache removed (fresh render, immediate edits),
// modal header fix — only the × button stays fixed, title scrolls.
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

function seed() {
  const db = new DatabaseSync(':memory:');
  db.exec(read('schema.sql'));
  db.exec(`
    INSERT INTO resources(id,title,code,cover,cover_file_token,enabled,created_at)
      VALUES('r1','旧标题','VES-00001','','tok123',1,'2026-01-01 00:00:00');
    INSERT INTO resource_links VALUES('r1','quark','quark111','qq11',1);
    INSERT INTO resource_aliases VALUES('k7x9p2qm','r1','');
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
  return { db, env, call, flush, views };
}

test('share page renders fresh: title/link edits show immediately', async () => {
  const { db, call, flush, views } = seed();
  const first = await call('/r/k7x9p2qm');
  assert.equal(first.headers.get('Cache-Control'), 'no-store');
  assert.match(await first.text(), /旧标题/);
  await flush();
  assert.equal(views(), 1);

  // edit title + replace pan link in D1 (what admin save / sync does)
  db.exec("UPDATE resources SET title='新标题' WHERE id='r1'");
  db.exec("UPDATE resource_links SET share_id='quark999', pwd='zz99' WHERE resource_id='r1'");
  const second = await call('/r/k7x9p2qm');
  const body = await second.text();
  assert.match(body, /新标题/, 'new title immediate, no 60s cache wait');
  assert.match(body, /quark999/, 'new pan link immediate');
  assert.match(body, /pwd=zz99/);
  await flush();
  assert.equal(views(), 2, 'one server-side view per GET, no double count');
});

test('public.js: no Cache API page cache, no beacon script', () => {
  const src = read('src/public.js');
  assert.doesNotMatch(src, /caches\?\.default/, 'no edge HTML cache');
  assert.doesNotMatch(src, /share-cache/, 'no share cache key');
  assert.doesNotMatch(src, /sendBeacon/, 'no beacon counting');
  assert.doesNotMatch(src, /stale-while-revalidate=300/);
  assert.match(src, /'Cache-Control':'no-store'/);
  assert.match(src, /if\(!preview\)log\('view'\)/, 'server-side view count');
  // cover image cache + static immutable cache stay (speed, not content)
  assert.match(read('src/feishu.js'), /cover-cache/, 'cover byte cache kept');
  assert.match(read('public/_headers'), /immutable/, 'static cache kept');
});

test('modal: title scrolls, only × fixed; backdrop/Esc/dirty intact', () => {
  const css = read('public/assets/style.css');
  const v21 = css.slice(css.indexOf('v2.1: only the × button'));
  assert.doesNotMatch(v21, /\.modal-head\{[^}]*position:sticky/,
    'modal-head no longer sticky (title not pinned)');
  assert.match(v21, /\.modal-close\{position:sticky;top:12px;float:right;z-index:20/,
    'close button sticky top-right');
  assert.match(v21, /\.modal-close\{[^}]*border-radius:50%/);
  assert.match(v21, /\.modal-close\{[^}]*background:var\(--surface\)/,
    'solid background so content scrolls under it cleanly');
  assert.match(v21, /\.modal-head\{padding:2px 48px/,
    'head padded so title never hides under ×');

  const html = read('public/index.html');
  for (const id of ['closeDetail', 'closeDialog', 'closeShare'])
    assert.match(html, new RegExp(`class="icon-btn modal-close" id="${id}"`), id);
  // close buttons are direct children of dialog/form (sticky range =
  // whole scroll height), not inside .modal-head
  assert.match(html, /<dialog id="detailDialog"[^>]*>\s*<button[^>]*id="closeDetail"/);
  assert.match(html, /<dialog id="shareDialog"[^>]*>\s*<button[^>]*id="closeShare"/);
  assert.match(html, /<form id="resourceForm"[^>]*>\s*<button[^>]*id="closeDialog"/);
  assert.doesNotMatch(html, /<div class="modal-head">[\s\S]{0,200}icon-btn/,
    'no close button inside modal-head');

  const app = read('public/assets/app.js');
  assert.match(app, /e\.target !== dlg/, 'backdrop click close kept');
  assert.match(app, /addEventListener\("cancel"/, 'Esc close kept');
  assert.match(app, /formDirty &&\s*\n?\s*!await confirmModal/, "edit dirty confirm kept");
});
