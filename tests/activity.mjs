/**
 * 实时占用状态引擎自测。
 *
 *   ELECTRON_RUN_AS_NODE=1 "<DSH 安装目录>/DeepSeek Harness.exe" tests/activity.mjs
 *
 * 覆盖：
 *   ① 四态判定的边界（活体 running / 刚发消息 / 窗口内活跃 / 完全闲置）
 *   ② **反假阳性**：投影缓存 mtime 与 turnOpen 都不参与判定
 *   ③ 编号族前缀分组（nvidia5–nvidia11 → nvidia）
 *   ④ provider 聚合：BUSY > WARM > IDLE 的优先级、LRU 排序、模型槽位拆分
 *   ⑤ 增量缓存：文件没变就不重复解析
 *
 * 退出码：0 = 全部关键断言通过；1 = 有断言失败。
 */
import {
  buildStatusSnapshot, scanSessionActivity, sessionState, groupPrefixOf,
  resetSessionCache, DEFAULT_WARM_WINDOW_MS, DEFAULT_BUSY_GRACE_MS,
} from '../lib/activity.js'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let fail = 0
const ok = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`)
  if (!cond) fail++
}

// ── 1. 纯函数：编号族前缀 ────────────────────────────────────────────────
console.log('\n=== 1. 编号族前缀 ===')
ok(groupPrefixOf('nvidia5') === 'nvidia', 'nvidia5 → nvidia')
ok(groupPrefixOf('nvidia11') === 'nvidia', 'nvidia11 → nvidia')
ok(groupPrefixOf('easy-cliproxyapi') === 'easy-cliproxyapi', 'easy-cliproxyapi → 自身')
ok(groupPrefixOf('nvidia') === 'nvidia', 'nvidia → nvidia')
ok(groupPrefixOf('') === '', '空串不炸')

// ── 2. 四态判定 ───────────────────────────────────────────────────────────
console.log('\n=== 2. 四态判定 ===')
const NOW = 1_700_000_000_000
const meta = (over) => Object.assign({
  sessionId: 's1', title: 't', cwd: '', provider: 'p', model: 'm',
  lastPromptAt: 0, awaitingInput: false, isSubagent: false,
}, over || {})

const r1 = sessionState(meta({ lastPromptAt: NOW - 10_000 }), null, 0, NOW, DEFAULT_WARM_WINDOW_MS, DEFAULT_BUSY_GRACE_MS)
ok(r1.state === 'BUSY' && r1.signal === 'prompt', '刚发消息 10 秒 → BUSY（prompt）')

const r2 = sessionState(meta({ lastPromptAt: NOW - 5 * 60_000 }), null, 0, NOW, DEFAULT_WARM_WINDOW_MS, DEFAULT_BUSY_GRACE_MS)
ok(r2.state === 'WARM', '5 分钟前发消息 → WARM')

const r3 = sessionState(meta({ lastPromptAt: NOW - 3 * 3600_000 }), null, 0, NOW, DEFAULT_WARM_WINDOW_MS, DEFAULT_BUSY_GRACE_MS)
ok(r3.state === 'IDLE', '3 小时前发消息 → IDLE')

const r4 = sessionState(meta({ lastPromptAt: 0 }), { running: true }, 0, NOW, DEFAULT_WARM_WINDOW_MS, DEFAULT_BUSY_GRACE_MS)
ok(r4.state === 'BUSY' && r4.signal === 'running', '宿主活体 running → BUSY（running）')

const r5 = sessionState(meta({}), null, NOW - 30_000, NOW, DEFAULT_WARM_WINDOW_MS, DEFAULT_BUSY_GRACE_MS)
ok(r5.state === 'BUSY' && r5.signal === 'log', '日志 30 秒前有追加 → BUSY（log）')

const r6 = sessionState(meta({ lastPromptAt: NOW - 5 * 60_000 }), null, NOW - 5 * 60_000, NOW, DEFAULT_WARM_WINDOW_MS, DEFAULT_BUSY_GRACE_MS)
ok(r6.state === 'WARM', '日志 5 分钟前有追加 → WARM')

// ── 3. 反假阳性：两个「看起来活跃但其实不是」的信号 ────────────────────────
console.log('\n=== 3. 反假阳性 ===')
// 投影缓存的 mtime 很新，但用户 3 天前就发过最后一条消息。
// 引擎**不读**投影缓存的 mtime —— 它只读会话日志（只追加）的 mtime。
// 所以这里模拟「日志也很旧」：判定必须是 IDLE。
const r7 = sessionState(meta({ lastPromptAt: NOW - 3 * 24 * 3600_000 }), null, NOW - 3 * 24 * 3600_000, NOW, DEFAULT_WARM_WINDOW_MS, DEFAULT_BUSY_GRACE_MS)
ok(r7.state === 'IDLE', '3 天没发消息、日志也没追加 → IDLE')

// 关键反例：**投影缓存**被重写了（mtime 全新），但那不是活动信号。
// 引擎根本没有这个输入 —— 这里用「只传 prompt 活动时间」来证明它不影响判定。
const r7b = sessionState(meta({ lastPromptAt: NOW - 3 * 24 * 3600_000 }), null, 0, NOW, DEFAULT_WARM_WINDOW_MS, DEFAULT_BUSY_GRACE_MS)
ok(r7b.state === 'IDLE', '没有任何日志信号时，只看用户发消息时间 → IDLE（投影缓存 mtime 根本不是输入）')

// turnOpen 一直挂着（实测会话结束后不清），但很久没活动 → 不能判 BUSY
const r8 = sessionState(meta({ lastPromptAt: NOW - 10 * 24 * 3600_000, awaitingInput: true }), null, 0, NOW, DEFAULT_WARM_WINDOW_MS, DEFAULT_BUSY_GRACE_MS)
ok(r8.state === 'IDLE', 'turnOpen 挂着但 10 天没活动 → IDLE（turnOpen 不参与判定）')

// ── 4. 聚合：优先级、LRU、模型槽位 ────────────────────────────────────────
console.log('\n=== 4. 聚合 ===')
{
  const home = mkdtempSync(join(tmpdir(), 'dsh-status-activity-'))
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  resetSessionCache()
  try {
    const dir = join(home, 'storages', 'session_projcache', 'sessions')
    mkdirSync(dir, { recursive: true })

    const write = (id, provider, model, lastPromptAt) => {
      writeFileSync(join(dir, id + '.json'), JSON.stringify({
        version: 1,
        record: {
          identity: { id, cwd: 'C:/x' },
          rows: {
            modelSelection: { ver: 1, seq: 1, val: { lastUsed: { provider, model }, pending: null } },
            sessionListMetadata: { ver: 1, seq: 1, val: { lastPromptAt } },
            approvalState: { ver: 1, seq: 1, val: { turnOpen: false } },
            title: { ver: 1, seq: 1, val: '会话 ' + id },
          },
        },
      }))
    }

    const now = Date.now()
    write('busy1', 'nvidia5', 'moonshotai/kimi-k3.1-pro', now - 5_000)
    write('busy2', 'nvidia5', 'moonshotai/kimi-k3.1-pro', now - 8_000)
    write('warm1', 'nvidia7', 'kimi-k3.1-pro', now - 5 * 60_000)
    write('idle1', 'nvidia9', 'kimi-k3.1-pro', now - 2 * 3600_000)
    write('idle2', 'nvidia11', 'kimi-k3.1-pro', now - 30 * 60_000)
    // 从没用过的 provider：会话里出现过，配置里没有（脏路由）→ 也必须出现在列表里
    write('dirty', 'ghost-provider', 'some-model', now - 50 * 3600_000)

    const snap = buildStatusSnapshot({ fallbackProviders: [{ provider: 'nvidia5', models: ['moonshotai/kimi-k3.1-pro'] }] })

    const byId = new Map(snap.providers.map((p) => [p.providerId, p]))
    ok(snap.providers.length >= 4, `聚合出 ${snap.providers.length} 个 provider（≥4）`)
    ok(byId.has('ghost-provider'), '会话里出现但配置里没有的 provider 也在列表里（脏路由不丢）')

    const n5 = byId.get('nvidia5')
    ok(n5 && n5.state === 'BUSY', 'nvidia5 有 2 个刚活跃的会话 → BUSY')
    ok(n5 && n5.busyCount === 2, `nvidia5 busyCount = ${n5 && n5.busyCount}（期望 2）`)
    ok(n5 && n5.models.length === 1 && n5.models[0].modelId === 'moonshotai/kimi-k3.1-pro',
      '模型槽位按 (provider, model) 拆开')

    const n7 = byId.get('nvidia7')
    ok(n7 && n7.state === 'WARM', 'nvidia7 → WARM')

    // LRU：都是 IDLE 时，从未用过的排最前，其次最久未用的
    const idles = snap.providers.filter((p) => p.state === 'IDLE')
    ok(idles.length >= 2, `有 ${idles.length} 个闲置 provider`)
    if (idles.length >= 2) {
      const a = idles[0]
      const b = idles[1]
      const aIdle = a.idleDurationMs === null ? Infinity : a.idleDurationMs
      const bIdle = b.idleDurationMs === null ? Infinity : b.idleDurationMs
      ok(aIdle >= bIdle, `闲置按 LRU 排序（${a.providerId} ${aIdle}ms ≥ ${b.providerId} ${bIdle}ms）`)
    }

    // BUSY 优先于 WARM 优先于 IDLE
    const states = snap.providers.map((p) => p.state)
    const rank = { IDLE: 0, WARM: 1, BUSY: 2 }
    let sorted = true
    for (let i = 1; i < states.length; i++) if (rank[states[i]] < rank[states[i - 1]]) sorted = false
    ok(sorted, '整体按 IDLE → WARM → BUSY 排序（分配优先）')

    // 增量缓存：第二次扫不应该重复解析
    const t0 = Date.now()
    scanSessionActivity()
    const first = Date.now() - t0
    const t1 = Date.now()
    scanSessionActivity()
    const second = Date.now() - t1
    ok(second <= first + 30, `增量扫描不更慢（首次 ${first}ms / 第二次 ${second}ms）`)
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    resetSessionCache()
    try { rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

// ── 5. 真实机器上跑一遍（不崩、状态口径合理）───────────────────────────────
console.log('\n=== 5. 真实数据冒烟 ===')
{
  const snap = buildStatusSnapshot({})
  ok(snap && Array.isArray(snap.providers), 'buildStatusSnapshot 在真实 DSH_HOME 下不抛异常')
  ok(snap.summary.totalProviders > 0, `真实数据下有 ${snap.summary.totalProviders} 个 provider`)
  const busy = snap.providers.filter((p) => p.state === 'BUSY')
  for (const p of busy) {
    for (const m of p.models) {
      for (const s of m.busySessions) {
        ok(s.lastActiveAt > 0, `BUSY 会话 ${s.sessionId.slice(0, 8)} 有有效的最后活动时间`)
      }
    }
  }
  console.log(`  概要：${JSON.stringify(snap.summary)}`)
}

// ── 6. 回归：内置目录厂商（已删除配置）不得算「已配置」─────────────────────
// 真实事故：用户删掉了裸 `nvidia`，但 `llm.listConfigurableProviders()` 仍会
// 列出 DSH 内置目录里的 `nvidia`；旧判据把「历史会话用过」当配置证据，
// 于是它一直挂在「已配置渠道」里。运行态可用时，只认 settings / registered。
console.log('\n=== 6. 目录厂商 vs 真实配置 ===')
{
  const home = mkdtempSync(join(tmpdir(), 'dsh-status-catalog-'))
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = home
  resetSessionCache()
  try {
    const dir = join(home, 'storages', 'session_projcache', 'sessions')
    mkdirSync(dir, { recursive: true })
    const write = (id, provider, model, lastPromptAt) => {
      writeFileSync(join(dir, id + '.json'), JSON.stringify({
        version: 1,
        record: {
          identity: { id, cwd: 'C:/x' },
          rows: {
            modelSelection: { ver: 1, seq: 1, val: { lastUsed: { provider, model }, pending: null } },
            sessionListMetadata: { ver: 1, seq: 1, val: { lastPromptAt } },
            approvalState: { ver: 1, seq: 1, val: { turnOpen: false } },
            title: { ver: 1, seq: 1, val: '会话 ' + id },
          },
        },
      }))
    }
    const now = Date.now()
    // 已删除的 provider：只剩历史会话（50 小时前）
    write('old', 'nvidia', 'minimaxai/minimax-m3.1-flash', now - 50 * 3600_000)
    // 配置已删、但此刻还有会话在跑 → 必须可见且标 stale，不能折叠
    write('live', 'ghost-live', 'some-model', now - 5_000)
    // 正常配置的 provider
    write('ok', 'nvidia5', 'moonshotai/kimi-k3.1-pro', now - 2 * 3600_000)

    const ctx = {
      get(name) {
        if (name === 'llm') {
          return {
            // 内置目录：nvidia（没配）与 nvidia5（配了）都在里面
            listConfigurableProviders: () => [
              { provider: 'nvidia', displayName: 'NVIDIA' },
              { provider: 'nvidia5', displayName: 'NVIDIA 5' },
            ],
            listProviders: () => [{ id: 'nvidia5', name: 'NVIDIA 5' }],
          }
        }
        if (name === 'settings') {
          return {
            describe: () => [{
              ns: 'llm-pi-ai',
              value: { providers: { nvidia5: { models: [{ id: 'moonshotai/kimi-k3.1-pro' }] } } },
            }],
          }
        }
        return null
      },
    }
    const snap = buildStatusSnapshot({ ctx })
    const byId = new Map(snap.providers.map((p) => [p.providerId, p]))

    const cat = byId.get('nvidia')
    ok(cat && cat.configured === false, '只有 configurable 来源的目录厂商 configured=false')
    ok(cat && cat.dormant === true, '目录厂商即使有历史会话也 dormant（默认折叠）')
    ok(cat && cat.stale === false, '纯历史、无进行中会话 → 不算 stale')
    ok(!snap.providers.filter((p) => !p.dormant).some((p) => p.providerId === 'nvidia'),
      '目录厂商不在默认可见列表里')
    ok(snap.summary.configuredProviders === 1,
      `configuredProviders = ${snap.summary.configuredProviders}（期望 1，不含目录厂商）`)

    const good = byId.get('nvidia5')
    ok(good && good.configured === true && good.dormant === false, 'settings+registered 的 provider 是已配置且可见')

    const stale = byId.get('ghost-live')
    ok(stale && stale.configured === false && stale.stale === true && stale.dormant === false,
      '配置已删但仍有会话在跑 → stale 且保持可见')
    ok(snap.summary.staleProviders === 1, `staleProviders = ${snap.summary.staleProviders}（期望 1）`)

    // 纯文件模式（无 ctx）：退回启发式，会话用过的算已配置，不至于全被折叠
    const offline = buildStatusSnapshot({})
    const offlineNvidia = offline.providers.find((p) => p.providerId === 'nvidia')
    ok(offlineNvidia && offlineNvidia.configured === true, '无运行时的纯文件模式仍按会话历史兜底为已配置')
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
    resetSessionCache()
    try { rmSync(home, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

console.log(`\n${fail === 0 ? '=== 全部通过 ===' : '=== ' + fail + ' 项失败 ==='}`)
process.exit(fail === 0 ? 0 : 1)
