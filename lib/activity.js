/**
 * dsh-provider-status · 实时占用状态引擎
 * ============================================================================
 * 这个模块回答一个问题：**现在哪个 provider / 哪个模型正被占着，我该往哪个上分配新会话。**
 *
 * ── 活跃度判定：三个信号，各自的可信度都实测过 ───────────────────────────
 *
 * ① **宿主活体注册表**（`ctx.agents` → `status === 'running'`）—— 最准。
 *    DSH 的 agent 状态在「唤醒输入 → 驱动排空 → 收尾」整轮期间都是 running，
 *    所以它精确覆盖「正在流式生成」和「正在跑工具」两种占用。
 *
 * ② **会话日志文件的 mtime**（`~/.dsh/sessions/<编码目录>/<sessionId>/session.v4.jsonl.zstd`）
 *    —— 准。它是**只追加**的事件日志，每发生一个事件就 append 一次，
 *    从不被整体重写。实测它和 `lastPromptAt` 的中位差是 **约 25 分钟**。
 *
 * ③ **`sessionListMetadata.lastPromptAt`**（投影缓存里）—— 用户最后一次**发消息**的时间。
 *
 * ⚠ **两个千万别用的信号**（本机 1524 个会话实测出来的）：
 *
 *   · **投影缓存文件的 mtime** —— 那是**投影缓存的写入时间**，不是活动时间。
 *     DSH 定期重写投影文件，所以三天前最后对话的会话 mtime 就在几分钟前。
 *     实测 `|lastPromptAt - projcacheMtime|` 的中位数是 **约 25 小时**。
 *     用它判活跃会把几十个渠道全误标成「占用中」，真正能用的全被藏起来。
 *
 *   · **`approvalState.turnOpen`** —— 会话结束后**不会清**。实测 44 个 turnOpen=true
 *     的会话里，年龄中位数 27 分钟、最老的 10 天。单独拿它判 BUSY 纯属假阳性。
 *     本插件只把它当**附加标记**展示（等审批），不参与状态判定。
 *
 * ── 四态 ────────────────────────────────────────────────────────────────
 *   BUSY    占用中：活体 running，或日志/消息在 busyGraceMs 内（默认 2 分钟）
 *   WARM    近期活跃：无 BUSY，但日志/消息在 warmWindowMs 内（默认 20 分钟）
 *   IDLE    闲置可用：以上都没有 —— 推荐分配
 *   INVALID 不可用：没有任何适配器（沿用原插件的判定口径）
 *
 * ── 双粒度 ──────────────────────────────────────────────────────────────
 * 上游 API Key 的限流通常作用在 **provider 级**（同一个 Key 换模型照样共享 RPM），
 * 但你需要看清具体跑的是哪个模型。所以聚合出两层：
 *   模型槽位级：(providerId, modelId) → busySessions / warmSessions / lastActiveAt
 *   provider 级：取其下所有槽位的最高优先级，并汇总 busy/warm 计数
 *
 * ── 主键纪律 ────────────────────────────────────────────────────────────
 * **严格以精确 providerId 为主键**，绝不按厂商名或 baseURL 合并。
 * nvidia5–nvidia11 是同一个 NVIDIA 站点上的 7 个独立 Key，各自独立核算占用与冷却；
 * 把它们合并成一个「NVIDIA」会让限流判断彻底失真。
 *
 * ── provider 全集从哪来 ─────────────────────────────────────────────────
 * **不走 YAML 解析**，直接读宿主的运行时：
 *   · `ctx.llm.listConfigurableProviders()` —— llm-pi-ai 声明的**全部**路由
 *     （含配置了但当前没注册的），带 displayName
 *   · `ctx.llm.listProviders()`             —— 当前已注册适配器的路由
 *   · `ctx.settings.describe()`             —— llm-pi-ai 命名空间的**已解析值**，
 *     里面 `providers.<id>.models[]` 是每个 provider 声明的模型全集
 * 这三路合并起来就是完整的「供给全集」，而且**天然跟着宿主的配置走**，
 * 用户改了模型列表立刻生效 —— 不像静态扫 YAML 那样要等插件重扫。
 * （原 scan.js 的纯 YAML 缩进解析认不了 JSON-flow 写法的 patch，会漏掉一半。）
 *
 * 本模块是**纯函数 + 纯文件逻辑**，不依赖 DSH 运行时，可被 tests/*.mjs 单独跑。
 * 与 scan.js 一样：**永不抛异常**。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { dshHome, isDir } from './paths.js'

/** 投影缓存文件上限：超过就不读，避免一个几 MB 的会话把扫描拖死。 */
const MAX_SESSION_BYTES = 8 * 1024 * 1024

/** 默认活跃窗口：20 分钟内算「近期活跃」。 */
export const DEFAULT_WARM_WINDOW_MS = 20 * 60 * 1000
/** 默认占用宽限：2 分钟内算「正在占用」。 */
export const DEFAULT_BUSY_GRACE_MS = 2 * 60 * 1000

/**
 * 从 providerId 里提取编号族前缀。
 * `nvidia5` → `nvidia`，`nvidia11` → `nvidia`，`easy-cliproxyapi` → `easy-cliproxyapi`。
 * 用来在 UI 上做「nvidia* (7)」这种一键分组过滤，不用手写分组配置。
 * @param {string} id
 * @returns {string}
 */
export function groupPrefixOf(id) {
  const s = String(id || '')
  const m = /^([a-zA-Z][a-zA-Z_-]*?)(\d+)$/.exec(s)
  return m ? m[1] : s
}

/**
 * 解开投影行里的 `{ver, seq, val}` 包装。
 * @param {any} x
 */
const unwrap = (x) => (x && typeof x === 'object' && 'val' in x ? x.val : x)

/**
 * 扫描会话日志目录，取每个会话的日志 mtime。
 *
 * 日志是**只追加**的，所以 mtime 就是「这个会话最后一次有事件」的近似时刻 ——
 * 这正是我们要的活动时间。**只 stat，不读内容**（zstd 压缩的，几个 MB 到几十 MB）。
 *
 * 目录结构：`~/.dsh/sessions/<编码后的 cwd>/<sessionId>/session.v4.jsonl.zstd`
 *
 * @returns {Map<string, number>} sessionId → 日志 mtime
 */
export function scanSessionLogMtimes() {
  const out = new Map()
  const root = join(dshHome(), 'sessions')
  if (!isDir(root)) return out

  let roots = []
  try { roots = readdirSync(root) } catch { return out }

  for (const cwdDir of roots) {
    if (cwdDir.startsWith('.')) continue
    const dir = join(root, cwdDir)
    let entries = []
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const e of entries) {
      if (!e.isDirectory()) continue
      const sessionDir = join(dir, e.name)
      let files = []
      try { files = readdirSync(sessionDir) } catch { continue }
      for (const f of files) {
        // 只认事件日志本体；跳过 .tmp / 备份等
        if (!/^session\..*\.jsonl(\.zstd)?$/i.test(f) && !/\.jsonl(\.zstd)?$/i.test(f)) continue
        const p = join(sessionDir, f)
        try {
          const st = statSync(p)
          if (!st.isFile()) continue
          const prev = out.get(e.name)
          if (prev === undefined || st.mtimeMs > prev) out.set(e.name, st.mtimeMs)
        } catch { /* 单个文件读不到就跳过 */ }
      }
    }
  }
  return out
}

/**
 * 从一条会话投影里取出我们要的字段。
 * 坏数据一律退化成空值 —— 单条会话坏掉只丢这一条，不能让整页变白。
 * @param {any} doc
 * @param {string} file
 */
function readSessionMeta(doc, file) {
  const record = (doc && doc.record) || {}
  const rows = record.rows || {}
  const ident = record.identity || {}
  const sel = unwrap(rows.modelSelection) || {}
  const meta = unwrap(rows.sessionListMetadata) || {}
  const appr = unwrap(rows.approvalState) || {}
  const sub = unwrap(rows.subagent) || {}
  const title = unwrap(rows.title)
  const used = sel.lastUsed || null

  let titleText = ''
  if (typeof title === 'string') titleText = title
  else if (title && typeof title === 'object') titleText = title.text || title.title || ''

  const subIdentity = sub.identity || {}
  // contextActivity：宿主写的「按天的累计用量」，provider/model 细分只在这里。
  // 用量统计页（lib/usage.js）复用这一份投影，不另开一轮文件读取。
  const activity = unwrap(rows.contextActivity) || {}
  const activityDays = (activity.days && typeof activity.days === 'object') ? activity.days : {}
  return {
    sessionId: String(ident.id || basename(file).replace(/\.json$/, '')),
    file,
    cwd: String(ident.cwd || ''),
    activityDays,
    title: String(titleText || '').slice(0, 80),
    provider: used ? String(used.provider || '') : '',
    model: used ? String(used.model || '') : '',
    reasoningEffort: used && used.reasoningEffort ? String(used.reasoningEffort) : '',
    preset: typeof unwrap(rows.agentPreset) === 'string' ? unwrap(rows.agentPreset) : '',
    // lastPromptAt 是**用户最后一次发消息**的时间；没有就退化成 0（= 从未对话）
    lastPromptAt: Number(meta.lastPromptAt || 0) || 0,
    // turnOpen 会话结束后不清 —— 只当展示标记，不参与状态判定
    awaitingInput: appr.turnOpen === true,
    // 子代理：它实打实占并发，UI 上缩进挂在父会话下
    isSubagent: !!(subIdentity.mode || subIdentity.label),
    subagentLabel: String(subIdentity.label || ''),
    subagentMode: String(subIdentity.mode || ''),
    parentSessionId: ident.parentSession ? String(ident.parentSession) : '',
  }
}

/**
 * 增量文件缓存：按 (mtimeMs, size) 判断投影文件有没有变，没变就跳过解析。
 * 1524 个会话、188MB 的场景下，这一步把重复扫描的耗时从「全量解析」降到「只 stat」。
 * @type {Map<string, {mtimeMs:number, size:number, meta:object|null}>}
 */
const sessionCache = new Map()

/** 清空增量缓存（测试用；换 DSH_HOME 时也该调）。 */
export function resetSessionCache() {
  sessionCache.clear()
}

/**
 * 读一个投影缓存文件，带增量跳过。
 * @param {string} file
 * @returns {{meta:object|null, error?:string}}
 */
function readSessionIncremental(file) {
  let st
  try {
    st = statSync(file)
  } catch {
    sessionCache.delete(file) // 会话已删除
    return { meta: null }
  }
  if (!st.isFile()) return { meta: null }
  if (st.size > MAX_SESSION_BYTES) {
    return { meta: null, error: `会话缓存过大（${st.size} 字节），已跳过` }
  }

  const hit = sessionCache.get(file)
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    return { meta: hit.meta } // 文件未变，零解析开销
  }

  let meta = null
  try {
    const doc = JSON.parse(readFileSync(file, 'utf8'))
    meta = readSessionMeta(doc, file)
  } catch (err) {
    // 命中 DSH 正在落盘的半写状态：保留旧缓存，下一轮自然收敛
    if (hit) return { meta: hit.meta }
    return { meta: null, error: '读取会话失败：' + String((err && err.message) || err) }
  }
  sessionCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, meta })
  return { meta }
}

/**
 * 扫全部会话投影，产出「每个会话最后一次用了哪个 provider/model」。
 * @param {{limit?:number}} [opts]
 */
export function scanSessionActivity(opts = {}) {
  const errors = []
  const dir = join(dshHome(), 'storages', 'session_projcache', 'sessions')
  const rows = []
  if (!isDir(dir)) {
    return { rows, dir, errors, note: '没有 session_projcache 目录' }
  }

  let names = []
  try {
    names = readdirSync(dir)
  } catch (err) {
    errors.push({ where: dir, message: '列目录失败：' + String((err && err.message) || err) })
    return { rows, dir, errors }
  }

  for (const f of names) {
    if (!f.endsWith('.json')) continue
    const full = join(dir, f)
    const { meta, error } = readSessionIncremental(full)
    if (error) errors.push({ where: full, message: error })
    if (!meta) continue
    rows.push(meta)
  }

  rows.sort((a, b) => (b.lastPromptAt || 0) - (a.lastPromptAt || 0))
  const limit = Number(opts.limit) > 0 ? Number(opts.limit) : rows.length
  return { rows: rows.slice(0, limit), total: rows.length, dir, errors }
}

/**
 * 运行态覆盖：宿主里正在跑（status === 'running'）的会话。
 *
 * 这是**唯一**能证明「此刻真的在占用」��信号 —— 投影是落盘的，
 * 正在生成中的那一轮还没写进去。所以优先用它。
 *
 * @param {object} ctx DSH 宿主上下文（可为空）
 * @returns {Map<string, {provider:string, model:string, running:boolean, cwd:string}>}
 */
export function liveAgents(ctx) {
  const out = new Map()
  try {
    const agents = ctx && typeof ctx.get === 'function' ? ctx.get('agents') : null
    if (!agents || typeof agents.list !== 'function') return out
    const list = agents.list()
    if (!Array.isArray(list)) return out
    for (const agent of list) {
      if (!agent) continue
      const id = String(agent.session && agent.session.id ? agent.session.id : agent.id || '')
      if (!id) continue
      let provider = ''
      let model = ''
      try {
        const sel = agent.model && typeof agent.model.current === 'function' ? agent.model.current() : null
        if (sel) {
          provider = String(sel.provider || '')
          model = String(sel.model || '')
        }
      } catch { /* 拿不到就只用 status */ }
      out.set(id, {
        provider,
        model,
        running: agent.status === 'running',
        cwd: String((agent.session && agent.session.header && agent.session.header.cwd) || ''),
      })
    }
  } catch { /* 宿主没装 agent 服务就退化成纯文件判定 */ }
  return out
}

/**
 * 从宿主运行时收集 provider 全集（含每个 provider 声明的模型）。
 *
 * 三路合并，缺一不可：
 *   · listConfigurableProviders() —— llm-pi-ai 声明的**全部**路由（含未注册的），
 *     带 displayName；这是「供给全集」的主力
 *   · listProviders()             —— 当前已注册适配器的路由
 *   · settings.describe()         —— llm-pi-ai 命名空间的已解析值，
 *     `providers.<id>.models[]` 是每个 provider 声明的模型全集
 *
 * @param {object} ctx DSH 宿主上下文（可为空）
 * @returns {{providers:Array, errors:Array}}
 */
export function runtimeProviders(ctx) {
  const errors = []
  const providers = new Map()

  const touch = (id, displayName, model) => {
    const key = String(id || '')
    if (!key) return
    let node = providers.get(key)
    if (!node) {
      node = { providerId: key, displayName: String(displayName || ''), models: new Set(), sources: new Set() }
      providers.set(key, node)
    }
    if (displayName && !node.displayName) node.displayName = String(displayName)
    if (model) node.models.add(String(model))
  }
  const addSource = (id, source) => {
    const node = providers.get(String(id || ''))
    if (node && !node.sources.has(source)) node.sources.add(source)
  }

  // ① 可配置目录（最全：含配置了但当前没注册的路由）
  try {
    const llm = ctx && typeof ctx.get === 'function' ? ctx.get('llm') : null
    if (llm && typeof llm.listConfigurableProviders === 'function') {
      for (const p of llm.listConfigurableProviders() || []) {
        if (!p) continue
        touch(p.provider, p.displayName || '', '')
        addSource(p.provider, 'configurable')
      }
    }
    // ② 已注册适配器
    if (llm && typeof llm.listProviders === 'function') {
      for (const p of llm.listProviders() || []) {
        const id = typeof p === 'string' ? p : (p && (p.id || p.provider || p.name)) || ''
        if (!id) continue
        touch(id, (p && p.name) || '', '')
        addSource(id, 'registered')
      }
    }
  } catch (err) {
    errors.push({ where: 'llm', message: '读运行时 provider 列表失败：' + String((err && err.message) || err) })
  }

  // ③ 已解析的设置值（模型全集在这里）
  try {
    const settings = ctx && typeof ctx.get === 'function' ? ctx.get('settings') : null
    if (settings && typeof settings.describe === 'function') {
      const descs = settings.describe({ redactSecrets: true }) || []
      for (const d of descs) {
        if (!d || d.ns !== 'llm-pi-ai') continue
        const value = d.value
        const map = value && typeof value === 'object' ? value.providers : null
        if (!map || typeof map !== 'object') continue
        for (const [pid, prof] of Object.entries(map)) {
          if (!pid) continue
          touch(pid, (prof && prof.displayName) || '', '')
          addSource(pid, 'settings')
          for (const m of (prof && Array.isArray(prof.models) ? prof.models : [])) {
            const mid = m && typeof m === 'object' ? m.id : m
            if (mid) touch(pid, '', String(mid))
          }
        }
      }
    }
  } catch (err) {
    errors.push({ where: 'settings', message: '读 llm-pi-ai 设置值失败：' + String((err && err.message) || err) })
  }

  return {
    providers: [...providers.values()].map((p) => ({
      providerId: p.providerId,
      displayName: p.displayName,
      models: [...p.models],
      sources: [...p.sources],
    })),
    errors,
  }
}

/**
 * 判定单个会话的状态。
 *
 * @param {object} meta scanSessionActivity 的一条
 * @param {object|null} live liveAgents 里对应的条目
 * @param {number} logMtime 会话日志的 mtime（0 = 没有日志）
 * @param {number} now
 * @param {number} warmWindowMs
 * @param {number} busyGraceMs
 * @returns {{state:'BUSY'|'WARM'|'IDLE', lastActivityAt:number, signal:string}}
 */
export function sessionState(meta, live, logMtime, now, warmWindowMs, busyGraceMs) {
  const promptAt = (meta && meta.lastPromptAt) || 0
  // 最后活动 = 用户发消息 与 日志追加 里更晚的那个
  const lastActivityAt = Math.max(promptAt, logMtime || 0)

  // ① 活体运行中 —— 最准，直接判定
  if (live && live.running) return { state: 'BUSY', lastActivityAt: now, signal: 'running' }

  // ② 刚有活动（2 分钟内）—— 正在生成 / 正在跑工具
  if (lastActivityAt > 0 && now - lastActivityAt <= busyGraceMs) {
    return { state: 'BUSY', lastActivityAt, signal: logMtime > promptAt ? 'log' : 'prompt' }
  }

  // ③ 窗口内的历史活跃 —— 大概率还在连续对话，缓存尚热
  if (lastActivityAt > 0 && now - lastActivityAt <= warmWindowMs) {
    return { state: 'WARM', lastActivityAt, signal: logMtime > promptAt ? 'log' : 'prompt' }
  }

  return { state: 'IDLE', lastActivityAt, signal: 'none' }
}

/**
 * 聚合出完整的 Provider × Model 状态快照。
 *
 * @param {object} opts
 * @param {object} [opts.ctx]        DSH 宿主上下文（读运行态与 provider 全集）
 * @param {Array}  [opts.fallbackProviders] 运行态取不到时用的 provider 列表
 * @param {number} [opts.warmWindowMs]
 * @param {number} [opts.busyGraceMs]
 * @param {number} [opts.limit]      单个模型槽位下最多列出多少个活跃会话
 * @returns {object} StatusSnapshotResponse
 */
export function buildStatusSnapshot(opts = {}) {
  const warmWindowMs = Number(opts.warmWindowMs) > 0 ? Number(opts.warmWindowMs) : DEFAULT_WARM_WINDOW_MS
  const busyGraceMs = Number(opts.busyGraceMs) > 0 ? Number(opts.busyGraceMs) : DEFAULT_BUSY_GRACE_MS
  const limit = Number(opts.limit) > 0 ? Number(opts.limit) : 20
  const now = Date.now()

  const scan = scanSessionActivity()
  const live = liveAgents(opts.ctx)
  const runtime = runtimeProviders(opts.ctx)
  const logMtimes = scanSessionLogMtimes()

  // ── ① 供给全集 ────────────────────────────────────────────────────────
  const universe = new Map()
  const touch = (id, displayName, model) => {
    const key = String(id || '')
    if (!key) return
    let node = universe.get(key)
    if (!node) {
      node = { providerId: key, displayName: String(displayName || ''), models: new Set(), sources: new Set() }
      universe.set(key, node)
    }
    if (displayName && !node.displayName) node.displayName = String(displayName)
    if (model) node.models.add(String(model))
  }
  for (const p of runtime.providers) {
    touch(p.providerId, p.displayName, '')
    for (const s of p.sources) {
      const node = universe.get(p.providerId)
      if (node && !node.sources.has(s)) node.sources.add(s)
    }
    for (const m of p.models) touch(p.providerId, '', m)
  }
  // 静态扫描兜底：只在**拿不到运行态**时用（纯文件模式）。
  // 运行态可用时它会把别的 profile 的定义混进来 —— 那些不是当前宿主的现状。
  const runtimeAvailable = runtime.providers.length > 0
  const fallbackIds = new Set()
  if (!runtimeAvailable) {
    for (const p of opts.fallbackProviders || []) {
      if (!p) continue
      const id = p.provider || p.providerId || p.name
      if (!id) continue
      fallbackIds.add(String(id))
      touch(id, p.displayName || '', '')
      for (const m of p.models || []) touch(id, '', typeof m === 'string' ? m : m.id)
    }
  }
  // 会话里出现、但配置里没有的 provider（脏路由）也必须出现 —— 否则占用会凭空消失
  const sessionProviderIds = new Set()
  for (const meta of scan.rows) {
    if (meta.provider) {
      sessionProviderIds.add(String(meta.provider))
      touch(meta.provider, '', '')
    }
  }

  // ── ② 需求侧：每个会话用了哪个 provider/model ───────────────────────
  /** @type {Map<string, {providerId:string, modelId:string, busy:Array, warm:Array, history:number, lastActiveAt:number}>} */
  const slots = new Map()

  const slotOf = (providerId, modelId) => {
    const pk = String(providerId || '')
    const mk = String(modelId || '')
    const key = pk + ' ' + mk
    let node = slots.get(key)
    if (!node) {
      node = { providerId: pk, modelId: mk, busy: [], warm: [], history: 0, lastActiveAt: 0 }
      slots.set(key, node)
    }
    return node
  }

  for (const meta of scan.rows) {
    const liveEntry = live.get(meta.sessionId) || null
    // 运行态能拿到 provider/model 时优先用它（刚切过还没落盘的场景）
    const provider = (liveEntry && liveEntry.provider) || meta.provider
    const model = (liveEntry && liveEntry.model) || meta.model
    if (!provider) continue

    const logMtime = logMtimes.get(meta.sessionId) || 0
    const verdict = sessionState(meta, liveEntry, logMtime, now, warmWindowMs, busyGraceMs)
    const slot = slotOf(provider, model)
    const ref = {
      sessionId: meta.sessionId,
      title: meta.title,
      cwd: meta.cwd,
      providerId: provider,
      modelId: model,
      state: verdict.state,
      isStreaming: !!(liveEntry && liveEntry.running),
      awaitingInput: !!meta.awaitingInput,
      lastActiveAt: verdict.lastActivityAt,
      signal: verdict.signal,
      routeSource: liveEntry && liveEntry.provider ? 'runtime' : 'projcache',
      isSubagent: meta.isSubagent,
      subagentLabel: meta.subagentLabel,
      parentSessionId: meta.parentSessionId,
    }
    if (verdict.state === 'BUSY') slot.busy.push(ref)
    else if (verdict.state === 'WARM') slot.warm.push(ref)
    else slot.history++
    if (ref.lastActiveAt > slot.lastActiveAt) slot.lastActiveAt = ref.lastActiveAt
  }

  /**
   * 判定「这个渠道是不是真的可分配」。
   *
   * `llm.listConfigurableProviders()` 会把**内置目录里全部厂商**都列出来 ——
   * anthropic、azure、bedrock、groq… 几十个，即使你一个都没配。
   * 它们和「你配了、随时能用」的渠道混在一起会把状态页淹没。
   *
   * 所以分两类：
   *   · **已配置** —— 真能用，默认显示
   *   · **目录里的**（只有 configurable，没 settings 没 registered）—— 默认折叠
   *
   * 判据只看**当前运行态的真实配置**：
   *   · `settings`  —— settings.describe() 里 llm-pi-ai 命名空间确实有它
   *   · `registered` —— 宿主确实给它注册了适配器
   *
   * 历史会话里出现过**不算**配置证据：provider 删掉以后旧会话还留着它的
   * modelSelection，那是历史，不是现状。曾经把「被会话用过」当配置证据，
   * 结果用户删掉的 provider 会一直挂在「已配置渠道」里 —— 那是假的。
   *
   * 唯一的例外是**纯文件模式**（拿不到宿主运行时，比如离线跑测试）：
   * 这时没有运行态可以 contradict，只能退回「YAML 里有 / 会话用过」的启发式。
   */
  for (const node of universe.values()) {
    node.configured = node.sources.has('settings') || node.sources.has('registered')
      || (!runtimeAvailable && (fallbackIds.has(node.providerId) || sessionProviderIds.has(node.providerId)))
  }

  // ── ③ 聚合成 provider 卡片 ──────────────────────────────────────────
  const providers = []
  for (const node of universe.values()) {
    const own = [...slots.values()].filter((s) => s.providerId === node.providerId)
    const modelSlots = []

    // 配置里声明的模型也要出现（哪怕一个会话都没用过）—— 那是「供给」
    for (const m of node.models) {
      if (!own.some((s) => s.modelId === m)) {
        modelSlots.push({
          modelId: m,
          state: 'IDLE',
          busySessions: [],
          warmSessions: [],
          historyCount: 0,
          lastActiveAt: null,
          busyCount: 0,
          warmCount: 0,
          declaredOnly: true,
        })
      }
    }
    for (const s of own) {
      const state = s.busy.length ? 'BUSY' : s.warm.length ? 'WARM' : 'IDLE'
      modelSlots.push({
        modelId: s.modelId,
        state,
        busySessions: s.busy.slice(0, limit),
        warmSessions: s.warm.slice(0, limit),
        historyCount: s.history,
        lastActiveAt: s.lastActiveAt || null,
        busyCount: s.busy.length,
        warmCount: s.warm.length,
      })
    }

    const busyCount = own.reduce((n, s) => n + s.busy.length, 0)
    const warmCount = own.reduce((n, s) => n + s.warm.length, 0)
    const historyCount = own.reduce((n, s) => n + s.history, 0)
    const lastActiveAt = own.reduce((n, s) => Math.max(n, s.lastActiveAt), 0) || null
    const state = busyCount ? 'BUSY' : warmCount ? 'WARM' : 'IDLE'

    // configured=false = 当前运行态里没有它的定义（内置目录里的厂商，或已删掉的旧配置）
    const configured = node.configured === true
    // 配置已经没了、但现在还有会话在用它 —— 标出来：占用不能凭空消失，也不能当成可分配渠道
    const stale = !configured && (busyCount > 0 || warmCount > 0)
    // 默认折叠：没配置、而且现在也没有会话在用它（只剩历史痕迹）
    const dormant = !configured && busyCount === 0 && warmCount === 0

    providers.push({
      providerId: node.providerId,
      displayName: node.displayName || '',
      groupPrefix: groupPrefixOf(node.providerId),
      sources: [...node.sources],
      configured,
      dormant,
      stale,
      state,
      busyCount,
      warmCount,
      historyCount,
      lastActiveAt,
      // null = 从未用过（优先级最高，最该分配）
      idleDurationMs: lastActiveAt ? Math.max(0, now - lastActiveAt) : null,
      models: modelSlots,
    })
  }

  // ── ④ 排序：分配优先（闲置最久未用的排最前） ─────────────────────────
  const rank = { IDLE: 0, WARM: 1, BUSY: 2 }
  providers.sort((a, b) => {
    // 没配的目录厂商一律沉底 —— 它们不是「可分配的渠道」
    if (a.dormant !== b.dormant) return a.dormant ? 1 : -1
    const ra = rank[a.state], rb = rank[b.state]
    if (ra !== rb) return ra - rb
    if (ra === 0) {
      // 都是闲置：从未用过的最前，其次最久未用的
      if (a.idleDurationMs === null && b.idleDurationMs !== null) return -1
      if (a.idleDurationMs !== null && b.idleDurationMs === null) return 1
      return (b.idleDurationMs || 0) - (a.idleDurationMs || 0)
    }
    return (b.busyCount + b.warmCount) - (a.busyCount + a.warmCount)
  })

  const visible = providers.filter((p) => !p.dormant)
  const configured = providers.filter((p) => p.configured)
  const summary = {
    totalProviders: providers.length,
    // 可分配的渠道数：当前设置/注册表里确实存在的
    configuredProviders: configured.length,
    // 内置目录里、你没配的厂商数（默认折叠）
    dormantProviders: providers.length - visible.length,
    // 配置已经没了、但历史/进行中的会话还引用着它
    staleProviders: providers.filter((p) => p.stale).length,
    idleCount: visible.filter((p) => p.state === 'IDLE').length,
    warmCount: visible.filter((p) => p.state === 'WARM').length,
    busyCount: visible.filter((p) => p.state === 'BUSY').length,
    conflictCount: visible.filter((p) => p.busyCount >= 2).length,
    totalSessions: scan.total,
    trackedLogs: logMtimes.size,
  }

  return {
    generatedAt: now,
    warmWindowMs,
    busyGraceMs,
    summary,
    providers,
    diagnostics: [...runtime.errors, ...scan.errors].slice(0, 40),
    note: scan.note || '',
  }
}
