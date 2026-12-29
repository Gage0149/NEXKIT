// v1.3: logo assets, pwd auto-fill URL building, top menu bar structure.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { withPwd, target } from '../src/data.js';

const root = new URL('..', import.meta.url);
const read = (name) => readFileSync(new URL(name, root), 'utf8');

test('withPwd appends/replaces extraction code correctly', () => {
  assert.equal(withPwd('https://pan.quark.cn/s/abc', 'x1'), 'https://pan.quark.cn/s/abc?pwd=x1');
  assert.equal(withPwd('https://pan.baidu.com/s/abc?from=share', 'y2'),
    'https://pan.baidu.com/s/abc?from=share&pwd=y2');
  assert.equal(withPwd('https://pan.baidu.com/s/abc?pwd=old', 'new'),
    'https://pan.baidu.com/s/abc?pwd=new');
  assert.equal(withPwd('https://pan.baidu.com/s/abc?password=old', 'new'),
    'https://pan.baidu.com/s/abc?pwd=new');
  assert.equal(withPwd('https://pan.quark.cn/s/abc', ''), 'https://pan.quark.cn/s/abc');
  assert.equal(target({ platform: 'quark', share_id: 'abc', pwd: 'cdZm' }),
    'https://pan.quark.cn/s/abc?pwd=cdZm');
  assert.equal(target({ platform: 'baidu', share_id: 'def', pwd: '' }),
    'https://pan.baidu.com/s/def');
});

test('logo assets exist and are referenced everywhere', () => {
  for (const f of ['public/assets/logo.png', 'public/assets/favicon.png',
                   'public/assets/apple-touch-icon.png'])
    assert.ok(existsSync(new URL(f, root)), f);
  const index = read('public/index.html');
  // v2.0: asset URLs carry ?v= for immutable caching
  assert.match(index, /src="\/assets\/logo\.png\?v=[\d.]+"/);
  assert.match(index, /rel="icon" href="\/assets\/favicon\.png\?v=[\d.]+"/);
  assert.match(read('src/login.js'), /src="\/assets\/logo\.png\?v=[\d.]+"/);
  assert.match(read('src/login.js'), /rel="icon" href="\/assets\/favicon\.png\?v=[\d.]+"/);
  assert.match(read('src/public.js'), /asset\('logo\.png'\)/);
  assert.match(read('src/common.js'), /asset\('favicon\.png'\)/);
});

test('admin resource page uses top menu bar, no sidebar', () => {
  const index = read('public/index.html');
  assert.match(index, /class="menubar"/);
  assert.match(index, /class="category-bar"/);
  assert.doesNotMatch(index, /sidebar/);
  for (const id of ['categoryNav', 'navTotal', 'syncDot', 'syncState', 'refreshBtn',
                    'syncFeishuBtn', 'searchInput', 'syncFeishuBtnTop', 'addBtn',
                    'statTotal', 'gridTab', 'listTab', 'resourceGrid'])
    assert.ok(index.includes(`id="${id}"`), id);
  for (const view of ['all', 'recent', 'archived'])
    assert.ok(index.includes(`data-view="${view}"`), view);
  const css = read('public/assets/style.css');
  assert.match(css, /\.menubar\{/);
  assert.match(css, /#categoryNav\{display:flex/);
});

test('single-page admin: pan/settings are tabs in /admin SPA', () => {
  const index = read('public/index.html');
  assert.match(index, /data-main-tab="pan"/);
  assert.match(index, /data-main-tab="settings"/);
  assert.doesNotMatch(index, /href="\/admin\/pan/);
  assert.doesNotMatch(index, /class="sidebar"/);
});
