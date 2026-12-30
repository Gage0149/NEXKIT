import {html,esc,providers,safeURL,redirect,json,authorized,asset} from './common.js';
import {first,getResource,getLinks,target,record,settings} from './data.js';

const nice=(s)=>esc(s||'');
function urlSetting(s,key){return s[key+'_show']==='1'&&safeURL(s[key+'_url']);}
function dead(settings,found=false){const group=urlSetting(settings,'group');return html(`<main class="visitor"><div class="dead-icon">↗</div><h1>该资源暂时无法访问</h1><p>可能暂时停用或已更换分享地址，请稍后再试。</p>${group?`<a class="btn secondary" href="?action=group">${nice(settings.group_text||'加入群组立即获取资料')}</a>`:''}</main><style>${visitorCSS}</style>`,found?200:404);}
const visitorCSS=`body{--ink:#16203a;--mut:#5f6d87;--card:#ffffffb8;--line:#ffffffa6;--disk:#ffffff8c;--diskline:#637dbe29;--sec:#eef3ffe0;--secink:#2f56d8;color-scheme:light dark;background:radial-gradient(640px 440px at 10% 0,#548cff59,transparent 60%),radial-gradient(580px 420px at 95% 0,#8b5cf64c,transparent 60%),radial-gradient(520px 460px at 50% 115%,#38bdf838,transparent 62%),linear-gradient(160deg,#eef3ff,#f3efff);padding:24px 14px;min-height:100vh;font-family:-apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:var(--ink);-webkit-font-smoothing:antialiased}@keyframes rise{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}.visitor{width:100%;max-width:600px;margin:22px auto 36px;padding:44px 46px;border-radius:24px;background:var(--card);-webkit-backdrop-filter:blur(22px) saturate(1.5);backdrop-filter:blur(22px) saturate(1.5);border:1px solid var(--line);box-shadow:0 12px 32px #26408c1a,0 32px 80px #3b3fb424,inset 0 1px 0 #ffffffb2;animation:rise .55s cubic-bezier(.22,1,.36,1) both}.visitor h1{line-height:1.35;font-size:30px;font-weight:750;letter-spacing:-.02em;margin:14px 0 8px}.visitor p{font-size:14px;line-height:1.75;margin:10px 0;color:var(--mut)}.visitor .icon{display:grid;place-items:center;width:68px;height:68px;border-radius:50%;font-size:30px;font-weight:800;color:white;margin:0 auto;background:linear-gradient(135deg,#3b6cff,#7c5cff);box-shadow:0 10px 24px #485ceb59}.visitor .icon.baidu{background:linear-gradient(135deg,#287ff2,#38b6f6)}.visitor .brandRow{display:flex;align-items:center;gap:9px;font-weight:800;letter-spacing:1.6px;font-size:15px;margin-bottom:20px;text-align:left}.visitor .brandRow img{width:30px;height:30px;border-radius:9px;box-shadow:0 4px 12px #305deb59}.visitor .brandRow span{background:linear-gradient(120deg,#3a6bff,#7c5cff);-webkit-background-clip:text;background-clip:text;color:transparent}.visitor .diskGrid{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin:26px 0}.visitor .disk{border:1px solid var(--diskline);background:var(--disk);padding:24px;border-radius:20px;margin:0;text-align:left;display:flex;flex-direction:column;gap:14px;box-shadow:0 1px 2px #1e326e0a,inset 0 1px 0 #ffffff8c;transition:.25s ease}.visitor .disk:hover{transform:translateY(-3px);border-color:#6384ff7a;box-shadow:0 12px 30px #3b5cdc2e}.visitor .single{max-width:420px;margin:26px auto;text-align:center;display:flex;flex-direction:column;gap:14px}.visitor .diskHead{display:flex;align-items:center;gap:12px;font-weight:700;font-size:17px;margin-bottom:6px}.visitor .diskHead .icon{width:44px;height:44px;min-width:44px;font-size:20px;margin:0}.visitor .btn,.visitor button{position:relative;overflow:hidden;display:flex;align-items:center;justify-content:center;box-sizing:border-box;margin:12px 0;width:100%;font-weight:650;border-radius:15px;padding:17px;font-size:16px;-webkit-tap-highlight-color:transparent;transition:.2s ease}.visitor .btn:not(.secondary){background:linear-gradient(135deg,#3a6bff,#6d5cff);color:#fff;box-shadow:0 8px 20px #405ceb52,inset 0 1px 0 #ffffff59}.visitor .btn:not(.secondary)::after{content:"";position:absolute;inset:0;background:linear-gradient(115deg,transparent 30%,#ffffff61 50%,transparent 70%);transform:translateX(-120%);transition:transform .6s ease;pointer-events:none}.visitor .btn:not(.secondary):hover{transform:translateY(-1px);box-shadow:0 12px 28px #405ceb6b,inset 0 1px 0 #ffffff59}.visitor .btn:not(.secondary):hover::after{transform:translateX(120%)}.visitor .secondary{background:var(--sec)!important;color:var(--secink)!important;border:1px solid var(--diskline)}.visitor .secondary:hover{border-color:#6384ff85;box-shadow:0 6px 16px #3b5cdc26}.visitor .btn:active,.visitor button:active{transform:scale(.97)}.visitor .disk .btn,.visitor .disk button,.visitor .single .btn,.visitor .single button{margin:0}.visitor .disk>.btn,.visitor .single>.btn{min-height:52px}.visitor .subRow{display:grid;grid-template-columns:1fr 1fr;gap:10px}.visitor .subRow .btn,.visitor .subRow button{min-height:44px;padding:10px 6px;font-size:14px;border-radius:13px;white-space:nowrap}.visitor button:focus-visible,.visitor a:focus-visible{outline:3px solid #608cff8c;outline-offset:2px}.visitor .hint{background:#ffffff73;border:1px solid var(--diskline);color:var(--mut);border-radius:13px;font-size:13px;padding:14px;margin:20px 0;line-height:1.75}.visitor .wx{padding:13px;border-radius:12px;background:#fff4d6d9;color:#81520c;margin-bottom:15px;font-size:13px;line-height:1.65}.visitor .gift{background:linear-gradient(135deg,#ffeddcf2,#ffe2d6f2)!important;color:#b44a24!important;border-color:#f0965a59}.visitor .manual{border:1px solid var(--diskline);border-radius:12px;padding:12px;background:#ffffff80;margin-top:8px}.visitor .manual textarea{width:100%;margin:4px 0;min-height:90px;resize:vertical;font-size:13px;background:var(--disk);color:var(--ink);border:1px solid var(--diskline);border-radius:10px;padding:10px}.visitor .dead-icon{font-size:48px;color:#889abd}.visitor .foot{margin-top:8px}.visitor .foot a{margin-top:9px}.visitor .panLogo{width:40px;height:40px;min-width:40px;border-radius:10px;object-fit:contain;background:#fff}.visitor .panLogo.big{width:76px;height:76px;border-radius:18px;margin:0 auto;display:block;box-shadow:0 12px 28px #1e326e33}@media(max-width:560px){body{padding:16px 10px}.visitor{padding:26px 14px;margin:0 auto;border-radius:22px}.visitor h1{font-size:23px}.visitor .diskGrid{gap:10px;margin:20px 0}.visitor .disk{padding:16px 12px;border-radius:16px;gap:10px}.visitor .single{margin:20px auto;gap:10px}.visitor .diskHead{gap:8px;font-size:14px;margin-bottom:2px}.visitor .diskHead .panLogo{width:30px;height:30px;min-width:30px;border-radius:8px}.visitor .disk>.btn,.visitor .single>.btn{min-height:48px;padding:12px 4px;font-size:15px;border-radius:13px}.visitor .subRow{gap:8px}.visitor .subRow .btn,.visitor .subRow button{min-height:42px;padding:8px 2px;font-size:12px;border-radius:11px}}@media(prefers-color-scheme:dark){body{--ink:#eef2ff;--mut:#a7b2cc;--card:#161c30a8;--line:#ffffff24;--disk:#ffffff0f;--diskline:#94aaff33;--sec:#6082ff29;--secink:#b9ccff;background:radial-gradient(640px 440px at 10% 0,#406eff52,transparent 60%),radial-gradient(580px 420px at 95% 0,#7c5cf64c,transparent 60%),radial-gradient(520px 460px at 50% 115%,#2696dc2e,transparent 62%),linear-gradient(160deg,#0b1023,#171233)}.visitor{box-shadow:0 1px 2px #0000004c,0 16px 40px #00000066,0 36px 90px #14185080,inset 0 1px 0 #ffffff1f}.visitor .hint,.visitor .manual{background:#ffffff0f}.visitor .wx{background:#ffc44024;border:1px solid #ffc4404c;color:#ffd98a}.visitor .gift{background:linear-gradient(135deg,#ffaa5a33,#ff785a2e)!important;color:#ffb38a!important;border-color:#ffa05a59}}@media(prefers-reduced-motion:reduce){.visitor,.visitor .disk,.visitor .btn,.visitor button{animation:none;transition:none}.visitor .disk:hover,.visitor .btn:hover{transform:none}.visitor .btn:not(.secondary)::after{display:none}}`;

/** Alias → resource+channel in ONE query (current, history, legacy). */
async function resolveRoute(e,u){
 const a=u.pathname.match(/^\/r\/([\w-]+)$/),m=u.pathname.match(/^\/(s|quark|baidu|uc|xunlei|123)\/([\w-]+)$/);
 if(a)return first(e,`SELECT resource_id,channel FROM (
   SELECT resource_id,channel,0 prio FROM resource_aliases WHERE alias=?
   UNION ALL SELECT resource_id,channel,1 FROM alias_history WHERE alias=?
   UNION ALL SELECT l.resource_id,'' channel,2 FROM aliases a
     JOIN legacy_routes l ON a.platform=l.platform AND a.share_id=l.share_id
     WHERE a.alias=?) ORDER BY prio LIMIT 1`,a[1],a[1],a[1]);
 if(m)return first(e,'SELECT resource_id,\'\' channel FROM legacy_routes WHERE platform=? AND share_id=?',m[1]==='s'?'quark':m[1],m[2]);
 return null;
}

/**
 * Share page. v2.1: NO page cache (Carter asked to remove 资源缓存) —
 * every request renders fresh from D1, so title/link/settings edits
 * show immediately. View counting is server-side on the GET itself,
 * exactly once per page view; record() filters bots. v2.6: any
 * request carrying a valid admin session NEVER counts (view / open /
 * copy / group / promo), with or without ?preview=1 — Carter testing
 * his own links while logged in must not inflate stats. The preview
 * marker alone (no session) does not suppress counting, so visitors
 * can't dodge stats by adding ?preview=1. The legacy ?action=view
 * beacon endpoint stays only so a
 * browser-cached v2.0 page still counts its view once.
 */
export async function landing(req,e,ctx,u){
 const action=u.searchParams.get('action')||'',p=u.searchParams.get('p')||'';
 const [s,route]=await Promise.all([settings(e),resolveRoute(e,u)]);
 if(!route)return dead(s,false);
 const channel=route.channel||'';
 const [res,linksAll]=await Promise.all([getResource(e,route.resource_id),getLinks(e,route.resource_id,true)]);
 if(!res)return dead(s,true);
 const visible=linksAll.filter(l=>providers[l.platform]);
 const log=(kind,platform='')=>ctx.waitUntil(record(req,e,res.id,platform,kind,channel).catch(console.error));
 const link=visible.find(l=>l.platform===p);
 // Admin session = not counted, period. previewParam is kept for
 // the copy-beacon suffix below; it never suppresses on its own.
 const preview=await authorized(req,e);
 if(req.method==='POST'){
  if(req.headers.get('Origin')!==u.origin)return json({error:'操作不可用'},403);
  if(action==='view'){
   // Legacy v2.0 beacon (browser-cached old page): count once, bots
   // filtered inside record(). Disabled/empty resources don't count.
   if(!preview&&res.enabled&&visible.length)log('view');
   return new Response(null,{status:204,headers:{'Cache-Control':'no-store'}});
  }
  if(!res.enabled||!visible.length||action!=='copy'||!link)return json({error:'操作不可用'},403);
  if(!preview)log('copy',p);return json({ok:true});
 }
 if(req.method!=='GET')return json({},405);
 if(action){let dest='';if(action==='open'&&res.enabled&&link)dest=target(link);if(action==='group')dest=urlSetting(s,'group');if(action==='promo')dest=urlSetting(s,'promo');if(!dest)return dead(s,true);if(!preview)log(action==='open'?'open':action,p);return redirect(dest);}
 if(!res.enabled||!visible.length)return dead(s,true);
 const cover=safeURL(res.cover)||(res.cover_file_token?'/cover/'+encodeURIComponent(res.code||res.id)+'?w=800':''),title=(res.title&&!visible.some(l=>l.share_id===res.title))?res.title:'',multi=visible.length>1;
 const markup=visible.map(l=>{
  const name=providers[l.platform][0],label=l.platform==='quark'?'夸克':l.platform==='baidu'?'百度':name.replace('网盘',''),symbol=l.platform==='baidu'?'百':label[0]?.toUpperCase()||'盘';
  const logo=l.platform==='quark'?asset('quark-logo.png'):l.platform==='baidu'?asset('baidu-logo.png'):'';
  const icon=logo?`<img class="panLogo${multi?'':' big'}" src="${logo}" alt="${nice(name)} logo" width="${multi?40:76}" height="${multi?40:76}">`:`<div class="icon ${l.platform==='baidu'?'baidu':''}">${esc(symbol)}</div>`;
  return `<section class="${multi?'disk':'single'}"><div class="${multi?'diskHead':''}">${icon}${multi?`<strong>${nice(name)}</strong>`:''}</div>${!multi?`<h1>${nice(name)}分享</h1>${title&&title!==l.share_id?`<p>${nice(title)}</p>`:''}`:''}<a class="btn" href="?action=open&p=${encodeURIComponent(l.platform)}">打开${nice(label)} App</a><div class="subRow"><a class="btn secondary direct" href="?action=open&p=${encodeURIComponent(l.platform)}" target="_blank" rel="noopener noreferrer">直接打开 ↗</a><button type="button" class="secondary copy" data-platform="${esc(l.platform)}" data-value="${esc(target(l))}">复制链接</button></div></section>`;
 }).join('');
 // Warm DNS+TLS to the pan domains while the visitor reads the page,
 // so tapping 打开 doesn't pay the handshake on a slow link.
 const preconnect=[...new Set(visible.map(l=>new URL(providers[l.platform][1]).origin))]
  .map(o=>`<link rel="preconnect" href="${o}"><link rel="dns-prefetch" href="${o}">`).join('');
 const base=`<title>${nice(title||'网盘分享')}</title><meta property="og:title" content="${nice(title||'网盘分享')}"><meta property="og:description" content="选择网盘打开资源">${cover?`<meta property="og:image" content="${nice(cover.startsWith('/')?u.origin+cover:cover)}">`:''}${preconnect}`;
 // v2.4: no display cover image on the share page (Carter asked to
 // remove it; page is lighter/faster too). og:image stays so link
 // previews on X/WeChat still show the cover.
 const preload=`<${asset('logo.png')}>; rel=preload; as=image`;
 if(!preview)log('view');
 return html(`${base}<style>${visitorCSS}</style><main class="visitor"><div id="wx" class="wx" hidden>微信内可能无法直接打开，请点击右上角 ···，选择“在浏览器打开”。</div><div class="brandRow"><img src="${asset('logo.png')}" alt="NEXKIT logo" width="30" height="30"><span>NEXKIT</span></div>${multi?`<h1>${nice(title||'网盘分享')}</h1><p>选择你常用的网盘打开</p>`:''}${multi?`<div class="diskGrid">${markup}</div>`:markup}<div class="hint">打开 App 没反应？也可以复制网盘链接，再用 Safari、Chrome 或对应网盘浏览器打开。</div><div class="foot">${urlSetting(s,'group')?`<a class="btn secondary" href="?action=group">${nice(s.group_text||'加入群组立即获取资料')}</a>`:''}${urlSetting(s,'promo')?`<a class="btn secondary gift" href="?action=promo">🎁 ${nice(s.promo_text||'领取更多福利')}</a>`:''}</div><div id="manual" class="manual" hidden><p>自动复制不可用，请长按下方内容手动复制：</p><textarea id="manualText" readonly></textarea></div></main><script>
 if(/MicroMessenger/i.test(navigator.userAgent))document.getElementById('wx').hidden=false;
 async function clipboard(text,b){try{if(!navigator.clipboard)throw Error('clipboard unavailable');await navigator.clipboard.writeText(text);let label=b.textContent;b.textContent='已复制 ✓';setTimeout(()=>b.textContent=label,2000);return true}catch{const box=document.getElementById('manual');box.hidden=false;const input=document.getElementById('manualText');input.value=text;input.focus();input.select();box.scrollIntoView({behavior:'smooth',block:'nearest'});return false}}
 document.querySelectorAll('.copy').forEach(b=>b.addEventListener('click',async()=>{const ok=await clipboard(b.dataset.value,b);if(ok)fetch('?action=copy&p='+encodeURIComponent(b.dataset.platform)+'${preview?'&preview=1':''}',{method:'POST'}).catch(()=>{});}));
 </script>`,200,{'X-Robots-Tag':'noindex,nofollow',
  'Cache-Control':'no-store',
  'Link':preload});
}
