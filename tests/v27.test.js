// v2.7: custom centered confirm modal replaces native confirm/prompt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('..', import.meta.url);
const read = (n) => readFileSync(new URL(n, root), 'utf8');
const app = read('public/assets/app.js');
const index = read('public/index.html');
const css = read('public/assets/style.css');

test('v2.7 no native confirm/prompt/alert left in admin', () => {
  assert.doesNotMatch(app, /(?<![\w.])confirm\s*\(/);
  assert.doesNotMatch(app, /(?<![\w.])prompt\s*\(/);
  assert.doesNotMatch(app, /(?<![\w.])alert\s*\(/);
});

test('v2.7 confirm modal markup + centered styling', () => {
  assert.match(index, /<dialog id="confirmDialog" class="modal confirm-modal"/);
  assert.match(index, /id="confirmIcon"/);
  assert.match(index, /id="confirmInput"/);
  assert.match(index, /id="confirmOk"/);
  assert.match(index, /id="confirmCancel"/);
  assert.match(css, /dialog\.confirm-modal\{width:min\(420px/);
  assert.match(css, /\.confirm-modal\.is-danger \.confirm-icon/);
  assert.match(css, /\.confirm-btn-danger\{background:var\(--red\)/);
  assert.match(css, /\.confirm-actions \.btn:disabled/);
});

test('v2.7 confirmModal behavior hooks', () => {
  assert.match(app, /function confirmModal\(/);
  assert.match(app, /requireText/);
  assert.match(app, /okBtn\.disabled = true/); // typed-confirm starts disabled
  assert.match(app, /input\.value\.trim\(\) === m\[1\]/); // exact text enables
  assert.match(app, /e\.target === dlg\) settleConfirm\(false\)/); // backdrop cancels
  assert.match(app, /setupConfirmDialog\(\);/);
  assert.match(app, /lockBodyScroll\(\);\s*\n\s*if \(!dlg\.open\) dlg\.showModal\(\)/);
});

test('v2.7 all former native sites migrated', () => {
  for (const title of ['归档资源','停用资源','启用资源','保存修改',
    '重新生成渠道链接','删除资源','清零全部统计','放弃修改']) {
    assert.match(app, new RegExp(`title: "${title}"`), title);
  }
  assert.match(app, /title: "清零全部统计", confirmText: "清零统计",\s*\n\s*danger: true, requireText: "清零"/);
  assert.match(app, /title: "删除资源", confirmText: "删除", danger: true/);
  // dirty-form guard also on close/cancel buttons now
  assert.match(app, /\$\("#closeDialog"\)\.onclick = \$\("#cancelDialog"\)\.onclick = async/);
  // nested modal scroll guard uses topmost dialog
  assert.match(app, /open\[open\.length - 1\]/);
});
