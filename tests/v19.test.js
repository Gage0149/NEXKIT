// v1.9: Cloudflare free-tier usage dashboard (/api/usage).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../worker.js';
import {
  buildUsage, usageApi, usageWindows, classifyR2, classifyKv, pct,
  _resetUsageCache,
} from '../src/usage.js';

const root = new URL('..', import.meta.url);
const read = (name) => readFileSync(new URL(name, root), 'utf8');
// Fixed "now": 2026-12-28 19:00 UTC = 北京时间 12-29 03:00.
const NOW = new Date('2026-12-28T19:00:00Z');
const GB = 1024 ** 3;

function mockFetch({ failKv = false, failD1Storage = false } = {}) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url, init });
    const reply = (obj, status = 200) =>
      new Response(JSON.stringify(obj), { status });
    if (url.includes('/d1/database')) {
      if (failD1Storage)
        return reply({ success: false, errors: [{ message: 'Authentication error' }] }, 403);
      return reply({ success: true, result: [
        { name: 'nexkit-pan', file_size: 0.5 * GB },
        { name: 'blog-db', file_size: 0.25 * GB },
      ] });
    }
    const { query, variables } = JSON.parse(init.body);
    assert.equal(variables.accountTag, 'acct123');
    assert.equal(init.headers.Authorization, 'Bearer test-token');
    const acct = (inner) => reply({ data: { viewer: { accounts: [inner] } } });
    if (query.includes('workersInvocationsAdaptive') &&
        query.includes('scriptName')) {
      assert.match(query, /datetime_geq: "2026-12-28T00:00:00Z"/,
        'daily window starts at UTC midnight');
      return acct({ workersInvocationsAdaptive: [
        { sum: { requests: 30000, errors: 12 }, dimensions: { scriptName: 'nexkit' } },
        { sum: { requests: 10000, errors: 0 }, dimensions: { scriptName: 'img-host' } },
        { sum: { requests: 0, errors: 0 }, dimensions: { scriptName: 'idle' } },
      ] });
    }
    if (query.includes('workersInvocationsAdaptive')) { // trend
      assert.match(query, /datetime_geq: "2026-11-29T00:00:00Z"/, '30-day trend');
      return acct({ workersInvocationsAdaptive: [
        { sum: { requests: 40000 }, dimensions: { date: '2026-12-28' } },
        { sum: { requests: 5000 }, dimensions: { date: '2026-12-01' } },
      ] });
    }
    if (query.includes('d1AnalyticsAdaptiveGroups')) {
      assert.match(query, /date_geq: "2026-12-28"/, 'D1 uses date filters');
      return acct({ d1AnalyticsAdaptiveGroups: [
        { sum: { rowsRead: 1000000, rowsWritten: 5000 } },
        { sum: { rowsRead: 250000, rowsWritten: 5000 } },
      ] });
    }
    if (query.includes('kvOperationsAdaptiveGroups')) {
      if (failKv)
        return reply({ errors: [{ message: 'kvOperationsAdaptiveGroups is not available' }] });
      return acct({ kvOperationsAdaptiveGroups: [
        { sum: { requests: 20000 }, dimensions: { actionType: 'read' } },
        { sum: { requests: 800 }, dimensions: { actionType: 'write' } },
        { sum: { requests: 10 }, dimensions: { actionType: 'delete' } },
        { sum: { requests: 5 }, dimensions: { actionType: 'list' } },
      ] });
    }
    if (query.includes('r2OperationsAdaptiveGroups')) {
      assert.match(query, /datetime_geq: "2026-12-01T00:00:00Z"/,
        'monthly window starts at UTC month start');
      return acct({ r2OperationsAdaptiveGroups: [
        { sum: { requests: 60000 }, dimensions: { actionType: 'PutObject', bucketName: 'images' } },
        { sum: { requests: 40000 }, dimensions: { actionType: 'ListObjects', bucketName: 'images' } },
        { sum: { requests: 900000 }, dimensions: { actionType: 'GetObject', bucketName: 'images' } },
        { sum: { requests: 100000 }, dimensions: { actionType: 'HeadObject', bucketName: 'backup' } },
        { sum: { requests: 7777 }, dimensions: { actionType: 'DeleteObject', bucketName: 'images' } },
      ] });
    }
    if (query.includes('r2StorageAdaptiveGroups')) {
      return acct({ r2StorageAdaptiveGroups: [
        // DESC order: newest first; older row for same bucket ignored
        { max: { payloadSize: 2 * GB, metadataSize: 0, objectCount: 1200 },
          dimensions: { bucketName: 'images', datetime: '2026-12-28T18:00:00Z' } },
        { max: { payloadSize: 1 * GB, metadataSize: 0, objectCount: 900 },
          dimensions: { bucketName: 'images', datetime: '2026-12-27T18:00:00Z' } },
        { max: { payloadSize: 0.5 * GB, metadataSize: 0, objectCount: 30 },
          dimensions: { bucketName: 'backup', datetime: '2026-12-28T18:00:00Z' } },
      ] });
    }
    throw new Error('unexpected query: ' + query.slice(0, 80));
  };
  impl.calls = calls;
  return impl;
}

const env = { CF_API_TOKEN: 'test-token', CF_ACCOUNT_ID: 'acct123' };
const byKey = (list) => Object.fromEntries(list.map((m) => [m.key, m]));

test('windows: UTC day/month boundaries and reset countdown', () => {
  const w = usageWindows(NOW);
  assert.equal(w.dayStart.toISOString(), '2026-12-28T00:00:00.000Z');
  assert.equal(w.resetAt.toISOString(), '2026-12-29T00:00:00.000Z');
  assert.equal(w.resetInMinutes, 300);
  assert.equal(w.monthStart.toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(w.monthLabel, '2026 年 12 月');
  // just after UTC midnight (= 北京时间 08:00) a fresh day begins
  const w2 = usageWindows(new Date('2026-12-29T00:00:30Z'));
  assert.equal(w2.dayStart.toISOString(), '2026-12-29T00:00:00.000Z');
  assert.equal(pct(40000, 100000), 40);
  assert.equal(pct(1, 3), 33.3);
});

test('classify R2/KV actions', () => {
  assert.equal(classifyR2('PutObject'), 'A');
  assert.equal(classifyR2('ListObjects'), 'A');
  assert.equal(classifyR2('GetObject'), 'B');
  assert.equal(classifyR2('HeadObject'), 'B');
  assert.equal(classifyR2('DeleteObject'), 'free');
  assert.equal(classifyKv('read'), 'reads');
  assert.equal(classifyKv('write'), 'writes');
  assert.equal(classifyKv('delete'), 'deletes');
  assert.equal(classifyKv('list'), 'lists');
});

test('buildUsage: percentages, breakdowns, trend, buckets', async () => {
  const fetchImpl = mockFetch();
  const d = await buildUsage(env, { now: NOW, fetchImpl });
  assert.equal(d.configured, true);
  assert.deepEqual(d.errors, {});
  const daily = byKey(d.daily);
  assert.equal(daily.workersRequests.used, 40000);
  assert.equal(daily.workersRequests.pct, 40);
  assert.equal(daily.workersRequests.limit, 100000);
  assert.equal(daily.d1RowsRead.used, 1250000);
  assert.equal(daily.d1RowsRead.pct, 25);
  assert.equal(daily.d1RowsWritten.used, 10000);
  assert.equal(daily.d1RowsWritten.pct, 10);
  assert.equal(daily.kvReads.pct, 20);
  assert.equal(daily.kvWrites.pct, 80);
  assert.equal(daily.kvDeletes.used, 10);
  assert.equal(daily.kvLists.used, 5);

  const monthly = byKey(d.monthly);
  assert.equal(monthly.r2Storage.used, 2.5 * GB, 'latest snapshot per bucket');
  assert.equal(monthly.r2Storage.pct, 25);
  assert.equal(monthly.r2ClassA.used, 100000, 'deletes are free, not class A');
  assert.equal(monthly.r2ClassA.pct, 10);
  assert.equal(monthly.r2ClassB.used, 1000000);
  assert.equal(monthly.r2ClassB.pct, 10);
  assert.equal(monthly.d1Storage.used, 0.75 * GB);
  assert.equal(monthly.d1Storage.pct, 15);

  assert.deepEqual(d.workers.byScript.map((r) => r.name), ['nexkit', 'img-host']);
  assert.equal(d.workers.byScript[0].share, 75);
  assert.equal(d.workers.errors, 12);
  assert.equal(d.workers.trend.length, 30);
  assert.equal(d.workers.trend[29].date, '2026-12-28');
  assert.equal(d.workers.trend[29].requests, 40000);
  assert.equal(d.workers.trend[0].requests, 0, 'missing days filled with 0');

  const images = d.r2Buckets.find((b) => b.name === 'images');
  assert.equal(images.bytes, 2 * GB);
  assert.equal(images.objects, 1200);
  assert.equal(images.classA, 100000);
  assert.equal(images.classB, 900000);
  assert.equal(d.windows.resetInMinutes, 300);
  // token never leaks into the payload
  assert.ok(!JSON.stringify(d).includes('test-token'));
});

test('partial failure isolation: KV + D1 storage down, rest still works', async () => {
  const d = await buildUsage(env, {
    now: NOW, fetchImpl: mockFetch({ failKv: true, failD1Storage: true }),
  });
  assert.match(d.errors.kv, /not available/);
  assert.match(d.errors.d1Storage, /Authentication error/);
  const daily = byKey(d.daily);
  assert.equal(daily.workersRequests.pct, 40, 'workers unaffected');
  assert.ok(!daily.kvReads, 'failed section omitted, not zero-filled');
  assert.ok(!byKey(d.monthly).d1Storage);
  assert.equal(byKey(d.monthly).r2Storage.pct, 25);
});

test('usageApi: unconfigured, cache, refresh throttle', async () => {
  _resetUsageCache();
  const url = new URL('https://nex.example.com/api/usage');
  const un = await (await usageApi(new Request(url), {}, url)).json();
  assert.deepEqual(un, { configured: false, missing: ['CF_API_TOKEN', 'CF_ACCOUNT_ID'] });
  const un2 = await (await usageApi(new Request(url),
    { CF_API_TOKEN: 'x' }, url)).json();
  assert.deepEqual(un2.missing, ['CF_ACCOUNT_ID']);

  const fetchImpl = mockFetch();
  const deps = { now: NOW, fetchImpl };
  const first = await (await usageApi(new Request(url), env, url, deps)).json();
  assert.equal(first.cached, false);
  const callsAfterFirst = fetchImpl.calls.length;
  assert.ok(callsAfterFirst >= 6);
  // second load within 5 min: cache, no new Cloudflare calls
  const second = await (await usageApi(new Request(url), env, url,
    { now: new Date(NOW.getTime() + 120000), fetchImpl })).json();
  assert.equal(second.cached, true);
  assert.equal(fetchImpl.calls.length, callsAfterFirst);
  // refresh within 1 min is throttled to cache
  const refreshUrl = new URL('https://nex.example.com/api/usage?refresh=1');
  const throttled = await (await usageApi(new Request(refreshUrl), env,
    refreshUrl, { now: new Date(NOW.getTime() + 30000), fetchImpl })).json();
  assert.equal(throttled.cached, true);
  // refresh after 2 min re-queries
  const refreshed = await (await usageApi(new Request(refreshUrl), env,
    refreshUrl, { now: new Date(NOW.getTime() + 120000), fetchImpl })).json();
  assert.equal(refreshed.cached, false);
  assert.ok(fetchImpl.calls.length > callsAfterFirst);
  _resetUsageCache();
});

test('/api/usage requires login; unconfigured state over HTTP', async () => {
  const e = { ADMIN_PASSWORD: 'pw123', VISITOR_SECRET: 'vs' };
  const call = (path, init = {}) => worker.fetch(
    new Request('https://nex.example.com' + path, init), e, { waitUntil() {} });
  assert.equal((await call('/api/usage')).status, 401);
  const login = await call('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://nex.example.com' },
    body: JSON.stringify({ password: 'pw123' }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const res = await call('/api/usage', { headers: { Cookie: cookie } });
  assert.equal(res.status, 200);
  const d = await res.json();
  assert.equal(d.configured, false);
  assert.deepEqual(d.missing, ['CF_API_TOKEN', 'CF_ACCOUNT_ID']);
});

test('v1.9 frontend hooks: tab, bars, setup guide, warnings', () => {
  const app = read('public/assets/app.js');
  for (const hook of ['renderUsage', 'usageBar', 'usageSetupGuide',
    'CF_API_TOKEN', 'CF_ACCOUNT_ID', 'Account Analytics',
    '今日额度', '本月额度', '北京时间早上 8 点',
    'R2 超量会', '开始扣费', '报错停服',
    '今日每个 Worker 的请求', '近 30 天 Workers 请求',
    'R2 存储桶（图床）', '"?refresh=1"', '#usage'])
    assert.ok(app.includes(hook), hook);
  const html = read('public/index.html');
  assert.ok(html.includes('data-main-tab="usage"'));
  assert.ok(html.includes('免费额度'));
  assert.ok(html.includes('id="usagePanel"'));
  const css = read('public/assets/style.css');
  for (const hook of ['.usage-track', '.usage-fill.ok', '.usage-fill.warn',
    '.usage-fill.danger', '.usage-steps'])
    assert.ok(css.includes(hook), hook);
});
