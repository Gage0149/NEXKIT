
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
* {
  box-sizing: border-box;
}

body {
  margin: 0;
  min-height: 100vh;
  min-height: 100dvh;
  display: grid;
  place-items: center;
  padding: 24px;
  background:
    radial-gradient(
      ellipse at top left,
      #dce8ff,
      transparent 55%
    ),
    radial-gradient(
      ellipse at bottom right,
      #e5ebff,
      transparent 50%
    ),
    #f4f7fc;
  font-family: system-ui, -apple-system,
    "PingFang SC", "Microsoft YaHei", sans-serif;
  color: #172033;
}

.login {
  width: 100%;
  max-width: 420px;
}

.login main {
  width: 100%;
  margin: 0;
  padding: 38px 32px;
  text-align: left;
  background: #fff;
  border: 1px solid #e6ebf3;
  border-radius: 28px;
  box-shadow: 0 24px 80px rgba(38,65,120,.10);
}

.brand {
  text-align: center;
  margin-bottom: 32px;
}

.brand h1 {
  font-size: 28px;
  font-weight: 750;
  letter-spacing: -.8px;
  margin: 18px 0 8px;
}

.brand p {
  margin: 0;
  color: #8791a4;
  font-size: 14px;
}

.mark {
  display: grid;
  place-items: center;
  width: 68px;
  height: 68px;
  margin: auto;
  border-radius: 22px;
  background: linear-gradient(
    145deg,
    #6492ff,
    #305deb
  );
  color: white;
  box-shadow: 0 10px 24px #305deb35;
}

.field {
  display: block;
  font-size: 13px;
  font-weight: 600;
  color: #344054;
  margin: 20px 0 9px;
}

.login input:not([type=checkbox]) {
  width: 100%;
  margin: 0;
  min-height: 52px;
  padding: 15px;
  border: 1px solid #dce3ed;
  border-radius: 12px;
  background: #f9fafc;
  color: #172033;
  font: inherit;
  font-size: 16px;
  transition: .2s;
}

.login input:not([type=checkbox]):focus {
  outline: none;
  border-color: #4876ff;
  background: #fff;
  box-shadow: 0 0 0 4px #305deb12;
}

.login input::placeholder {
  color: #a4adbc;
  font-size: 14px;
}

.pw {
  position: relative;
}

.pw input {
  padding-right: 65px !important;
}

.pw button {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  width: auto;
  margin: 0;
  padding: 9px;
  border: 0;
  background: transparent;
  color: #64748b;
  font-size: 13px;
  cursor: pointer;
}

.remember {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: #667085;
  margin: 22px 0;
  cursor: pointer;
}

.remember input {
  width: 16px;
  height: 16px;
  margin: 0;
  accent-color: #305deb;
}

.submit {
  width: 100%;
  min-height: 52px;
  margin: 0;
  padding: 14px;
  border: 0;
  border-radius: 13px;
  background: #305deb;
  color: white;
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 6px 18px #305deb25;
  transition: .2s;
}

.submit:hover {
  background: #244ed5;
}

.submit:disabled {
  opacity: .65;
  cursor: wait;
}

.error {
  padding: 12px 14px;
  background: #fff1f0;
  color: #b42318;
  border: 1px solid #ffd9d5;
  border-radius: 10px;
  font-size: 13px;
  margin-bottom: 18px;
}

.foot {
  text-align: center;
  font-size: 12px;
  color: #98a2b3;
  margin-top: 24px;
}

@media (max-width: 480px) {
  body {
    padding: 18px;
  }

  .login main {
    padding: 30px 24px;
    border-radius: 22px;
  }
}
</style>

<div class="login">
  <main>
    <div class="brand">
      <div class="mark">
        <svg
          width="36"
          height="36"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M6 18h12a4 4 0 0 0 0-8
            6 6 0 0 0-11-2A5 5 0 0 0 6 18Z"/>
          <path d="M12 11v9m-3-3 3 3 3-3"/>
        </svg>
      </div>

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

  if (req.headers.get('Origin') !== u.origin) {
    return page('请刷新页面后重试', 403);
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

  if (
    req.method !== 'POST' ||
    req.headers.get('Origin') !== u.origin
  ) {
    return new Response('Forbidden', {
      status: 403,
      headers
    });
  }

  return redirect(
    '/admin/login',
    cookieName
      + '=; Path=/'
      + '; HttpOnly'
      + '; Secure'
      + '; SameSite=Strict'
      + '; Max-Age=0'
  );
}
