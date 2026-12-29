import {providers,valid,hash,safeURL} from './common.js';

export const query=async(e,s,...a)=>(await e.DB.prepare(s).bind(...a).all()).results;
export const first=(e,s,...a)=>e.DB.prepare(s).bind(...a).first();
export const run=(e,s,...a)=>e.DB.prepare(s).bind(...a).run();
const providerOrder=['quark','baidu','uc','xunlei','123'];
const urlPattern=/https?:\/\/[^\s，。；、|<>"'）】]+/gi;

/** Recognizes web links and text codes e.g. 提取码：1234, including two links in one note. */
export function parse(raw){
 const s=String(raw||''),matches=[...s.matchAll(urlPattern)];
 if(!matches.length)throw Error('没有识别到链接，请粘贴完整的夸克或百度分享链接');
 const out=[];
 for(let i=0;i<matches.length;i++){
  const m=matches[i],urlText=m[0].replace(/[.,;!?，。；！？)）\]】]+$/g,'');
  let u;try{u=new URL(urlText)}catch{throw Error('链接格式不正确，请检查是否粘贴完整')}
  let l=null;
  for(const [p,v] of Object.entries(providers)){
   const base=new URL(v[1]);
   if(u.hostname!==base.hostname||!u.pathname.startsWith(base.pathname))continue;
   const id=u.pathname.slice(base.pathname.length).replace(/\/$/,'');
   if(valid(p,id)){l={p,id,pwd:''};break}
  }
  if(!l)throw Error('暂不支持这个网盘链接，请检查网盘网址');
  const tail=s.slice(m.index+m[0].length,matches[i+1]?.index??s.length);
  l.pwd=(u.searchParams.get('pwd')||u.searchParams.get('password')||tail.match(/(?:提取码|访问码|密码|分享码)\s*[:：]?\s*([\w-]{2,20})/i)?.[1]||tail.match(/^\s*\|\s*([\w-]{2,20})\s*(?:\||$)/)?.[1]||'').slice(0,30);
  out.push(l);
 }
 if(new Set(out.map(l=>l.p)).size!==out.length)throw Error('同一资源中每种网盘只能填写一条链接');
 return out.sort((a,b)=>providerOrder.indexOf(a.p)-providerOrder.indexOf(b.p));
}
/** Append extraction code as ?pwd= so the pan page auto-fills it.
 *  Replaces any existing pwd/password param, keeps other query params. */
export function withPwd(url,pwd){
 if(!pwd)return url;
 try{const u=new URL(url);u.searchParams.delete('password');u.searchParams.set('pwd',pwd);return u.href;}
 catch{return url+(url.includes('?')?'&':'?')+'pwd='+encodeURIComponent(pwd);}
}
export function target(l){return withPwd(providers[l.platform][1]+l.share_id,l.pwd)}
/* v2.1: settings are read fresh from D1 on every request (no cache),
 * so 分享设置 edits take effect on share pages immediately. */
export function invalidateSettings(){/* kept for callers; nothing cached */}
export async function settings(e){
 try{const rows=await query(e,'SELECT key,value FROM site_settings');
  return Object.fromEntries(rows.map(x=>[x.key,x.value]));}
 catch{return {};} // pre-migration / missing table: fall back to env vars in callers
}
export const CHANNELS=['小红书','闲鱼','抖音','X','微信'];
/** v1.8 random short codes: 8 chars, unambiguous alphabet (no 0/o/1/l/i). */
export const RANDOM_ALPHABET='abcdefghjkmnpqrstuvwxyz23456789';
export function randomCode(len=8){
 const out=[];const buf=new Uint8Array(len*2);
 while(out.length<len){
  crypto.getRandomValues(buf);
  for(const b of buf){if(b<248&&out.length<len)out.push(RANDOM_ALPHABET[b%RANDOM_ALPHABET.length]);}
 }
 return out.join('');
}
export const isRandomCode=(s)=>new RegExp(`^[${RANDOM_ALPHABET}]{8}$`).test(String(s||''));
export async function genericAlias(e,id){
 const row=await first(e,"SELECT alias FROM resource_aliases WHERE resource_id=? AND channel=''",id);
 return row?.alias||'';
}
export async function getResource(e,id){return first(e,'SELECT * FROM resources WHERE id=? AND deleted_at IS NULL',id)}
export async function getLinks(e,id,enabledOnly=false){return query(e,'SELECT * FROM resource_links WHERE resource_id=?'+(enabledOnly?' AND enabled=1':'')+' ORDER BY CASE platform WHEN \'quark\' THEN 0 WHEN \'baidu\' THEN 1 ELSE 2 END,platform',id)}
export async function getAliases(e,id){return query(e,'SELECT alias,channel FROM resource_aliases WHERE resource_id=? ORDER BY channel',id)}
export async function aliasTaken(e,code){return Boolean(await first(e,`SELECT alias FROM resource_aliases WHERE alias=? UNION ALL SELECT alias FROM alias_history WHERE alias=? UNION ALL SELECT alias FROM aliases WHERE alias=? LIMIT 1`,code,code,code));}
export async function alias(e,id,channel='',custom=''){
 const old=await first(e,'SELECT alias FROM resource_aliases WHERE resource_id=? AND channel=?',id,channel);
 if(old)return old.alias;
 for(let i=0;i<12;i++){
  const code=custom||randomCode();
  if(!/^[\w-]{3,64}$/.test(code))throw Error('短码只能用英文字母、数字、下划线或横线，长度3至64位');
  if(await aliasTaken(e,code)){if(custom)throw Error('这个短码已被使用，请换一个');continue}
  try{await run(e,'INSERT INTO resource_aliases(alias,resource_id,channel) VALUES(?,?,?) ON CONFLICT(resource_id,channel) DO NOTHING',code,id,channel);return (await first(e,'SELECT alias FROM resource_aliases WHERE resource_id=? AND channel=?',id,channel)).alias}catch(error){if(custom)throw Error('短码已被占用，请更换');}
 }
 throw Error('暂时无法生成短码，请重试');
}
/** Replaces channel alias while preserving the previous published path. */
export async function rotateAlias(e,id,channel){
 if(!channel)throw Error('通用短码不能重新生成');
 const old=await first(e,'SELECT alias FROM resource_aliases WHERE resource_id=? AND channel=?',id,channel);
 if(!old)return alias(e,id,channel);
 let next='';for(let i=0;i<15;i++){next=randomCode();if(!await aliasTaken(e,next))break;next=''}
 if(!next)throw Error('生成短码失败，请重试');
 await e.DB.batch([
  e.DB.prepare('INSERT OR IGNORE INTO alias_history(alias,resource_id,channel) VALUES(?,?,?)').bind(old.alias,id,channel),
  e.DB.prepare('UPDATE resource_aliases SET alias=? WHERE resource_id=? AND channel=?').bind(next,id,channel)
 ]);
 return next;
}
/**
 * v1.8: primary short link is a random code, not the resource code.
 * If the generic alias still equals the resource code (pre-v1.8), rotate
 * it to a random code and park the code in alias_history so already
 * published /r/VES-00018 links keep resolving to the same resource
 * (stats are keyed by resource_id, so they merge automatically).
 * Also parks the code in history when the primary is already random,
 * so the code link works as a legacy alias. Idempotent.
 * Returns { alias, legacyAlias } (legacyAlias '' when code is taken by
 * another resource or there is no code).
 */
export async function ensureRandomPrimary(e,id){
 const r=await first(e,'SELECT id,code FROM resources WHERE id=?',id);
 if(!r)return{alias:'',legacyAlias:''};
 const code=String(r.code||'').trim();
 let generic=await genericAlias(e,id);
 const statements=[];
 if(generic&&code&&generic===code){
  let next='';for(let i=0;i<15;i++){next=randomCode();if(!await aliasTaken(e,next))break;next=''}
  if(next){
   statements.push(e.DB.prepare("INSERT OR IGNORE INTO alias_history(alias,resource_id,channel) VALUES(?,?,'')").bind(code,id));
   statements.push(e.DB.prepare("UPDATE resource_aliases SET alias=? WHERE resource_id=? AND channel=''").bind(next,id));
   generic=next;
  }
 }else if(!generic){
  generic=await alias(e,id,'');
 }
 let legacyAlias='';
 if(code&&generic!==code){
  const owner=await first(e,`SELECT resource_id FROM resource_aliases WHERE alias=?
   UNION ALL SELECT resource_id FROM alias_history WHERE alias=? LIMIT 1`,code,code);
  if(!owner)statements.push(e.DB.prepare("INSERT OR IGNORE INTO alias_history(alias,resource_id,channel) VALUES(?,?,'')").bind(code,id));
  if(!owner||owner.resource_id===id)legacyAlias=code;
 }
 if(statements.length)await e.DB.batch(statements);
 return{alias:generic,legacyAlias};
}
/**
 * Batch version for list/sync entry points: rotate every code-based
 * generic alias to random in a few queries, park codes in history.
 * Safe to call on every admin list load — after the first pass there
 * is nothing left to write.
 */
export async function migrateRandomPrimaries(e){
 const [resources,aliasRows,historyRows,legacyRows]=await Promise.all([
  query(e,"SELECT id,code FROM resources WHERE deleted_at IS NULL"),
  query(e,'SELECT alias,resource_id,channel FROM resource_aliases'),
  query(e,'SELECT alias,resource_id FROM alias_history'),
  query(e,'SELECT alias FROM aliases').catch(()=>[]),
 ]);
 const taken=new Set([...aliasRows.map(a=>a.alias),...historyRows.map(a=>a.alias),...legacyRows.map(a=>a.alias)]);
 const generic=new Map(aliasRows.filter(a=>a.channel==='').map(a=>[a.resource_id,a.alias]));
 const historyOwner=new Map(historyRows.map(a=>[a.alias,a.resource_id]));
 const statements=[];let changed=0;
 const fresh=()=>{let c=randomCode();while(taken.has(c))c=randomCode();taken.add(c);return c};
 for(const r of resources){
  const code=String(r.code||'').trim();
  const cur=generic.get(r.id);
  if(!cur){
   const next=fresh();
   statements.push(e.DB.prepare("INSERT INTO resource_aliases(alias,resource_id,channel) VALUES(?,?,'') ON CONFLICT(resource_id,channel) DO NOTHING").bind(next,r.id));
   generic.set(r.id,next);changed++;
  }else if(code&&cur===code){
   const next=fresh();
   statements.push(e.DB.prepare("INSERT OR IGNORE INTO alias_history(alias,resource_id,channel) VALUES(?,?,'')").bind(code,r.id));
   statements.push(e.DB.prepare("UPDATE resource_aliases SET alias=? WHERE resource_id=? AND channel='' AND alias=?").bind(next,r.id,code));
   generic.set(r.id,next);historyOwner.set(code,r.id);changed++;
  }
  if(code&&generic.get(r.id)!==code&&!taken.has(code)){
   statements.push(e.DB.prepare("INSERT OR IGNORE INTO alias_history(alias,resource_id,channel) VALUES(?,?,'')").bind(code,r.id));
   taken.add(code);historyOwner.set(code,r.id);
  }
 }
 for(let i=0;i<statements.length;i+=100)await e.DB.batch(statements.slice(i,i+100));
 return changed;
}
export async function create(e,raw,title,custom=''){
 title=String(title||'').trim();if(!title)throw Error('请填写资源名称');
 const links=parse(raw),ids=new Set();
 for(const l of links){const existing=await first(e,'SELECT resource_id FROM resource_links WHERE platform=? AND share_id=?',l.p,l.id);if(existing)ids.add(existing.resource_id)}
 if(ids.size>1)throw Error('这些链接属于不同的已有资源，请分别编辑');
 const foundId=[...ids][0];
 if(foundId){
  const r=await getResource(e,foundId);if(!r)throw Error('该链接已关联已删除的资源，请联系管理员处理');
  const current=await getLinks(e,foundId);const add=[];
  for(const l of links){
   const same=current.find(x=>x.platform===l.p);
   if(same&&same.share_id!==l.id)throw Error('这个网盘与已有资源的链接不同，请到“编辑资源”中替换');
   if(!same){
    add.push(e.DB.prepare('INSERT INTO resource_links(resource_id,platform,share_id,pwd,enabled) VALUES(?,?,?,?,1)').bind(foundId,l.p,l.id,l.pwd));
    add.push(e.DB.prepare('INSERT OR IGNORE INTO legacy_routes(platform,share_id,resource_id) VALUES(?,?,?)').bind(l.p,l.id,foundId));
   }
  }
  if(add.length)await e.DB.batch(add);
  const {alias:a,legacyAlias}=await ensureRandomPrimary(e,foundId);
  return {id:foundId,alias:a,legacyAlias,existing:true};
 }
 if(custom){if(!/^[\w-]{3,64}$/.test(custom))throw Error('短码格式错误');if(await aliasTaken(e,custom))throw Error('短码已被使用，请换一个');}
 const id=crypto.randomUUID(),code=custom||randomCode();
 if(await aliasTaken(e,code))return create(e,raw,title,custom);
 const statements=[e.DB.prepare('INSERT INTO resources(id,title,cover,enabled,created_at) VALUES(?,?,\'\',1,CURRENT_TIMESTAMP)').bind(id,title)];
 for(const l of links){statements.push(e.DB.prepare('INSERT INTO resource_links(resource_id,platform,share_id,pwd,enabled) VALUES(?,?,?,?,1)').bind(id,l.p,l.id,l.pwd));statements.push(e.DB.prepare('INSERT OR IGNORE INTO legacy_routes(platform,share_id,resource_id) VALUES(?,?,?)').bind(l.p,l.id,id));}
 statements.push(e.DB.prepare('INSERT INTO resource_aliases(alias,resource_id,channel) VALUES(?,?,\'\')').bind(code,id));
 await e.DB.batch(statements);
 return {id,alias:code,existing:false};
}
/** Edit in place; old /s/ and /baidu/ mappings remain active when a netdisk link is replaced. */
export async function updateResource(e,id,form){
 const r=await getResource(e,id);if(!r)throw Error('资源不存在');
 const title=String(form.get('title')||'').trim(),cover=String(form.get('cover')||'').trim();
 if(!title)throw Error('请填写资源名称');if(cover&&!safeURL(cover))throw Error('封面图只能使用 HTTPS 地址');
 const enabled=form.get('enabled')==='1'?1:0;
 const statements=[e.DB.prepare('UPDATE resources SET title=?,cover=?,enabled=? WHERE id=?').bind(title,cover,enabled,id)];
 for(const p of ['quark','baidu']){
  const raw=String(form.get(p+'_url')||'').trim();const current=await first(e,'SELECT * FROM resource_links WHERE resource_id=? AND platform=?',id,p);
  if(!raw){if(current){statements.push(e.DB.prepare('UPDATE resource_links SET enabled=0 WHERE resource_id=? AND platform=?').bind(id,p));}continue;}
  const parsed=parse(raw);if(parsed.length!==1||parsed[0].p!==p)throw Error((p==='quark'?'夸克':'百度')+'链接格式不正确');
  const l=parsed[0];l.pwd=String(form.get(p+'_pwd')??l.pwd).trim()||l.pwd;
  const belongs=await first(e,'SELECT resource_id FROM resource_links WHERE platform=? AND share_id=?',p,l.id);
  if(belongs&&belongs.resource_id!==id)throw Error('该网盘链接已绑定到另一条资源');
  const active=form.get(p+'_enabled')==='1'?1:0;
  statements.push(e.DB.prepare(`INSERT INTO resource_links(resource_id,platform,share_id,pwd,enabled) VALUES(?,?,?,?,?) ON CONFLICT(resource_id,platform) DO UPDATE SET share_id=excluded.share_id,pwd=excluded.pwd,enabled=excluded.enabled`).bind(id,p,l.id,l.pwd,active));
  statements.push(e.DB.prepare('INSERT OR IGNORE INTO legacy_routes(platform,share_id,resource_id) VALUES(?,?,?)').bind(p,l.id,id));
 }
 await e.DB.batch(statements);
}
export async function softDelete(e,id){await run(e,'UPDATE resources SET deleted_at=CURRENT_TIMESTAMP,enabled=0 WHERE id=? AND deleted_at IS NULL',id)}
/** In-app browser detection from UA: lets generic links opened inside the
 *  Douyin/WeChat app be attributed even without a channel link. */
export function detectApp(ua=''){
 if(/aweme|douyin|bytedance|musical_ly|ttwebview/i.test(ua))return '抖音App';
 if(/MicroMessenger/i.test(ua))return '微信内';
 return '';
}
/** Crawlers/link-preview fetchers shouldn't inflate 访问/打开 counts. */
export const isBot=(ua='')=>/bot|crawler|spider|slurp|bingpreview|facebookexternalhit|twitterbot|telegrambot|whatsapp|discordbot|preview|headless|lighthouse|pingdom|uptimerobot/i.test(ua);
export async function record(req,e,id,platform,kind,channel){
 if(!e.VISITOR_SECRET)return;
 const ua=req.headers.get('User-Agent')||'';
 if(isBot(ua))return;
 const day=new Date(Date.now()+28800000).toISOString().slice(0,10);
 const visitor=await hash(e.VISITOR_SECRET+'|'+day+'|'+(req.headers.get('CF-Connecting-IP')||'')+'|'+ua);
 const app=detectApp(ua);
 let source=app||'直接/未知';
 if(!app){try{source=new URL(req.headers.get('Referer')).hostname}catch{}}
 const device=app==='抖音App'?'抖音App内':app||(/Mobile|Android|iPhone/i.test(ua)?'移动端':'桌面端');
 await run(e,`INSERT INTO events_v3(resource_id,platform,kind,channel,visitor,source,device,country) VALUES(?,?,?,?,?,?,?,?)`,id,platform||'',kind,channel||'',visitor,source,device,req.cf?.country||'未知');
}
