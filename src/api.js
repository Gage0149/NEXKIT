// /api/* — Feishu CRUD with the exact endpoints/shapes the existing
// NEXKIT frontend expects, plus merged sync/share endpoints.
// Auth is the unified Pan session cookie (one login for everything).
// After every Feishu write we best-effort sync that record into D1;
// a sync failure never rolls back the Feishu write, it is reported
// back as `sync_warning`.

import { json, authorized, adminPassword } from './common.js';
import { createSessionCookie, clearSessionCookie, equal } from './login.js';
import {
  basePath, feishuRequest, listAllRecords, fieldOptions, sanitizeFields,
  downloadCover, looksLikeImage, uploadCover,
} from './feishu.js';
import { syncAll, syncOneByRecordId, ensureShare } from './sync.js';

async function readJson(req) {
  try { return await req.json(); } catch { return {}; }
}

function originAllowed(req) {
  const origin = req.headers.get('Origin');
  return !origin || origin === new URL(req.url).origin;
}

export async function apiHandler(req, env, url) {
  const path = url.pathname.replace(/^\/api\/?/, '');
  const method = req.method;
  if (!originAllowed(req) && method !== 'GET')
    return json({ error: '请求来源校验失败' }, 403);

  /* ----- unified login (JSON variant of /admin/login) ----- */
  if (path === 'login' && method === 'POST') {
    if (!adminPassword(env)) return json({ error: '管理员密码尚未配置' }, 503);
    if (env.LOGIN_LIMITER) {
      const result = await env.LOGIN_LIMITER.limit({
        key: req.headers.get('CF-Connecting-IP') || 'unknown',
      });
      if (!result.success) return json({ error: '尝试次数过多，请稍后重试' }, 429);
    }
    const body = await readJson(req);
    if (!await equal(String(body.password || ''), adminPassword(env)))
      return json({ error: '密码不正确' }, 401);
    return json({ ok: true }, 200, {
      'Set-Cookie': await createSessionCookie(env, Boolean(body.remember)),
    });
  }
  if (path === 'logout' && method === 'POST')
    return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie() });
  if (path === 'me' && method === 'GET')
    return await authorized(req, env)
      ? json({ authenticated: true })
      : json({ error: '未登录' }, 401);

  if (!await authorized(req, env))
    return json({ error: '登录已过期，请重新登录' }, 401);

  /* ----- merged endpoints ----- */
  if (path === 'sync' && method === 'POST') {
    try {
      const summary = await syncAll(env);
      return json({ ok: true, ...summary });
    } catch (e) {
      return json({ error: e.message || '同步失败' }, 502);
    }
  }
  if (path === 'share' && method === 'POST') {
    try {
      const body = await readJson(req);
      const result = await ensureShare(env, url.origin, {
        record_id: String(body.record_id || ''),
        code: String(body.code || ''),
      });
      return json(result);
    } catch (e) {
      return json({ error: e.message || '生成分享链接失败' }, 502);
    }
  }

  /* ----- admin cover proxy (browser never sees Feishu credentials) ----- */
  const coverMatch = path.match(/^covers\/([A-Za-z0-9_-]+)$/);
  if (coverMatch && method === 'GET') {
    try {
      const extra = url.searchParams.get('extra') || '';
      if (extra.length > 4000) return json({ error: '附件权限参数过长' }, 400);
      const upstream = await downloadCover(env, coverMatch[1], extra);
      if (!upstream.ok)
        return json({ error: `飞书封面读取失败（HTTP ${upstream.status}）` }, upstream.status);
      const headers = new Headers();
      headers.set('Content-Type', upstream.headers.get('Content-Type') || 'application/octet-stream');
      headers.set('Cache-Control', 'private, max-age=86400');
      headers.set('X-Content-Type-Options', 'nosniff');
      const disposition = upstream.headers.get('Content-Disposition');
      if (disposition) headers.set('Content-Disposition', disposition);
      return new Response(upstream.body, { status: 200, headers });
    } catch (e) {
      return json({ error: e.message || '封面读取失败' }, 502);
    }
  }

  try {
    if (path === 'meta' && method === 'GET')
      return json(await fieldOptions(env));

    if (path === 'resources' && method === 'GET') {
      const records = await listAllRecords(env);
      const archiveField = env.FEISHU_ARCHIVE_FIELD || '';
      const wantArchived = url.searchParams.get('archived') === '1';
      let items = records;
      if (archiveField) {
        items = records.filter((r) => {
          const archived = r.fields?.[archiveField] === '已归档';
          return wantArchived ? archived : !archived;
        });
      } else if (wantArchived) items = [];
      return json({ items });
    }

    if (path === 'resources' && method === 'POST') {
      const fields = sanitizeFields(await readJson(req), { requireCore: true });
      const d = await feishuRequest(env, 'POST', `${await basePath(env)}/records`, { fields });
      const record = d.record || null;
      const sync_warning = record?.record_id
        ? await syncOneByRecordId(env, record.record_id) : '';
      return json({ record, ...(sync_warning ? { sync_warning } : {}) }, 201);
    }

    const coverAction = path.match(/^resources\/([^/]+)\/cover$/);
    if (coverAction) {
      const recordId = decodeURIComponent(coverAction[1]);
      if (method === 'POST') {
        const form = await req.formData();
        const file = form.get('file');
        if (!file || typeof file.arrayBuffer !== 'function')
          return json({ error: '请选择一张图片' }, 400);
        if (file.size <= 0) return json({ error: '图片文件为空' }, 400);
        if (file.size > 20 * 1024 * 1024)
          return json({ error: '单张图片不能超过 20 MB；更大的文件需要分片上传' }, 413);
        if (!await looksLikeImage(file))
          return json({ error: '仅支持 JPG、PNG、WebP、GIF 图片' }, 415);
        const fileToken = await uploadCover(env, file);
        await feishuRequest(env, 'PUT',
          `${await basePath(env)}/records/${encodeURIComponent(recordId)}`,
          { fields: { '资源封面': [{ file_token: fileToken }] } });
        const sync_warning = await syncOneByRecordId(env, recordId);
        return json({ ok: true, file_token: fileToken,
          ...(sync_warning ? { sync_warning } : {}) });
      }
      if (method === 'DELETE') {
        await feishuRequest(env, 'PUT',
          `${await basePath(env)}/records/${encodeURIComponent(recordId)}`,
          { fields: { '资源封面': [] } });
        const sync_warning = await syncOneByRecordId(env, recordId);
        return json({ ok: true, cleared: true,
          ...(sync_warning ? { sync_warning } : {}) });
      }
    }

    const restoreAction = path.match(/^resources\/([^/]+)\/restore$/);
    if (restoreAction && method === 'POST') {
      const archiveField = env.FEISHU_ARCHIVE_FIELD;
      if (!archiveField) return json({ error: '未配置 FEISHU_ARCHIVE_FIELD，无法恢复归档' }, 409);
      const recordId = decodeURIComponent(restoreAction[1]);
      await feishuRequest(env, 'PUT',
        `${await basePath(env)}/records/${encodeURIComponent(recordId)}`,
        { fields: { [archiveField]: '' } });
      const sync_warning = await syncOneByRecordId(env, recordId);
      return json({ ok: true, restored: true,
        ...(sync_warning ? { sync_warning } : {}) });
    }

    const match = path.match(/^resources\/([^/]+)$/);
    if (match) {
      const recordId = decodeURIComponent(match[1]);
      if (method === 'PUT') {
        const fields = sanitizeFields(await readJson(req));
        const d = await feishuRequest(env, 'PUT',
          `${await basePath(env)}/records/${encodeURIComponent(recordId)}`, { fields });
        const sync_warning = await syncOneByRecordId(env, recordId);
        return json({ record: d.record || null,
          ...(sync_warning ? { sync_warning } : {}) });
      }
      if (method === 'DELETE') {
        const archiveField = env.FEISHU_ARCHIVE_FIELD;
        if (!archiveField)
          return json({
            error: '为防止误删，请先在飞书表格新增一个文本字段（例如 NEXKIT状态），并在 Worker 配置 FEISHU_ARCHIVE_FIELD 后再使用归档功能。',
          }, 409);
        await feishuRequest(env, 'PUT',
          `${await basePath(env)}/records/${encodeURIComponent(recordId)}`,
          { fields: { [archiveField]: '已归档' } });
        const sync_warning = await syncOneByRecordId(env, recordId);
        return json({ ok: true, archived: true,
          ...(sync_warning ? { sync_warning } : {}) });
      }
    }
    return json({ error: '接口不存在' }, 404);
  } catch (e) {
    return json({ error: e.message || '服务器内部错误' }, 502);
  }
}
