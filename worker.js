// NEXKIT merged worker: one Worker, one admin, one login.
//
//   /admin                 resource manager UI (static assets, Feishu-backed)
//   /admin/pan*            legacy Pan admin URLs -> 303 to /admin#pan tabs
//   /admin/login|logout    unified session login
//   /admin/preview/:alias  authenticated share-page preview (not counted)
//   /api/*                 Feishu CRUD + /api/sync + /api/share
//   /r/:alias              public share page (incl. legacy aliases)
//   /s/:id /baidu/:id ...  public legacy share routes
//   /cover/:code           public cover proxy for enabled resources
//   /robots.txt /favicon*  misc
// Everything else falls through to static assets.

import { login, logout } from './src/login.js';
import { html, json, authorized, headers, asset } from './src/common.js';
import { first } from './src/data.js';
import { landing } from './src/public.js';
import { apiHandler } from './src/api.js';
import { coverResponse } from './src/feishu.js';

const SHARE_ROUTE = /^\/(r|s|quark|baidu|uc|xunlei|123)\/[\w-]+$/;

async function coverProxy(req, env, code, ctx, width = 0) {
  const row = await first(env,
    `SELECT code, cover_file_token, cover_extra FROM resources
     WHERE (code=? OR id=?) AND enabled=1 AND deleted_at IS NULL`,
    code, code);
  if (!row?.cover_file_token)
    return new Response('Not found', { status: 404, headers });
  // Edge-cached by file_token (changes when the cover changes).
  const res = await coverResponse(
    env, row.cover_file_token, row.cover_extra || '', ctx, { publicCache: true, width });
  if (!res.ok)
    return new Response('Cover unavailable', { status: 502, headers });
  return res;
}

export default {
  async fetch(req, env, ctx) {
    let path = '';
    try {
      const u = new URL(req.url);
      path = u.pathname;

      if (path === '/robots.txt')
        return new Response('User-agent: *\nDisallow: /admin\nDisallow: /r/\nDisallow: /api/\n',
          { headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' } });
      if (path === '/favicon.ico')
        return new Response(null,
          { status: 303, headers: { ...headers, Location: asset('favicon.png') } });

      if (path === '/admin/login') return await login(req, env, u);
      if (path === '/admin/logout') return await logout(req, env, u);

      if (path.startsWith('/api/')) return await apiHandler(req, env, u, ctx);

      const cover = path.match(/^\/cover\/([\w-]+)$/);
      if (cover && (req.method === 'GET' || req.method === 'HEAD')) {
        const w = [480, 800].includes(+u.searchParams.get('w')) ? +u.searchParams.get('w') : 0;
        return await coverProxy(req, env, decodeURIComponent(cover[1]), ctx, w);
      }

      if (SHARE_ROUTE.test(path)) return await landing(req, env, ctx, u);

      if (path === '/admin' || path.startsWith('/admin/')) {
        if (!await authorized(req, env))
          return new Response(null,
            { status: 303, headers: { ...headers, Location: '/admin/login' } });

        const preview = path.match(/^\/admin\/preview\/([\w-]+)$/);
        if (preview) {
          const target = new URL('/r/' + preview[1], u.origin);
          u.searchParams.forEach((v, k) => target.searchParams.set(k, v));
          target.searchParams.set('preview', '1');
          return await landing(req, env, ctx, target);
        }
        if (path === '/admin/pan' || path.startsWith('/admin/pan/')) {
          // One-page admin: legacy Pan URLs land on the matching SPA tab.
          const tab = u.searchParams.get('tab') || '';
          const editId = u.searchParams.get('id') || '';
          const hash = tab === 'settings' ? '#settings'
            : tab === 'analytics' ? '#stats'
            : tab === 'edit' && editId ? '#pan-edit:' + encodeURIComponent(editId)
            : tab === 'create' ? '#pan-create'
            : tab === 'bulk' ? '#pan-bulk'
            : tab === 'resources' ? '#pan-resources' : '#pan';
          return new Response(null,
            { status: 303, headers: { ...headers, Location: '/admin' + hash } });
        }
        if (path === '/admin') {
          // Resource-manager SPA from static assets.
          if (env.ASSETS)
            return await env.ASSETS.fetch(new Request(new URL('/index.html', u.origin), req));
          return html('<main><h1>NEXKIT</h1><p>静态资源未配置（缺少 ASSETS 绑定）。</p></main>', 500);
        }
        return html('<main><h1>页面不存在</h1><p><a href="/admin">返回资源管理</a></p></main>', 404);
      }

      if (path === '/') {
        // Straight to login (or admin when signed in); no intermediate page.
        const dest = await authorized(req, env) ? '/admin' : '/admin/login';
        return new Response(null,
          { status: 303, headers: { ...headers, Location: dest } });
      }

      // Static assets (app.js / style.css / favicon.svg / index.html ...)
      if (env.ASSETS) return await env.ASSETS.fetch(req);
      return html('<main><h1>页面不存在</h1></main>', 404);
    } catch (error) {
      console.error('Worker error', error);
      // API callers always get JSON, never an HTML error page they
      // cannot parse (that produced "服务器返回了无法识别的响应").
      if (path.startsWith('/api/'))
        return json({ error: error?.message || '服务器内部错误' }, 500);
      return html('<main><h1>暂时无法访问</h1><p>请稍后重试，或联系管理员。</p></main>', 500);
    }
  },
};
