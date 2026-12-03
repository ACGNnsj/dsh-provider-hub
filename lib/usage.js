/**
 * 分 provider / model 累计用量统计。
 * ============================================================================
 * 数据来源：会话投影里的 `contextActivity.days`（宿主自己写的按天累计用量）。
 * 结构和 dsh-context 的类型定义一致：
 *   days: Record<'YYYY-MM-DD', ActivityDay>
 *   ActivityDay = { tokens, requests, cost?, turns?, toolCalls?, ... }
 *   cost: { [provider]: { [model]: { peak?: CostBucketTotals, off?: CostBucketTotals } } }
 *   CostBucketTotals = { uncached, cacheRead, cacheWrite, output }
 *
 * ⚠ 三条口径，改之前先读：
 *   ① **只按 provider/model 细分归因**。没有细分的会话不补算（不用「当前模型」倒推历史）。
 *   ② `ActivityDay.requests` 是**会话当日总请求数**，不是某个模型的请求数。
 *      所以：某一天只走了**一个** provider → 这天的请求数全归它；
 *      走了多个 provider → 谁也不归（requestsPartial=true），不猜分摊比例。
 *      模型行同理：当天只有一个模型槽位才归，多模型同理标 partial。
 *      页面上的「总请求数」取原始日总量，精确展示；provider/model 的请求数是「能明确归属」的那部分。
 *   ③ 时间窗口按**本地日历 YYYY-MM-DD** 比，today / 7d / 30d 都**包含今天**。
 *      （不是滚动 24 小时 —— 那样「昨天 23:59 的会话」会掉出今天。）
 *
 * 本模块是**纯函数 + 纯文件逻辑**，不依赖 DSH 运行时，可被 tests/*.mjs 单独跑。
 * 与 activity.js 一样：**永不抛异常**。
 */
import { scanSessionActivity } from './activity.js'

/** 支持的时间窗口。 */
export const USAGE_RANGES = ['today', '7d', '30d', 'all']

/**
 * 本地日历日键：YYYY-MM-DD。
 * 不用 toISOString()（那是 UTC，会把晚上 8 点后的会话算到明天）。
 * @param {Date} d
 * @returns {string}
 */
export function localDateKey(d = new Date()) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * 窗口边界（闭区间，两端都含）。
 *
 *   today → [今天, 今天]
 *   7d    → [今天-6, 今天]   （7 个日历日，含今天）
 *   30d   → [今天-29, 今天]  （30 个日历日，含今天）
 *   all   → [无下界, 无上界]
 *
 * @param {string} range
 * @param {Date} now
 * @returns {{from:string|null, to:string|null}}
 */
export function rangeBounds(range, now = new Date()) {
  const today = localDateKey(now)
  if (range === 'today') return { from: today, to: today }
  if (range === '7d' || range === '30d') {
    const days = range === '7d' ? 7 : 30
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1))
    return { from: localDateKey(d), to: today }
  }
  return { from: null, to: null }
}

/** 把四个桶加进累加器。 */
const EMPTY_BUCKETS = () => ({ uncached: 0, cacheRead: 0, cacheWrite: 0, output: 0 })

/**
 * 把一个模型的 peak/off 两套桶合并成一份。
 * peak/off 是**计价时段**（高峰 / 非高峰），不是两种 token —— 两边都要算进总量。
 * @param {any} usage
 */
function bucketsOf(usage) {
  const out = EMPTY_BUCKETS()
  if (!usage || typeof usage !== 'object') return out
  for (const key of ['peak', 'off']) {
    const b = usage[key]
    if (!b || typeof b !== 'object') continue
    out.uncached += Number(b.uncached) || 0
    out.cacheRead += Number(b.cacheRead) || 0
    out.cacheWrite += Number(b.cacheWrite) || 0
    out.output += Number(b.output) || 0
  }
  return out
}

/** 桶的总 token。 */
const totalOf = (b) => b.uncached + b.cacheRead + b.cacheWrite + b.output

/**
 * 聚合引擎（纯函数）。
 *
 * @param {Array} rows 会话投影行（scanSessionActivity 的输出，每行带 activityDays）
 * @param {{range?:string, now?:Date}} [opts]
 */
export function aggregateUsage(rows, opts = {}) {
  const range = USAGE_RANGES.includes(opts.range) ? opts.range : 'all'
  const now = opts.now || new Date()
  const { from, to } = rangeBounds(range, now)

  /** @type {Map<string, any>} providerId → 行 */
  const providers = new Map()
  const stats = {
    totalSessions: 0,        // 扫到的会话总数（全时段）
    coveredSessions: 0,      // **窗口内**有 provider/model 细分的会话
    coveredSessionsAllTime: 0, // 全时段有细分的会话（不随窗口变）
    activeSessions: 0,       // 窗口内有活动的会话
    uncoveredActive: 0,      // 窗口内有活动、但没有细分的会话
    totalRequests: 0,        // 窗口内原始日总请求数（精确）
    attributedRequests: 0,   // 能明确归属到 provider 的请求数
    totalTokens: 0,          // 窗口内原始日总 token（精确）
    attributedTokens: 0,     // 能明确归属到 provider 的 token
  }

  const list = Array.isArray(rows) ? rows : []
  for (const row of list) {
    if (!row) continue
    stats.totalSessions++
    const sessionId = String(row.sessionId || '')
    const days = row.activityDays && typeof row.activityDays === 'object' ? row.activityDays : {}

    let sessionCovered = false   // 全时段：有没有 provider/model 细分
    let sessionActive = false    // 窗口内：有没有活动
    let sessionCoveredInWindow = false

    for (const dayKey of Object.keys(days)) {
      const day = days[dayKey]
      if (!day || typeof day !== 'object') continue

      const cost = day.cost && typeof day.cost === 'object' ? day.cost : null
      const providerIds = cost ? Object.keys(cost).filter((id) => id && cost[id] && typeof cost[id] === 'object') : []
      const slots = []
      for (const pid of providerIds) {
        const models = cost[pid]
        for (const mid of Object.keys(models)) {
          if (!mid) continue
          const usage = models[mid]
          // 脏值（null / 字符串 / 数字）不是一次真实的模型调用，跳过
          if (!usage || typeof usage !== 'object') continue
          slots.push({ providerId: pid, modelId: mid, buckets: bucketsOf(usage) })
        }
      }
      const hasDetail = slots.length > 0
      if (hasDetail) sessionCovered = true

      const inWindow = (from === null || dayKey >= from) && (to === null || dayKey <= to)
      if (!inWindow) continue

      const dayRequests = Number(day.requests) || 0
      const dayTokens = Number(day.tokens) || 0
      const dayActive = dayRequests > 0 || dayTokens > 0 || hasDetail
      if (dayActive) sessionActive = true
      if (hasDetail) sessionCoveredInWindow = true

      stats.totalRequests += dayRequests
      stats.totalTokens += dayTokens

      // ── 归属 ──────────────────────────────────────────────────────────
      // 唯一的 (provider, model) 槽位 → 这天的请求数明确归它
      // 多个 provider 但只有一个 provider → 归到 provider，模型行标 partial
      // 多个 provider → 谁也不归，全标 partial
      //
      // ⚠ 请求数**按天记一次**，不能按槽位记：一个 provider 当天用了两个模型，
      //   它的请求数是 day.requests（一次），不是 day.requests × 模型数。
      const distinctProviders = new Set(slots.map((s) => s.providerId))
      const providerGetsRequests = distinctProviders.size === 1
      const modelGetsRequests = slots.length === 1

      for (const s of slots) {
        let p = providers.get(s.providerId)
        if (!p) {
          p = {
            providerId: s.providerId,
            tokens: EMPTY_BUCKETS(),
            requests: 0,
            requestsPartial: false,
            sessions: new Set(),
            days: new Set(),
            models: new Map(),
          }
          providers.set(s.providerId, p)
        }
        p.tokens.uncached += s.buckets.uncached
        p.tokens.cacheRead += s.buckets.cacheRead
        p.tokens.cacheWrite += s.buckets.cacheWrite
        p.tokens.output += s.buckets.output
        p.sessions.add(sessionId)
        p.days.add(dayKey)

        let m = p.models.get(s.modelId)
        if (!m) {
          m = {
            modelId: s.modelId,
            tokens: EMPTY_BUCKETS(),
            requests: 0,
            requestsPartial: false,
            sessions: new Set(),
            days: new Set(),
          }
          p.models.set(s.modelId, m)
        }
        m.tokens.uncached += s.buckets.uncached
        m.tokens.cacheRead += s.buckets.cacheRead
        m.tokens.cacheWrite += s.buckets.cacheWrite
        m.tokens.output += s.buckets.output
        m.sessions.add(sessionId)
        m.days.add(dayKey)

        if (modelGetsRequests) {
          m.requests += dayRequests
        } else {
          m.requestsPartial = true
        }
        // 每个槽位的 token 都算「已归属」——没细分的部分不在 slots 里，
        // 所以 attributedTokens ≤ totalTokens，差额就是「没有 provider/model 细分」的量。
        stats.attributedTokens += totalOf(s.buckets)
      }

      // provider 的请求数按「天 × provider」记一次
      if (providerGetsRequests) {
        const pid = [...distinctProviders][0]
        const p = providers.get(pid)
        if (p) {
          p.requests += dayRequests
          stats.attributedRequests += dayRequests
        }
      } else {
        for (const s of slots) {
          const p = providers.get(s.providerId)
          if (p) p.requestsPartial = true
        }
      }
    }

    // coveredSessions 数的是**窗口内**有细分的会话 —— 换窗口时这个数必须跟着变，
    // 否则「今天」窗口会显示「全时段 1544 / 2172」，看着像今天有 1544 个会话。
    if (sessionCoveredInWindow) stats.coveredSessions++
    if (sessionActive) {
      stats.activeSessions++
      if (!sessionCoveredInWindow) stats.uncoveredActive++
    }
    // 全时段口径单独留着，便于回答「这台机器一共跑过多少会话」
    if (sessionCovered) stats.coveredSessionsAllTime++
  }

  // ── 输出 ──────────────────────────────────────────────────────────────
  const out = []
  for (const p of providers.values()) {
    const models = [...p.models.values()].map((m) => ({
      modelId: m.modelId,
      tokens: { ...m.tokens, total: totalOf(m.tokens) },
      requests: m.requests,
      requestsPartial: m.requestsPartial,
      sessions: m.sessions.size,
      days: m.days.size,
    }))
    models.sort((a, b) => b.tokens.total - a.tokens.total || a.modelId.localeCompare(b.modelId))
    out.push({
      providerId: p.providerId,
      tokens: { ...p.tokens, total: totalOf(p.tokens) },
      requests: p.requests,
      requestsPartial: p.requestsPartial,
      sessions: p.sessions.size,
      days: p.days.size,
      models,
    })
  }
  out.sort((a, b) => b.tokens.total - a.tokens.total || a.providerId.localeCompare(b.providerId))

  return {
    range,
    window: { from, to },
    providers: out,
    summary: {
      ...stats,
      providerCount: out.length,
      modelCount: out.reduce((n, p) => n + p.models.length, 0),
    },
  }
}

/**
 * 扫投影 + 聚合。路由用这个。
 * @param {{range?:string, now?:Date, limit?:number}} [opts]
 */
export function buildUsageSnapshot(opts = {}) {
  const range = USAGE_RANGES.includes(opts.range) ? opts.range : 'all'
  const scan = scanSessionActivity({ limit: 0 })
  const snap = aggregateUsage(scan.rows, { range, now: opts.now })
  return {
    ...snap,
    diagnostics: scan.errors || [],
    scannedSessions: scan.total,
  }
}
