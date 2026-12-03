/**
 * 用量聚合引擎自测。
 *
 *   ELECTRON_RUN_AS_NODE=1 "<DSH 安装目录>/DeepSeek Harness.exe" tests/usage.mjs
 *
 * 覆盖：
 *   ① peak/off 两套桶都要计入（高峰/非高峰计价时段，不是两种 token）
 *   ② 本地日历窗口：today / 7d / 30d 都含今天，昨天不进今天
 *   ③ 请求数归属：单 provider 的日子全归它；多 provider 的日子谁也不归（标 partial）
 *   ④ 缺失与坏数据：没有细分的会话不补算；坏数据不炸
 *   ⑤ 真实机器冒烟：有非零数据，覆盖率合理
 *
 * 退出码：0 = 全部关键断言通过；1 = 有断言失败。
 */
import { aggregateUsage, buildUsageSnapshot, localDateKey, rangeBounds, USAGE_RANGES } from '../lib/usage.js'
import { resetSessionCache } from '../lib/activity.js'

let fail = 0
const ok = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`)
  if (!cond) fail++
}

/** 造一天：cost 结构 {provider: {model: {peak:{...}, off:{...}}}} */
const day = (over = {}) => Object.assign({ tokens: 0, requests: 0, cost: {} }, over)
const bucket = (o = {}) => Object.assign({ uncached: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, o)

/** 造一行会话投影（aggregateUsage 只看 sessionId + activityDays） */
const session = (id, days) => ({ sessionId: id, activityDays: days })

// ── 1. 本地日历日键 ────────────────────────────────────────────────────────
console.log('\n=== 1. 日历窗口 ===')
{
  const d = new Date(2026, 11, 3, 23, 30, 0) // 2026-12-03 23:30 本地
  ok(localDateKey(d) === '2026-12-03', '本地日历日键 = 2026-12-03（不用 UTC）')
  ok(localDateKey(new Date(2026, 0, 1, 0, 5, 0)) === '2026-01-01', '跨年/跨月不串')

  const b1 = rangeBounds('today', d)
  ok(b1.from === '2026-12-03' && b1.to === '2026-12-03', 'today 窗口 = 今天')

  const b7 = rangeBounds('7d', d)
  ok(b7.from === '2026-11-27' && b7.to === '2026-12-03', `7d 窗口 = ${b7.from} .. ${b7.to}（7 个日历日，含今天）`)

  const b30 = rangeBounds('30d', d)
  ok(b30.from === '2026-11-04' && b30.to === '2026-12-03', `30d 窗口 = ${b30.from} .. ${b30.to}`)

  const ball = rangeBounds('all', d)
  ok(ball.from === null && ball.to === null, 'all 窗口无边界')

  ok(USAGE_RANGES.join(',') === 'today,7d,30d,all', '窗口枚举 = today,7d,30d,all')
}

// ── 2. peak/off 都要计入 ───────────────────────────────────────────────────
console.log('\n=== 2. peak / off ===')
{
  const rows = [session('s1', {
    '2026-12-03': day({
      tokens: 300,
      requests: 2,
      cost: { p1: { m1: { peak: bucket({ uncached: 100, cacheRead: 50 }), off: bucket({ uncached: 20, output: 30 }) } } },
    }),
  })]
  const snap = aggregateUsage(rows, { range: 'all', now: new Date(2026, 11, 3) })
  const p = snap.providers[0]
  ok(p && p.providerId === 'p1', '聚合出 provider p1')
  ok(p.tokens.uncached === 120, `uncached = peak 100 + off 20 = ${p.tokens.uncached}`)
  ok(p.tokens.cacheRead === 50 && p.tokens.output === 30, 'cacheRead / output 也都计入')
  ok(p.tokens.total === 200, `总 token = ${p.tokens.total}（不是 300 —— 300 是日总量，未细分部分不补算）`)
  const m = p.models[0]
  ok(m.modelId === 'm1' && m.tokens.total === 200, '模型行与 provider 行一致')
}

// ── 3. 请求数归属：单归属 / 多归属 partial ────────────────────────────────
console.log('\n=== 3. 请求数归属 ===')
{
  const rows = [
    // 单 provider 的日子：10 个请求全归 p1
    session('s1', {
      '2026-12-03': day({
        tokens: 100, requests: 10,
        cost: { p1: { m1: { peak: bucket({ uncached: 100 }) } } },
      }),
    }),
    // 多 provider 的日子：5 个请求谁也不归（两个 provider 都标 partial）
    session('s2', {
      '2026-12-03': day({
        tokens: 200, requests: 5,
        cost: {
          p1: { m1: { peak: bucket({ uncached: 50 }) } },
          p2: { m1: { peak: bucket({ uncached: 150 }) } },
        },
      }),
    }),
    // 一个 provider、两个模型：provider 拿全部，模型行标 partial
    session('s3', {
      '2026-12-03': day({
        tokens: 300, requests: 7,
        cost: { p3: {
          mA: { peak: bucket({ uncached: 100 }) },
          mB: { peak: bucket({ uncached: 200 }) },
        } },
      }),
    }),
  ]
  const snap = aggregateUsage(rows, { range: 'all', now: new Date(2026, 11, 3) })
  const byId = new Map(snap.providers.map((p) => [p.providerId, p]))

  const p1 = byId.get('p1')
  ok(p1.requests === 10, `p1 只拿到单归属那天的 10 个请求（实得 ${p1.requests}）`)
  ok(p1.requestsPartial === true, 'p1 因多 provider 的日子被标 requestsPartial')

  const p2 = byId.get('p2')
  ok(p2.requests === 0, `p2 没拿到任何请求（实得 ${p2.requests}）—— 不猜分摊`)
  ok(p2.requestsPartial === true, 'p2 也被标 requestsPartial')

  const p3 = byId.get('p3')
  ok(p3.requests === 7, `单 provider 多模型：provider 拿到全部 7 个请求（实得 ${p3.requests}）`)
  ok(p3.models.every((m) => m.requestsPartial === true), '单 provider 多模型：模型行标 partial')
  ok(p3.models.every((m) => m.requests === 0), '模型行不硬分摊请求数')

  ok(snap.summary.totalRequests === 22, `总请求数取原始日总量 = ${snap.summary.totalRequests}（精确，不受归属影响）`)
  ok(snap.summary.attributedRequests === 17, `能明确归属的请求 = ${snap.summary.attributedRequests}（10 + 7）`)
}

// ── 4. 窗口过滤：昨天不进今天 ──────────────────────────────────────────────
console.log('\n=== 4. 窗口过滤 ===')
{
  const rows = [session('s1', {
    '2026-12-02': day({ tokens: 111, requests: 1, cost: { old: { m: { peak: bucket({ uncached: 111 }) } } } }),
    '2026-12-03': day({ tokens: 222, requests: 2, cost: { now: { m: { peak: bucket({ uncached: 222 }) } } } }),
  })]
  const today = aggregateUsage(rows, { range: 'today', now: new Date(2026, 11, 3) })
  ok(today.providers.length === 1 && today.providers[0].providerId === 'now', 'today 只含今天的 provider')
  ok(today.summary.totalTokens === 222, `today 总 token = ${today.summary.totalTokens}`)
  ok(today.summary.coveredSessions === 1, `today coveredSessions = ${today.summary.coveredSessions}（窗口内）`)
  ok(today.summary.coveredSessionsAllTime === 1, 'coveredSessionsAllTime = 1（全时段，不随窗口变）')

  const d7 = aggregateUsage(rows, { range: '7d', now: new Date(2026, 11, 3) })
  ok(d7.providers.length === 2, '7d 含昨天 + 今天')
  ok(d7.summary.totalTokens === 333, `7d 总 token = ${d7.summary.totalTokens}`)

  const dall = aggregateUsage(rows, { range: 'all', now: new Date(2026, 11, 3) })
  ok(dall.providers.length === 2 && dall.summary.totalTokens === 333, 'all 与 7d 相同（本例只有两天）')

  // 非法窗口 → 退到 all，不报错
  const bad = aggregateUsage(rows, { range: '昨天', now: new Date(2026, 11, 3) })
  ok(bad.range === 'all', '非法窗口退到 all（不抛异常）')
}

// ── 5. 缺失与坏数据 ────────────────────────────────────────────────────────
console.log('\n=== 5. 缺失与坏数据 ===')
{
  const rows = [
    // 没有 cost 的会话：有活动但无细分 → uncovered，不补算
    session('s1', { '2026-12-03': day({ tokens: 999, requests: 4 }) }),
    // 完全空的 days
    session('s2', {}),
    // 坏数据：days 不是对象 / day 不是对象 / cost 里有脏值
    session('s3', { '2026-12-03': null }),
    session('s4', { '2026-12-03': day({ tokens: 'x', requests: null, cost: 'not-an-object' }) }),
    session('s5', { '2026-12-03': day({ cost: { p: { m: null } } }) }),
  ]
  let snap = null
  let threw = null
  try { snap = aggregateUsage(rows, { range: 'all', now: new Date(2026, 11, 3) }) } catch (e) { threw = e }
  ok(!threw, '坏数据不抛异常' + (threw ? '：' + threw.message : ''))
  ok(snap.providers.length === 0, '坏数据没有产出 provider 行')
  ok(snap.summary.totalSessions === 5, `totalSessions = ${snap.summary.totalSessions}`)
  ok(snap.summary.activeSessions === 1, `activeSessions = ${snap.summary.activeSessions}（只有 s1 有活动）`)
  ok(snap.summary.uncoveredActive === 1, `uncoveredActive = ${snap.summary.uncoveredActive}（s1 有活动但无细分）`)
  ok(snap.summary.coveredSessions === 0, 'coveredSessions = 0（没有一天有 provider/model 细分）')
  ok(snap.summary.coveredSessionsAllTime === 0, 'coveredSessionsAllTime = 0')
  ok(snap.summary.totalTokens === 999, `totalTokens 保留原始日总量 = ${snap.summary.totalTokens}`)
  ok(snap.summary.attributedTokens === 0, 'attributedTokens = 0（不补算）')

  // rows 不是数组
  const junk = aggregateUsage(null, { range: 'all' })
  ok(junk.providers.length === 0 && junk.summary.totalSessions === 0, 'rows 不是数组也不炸')
}

// ── 6. 排序 ────────────────────────────────────────────────────────────────
console.log('\n=== 6. 排序 ===')
{
  const rows = [session('s1', {
    '2026-12-03': day({
      cost: {
        small: { m: { peak: bucket({ uncached: 10 }) } },
        big: { m: { peak: bucket({ uncached: 900 }) } },
        mid: { m: { peak: bucket({ uncached: 100 }) } },
      },
    }),
  })]
  const snap = aggregateUsage(rows, { range: 'all', now: new Date(2026, 11, 3) })
  const ids = snap.providers.map((p) => p.providerId)
  ok(ids.join(',') === 'big,mid,small', `provider 按 token 降序：${ids.join(',')}`)
  const one = snap.providers[0]
  ok(one.models[0].modelId === 'm' && one.models.length === 1, '模型行也在数组里')
}

// ── 7. 真实机器冒烟 ────────────────────────────────────────────────────────
console.log('\n=== 7. 真实数据冒烟 ===')
{
  resetSessionCache()
  let snap = null
  let threw = null
  try { snap = buildUsageSnapshot({ range: 'all' }) } catch (e) { threw = e }
  ok(!threw, 'buildUsageSnapshot 在真实 DSH_HOME 下不抛异常' + (threw ? '：' + threw.message : ''))
  if (snap) {
    ok(snap.summary.totalSessions > 0, `真实数据下有 ${snap.summary.totalSessions} 个会话`)
    ok(snap.summary.providerCount > 0, `真实数据下有 ${snap.summary.providerCount} 个 provider`)
    ok(snap.summary.attributedTokens > 0, `真实数据下已归属 token = ${snap.summary.attributedTokens}`)
    ok(snap.summary.attributedTokens <= snap.summary.totalTokens,
      `attributedTokens (${snap.summary.attributedTokens}) ≤ totalTokens (${snap.summary.totalTokens})`)
    ok(snap.summary.coveredSessions <= snap.summary.activeSessions, 'coveredSessions ≤ activeSessions（窗口内）')
    ok(snap.summary.coveredSessionsAllTime <= snap.summary.totalSessions, 'coveredSessionsAllTime ≤ totalSessions')
    // 换窗口，覆盖数必须跟着变（否则「今天」会显示全时段的会话数）
    const t = buildUsageSnapshot({ range: 'today' })
    const a = buildUsageSnapshot({ range: 'all' })
    ok(t.summary.coveredSessions <= a.summary.coveredSessions, 'today 的 coveredSessions ≤ all 的')
    ok(t.summary.totalTokens <= a.summary.totalTokens, 'today 的总 token ≤ all 的')
    console.log('  概要：' + JSON.stringify(snap.summary))
  }
}

console.log(`\n${fail ? 'FAIL ' + fail + ' 条' : '全部通过'}`)
process.exit(fail ? 1 : 0)
