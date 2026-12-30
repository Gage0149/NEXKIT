
import {
  html,
  headers,
  esc,
  hash,
  authorized,
  adminPassword
} from './common.js';

export const cookieName = '__Host-nexkit_session';

export async function signature(env, value) {
  const enc = new TextEncoder();

  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(
      'NEXKIT-session-v1:' + adminPassword(env)
    ),
    {
      name: 'HMAC',
      hash: 'SHA-256'
    },
    false,
    ['sign']
  );

  const result = await crypto.subtle.sign(
    'HMAC',
    key,
    enc.encode(value)
  );

  return Array.from(
    new Uint8Array(result),
    x => x.toString(16).padStart(2, '0')
  ).join('');
}

export async function equal(a, b) {
  const x = await hash(String(a));
  const y = await hash(String(b));

  let d = 0;

  for (let i = 0; i < x.length; i++) {
    d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  }

  return d === 0;
}

export async function sessionAuthorized(req, env) {
  if (!adminPassword(env)) return false;

  const cookie = (req.headers.get('Cookie') || '')
    .split(';')
    .map(x => x.trim())
    .find(x => x.startsWith(cookieName + '='));

  if (!cookie) return false;

  const token = cookie.slice(cookieName.length + 1);
  const parts = token.split('.');

  if (parts.length !== 3) return false;

  const [expiry, nonce, sig] = parts;

  if (!/^\d+$/.test(expiry)) return false;
  if (!/^[a-f0-9-]{36}$/.test(nonce)) return false;
  if (!/^[a-f0-9]{64}$/.test(sig)) return false;
  if (Number(expiry) <= Date.now()) return false;

  const expected = await signature(
    env,
    expiry + '.' + nonce
  );

  return equal(sig, expected);
}

function page(error = '', status = 200) {
  const body = `
<style>
*{box-sizing:border-box}
body{--ink:#16203a;--mut:#7c879e;--card:#ffffffb8;--line:#ffffffa6;--input:#ffffff99;--input-line:#637dbe38;color-scheme:light dark;margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:24px;background:radial-gradient(640px 440px at 10% 0,#548cff59,transparent 60%),radial-gradient(580px 420px at 95% 0,#8b5cf64c,transparent 60%),radial-gradient(520px 460px at 50% 115%,#38bdf838,transparent 62%),linear-gradient(160deg,#eef3ff,#f3efff);font-family:-apple-system,"PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:var(--ink)}
@keyframes rise{from{opacity:0;transform:translateY(14px)} to{opacity:1;transform:none}}
.login{width:100%;max-width:420px;animation:rise .55s cubic-bezier(.22,1,.36,1) both}
.login main{width:100%;margin:0;padding:38px 32px;text-align:left;background:var(--card);-webkit-backdrop-filter:blur(22px) saturate(1.5);backdrop-filter:blur(22px) saturate(1.5);border:1px solid var(--line);border-radius:24px;box-shadow:0 12px 32px #26408c1a,0 32px 80px #3b3fb424,inset 0 1px 0 #ffffffb2}
.brand{text-align:center;margin-bottom:32px}
.brand h1{font-size:28px;font-weight:750;letter-spacing:-.02em;margin:18px 0 8px;background:linear-gradient(120deg,#3a6bff,#7c5cff);-webkit-background-clip:text;background-clip:text;color:transparent}
.brand p{margin:0;color:var(--mut);font-size:14px}
.mark{display:block;width:76px;height:76px;margin:auto;border-radius:20px;box-shadow:0 12px 28px #305deb52}
.field{display:block;font-size:13px;font-weight:600;color:var(--ink);margin:20px 0 9px}
.login input:not([type=checkbox]){width:100%;margin:0;min-height:52px;padding:15px;border:1px solid var(--input-line);border-radius:14px;background:var(--input);color:var(--ink);font:inherit;font-size:16px;transition:.2s ease}
.login input:not([type=checkbox]):hover{border-color:#6384ff73}
.login input:not([type=checkbox]):focus{outline:none;border-color:#5b83ff;background:#ffffffeb;box-shadow:0 0 0 4px #5484ff2e}
.login input::placeholder{color:#a4adbc;font-size:14px}
.pw{position:relative}
.pw input{padding-right:65px !important}
.pw button{position:absolute;right:8px;top:50%;transform:translateY(-50%);width:auto;margin:0;padding:9px;border:0;border-radius:9px;background:transparent;color:var(--mut);font-size:13px;cursor:pointer}
.pw button:hover{color:#2f56d8}
.pw button:focus-visible,.submit:focus-visible{outline:3px solid #608cff8c;outline-offset:2px}
.remember{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--mut);margin:22px 0;cursor:pointer}
.remember input{width:16px;height:16px;margin:0;accent-color:#3a6bff}
.submit{position:relative;overflow:hidden;width:100%;min-height:52px;margin:0;padding:14px;border:0;border-radius:14px;background:linear-gradient(135deg,#3a6bff,#6d5cff);color:white;font-size:15px;font-weight:650;cursor:pointer;box-shadow:0 8px 20px #405ceb52,inset 0 1px 0 #ffffff59;transition:.2s ease}
.submit::after{content:"";position:absolute;inset:0;background:linear-gradient(115deg,transparent 30%,#ffffff61 50%,transparent 70%);transform:translateX(-120%);transition:transform .6s ease;pointer-events:none}
.submit:hover:not(:disabled){transform:translateY(-1px);box-shadow:0 12px 28px #405ceb6b,inset 0 1px 0 #ffffff59}
.submit:hover:not(:disabled)::after{transform:translateX(120%)}
.submit:active:not(:disabled){transform:scale(.98)}
.submit:disabled{opacity:.65;cursor:wait}
.error{padding:12px 14px;background:#fff1f0d9;color:#b42318;border:1px solid #ffa09680;border-radius:12px;font-size:13px;margin-bottom:18px}
.foot{text-align:center;font-size:12px;color:var(--mut);margin-top:24px}
@media (max-width:480px){body{padding:18px} .login main{padding:30px 24px;border-radius:22px}}
@media (prefers-color-scheme:dark){body{--ink:#eef2ff;--mut:#a7b2cc;--card:#161c30a8;--line:#ffffff24;--input:#ffffff0f;--input-line:#94aaff3d;background:radial-gradient(640px 440px at 10% 0,#406eff52,transparent 60%),radial-gradient(580px 420px at 95% 0,#7c5cf64c,transparent 60%),radial-gradient(520px 460px at 50% 115%,#2696dc2e,transparent 62%),linear-gradient(160deg,#0b1023,#171233)} .login main{box-shadow:0 1px 2px #0000004c,0 16px 40px #00000066,0 36px 90px #14185080,inset 0 1px 0 #ffffff1f} .login input:not([type=checkbox]):focus{background:#ffffff1a} .login input::placeholder{color:#7d8aa8} .pw button:hover{color:#b9ccff} .error{background:#ff5a5024;color:#ffa79d;border-color:#ff786e59}}
@media (prefers-reduced-motion:reduce){.login{animation:none} .submit,.submit::after,.login input:not([type=checkbox]){transition:none} .submit:hover:not(:disabled),.submit:active:not(:disabled){transform:none} .submit::after{display:none}}
</style>

<div class="login">
  <main>
    <div class="brand">
      <img class="mark" src="/assets/logo.png?v=3.1.0" alt="NEXKIT logo" width="76" height="76">

      <h1>NEXKIT Pan</h1>
      <p>资源分享与管理平台</p>
    </div>

    ${
      error
        ? `<div class="error" role="alert">
             ${esc(error)}
           </div>`
        : ''
    }

    <form
      method="post"
      action="/admin/login"
      id="login-form"
    >
      <label class="field" for="username">
        管理员账号
      </label>

      <input
        id="username"
        name="username"
        value="admin"
        autocomplete="username"
        required
      >

      <label class="field" for="password">
        登录密码
      </label>

      <div class="pw">
        <input
          id="password"
          name="password"
          type="password"
          autocomplete="current-password"
          placeholder="请输入管理员密码"
          required
        >

        <button
          type="button"
          id="toggle"
          aria-label="显示密码"
        >
          显示
        </button>
      </div>

      <label class="remember">
        <input
          type="checkbox"
          name="remember"
          value="1"
        >
        保持登录状态（7 天）
      </label>

      <button
        type="submit"
        class="submit"
        id="submit"
      >
        登录管理后台
      </button>
    </form>

    <div class="foot">
      安全登录 · 仅限授权管理员
    </div>
  </main>

  <div class="foot">
    © ${new Date().getFullYear()} NEXKIT Pan
  </div>
</div>

<script>
const p = document.getElementById('password');
const t = document.getElementById('toggle');
const b = document.getElementById('submit');

t.onclick = () => {
  p.type = p.type === 'password'
    ? 'text'
    : 'password';

  t.textContent = p.type === 'password'
    ? '显示'
    : '隐藏';

  t.setAttribute(
    'aria-label',
    p.type === 'password'
      ? '显示密码'
      : '隐藏密码'
  );
};

document.getElementById('login-form')
  .addEventListener('submit', () => {
    b.disabled = true;
    b.textContent = '正在登录…';
  });

window.addEventListener('pageshow', () => {
  b.disabled = false;
  b.textContent = '登录管理后台';
});
</script>
`;

  // 独立页面响应，避免不同版本 html() 接口冲突。
  return new Response(
    `<!doctype html>
    <html lang="zh-CN">
    <head>
      <meta charset="utf-8">
      <meta name="viewport"
        content="width=device-width,initial-scale=1">
      <meta name="robots" content="noindex,nofollow">
      <link rel="icon" href="/assets/favicon.png?v=3.1.0" type="image/png">
      <link rel="apple-touch-icon" href="/assets/apple-touch-icon.png?v=3.1.0">
      <title>管理员登录 · NEXKIT Pan</title>
    </head>
    <body>${body}</body>
    </html>`,
    {
      status,
      headers: {
        ...headers,
        'Content-Type': 'text/html; charset=utf-8'
      }
    }
  );
}

const redirect = (location, cookie) =>
  new Response(null, {
    status: 303,
    headers: {
      ...headers,
      Location: location,
      ...(cookie
        ? { 'Set-Cookie': cookie }
        : {})
    }
  });

/** Create the unified admin session cookie (also used by POST /api/login). */
export async function createSessionCookie(env, remember = false) {
  const seconds = remember ? 604800 : 43200;
  const value =
    (Date.now() + seconds * 1000) + '.' + crypto.randomUUID();
  const token = value + '.' + await signature(env, value);
  return cookieName + '=' + token
    + '; Path=/; HttpOnly; Secure; SameSite=Strict'
    + (remember ? '; Max-Age=' + seconds : '');
}

export function clearSessionCookie() {
  return cookieName
    + '=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0';
}

// Browsers/proxies sometimes strip the Origin header on form posts;
// a missing Origin is not proof of cross-site forgery. Block only a
// present-and-mismatched Origin, or explicit cross-site fetch metadata.
export function crossSitePost(req, u) {
  const origin = req.headers.get('Origin');
  if (origin) return origin !== u.origin;
  return req.headers.get('Sec-Fetch-Site') === 'cross-site';
}

export async function login(req, env, u) {
  u = u || new URL(req.url);

  if (req.method === 'GET') {
    return await sessionAuthorized(req, env)
      ? redirect('/admin')
      : page();
  }

  if (req.method !== 'POST') {
    return page('请求无效', 405);
  }

  if (crossSitePost(req, u)) {
    return page('请求来源校验失败，请刷新页面后重试', 403);
  }

  if (!adminPassword(env)) {
    return page('管理员密码尚未配置', 503);
  }

  if (env.LOGIN_LIMITER) {
    const result = await env.LOGIN_LIMITER.limit({
      key: req.headers.get('CF-Connecting-IP')
        || 'unknown'
    });

    if (!result.success) {
      return page(
        '尝试次数过多，请稍后重试',
        429
      );
    }
  }

  const f = await req.formData();

  if (
    f.get('username') !== 'admin' ||
    !await equal(
      String(f.get('password') || ''),
      adminPassword(env)
    )
  ) {
    return page(
      '账号或密码错误，请重新输入',
      401
    );
  }

  const cookie = await createSessionCookie(
    env,
    f.get('remember') === '1'
  );

  return redirect('/admin', cookie);
}

export async function logout(req, env, u) {
  u = u || new URL(req.url);

  // GET/HEAD navigation (typed URL, link, bookmark) always logs out:
  // clearing your own session is idempotent and safe, and GET requests
  // carry no Origin header, so the old POST+Origin-only check showed a
  // bare "Forbidden" page. POST keeps the cross-site check.
  if (req.method === 'POST' && crossSitePost(req, u)) {
    return html(
      '<main><h1>退出登录被拦截</h1>' +
      '<p>请求来源校验失败。如果这是你本人操作，请返回后台重新点击退出登录。</p>' +
      '<a class="btn" href="/admin">返回管理后台</a>' +
      '<a class="btn secondary" href="/admin/login">去登录页</a></main>',
      403
    );
  }
  if (!['GET', 'HEAD', 'POST'].includes(req.method)) {
    return html(
      '<main><h1>请求无效</h1><p>这个地址只支持打开或提交退出登录。</p>' +
      '<a class="btn" href="/admin/login">去登录页</a></main>',
      405
    );
  }

  return redirect('/admin/login', clearSessionCookie());
}
