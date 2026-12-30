// Shared helpers for the merged NEXKIT worker.
// Based on the deployed NEXKIT-Pan v3.1.1 common.js, plus a unified
// admin-password lookup so the merged worker accepts either secret name.

export const providers = {
  quark: ['夸克网盘', 'https://pan.quark.cn/s/'],
  baidu: ['百度网盘', 'https://pan.baidu.com/s/'],
  uc: ['UC网盘', 'https://drive.uc.cn/s/'],
  xunlei: ['迅雷网盘', 'https://pan.xunlei.com/s/'],
  123: ['123云盘', 'https://www.123pan.com/s/'],
};

/** Static-asset version: bumped each release so /assets/* can be cached
 *  immutably for a year (see public/_headers); HTML references carry
 *  ?v=ASSET_V, so a new deploy busts the cache exactly once. */
export const ASSET_V = '3.0.0';
export const asset = (name) => `/assets/${name}?v=${ASSET_V}`;

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

export const valid = (p, id) =>
  Object.hasOwn(providers, p) && /^[\w-]{1,100}$/.test(id);

export const safeURL = (s) => {
  try {
    const u = new URL(s);
    return u.protocol === 'https:' ? u.href : '';
  } catch {
    return '';
  }
};

export const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy':
    "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; " +
    "script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; " +
    "base-uri 'none'; frame-ancestors 'none'",
};

export const html = (body, status = 200, extra = {}) =>
  new Response(
    `<!doctype html><html lang="zh-CN"><meta charset="utf-8">` +
      `${/<title[\s>]/i.test(body) ? '' : '<title>NEXKIT</title>'}` +
      `<meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<meta name="robots" content="noindex,nofollow">` +
      `<link rel="icon" href="${asset('favicon.png')}" type="image/png">` +
      `<link rel="apple-touch-icon" href="${asset('apple-touch-icon.png')}">` +
      `<style>*{box-sizing:border-box}body{font:16px system-ui,sans-serif;background:#edf2fc;color:#172033;margin:0;padding:40px 16px}main{max-width:440px;margin:25px auto;background:white;border-radius:28px;padding:28px;text-align:center;box-shadow:0 15px 50px #3452a015}main.wide{max-width:1100px;text-align:left}h1{font-size:26px}p{overflow-wrap:anywhere;color:#667085}a.btn,button{display:block;width:100%;padding:16px;margin:12px 0;border:0;border-radius:14px;background:#305deb;color:white;text-decoration:none;font:inherit;cursor:pointer;text-align:center}.secondary{background:#edf2fc!important;color:#305deb!important}small{color:#667085}.logo{background:#305deb;color:white;border-radius:50%;width:64px;height:64px;display:grid;place-items:center;margin:12px auto;font-size:32px;font-weight:bold}input,select,textarea{padding:10px;border:1px solid #ccd4e0;border-radius:8px;max-width:100%;margin:5px}table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:10px;border-bottom:1px solid #ddd;text-align:left}.scroll{overflow:auto}</style>${body}</html>`,
    { status, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8', ...extra } },
  );

export const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8', ...extra },
  });

export const redirect = (url) =>
  new Response(null, { status: 303, headers: { ...headers, Location: url } });

export async function hash(s) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** One login for the merged admin: Pan's ADMIN_PASSWORD, NEXKIT_PASSWORD as fallback. */
export function adminPassword(env) {
  return env.ADMIN_PASSWORD || env.NEXKIT_PASSWORD || '';
}

export async function authorized(req, env) {
  if (!adminPassword(env)) return false;
  const { sessionAuthorized } = await import('./login.js');
  return sessionAuthorized(req, env);
}
