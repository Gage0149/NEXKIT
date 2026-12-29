// v2.5: share page breathing room — no square constraint, primary
// button full width, direct/copy side-by-side compact row.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read=(n)=>readFileSync(new URL(n,new URL('..',import.meta.url)),'utf8');
test('share page spacing hooks',()=>{
  const s=read('src/public.js');
  assert.doesNotMatch(s,/aspect-ratio/, 'no square constraint on pan box');
  assert.match(s,/\.disk\{[^}]*padding:24px[^}]*gap:14px/);
  assert.match(s,/\.diskGrid\{[^}]*gap:16px/);
  assert.match(s,/\.disk>\.btn[^{]*\{min-height:52px\}/, 'primary taller');
  assert.match(s,/\.subRow\{display:grid;grid-template-columns:1fr 1fr;gap:10px\}/);
  assert.match(s,/\.subRow \.btn[^{]*\{min-height:44px/);
  assert.match(s,/class="subRow"><a class="btn secondary direct"[^>]*>直接打开 ↗<\/a><button[^>]*>复制链接<\/button>/);
  assert.match(s,/@media\(max-width:560px\)[\s\S]*\.disk\{padding:16px 12px/);
  assert.match(s,/\.single\{max-width:420px;margin:26px auto/);
  assert.doesNotMatch(s,/第三方分享服务|非网盘官方/);
});
