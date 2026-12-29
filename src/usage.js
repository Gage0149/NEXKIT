// /api/usage — Cloudflare free-tier usage dashboard data (v1.9).
//
// Queries the Cloudflare GraphQL Analytics API with a READ-ONLY token
// (secrets CF_API_TOKEN + CF_ACCOUNT_ID, set by Carter in the Worker
// settings; never sent to the browser, never logged). Each dataset is
// queried in isolation: a product Carter doesn't use (or a token
// without that permission) fails only its own section.
//
// Quota windows: daily allowances reset 00:00 UTC (= 北京时间 08:00);
// R2 allowances are per calendar month (UTC). Limits below are the
// Workers Free plan numbers; R2 overage bills money, the rest block
// until reset — the UI says so.

import { json } from './common.js';

export const LIMITS = {
  workersRequestsDay: 100_000,
  d1RowsReadDay: 5_000_000,
  d1RowsWrittenDay: 100_000,
  d1StorageBytes: 5 * 1024 ** 3,
  kvReadsDay: 100_000,
  kvWritesDay: 1_000,
  kvDeletesDay: 1_000,
  kvListsDay: 1_000,
  r2StorageBytes: 10 * 1024 ** 3,
  r2ClassAMonth: 1_000_000,
  r2ClassBMonth: 10_000_000,
};

// R2 operation classes (Cloudflare R2 pricing docs). Deletes are free.
export const R2_CLASS_A = new Set([
  'ListBuckets', 'PutBucket', 'ListObjects', 'ListObjectsV2', 'PutObject',
  'CopyObject', 'CompleteMultipartUpload', 'CreateMultipartUpload',
  'LifecycleStorageTierTransition', 'ListMultipartUploads', 'UploadPart',
  'UploadPartCopy', 'ListParts', 'PutBucketEncryption', 'PutBucketCors',
  'PutBucketLifecycleConfiguration',
]);
export const R2_CLASS_B = new Set([
  'HeadBucket', 'HeadObject', 'GetObject', 'UsageSummary',
  'GetBucketEncryption', 'GetBucketLocation', 'GetBucketCors',
  'GetBucketLifecycleConfiguration',
]);
export const R2_FREE = new Set([
  'DeleteObject', 'DeleteBucket', 'AbortMultipartUpload',
]);

export function classifyR2(actionType) {
  if (R2_CLASS_A.has(actionType)) return 'A';
  if (R2_CLASS_B.has(actionType)) return 'B';
  if (R2_FREE.has(actionType)) return 'free';
  // Unknown mutation-ish names count as A (the expensive class) so the
  // dashboard never under-reports; read-ish names as B.
  return /^(Get|Head|Usage)/.test(actionType || '') ? 'B' : 'A';
}

export function classifyKv(actionType) {
  const a = String(actionType || '').toLowerCase();
  if (a.includes('read') || a === 'get') return 'reads';
  if (a.includes('write') || a === 'put') return 'writes';
  if (a.includes('delete')) return 'deletes';
  if (a.includes('list')) return 'lists';
  return 'other';
}

export const pct = (used, limit) =>
  limit > 0 ? Math.round((used / limit) * 1000) / 10 : 0;

const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
const ymd = (d) => d.toISOString().slice(0, 10);

/** Quota windows for `now`: UTC day (daily reset) + UTC calendar month. */
export function usageWindows(now = new Date()) {
  const dayStart = new Date(Date.UTC(
    now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const resetAt = new Date(dayStart.getTime() + 86400_000);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const trendStart = new Date(dayStart.getTime() - 29 * 86400_000);
  return {
    now,
    dayStart, resetAt, monthStart, trendStart,
    resetInMinutes: Math.max(0, Math.round((resetAt - now) / 60000)),
    monthLabel: `${now.getUTCFullYear()} 年 ${now.getUTCMonth() + 1} 月`,
  };
}

function metric(key, label, used, limit, unit = 'count', note = '') {
  return { key, label, used, limit, pct: pct(used, limit), unit, ...(note ? { note } : {}) };
}

async function graphql(env, fetchImpl, query) {
  const res = await fetchImpl('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.CF_API_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      query,
      variables: { accountTag: env.CF_ACCOUNT_ID },
    }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.errors?.length) {
    const msg = data?.errors?.[0]?.message ||
      `Cloudflare API 返回 HTTP ${res.status}`;
    throw new Error(String(msg).slice(0, 200));
  }
  const account = data?.data?.viewer?.accounts?.[0];
  if (!account)
    throw new Error('查不到这个 Account ID 的数据，请检查 CF_ACCOUNT_ID 是否填对');
  return account;
}

const acct = (inner) =>
  `query($accountTag: String!) { viewer { accounts(filter: { accountTag: $accountTag }) { ${inner} } } }`;

/** Run one section; failure becomes { error } instead of breaking all. */
async function section(errors, key, fn) {
  try { return await fn(); }
  catch (e) {
    errors[key] = (e.message || String(e)).slice(0, 200);
    return null;
  }
}

export async function buildUsage(env, { now = new Date(), fetchImpl = fetch } = {}) {
  const w = usageWindows(now);
  const errors = {};
  const daily = [];
  const monthly = [];
  let workers = null;
  let r2Buckets = [];

  // ---- Workers requests today, by script (which site eats the quota) ----
  const workersRows = await section(errors, 'workers', async () => {
    const a = await graphql(env, fetchImpl, acct(`
      workersInvocationsAdaptive(limit: 1000, filter: {
        datetime_geq: "${iso(w.dayStart)}", datetime_leq: "${iso(now)}" }) {
        sum { requests errors }
        dimensions { scriptName }
      }`));
    return a.workersInvocationsAdaptive || [];
  });
  if (workersRows) {
    const byScript = workersRows
      .map((r) => ({
        name: r.dimensions?.scriptName || '(未知)',
        requests: r.sum?.requests || 0,
        errors: r.sum?.errors || 0,
      }))
      .filter((r) => r.requests > 0)
      .sort((a, b) => b.requests - a.requests);
    const total = byScript.reduce((s, r) => s + r.requests, 0);
    const errs = byScript.reduce((s, r) => s + r.errors, 0);
    for (const r of byScript) r.share = pct(r.requests, total);
    workers = { total, errors: errs, byScript, trend: [] };
    daily.push(metric('workersRequests', 'Workers 请求（所有网站合计）',
      total, LIMITS.workersRequestsDay));
  }

  // ---- Workers requests, last 30 days trend ----
  const trendRows = await section(errors, 'workersTrend', async () => {
    const a = await graphql(env, fetchImpl, acct(`
      workersInvocationsAdaptive(limit: 1000, filter: {
        datetime_geq: "${iso(w.trendStart)}", datetime_leq: "${iso(now)}" }) {
        sum { requests }
        dimensions { date }
      }`));
    return a.workersInvocationsAdaptive || [];
  });
  if (trendRows && workers) {
    const byDate = new Map(trendRows.map(
      (r) => [r.dimensions?.date, r.sum?.requests || 0]));
    workers.trend = Array.from({ length: 30 }, (_, i) => {
      const d = new Date(w.trendStart.getTime() + i * 86400_000);
      return { date: ymd(d), requests: byDate.get(ymd(d)) || 0 };
    });
  }

  // ---- D1 rows read/written today (date filters, not datetime) ----
  const d1Rows = await section(errors, 'd1', async () => {
    const a = await graphql(env, fetchImpl, acct(`
      d1AnalyticsAdaptiveGroups(limit: 1000, filter: {
        date_geq: "${ymd(w.dayStart)}", date_leq: "${ymd(now)}" }) {
        sum { rowsRead rowsWritten }
      }`));
    return a.d1AnalyticsAdaptiveGroups || [];
  });
  if (d1Rows) {
    const read = d1Rows.reduce((s, r) => s + (r.sum?.rowsRead || 0), 0);
    const written = d1Rows.reduce((s, r) => s + (r.sum?.rowsWritten || 0), 0);
    daily.push(metric('d1RowsRead', 'D1 数据库读行数', read, LIMITS.d1RowsReadDay));
    daily.push(metric('d1RowsWritten', 'D1 数据库写行数', written, LIMITS.d1RowsWrittenDay));
  }

  // ---- D1 storage via REST (needs D1 Read; omitted gracefully) ----
  const d1Storage = await section(errors, 'd1Storage', async () => {
    const res = await fetchImpl(
      `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/d1/database`,
      { headers: { Authorization: `Bearer ${env.CF_API_TOKEN}` } });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success)
      throw new Error(data?.errors?.[0]?.message ||
        `Cloudflare API 返回 HTTP ${res.status}（Token 可能没有 D1 读取权限）`);
    const dbs = (data.result || []).map((d) => ({
      name: d.name || '', bytes: d.file_size || 0,
    }));
    return { bytes: dbs.reduce((s, d) => s + d.bytes, 0), dbs };
  });
  if (d1Storage) {
    monthly.push(metric('d1Storage', 'D1 数据库存储',
      d1Storage.bytes, LIMITS.d1StorageBytes, 'bytes',
      d1Storage.dbs.length
        ? d1Storage.dbs.map((d) => d.name).join('、') : ''));
  }

  // ---- KV operations today ----
  const kvRows = await section(errors, 'kv', async () => {
    const a = await graphql(env, fetchImpl, acct(`
      kvOperationsAdaptiveGroups(limit: 1000, filter: {
        datetime_geq: "${iso(w.dayStart)}", datetime_leq: "${iso(now)}" }) {
        sum { requests }
        dimensions { actionType }
      }`));
    return a.kvOperationsAdaptiveGroups || [];
  });
  if (kvRows) {
    const counts = { reads: 0, writes: 0, deletes: 0, lists: 0 };
    for (const r of kvRows) {
      const k = classifyKv(r.dimensions?.actionType);
      if (k in counts) counts[k] += r.sum?.requests || 0;
    }
    daily.push(metric('kvReads', 'KV 读取', counts.reads, LIMITS.kvReadsDay));
    daily.push(metric('kvWrites', 'KV 写入', counts.writes, LIMITS.kvWritesDay));
    daily.push(metric('kvDeletes', 'KV 删除', counts.deletes, LIMITS.kvDeletesDay));
    daily.push(metric('kvLists', 'KV 列表', counts.lists, LIMITS.kvListsDay));
  }

  // ---- R2 operations this month, by bucket + action ----
  const r2Ops = await section(errors, 'r2Ops', async () => {
    const a = await graphql(env, fetchImpl, acct(`
      r2OperationsAdaptiveGroups(limit: 10000, filter: {
        datetime_geq: "${iso(w.monthStart)}", datetime_leq: "${iso(now)}" }) {
        sum { requests }
        dimensions { actionType bucketName }
      }`));
    return a.r2OperationsAdaptiveGroups || [];
  });
  const bucketMap = new Map();
  const bucketOf = (name) => {
    if (!bucketMap.has(name))
      bucketMap.set(name, { name, bytes: 0, objects: 0, classA: 0, classB: 0 });
    return bucketMap.get(name);
  };
  if (r2Ops) {
    let classA = 0, classB = 0;
    for (const r of r2Ops) {
      const n = r.sum?.requests || 0;
      const cls = classifyR2(r.dimensions?.actionType);
      const b = bucketOf(r.dimensions?.bucketName || '(未知桶)');
      if (cls === 'A') { classA += n; b.classA += n; }
      else if (cls === 'B') { classB += n; b.classB += n; }
    }
    monthly.push(metric('r2ClassA', 'R2 A 类操作（上传/列表等）',
      classA, LIMITS.r2ClassAMonth));
    monthly.push(metric('r2ClassB', 'R2 B 类操作（下载/读取等）',
      classB, LIMITS.r2ClassBMonth));
  }

  // ---- R2 storage: latest snapshot per bucket (last 2 days window) ----
  const r2Storage = await section(errors, 'r2Storage', async () => {
    const since = new Date(now.getTime() - 2 * 86400_000);
    const a = await graphql(env, fetchImpl, acct(`
      r2StorageAdaptiveGroups(limit: 10000, orderBy: [datetime_DESC], filter: {
        datetime_geq: "${iso(since)}", datetime_leq: "${iso(now)}" }) {
        max { payloadSize metadataSize objectCount }
        dimensions { bucketName datetime }
      }`));
    return a.r2StorageAdaptiveGroups || [];
  });
  if (r2Storage) {
    const seen = new Set();
    for (const r of r2Storage) { // DESC: first row per bucket is latest
      const name = r.dimensions?.bucketName || '(未知桶)';
      if (seen.has(name)) continue;
      seen.add(name);
      const b = bucketOf(name);
      b.bytes = (r.max?.payloadSize || 0) + (r.max?.metadataSize || 0);
      b.objects = r.max?.objectCount || 0;
    }
    const totalBytes = [...bucketMap.values()]
      .reduce((s, b) => s + b.bytes, 0);
    monthly.unshift(metric('r2Storage', 'R2 图床存储（当前占用）',
      totalBytes, LIMITS.r2StorageBytes, 'bytes',
      '免费额度按 GB·月计算，这里按当前占用估算'));
  }
  r2Buckets = [...bucketMap.values()]
    .sort((a, b) => b.bytes - a.bytes || b.classB - a.classB);

  return {
    configured: true,
    generatedAt: now.toISOString(),
    windows: {
      dayStartUtc: w.dayStart.toISOString(),
      resetAtUtc: w.resetAt.toISOString(),
      resetInMinutes: w.resetInMinutes,
      monthLabel: w.monthLabel,
    },
    daily,
    monthly,
    workers,
    r2Buckets,
    errors,
  };
}

// 5-minute in-memory cache: GraphQL Analytics allows ~25 queries /
// 5 min, and one dashboard load is 6 queries. Refresh is allowed
// once a minute at most.
let cache = null;
export function _resetUsageCache() { cache = null; }

export async function usageApi(req, env, url, deps = {}) {
  const missing = ['CF_API_TOKEN', 'CF_ACCOUNT_ID']
    .filter((k) => !env[k]);
  if (missing.length)
    return json({ configured: false, missing });

  const now = deps.now || new Date();
  const wantRefresh = url.searchParams.get('refresh') === '1';
  if (cache && now - cache.at < 5 * 60000 &&
      (!wantRefresh || now - cache.at < 60000))
    return json({ ...cache.data, cached: true });

  try {
    const data = await buildUsage(env, { now, fetchImpl: deps.fetchImpl });
    cache = { at: now, data };
    return json({ ...data, cached: false });
  } catch (e) {
    // buildUsage isolates per-section failures; reaching here means
    // something unexpected — still JSON, still no token leakage.
    return json({ error: '用量查询失败：' + (e.message || String(e)).slice(0, 200) }, 502);
  }
}
