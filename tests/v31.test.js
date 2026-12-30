// v3.1 hotfix: logout must not show bare "Forbidden".
// Root cause: /admin/logout required POST + same-origin Origin header;
// GET navigation has no Origin, and some browsers/proxies strip it on
// form posts. GET/HEAD now clears the session and redirects; POST keeps
// the cross-site check. Login POST gets the same missing-Origin leniency
// so logging back in cannot hit the same wall.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { logout, login } from '../src/login.js';

const env = { ADMIN_PASSWORD: 'pw-test' };
const base = 'https://nex.example.com/admin/logout';

test('v31: GET logout clears cookie and 303s to login, no Origin needed', async () => {
  for (const headers of [{}, { Referer: 'https://evil.example/' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    const res = await logout(new Request(base, { headers }), env);
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('Location'), '/admin/login');
    assert.match(res.headers.get('Set-Cookie'), /Max-Age=0/);
  }
  const head = await logout(new Request(base, { method: 'HEAD' }), env);
  assert.equal(head.status, 303);
});

test('v31: POST logout without Origin (stripped by proxy) still works', async () => {
  const res = await logout(new Request(base, { method: 'POST' }), env);
  assert.equal(res.status, 303);
  assert.match(res.headers.get('Set-Cookie'), /Max-Age=0/);
  const same = await logout(new Request(base, {
    method: 'POST', headers: { Origin: 'https://nex.example.com' },
  }), env);
  assert.equal(same.status, 303);
});

test('v31: POST logout cross-origin blocked with styled Chinese page', async () => {
  const res = await logout(new Request(base, {
    method: 'POST', headers: { Origin: 'https://evil.example' },
  }), env);
  assert.equal(res.status, 403);
  const body = await res.text();
  assert.match(body, /退出登录被拦截/);
  assert.match(body, /返回管理后台/);
  assert.doesNotMatch(body, /^Forbidden$/m);
  const fetchMeta = await logout(new Request(base, {
    method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' },
  }), env);
  assert.equal(fetchMeta.status, 403);
});

test('v31: login POST without Origin works, cross-origin blocked', async () => {
  const form = () => {
    const f = new FormData();
    f.set('username', 'admin');
    f.set('password', 'pw-test');
    return f;
  };
  const ok = await login(new Request('https://nex.example.com/admin/login', {
    method: 'POST', body: form(),
  }), env);
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get('Location'), '/admin');
  const bad = await login(new Request('https://nex.example.com/admin/login', {
    method: 'POST', body: form(), headers: { Origin: 'https://evil.example' },
  }), env);
  assert.equal(bad.status, 403);
  assert.match(await bad.text(), /请求来源校验失败/);
});

test('v31: admin 退出登录 is a plain GET link, no bare Forbidden left', () => {
  const index = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(index, /<a class="nav-item" href="\/admin\/logout">/);
  const src = readFileSync(new URL('../src/login.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /'Forbidden'/);
});
