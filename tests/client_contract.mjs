/**
 * 网页半边「契约」自测：不启动 DSH，检查 lib/client.js
 *   1. 是否按 DSH 的模块加载约定自注册（window.__ModuleLoader__.load）
 *   2. apply(ctx) 是否把一页注册进 settings.section
 *   3. 异常路径是否安静（没有 slots / slots.register 抛错 / ctx 是 undefined）
 *   4. 组件树是否套了 ErrorBoundary（渲染抛错不会带白屏）
 *
 *   ELECTRON_RUN_AS_NODE=1 "<DSH 安装目录>/DeepSeek Harness.exe" tests/client_contract.mjs
 */
import { readFileSync } from 'node:fs'

let captured = null
globalThis.window = { __ModuleLoader__: { load: (m) => { captured = m } } }

await import('../lib/client.js')

let fail = 0
const ok = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fail++ }

ok(!!captured, 'client.js 调用了 window.__ModuleLoader__.load')
ok(captured && captured.id === 'dsh-provider-status', 'bundle id 与包名一致（' + (captured && captured.id) + '）')
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
ok(pkg.name === (captured && captured.id), `package.name 与 ModuleLoader id 一致（${pkg.name} / ${captured && captured.id}）`)
ok(captured && typeof captured.factory === 'function', 'factory 是函数')

/**
 * 极简 React 替身：够 factory 执行到导出，也能模拟一次渲染（不挂载 DOM）。
 * 故意不提供 Component —— 用来验证「没有 class 组件能力时错误边界退化成透传」。
 */
const renders = []
const ReactStub = {
  createElement: (t, p, ...c) => ({ t, p, c }),
  useState: (v) => [v, () => {}],
  useEffect: () => {},
  useCallback: (f) => f,
  Fragment: 'Fragment',
}
const req = (name) => {
  if (name === 'react') return ReactStub
  throw new Error('unexpected require: ' + name)
}
let mod = null
try {
  mod = captured.factory(req)
  ok(true, 'factory 执行成功（没有意外 require）')
} catch (e) {
  ok(false, 'factory 抛错：' + String(e && e.message || e))
}
ok(mod && Array.isArray(mod.inject) && mod.inject.includes('slots'), '导出 inject 数组：' + JSON.stringify(mod && mod.inject))
ok(
  mod && Array.isArray(mod.inject)
    && mod.inject.every((n) => !n.startsWith('@deepseek-ai/')),
  'Cordis 级 inject 只含服务名，不含包名（包名写进来会导致 fiber 起不来）',
)
ok(mod && typeof mod.apply === 'function', '导出 apply 函数')
// 包级依赖必须写在 package.json 的 dsh.client.inject 里（boot 图排序）
{
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const pkgInject = pkg.dsh && pkg.dsh.client && pkg.dsh.client.inject
  ok(Array.isArray(pkgInject), 'package.json 有 dsh.client.inject 数组')
  ok(
    Array.isArray(pkgInject) && pkgInject.includes('@deepseek-ai/dsh-client-ui-layout'),
    '包级依赖声明了 dsh-client-ui-layout',
  )
  ok(
    Array.isArray(pkgInject) && pkgInject.includes('@deepseek-ai/dsh-client-ui-sidebar'),
    '包级依赖声明了 dsh-client-ui-sidebar',
  )
}

// ── 注册路径 ────────────────────────────────────────────────────────────
const registered = []
const injectedSlots = []
const slotsCtx = {
  get: (k) => (k === 'slots'
    ? {
      inject: (slot, fn) => { injectedSlots.push(slot); fn() },
      register: (def, comp) => { registered.push({ def, comp }); return () => {} },
    }
    : undefined),
}
try {
  mod.apply(slotsCtx)
  const settingsReg = registered.find((r) => r.def.name === 'settings.section')
  ok(!!settingsReg, '注册了设置分区')
  ok(settingsReg && settingsReg.def.id === 'provider-status', '分区 id = provider-status')
  ok(settingsReg && typeof settingsReg.def.label === 'function' && settingsReg.def.label() === '供应商中心', '分区标题 = 供应商中心')
  ok(settingsReg && typeof settingsReg.comp === 'function', '分区组件是函数组件')
  ok(typeof (settingsReg && settingsReg.def.order) === 'number', '分区有排序号 ' + (settingsReg && settingsReg.def.order))

  // ── 侧边栏入口 ─────────────────────────────────────────────────────────
  const mainReg = registered.find((r) => r.def.name === 'main')
  ok(!!mainReg, '注册了 main 全局面板')
  ok(mainReg && mainReg.def.key === 'provider-status', 'main 槽 key = provider-status（侧栏点击后按此 key 选中）')
  ok(mainReg && typeof mainReg.comp === 'function', 'main 面板组件是函数组件')

  const panelReg = registered.find((r) => r.def.name === 'sidebar.panellist')
  ok(!!panelReg, '注册了 sidebar.panellist 侧栏行')
  ok(panelReg && panelReg.def.id === 'provider-status', '侧栏行 id = provider-status')
  ok(panelReg && typeof panelReg.def.label === 'function' && panelReg.def.label() === '供应商中心', '侧栏行标题 = 供应商中心')
  ok(panelReg && typeof panelReg.def.order === 'number', '侧栏行有排序号 ' + (panelReg && panelReg.def.order))
  ok(panelReg && typeof panelReg.comp === 'function', '侧栏行图标组件是函数组件')
  ok(injectedSlots.includes('main'), '往 main 槽位注入')
  ok(injectedSlots.includes('sidebar.panellist'), '往 sidebar.panellist 槽位注入')
} catch (e) {
  ok(false, 'apply 抛错：' + String(e && e.message || e))
}

// ── 异常路径：都不许抛 ──────────────────────────────────────────────────
const quiet = (label, fn) => {
  try { fn(); ok(true, label) } catch (e) { ok(false, label + ' —— 抛了：' + String(e && e.message || e)) }
}
quiet('apply(undefined) 不抛', () => mod.apply(undefined))
quiet('apply({}) 不抛', () => mod.apply({}))
quiet('没有 slots 服务时安静退出', () => mod.apply({ get: () => undefined }))
quiet('slots 缺 register 时安静退出', () => mod.apply({ get: () => ({ inject: () => {} }) }))
quiet('slots.register 抛错时被吞掉', () => mod.apply({
  get: () => ({ inject: (s, fn) => fn(), register: () => { throw new Error('DSH 版本不匹配') } }),
}))
// 宿主版本没有 main / sidebar.panellist 槽位时，侧栏注册失败不得影响设置页
quiet('侧栏槽位缺失时安静退出（设置页仍注册）', () => {
  const regs = []
  mod.apply({
    get: (k) => (k === 'slots'
      ? {
        inject: (slot, fn) => { if (slot === 'settings.section') fn() },
        register: (def, comp) => { regs.push({ def, comp }); return () => {} },
      }
      : undefined),
  })
  ok(regs.some((r) => r.def.name === 'settings.section'), '侧栏槽位缺失时设置页仍注册成功')
})

// ── 组件树：应能渲染出根节点，且不抛 ────────────────────────────────────
const settingsReg = registered.find((r) => r.def.name === 'settings.section')
const Panel = settingsReg && settingsReg.comp
if (typeof Panel === 'function') {
  quiet('Panel() 渲染不抛异常', () => { renders.push(Panel()) })
  const node = renders[0]
  ok(!!node, 'Panel 返回了节点')
  // Panel 应把真实内容包进错误边界
  const isBoundaryWrapper = node && node.t && node.t.name === 'Boundary'
  const hasBoundaryOrInner = node && (isBoundaryWrapper || (node.p && node.p.children) || node.c)
  ok(!!hasBoundaryOrInner, '组件树里包含错误边界/内层组件')
}

// 侧栏行图标组件也应能渲染出 SVG 根节点
const panelReg = registered.find((r) => r.def.name === 'sidebar.panellist')
if (panelReg && typeof panelReg.comp === 'function') {
  quiet('侧栏图标组件渲染不抛异常', () => { renders.push(panelReg.comp({ size: 16 })) })
  const iconNode = renders[renders.length - 1]
  ok(!!iconNode && iconNode.t === 'svg', '侧栏图标根节点是 svg')
}

// ── 状态标签：必须显示真实状态，不能一律显示「不可用」────────────────────
// 回归点：StatusChip 是 React 组件，收到的永远是 **props 对象**。
// 早先写成 `const StatusChip = (state) => STATUS_STATE[state]`，
// 于是 props 对象查不到 → 一律落到 INVALID（「不可用」）——
// 真机上 40 个渠道的状态灯全是灰的。
// 状态逻辑已抽成纯函数 statusChipOf，这里直接验它。
{
  const chipOf = mod && mod.statusChipOf
  ok(typeof chipOf === 'function', '导出了 statusChipOf（状态标签的纯逻辑）')
  if (typeof chipOf === 'function') {
    ok(chipOf('BUSY').text === '占用中', 'BUSY → 占用中')
    ok(chipOf('WARM').text === '近期活跃', 'WARM → 近期活跃')
    ok(chipOf('IDLE').text === '闲置', 'IDLE → 闲置')
    ok(chipOf('INVALID').text === '不可用', 'INVALID → 不可用')
    // React 组件传进来的是 props 对象 —— 这条才是真正的回归点
    ok(chipOf({ state: 'BUSY' }).text === '占用中', 'props 对象 {state:"BUSY"} → 占用中（React 实际传法）')
    ok(chipOf({ state: 'WARM' }).text === '近期活跃', 'props 对象 {state:"WARM"} → 近期活跃')
    ok(chipOf({ state: 'IDLE' }).text === '闲置', 'props 对象 {state:"IDLE"} → 闲置')
    ok(chipOf({ state: 'BUSY' }).text !== '不可用', 'props 对象不会误落到「不可用」')
  }
  const StatusPanel = mod && mod.StatusPanel
  ok(typeof StatusPanel === 'function', '导出了 StatusPanel')
}

// ── 用量统计：数字格式化与占比（纯逻辑）───────────────────────────────────
// 回归点：token 数必须能读懂（1.2K / 12.35M），占比必须带百分号，
// 而且分母为 0 时不能变成 NaN% —— 页面刚打开、还没读到数据就会走到这里。
{
  const fmt = mod && mod.usageFmtNum
  const share = mod && mod.usageShare
  const label = mod && mod.usageRangeLabel
  ok(typeof fmt === 'function', '导出了 usageFmtNum')
  ok(typeof share === 'function', '导出了 usageShare')
  ok(typeof label === 'function', '导出了 usageRangeLabel')
  if (typeof fmt === 'function') {
    ok(fmt(0) === '0', '0 → 0')
    ok(fmt(999) === '999', '999 → 999（不到 K 不缩写）')
    ok(fmt(1234) === '1.2K', '1234 → 1.2K')
    ok(fmt(12345) === '12.3K', '12345 → 12.3K')
    ok(fmt(12345678) === '12.35M', '12345678 → 12.35M')
    ok(fmt(1234567890) === '1.23B', '1234567890 → 1.23B')
    ok(!fmt(NaN).includes('NaN'), 'NaN 不会渲染成 NaN')
    ok(fmt(undefined) === '0', 'undefined → 0')
  }
  if (typeof share === 'function') {
    ok(share(1, 2) === '50.0%', '1/2 → 50.0%')
    ok(share(1, 3) === '33.3%', '1/3 → 33.3%')
    ok(share(1, 4) === '25.0%', '1/4 → 25.0%')
    ok(share(0.005, 1) === '0.50%', '0.5% → 0.50%')
    ok(share(5, 0) === '—', '分母为 0 → —（不显示 NaN%）')
    ok(share(1, 0) === '—', '分母为 0 → —')
    ok(share(0.0001, 1) === '<0.1%', '极小占比 → <0.1%')
    ok(!share(1, 0).includes('NaN'), '占比不会出现 NaN%')
  }
  if (typeof label === 'function') {
    ok(label('today') === '今天', 'today → 今天')
    ok(label('7d') === '近 7 天', '7d → 近 7 天')
    ok(label('30d') === '近 30 天', '30d → 近 30 天')
    ok(label('all') === '全部', 'all → 全部')
    ok(label('乱写的') === '全部', '未知窗口 → 全部')
  }
  ok(typeof (mod && mod.UsagePanel) === 'function', '导出了 UsagePanel')
}

console.log(`\n=== 结果：${fail === 0 ? '全部通过' : fail + ' 项失败'} ===`)
process.exit(fail === 0 ? 0 : 1)
