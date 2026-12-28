import {html,esc,providers,safeURL,redirect,json,authorized} from './common.js';
import {first,getResource,getLinks,target,record,settings} from './data.js';

const nice=(s)=>esc(s||'');
function urlSetting(s,key){return s[key+'_show']==='1'&&safeURL(s[key+'_url']);}
function dead(settings,found=false){const group=urlSetting(settings,'group');return html(`<main class="visitor"><div class="dead-icon">↗</div><h1>该资源暂时无法访问</h1><p>可能暂时停用或已更换分享地址，请稍后再试。</p>${group?`<a class="btn secondary" href="?action=group">${nice(settings.group_text||'加入群组立即获取资料')}</a>`:''}</main><style>${visitorCSS}</style>`,found?200:404);}
const visitorCSS=`body{background:linear-gradient(145deg,#eff5ff,#eaf0f9);padding:24px 14px;min-height:100vh}.visitor{width:100%;max-width:600px;margin:22px auto 36px;padding:38px 42px;border-radius:24px;box-shadow:0 12px 48px #3159a014}.visitor h1{line-height:1.35;font-size:30px;margin:12px 0 6px}.visitor p{font-size:14px;line-height:1.75;margin:10px 0}.visitor .cover{display:block;width:100%;max-height:230px;object-fit:cover;border-radius:18px;margin-bottom:20px}.visitor .icon{display:grid;place-items:center;width:68px;height:68px;border-radius:50%;font-size:30px;font-weight:800;color:white;margin:0 auto;background:#315de9}.visitor .icon.baidu{background:#287ff2}.visitor .disk{border:1px solid #e5ebf5;padding:24px 26px;border-radius:20px;margin:20px 0;text-align:left}.visitor .diskHead{display:flex;align-items:center;gap:12px;font-weight:700;font-size:16px}.visitor .diskHead .icon{width:42px;height:42px;min-width:42px;font-size:20px;margin:0}.visitor .btn,.visitor button{margin:12px 0;width:100%;font-weight:650;border-radius:15px;padding:17px;font-size:16px}.visitor button:focus-visible,.visitor a:focus-visible{outline:3px solid #9dc0ff}.visitor .hint{background:#f3f6fa;color:#5f6b80;border-radius:13px;font-size:13px;padding:14px;margin:17px 0;line-height:1.75}.visitor .wx{padding:13px;border-radius:12px;background:#fff6dc;color:#81520c;margin-bottom:15px;font-size:13px;line-height:1.65}.visitor .code{font-size:13px;color:#64748b;margin:6px 0}.visitor .code button{width:auto;display:inline-block;margin:0 4px;padding:5px 9px;font-size:12px;background:#e9efff;color:#315de9}.visitor .gift{background:#fff1e9!important;color:#ba4e2b!important}.visitor .muted{color:#718096;font-size:13px}.visitor .manual{border:1px solid #b9c9e6;border-radius:12px;padding:12px;background:#f7faff;margin-top:8px}.visitor .manual textarea{width:100%;margin:4px 0;min-height:90px;resize:vertical;font-size:13px}.visitor .dead-icon{font-size:48px;color:#889abd}.visitor .foot{margin-top:8px}.visitor .foot a{margin-top:9px}.visitor .panLogo{width:34px;height:34px;min-width:34px;border-radius:9px;object-fit:contain;background:#fff}.visitor .panLogo.big{width:76px;height:76px;border-radius:18px;margin:0 auto;display:block}@media(max-width:560px){.visitor{padding:26px 20px;margin:0 auto}.visitor .disk{padding:18px}.visitor h1{font-size:24px}}`;

export async function landing(req,e,ctx,u){
 const s=await settings(e),a=u.pathname.match(/^\/r\/([\w-]+)$/),m=u.pathname.match(/^\/(s|quark|baidu|uc|xunlei|123)\/([\w-]+)$/);
 let route=null,channel='';
 if(a){route=await first(e,'SELECT resource_id,channel FROM resource_aliases WHERE alias=?',a[1])||await first(e,'SELECT resource_id,channel FROM alias_history WHERE alias=?',a[1]);
  if(!route)route=await first(e,'SELECT l.resource_id,\'\' channel FROM aliases a JOIN legacy_routes l ON a.platform=l.platform AND a.share_id=l.share_id WHERE a.alias=?',a[1]);channel=route?.channel||'';
 }else if(m){route=await first(e,'SELECT resource_id,\'\' channel FROM legacy_routes WHERE platform=? AND share_id=?',m[1]==='s'?'quark':m[1],m[2]);}
 if(!route)return dead(s,false);
 const res=await getResource(e,route.resource_id);if(!res)return dead(s,true);
 const links=await getLinks(e,res.id,true),visible=links.filter(l=>providers[l.platform]);
 const log=(kind,p='')=>ctx.waitUntil(record(req,e,res.id,p,kind,channel).catch(console.error));
 const action=u.searchParams.get('action')||'',p=u.searchParams.get('p')||'',link=visible.find(l=>l.platform===p);
 const preview=u.searchParams.get('preview')==='1'&&await authorized(req,e);
 if(req.method==='POST'){
  if(!res.enabled||!visible.length||req.headers.get('Origin')!==u.origin||action!=='copy'||!link)return json({error:'操作不可用'},403);
  if(!preview)log('copy',p);return json({ok:true});
 }
 if(req.method!=='GET')return json({},405);
 if(action){let dest='';if(action==='open'&&res.enabled&&link)dest=target(link);if(action==='group')dest=urlSetting(s,'group');if(action==='promo')dest=urlSetting(s,'promo');if(!dest)return dead(s,true);if(!preview)log(action==='open'?'open':action,p);return redirect(dest);}
 if(!res.enabled||!visible.length)return dead(s,true);
 if(!preview)log('view');
 const cover=safeURL(res.cover)||(res.cover_file_token?'/cover/'+encodeURIComponent(res.code||res.id):''),title=(res.title&&!visible.some(l=>l.share_id===res.title))?res.title:'',multi=visible.length>1;
 const markup=visible.map(l=>{
  const name=providers[l.platform][0],label=l.platform==='quark'?'夸克':l.platform==='baidu'?'百度':name.replace('网盘',''),symbol=l.platform==='baidu'?'百':label[0]?.toUpperCase()||'盘';
  const logo=l.platform==='quark'?'/assets/quark-logo.png':l.platform==='baidu'?'/assets/baidu-logo.png':'';
  const icon=logo?`<img class="panLogo${multi?'':' big'}" src="${logo}" alt="${nice(name)} logo" width="${multi?34:76}" height="${multi?34:76}">`:`<div class="icon ${l.platform==='baidu'?'baidu':''}">${esc(symbol)}</div>`;
  return `<section class="${multi?'disk':'single'}"><div class="${multi?'diskHead':''}">${icon}${multi?`<strong>${nice(name)}</strong>`:''}</div>${!multi?`<h1>${nice(name)}分享</h1>${title&&title!==l.share_id?`<p>${nice(title)}</p>`:''}`:''}<a class="btn" href="?action=open&p=${encodeURIComponent(l.platform)}">打开${nice(label)} App</a><button type="button" class="secondary copy" data-platform="${esc(l.platform)}" data-value="${esc(target(l))}">复制${nice(label)}链接</button>${l.pwd?`<div class="code">提取码：<b>${nice(l.pwd)}</b> <button type="button" class="codeCopy" data-value="${nice(l.pwd)}">复制提取码</button></div>`:''}</section>`;
 }).join('');
 const base=`<title>${nice(title||'网盘分享')}</title><meta property="og:title" content="${nice(title||'网盘分享')}"><meta property="og:description" content="选择网盘打开资源">${cover?`<meta property="og:image" content="${nice(cover.startsWith('/')?u.origin+cover:cover)}">`:''}`;
 return html(`${base}<style>${visitorCSS}</style><main class="visitor"><div id="wx" class="wx" hidden>微信内可能无法直接打开，请点击右上角 ···，选择“在浏览器打开”。</div>${cover?`<img class="cover" src="${nice(cover)}" alt="资源封面" loading="lazy">`:''}${multi?`<h1>${nice(title||'网盘分享')}</h1><p>选择你常用的网盘打开</p>`:''}${markup}<div class="hint">打开 App 没反应？也可以复制网盘链接，再用 Safari、Chrome 或对应网盘浏览器打开。</div><div class="foot">${urlSetting(s,'group')?`<a class="btn secondary" href="?action=group">${nice(s.group_text||'加入群组立即获取资料')}</a>`:''}${urlSetting(s,'promo')?`<a class="btn secondary gift" href="?action=promo">🎁 ${nice(s.promo_text||'领取更多福利')}</a>`:''}</div><div id="manual" class="manual" hidden><p>自动复制不可用，请长按下方内容手动复制：</p><textarea id="manualText" readonly></textarea></div></main><script>
 if(/MicroMessenger/i.test(navigator.userAgent))document.getElementById('wx').hidden=false;
 async function clipboard(text,b){try{if(!navigator.clipboard)throw Error('clipboard unavailable');await navigator.clipboard.writeText(text);let label=b.textContent;b.textContent='已复制 ✓';setTimeout(()=>b.textContent=label,2000);return true}catch{const box=document.getElementById('manual');box.hidden=false;const input=document.getElementById('manualText');input.value=text;input.focus();input.select();box.scrollIntoView({behavior:'smooth',block:'nearest'});return false}}
 document.querySelectorAll('.copy').forEach(b=>b.addEventListener('click',async()=>{const ok=await clipboard(b.dataset.value,b);if(ok)fetch('?action=copy&p='+encodeURIComponent(b.dataset.platform)+'${preview?'&preview=1':''}',{method:'POST'}).catch(()=>{});}));
 document.querySelectorAll('.codeCopy').forEach(b=>b.addEventListener('click',()=>clipboard(b.dataset.value,b)));
 </script>`,200,{'X-Robots-Tag':'noindex,nofollow'});
}
