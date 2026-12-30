// v3.0 premium redesign hooks: dark mode, command palette, design tokens,
// share/login premium restyle. Behavior preservation is covered by earlier suites.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('public/assets/style.css');
const app = read('public/assets/app.js');
const index = read('public/index.html');
const pub = read('src/public.js');
const login = read('src/login.js');

test('v30: dark mode tokens + toggle + persistence', () => {
  assert.match(css, /html\[data-theme="dark"\]/);
  assert.match(css, /--accent-grad:\s*linear-gradient\(135deg,#4f7cff,#8b5cf6\)/);
  assert.match(index, /id="themeToggle" class="theme-toggle"/);
  assert.match(index, /nexkit-theme/);
  assert.match(index, /prefers-color-scheme/);
  assert.match(app, /function toggleTheme/);
  assert.match(css, /\.theme-toggle \.icon-sun/);
});

test('v30: command palette cmdk hooks', () => {
  assert.match(index, /<dialog id="cmdkDialog" class="cmdk modal"/);
  assert.match(index, /class="cmdk-input"/);
  assert.match(app, /cmdk-item/);
  assert.match(app, /metaKey|ctrlKey/);
  assert.match(css, /\.cmdk-item\.active/);
});

test('v30: glass menubar, sliding indicator, skeleton, reduced motion', () => {
  assert.match(css, /backdrop-filter:\s*blur\(20px\) saturate\(1\.8\)/);
  assert.match(css, /\.tab-indicator/);
  assert.match(app, /moveTabIndicator/);
  assert.match(css, /\.skeleton-card/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /:focus-visible/);
  assert.match(app, /animateCountUp/);
});

test('v30: share/login premium, red lines intact', () => {
  assert.match(pub, /backdrop-filter:blur\(22px\) saturate\(1\.5\)/);
  assert.match(pub, /prefers-color-scheme:dark/);
  assert.match(pub, /diskGrid\{[^}]*gap:16px/);
  assert.doesNotMatch(pub, /第三方分享服务|非网盘官方/);
  assert.match(login, /prefers-color-scheme:dark/);
  assert.match(login, /logo\.png\?v=3\.1\.0/);
});

test('v30: no external assets, version bumped', () => {
  assert.doesNotMatch(css, /@import|url\(https?:/);
  assert.match(index, /app\.js\?v=3\.1\.0/);
  assert.match(read('package.json'), /"version": "3\.1\.0"/);
});
