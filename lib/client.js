// DSH「供应商中心」· 网页半边
// ============================================================================
// 在 **设置 → 供应商中心** 加一页，回答三个问题：
//   ① 会话实际在用哪个 provider/model      （按钮：扫描对话）
//   ② 插件 / profile 配置里引用了谁         （按钮：扫描插件与配置）
//   ③ 谁被引用了却没有定义（悬空引用）      （自动标红）
// 外加「一键同步」：把别处已定义的 provider 补进引用了它却没定义的 profile，
// 这正是 `NO_ADAPTER: no adapter registered for provider "acme"` 的修法。
//
// ⚠ client bundle 不是 ESM，是自注册脚本（跟 dsh-speak-up / dsh-bili-scroll 同一套约定）：
//     window.__ModuleLoader__.load({ id: '<包名>', factory: (require) => ({ inject, apply }) })
// ⚠ 进「设置」靠 `settings.section` 槽位；不自己糊全屏 overlay。
// ⚠ 所有写操作都在宿主半边做（lib/host.js → /dsh-provider-status/*），这里只发请求。
//
// 健壮性约定（对应「不要让插件因一个错误而崩溃」）：
//   · 每个请求都带 20 秒超时，失败一律转成 {ok:false,error}，绝不 reject 到渲染层；
//   · 外面套一层 ErrorBoundary：万一某个字段结构变了导致渲染抛错，只在本区内显示
//     错误信息，不会把整个设置面板带白屏；
//   · 所有可能为 undefined 的数组在渲染前都过一遍 arr()，空值一律显示占位符。
window.__ModuleLoader__.load({
  id: 'dsh-provider-status',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    const h = React.createElement
    // Cordis 级 inject 只能是「服务名」；包级依赖写在 package.json 的 dsh.client.inject。
    // 误把包名写进来会导致 fiber 起不来（页面报 "is waiting for activation"）。
    const inject = ['slots']

    const B = '/dsh-provider-status'
    const TIMEOUT_MS = 20000

    /** 数组兜底：任何非数组都当成空数组，避免上游字段缺失把渲染搞崩。 */
    const arr = (v) => (Array.isArray(v) ? v : [])

    /**
     * 统一请求封装。返回的 Promise **永不 reject**，
     * 失败也变成 { ok:false, error } —— 页面只需要一种错误形状。
     */
    const jfetch = (path, opts) => {
      const o = Object.assign({ cache: 'no-store' }, opts || {})
      let ctrl = null
      let timer = null
      try {
        if (typeof AbortController !== 'undefined') {
          ctrl = new AbortController()
          o.signal = ctrl.signal
          timer = setTimeout(() => { try { ctrl.abort() } catch { /* 忽略 */ } }, TIMEOUT_MS)
        }
      } catch { ctrl = null }
      const done = () => { if (timer) { clearTimeout(timer); timer = null } }
      return fetch(B + path, o)
        .then((r) => r.json().catch(() => ({
          ok: false,
          // 404 几乎总是「宿主半边没挂上路由」（inject 漏项 / 插件未重启），
          // 直接把排查位置写在提示里，省得看着一句「不是 JSON」无从下手。
          error: r.status === 404
            ? '接口没有挂上（HTTP 404）：插件宿主半边未生效。请看 ~/.dsh/provider-status/logs/provider-status.log，然后重启 DSH。'
            : r.status === 401 || r.status === 403
              ? `被宿主拒绝（HTTP ${r.status}），可能不是从 DSH 本机页面打开的。`
              : `返回的不是 JSON（HTTP ${r.status}）`,
        })))
        .catch((e) => ({
          ok: false,
          error: e && e.name === 'AbortError'
            ? `请求超时（${TIMEOUT_MS / 1000} 秒没有响应），宿主半边可能卡住或没挂上`
            : String((e && e.message) || e),
        }))
        .then((d) => { done(); return d })
        .catch((e) => { done(); return { ok: false, error: String((e && e.message) || e) } })
    }
    const jget = (p) => jfetch(p, {})
    const jpost = (p, body) => jfetch(p, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    })

    // 配色跟着主题变量走，浅色/深色都自动对
    const S = {
      wrap: {
        padding: '12px 14px 28px',
        fontSize: 13,
        lineHeight: 1.65,
        color: 'var(--dsw-alias-text-1, inherit)',
      },
      h: { fontSize: 15, fontWeight: 700, margin: '18px 0 8px' },
      dim: { opacity: 0.62, fontSize: 12 },
      /** 可折叠区块的标题行：字号比正文大一号、加粗，收起后依然醒目。 */
      sectionHead: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        fontSize: 15,
        fontWeight: 700,
        lineHeight: 1.4,
        padding: '6px 2px',
        borderBottom: '2px solid var(--dsw-alias-border-accent, rgba(64,120,255,.35))',
      },
      caret: { opacity: 0.55, fontSize: 13, width: 12, textAlign: 'center', flexShrink: 0 },
      badge: {
        fontSize: 11,
        fontWeight: 600,
        lineHeight: '18px',
        padding: '0 8px',
        borderRadius: 999,
        background: 'var(--dsw-alias-bg-accent, rgba(64,120,255,.14))',
        color: 'inherit',
      },
      card: {
        border: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.1))',
        borderRadius: 10,
        padding: '10px 12px',
        marginBottom: 10,
        background: 'var(--dsw-alias-bg-layer-1, rgba(255,255,255,.6))',
      },
      row: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 },
      btn: {
        border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.16))',
        background: 'var(--dsw-alias-bg-layer-2, transparent)',
        color: 'inherit',
        borderRadius: 7,
        padding: '4px 11px',
        cursor: 'pointer',
        fontSize: 12.5,
      },
      btnMain: {
        border: '1px solid var(--dsw-alias-border-accent, rgba(64,120,255,.6))',
        background: 'var(--dsw-alias-bg-accent, rgba(64,120,255,.12))',
        color: 'inherit',
        borderRadius: 7,
        padding: '4px 12px',
        cursor: 'pointer',
        fontSize: 12.5,
        fontWeight: 600,
      },
      btnMini: {
        border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.16))',
        background: 'transparent',
        color: 'inherit',
        borderRadius: 6,
        padding: '0 6px',
        cursor: 'pointer',
        fontSize: 11,
        lineHeight: '18px',
      },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: 12 },
      th: {
        textAlign: 'left',
        fontWeight: 600,
        opacity: 0.75,
        padding: '5px 6px',
        borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.12))',
        whiteSpace: 'nowrap',
      },
      td: {
        padding: '4px 6px',
        borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.06))',
        verticalAlign: 'top',
      },
      mono: { fontFamily: 'var(--dsw-font-mono, ui-monospace, Consolas, monospace)', fontSize: 11.5 },
      chip: (c) => ({
        display: 'inline-block',
        padding: '0 7px',
        borderRadius: 999,
        fontSize: 11,
        lineHeight: '18px',
        border: '1px solid ' + c.border,
        background: c.bg,
        color: c.fg,
        whiteSpace: 'nowrap',
      }),
      code: {
        fontFamily: 'var(--dsw-font-mono, ui-monospace, Consolas, monospace)',
        fontSize: 11.5,
        opacity: 0.85,
        wordBreak: 'break-all',
      },
      note: {
        borderLeft: '3px solid var(--dsw-alias-border-accent, rgba(64,120,255,.6))',
        padding: '6px 10px',
        margin: '8px 0',
        background: 'var(--dsw-alias-bg-layer-2, rgba(64,120,255,.06))',
        borderRadius: 6,
        fontSize: 12,
      },
      err: {
        borderLeft: '3px solid #d9534f',
        padding: '6px 10px',
        margin: '8px 0',
        background: 'rgba(217,83,79,.08)',
        borderRadius: 6,
        fontSize: 12,
      },
      warn: {
        borderLeft: '3px solid #c8940a',
        padding: '6px 10px',
        margin: '8px 0',
        background: 'rgba(200,148,10,.1)',
        borderRadius: 6,
        fontSize: 12,
      },
      label: { display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer' },
      /**
       * 副行（表格里长内容独占的第二行）。
       * 路径动辄上百字符，塞成一列会把别的列挤到没法看，所以统一挪到主行下面整行显示。
       */
      subCell: { padding: '0 6px 7px', verticalAlign: 'top' },
      subLine: {
        display: 'flex',
        flexWrap: 'wrap',
        columnGap: 14,
        rowGap: 2,
        fontSize: 11.5,
        lineHeight: 1.55,
      },
      subItem: { display: 'inline-flex', alignItems: 'baseline', gap: 5, maxWidth: '100%', minWidth: 0 },
      subLabel: { opacity: 0.5, fontSize: 11, whiteSpace: 'nowrap' },
    }

    const VERDICT = {
      ok: { text: '正常', border: 'rgba(60,160,90,.5)', bg: 'rgba(60,160,90,.12)', fg: '#2e7d4f' },
      dangling: { text: '悬空·可补', border: 'rgba(217,83,79,.55)', bg: 'rgba(217,83,79,.12)', fg: '#c0392b' },
      'runtime-only': { text: '仅运行时', border: 'rgba(200,150,40,.55)', bg: 'rgba(200,150,40,.12)', fg: '#9a6a00' },
      missing: { text: '缺定义', border: 'rgba(120,120,120,.5)', bg: 'rgba(120,120,120,.12)', fg: '#666' },
      ignored: { text: '已忽略', border: 'rgba(120,120,120,.4)', bg: 'rgba(120,120,120,.08)', fg: '#888' },
    }
    const Chip = (v, extra) => {
      const c = VERDICT[v] || VERDICT.missing
      return h('span', { style: extra ? Object.assign({}, S.chip(c), extra) : S.chip(c) }, c.text)
    }
    const time = (ms) => (ms ? new Date(ms).toLocaleString('zh-CN', { hour12: false }) : '—')
    const short = (p, n) => {
      const s = String(p || '')
      return s.length > (n || 60) ? '…' + s.slice(-(n || 60)) : s
    }
    /** 只取文件名（浏览器里没有 node:path，主行只放名字、全路径放副行）。 */
    const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '')

    /**
     * 供应商显示名 → 跟「设置 → 模型」页对应。
     * DSH 模型页里内置供应商用的是固定中文名，不是内部 id；自定义供应商用的是配置里的
     * displayName（如「某供应商」），没有 displayName 才回落到 id。这里照同样的口径，
     * 免得面板上冒出一堆 `deepseek-account` / `acme` 这种机器名，跟设置页对不上。
     */
    const PROVIDER_LABEL = {
      'deepseek-account': 'DeepSeek 账号',
      'deepseek-official': 'DeepSeek 官方 API',
    }
    /**
     * 把内部 provider id 转成设置页里的名字。
     * @param {string} id 内部 id（如 `acme`、`deepseek-account`）
     * @param {object} meta 该 provider 的元信息（可选，含 displayName）
     * @returns {string} 显示名；拿不到就原样返回 id
     */
    const providerLabel = (id, meta) => {
      const k = String(id || '')
      if (PROVIDER_LABEL[k]) return PROVIDER_LABEL[k]
      const dn = meta && String(meta.displayName || '').trim()
      return dn || k
    }
    /**
     * 从「已定义的 provider」里按 id 找元信息，拿它的 displayName。
     * 面板多处要"id → 显示名"，统一走这里；找不到返回 null。
     * 注意：/overview 的 providers（allDefs）不含 displayName，displayName 在 profiles[].providers 里，
     * 所以两层都翻一遍，优先拿带 displayName 的那份。
     */
    const metaOf = (overview, id) => {
      // 先翻 profiles[].providers（带 displayName）
      for (const prof of arr(overview && overview.profiles)) {
        for (const p of arr(prof && prof.providers)) {
          if (p && p.name === id) return p
        }
      }
      // 再翻 providers（allDefs，无 displayName，但有 baseURL/apiKeyEnv）
      for (const p of arr(overview && overview.providers)) {
        if (p && p.name === id) return p
      }
      return null
    }

    /**
     * 路径：目录淡、文件名重、行号淡，允许折行。
     * 只在副行里用 —— 独占一行才能既显示全路径又不挤别人（表格里一列塞路径会把整行压扁）。
     */
    const PathText = (p, line) => {
      const s = String(p || '')
      if (!s) return h('span', { style: S.dim }, '—')
      const cut = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'))
      const dir = cut >= 0 ? s.slice(0, cut + 1) : ''
      const base = cut >= 0 ? s.slice(cut + 1) : s
      return h(
        'span',
        { style: Object.assign({}, S.code, { wordBreak: 'break-all' }), title: s + (line ? ':' + line : '') },
        dir ? h('span', { style: { opacity: 0.5 } }, dir) : null,
        h('span', { style: { fontWeight: 600, opacity: 0.95 } }, base),
        line ? h('span', { style: { opacity: 0.5 } }, ':' + line) : null,
      )
    }

    /** 副行里的一项：淡色小标签 + 内容。 */
    const SubItem = (label, node, key) =>
      h('span', { key, style: S.subItem }, h('span', { style: S.subLabel }, label), node)
    const Btn = (props) =>
      h('button', {
        onClick: props.onClick,
        disabled: props.disabled,
        style: Object.assign({}, props.main ? S.btnMain : props.mini ? S.btnMini : S.btn, props.disabled ? { opacity: 0.5, cursor: 'default' } : null),
        title: props.title || '',
      }, props.children)

    /**
     * 极简表格。
     *
     * `sub(row)` 是给长内容留的**副行**：返回节点时，该行下面会多一条整行（colSpan 全宽），
     * 主行则去掉底边框，视觉上两行是一组。用来放路径这类「短不了、塞进列里又挤死别人」的内容。
     * 不传 sub 时行为与普通表格完全一致。
     */
    function Table(props) {
      const { cols, rows, empty } = props
      const cs = arr(cols)
      const list = arr(rows)
      if (!list.length) return h('div', { style: S.dim }, empty || '（空）')

      /** 单元格渲染：单格出错只影响这一格，不连累整表。 */
      const cell = (c, r) => {
        try {
          return c.render ? c.render(r) : r[c.key]
        } catch (e) {
          return h('span', { style: S.dim }, '（渲染失败：' + String((e && e.message) || e) + '）')
        }
      }

      // 展开成 [主行, 副行, 主行, 副行…]；副行渲染失败就当作没有，主行照常显示
      const body = []
      list.forEach((r, ri) => {
        let subNode = null
        if (typeof props.sub === 'function') {
          try { subNode = props.sub(r) } catch { subNode = null }
        }
        body.push(h('tr', { key: 'r' + ri }, cs.map((c, ci) => h('td', {
          key: ci,
          style: Object.assign({}, S.td, c.style || {}, subNode ? { borderBottom: 'none', paddingBottom: 1 } : null),
        }, cell(c, r)))))
        if (subNode) {
          body.push(h('tr', { key: 's' + ri }, h('td', {
            colSpan: cs.length,
            style: Object.assign({}, S.td, S.subCell),
          }, subNode)))
        }
      })

      return h('div', { style: { overflowX: 'auto' } },
        h('table', { style: S.table },
          h('thead', null, h('tr', null, cs.map((c, i) => h('th', { key: i, style: Object.assign({}, S.th, c.style || {}) }, c.title)))),
          h('tbody', null, body),
        ),
      )
    }

    /**
     * 可折叠区块：点击标题整行收起/展开。
     * 每个功能块套一层，收起来只留一行标题（带数量角标），一眼看清有哪些板块，
     * 不用在一整页里翻半天找"同步计划"还是"会话列表"。
     */
    function Section(props) {
      const [open, setOpen] = React.useState(props.defaultOpen !== false)
      const badge = props.badge == null ? null : h('span', { style: S.badge }, props.badge)
      return h('div', { style: { marginTop: 16 } },
        h('div', {
          onClick: () => setOpen(!open),
          style: Object.assign({}, S.sectionHead, { cursor: 'pointer' }),
          title: open ? '点击收起' : '点击展开',
        },
          h('span', { style: S.caret }, open ? '▾' : '▸'),
          h('span', { style: { flex: 1 } }, props.title),
          badge,
        ),
        open ? props.children : null,
      )
    }

    /** 复选框：偏好项都用它，样式统一。 */
    function Check(props) {
      return h('label', { style: S.label },
        h('input', {
          type: 'checkbox',
          checked: !!props.checked,
          disabled: !!props.disabled,
          onChange: (e) => { try { props.onChange(!!(e && e.target && e.target.checked)) } catch { /* 忽略 */ } },
        }),
        props.children,
      )
    }

    /**
     * 错误边界：任何子树的渲染异常都被关在这里，显示一段可复制的错误信息。
     * 没有 React.Component（极简环境/测试替身）时退化成透传，不影响加载。
     */
    function makeBoundary() {
      const Base = React && React.Component
      if (!Base) return function PassThrough(props) { return props.children }
      class Boundary extends Base {
        constructor(props) {
          super(props)
          this.state = { error: '' }
        }

        static getDerivedStateFromError(err) {
          return { error: String((err && err.message) || err) }
        }

        componentDidCatch(err) {
          // 只记控制台：页面本身已经能看到错误了
          try { console.error('[provider-status] 渲染出错', err) } catch { /* 忽略 */ }
        }

        render() {
          if (this.state.error) {
            return h('div', { style: S.wrap },
              h('div', { style: S.err },
                h('b', null, '这一页渲染出错了'), '（插件其他功能不受影响，DSH 本体也不受影响）',
                h('div', { style: Object.assign({}, S.code, { marginTop: 6 }) }, this.state.error),
                h('div', { style: Object.assign({}, S.dim, { marginTop: 6 }) }, '可以点下面的按钮重试；如果一直失败，请把这段信息发给我。'),
              ),
              h(Btn, { onClick: () => { try { this.setState({ error: '' }) } catch { /* 忽略 */ } } }, '重试'),
            )
          }
          return this.props.children
        }
      }
      return Boundary
    }
    const ErrorBoundary = makeBoundary()

        // ── 实时状态面板 ────────────────────────────────────────────────────────
        // 回答分配决策要用的三个问题：
        //   ① 现在哪些渠道正被占着？（BUSY / WARM / IDLE）
        //   ② 哪个最闲、最久没用？（LRU 排序的「推荐闲置」条）
        //   ③ 每个 provider 具体在跑哪个模型、挂了哪些会话？
        //
        // 设计目标：**2 秒内扫完**。几十上百个历史会话不该淹掉「现在该用哪个」。
        // 所以默认只显示「活跃中」的会话，历史折叠成一行计数；想看细节再点开。
        //
        // ⚠ 状态口径（这些都实测过，别随便改）：
        //   BUSY = 宿主活体 running 或 会话日志/最后发消息在 2 分钟内
        //   WARM = 在活跃窗口内（默认 20 分钟）
        //   IDLE = 以上都没有 —— 推荐分配
        //   投影缓存的 mtime 和 turnOpen **不参与判定**（都会产生假阳性）。
        //
        // ⚠ 轮询：页面切到后台（document.hidden）就暂停，回前台立刻补一次 ——
        //   不然 3 秒一次的轮询会在你切走时白白吃 CPU。
        //
        // 这段代码原本独立成 lib/status-client.js，但 DSH 的客户端模块系统只自动加载
        // lib/client.js 一个入口，独立 chunk 要额外构建步骤 —— 所以直接内联在这里。
        const STATUS_ENDPOINT = '/dsh-provider-status'
        const STATUS_TIMEOUT_MS = 20000
    
        const statusGet = (path) => {
          let ctrl = null
          let timer = null
          const o = { cache: 'no-store' }
          try {
            if (typeof AbortController !== 'undefined') {
              ctrl = new AbortController()
              o.signal = ctrl.signal
              timer = setTimeout(() => { try { ctrl.abort() } catch { /* 忽略 */ } }, STATUS_TIMEOUT_MS)
            }
          } catch { ctrl = null }
          const done = () => { if (timer) { clearTimeout(timer); timer = null } }
          return fetch(STATUS_ENDPOINT + path, o)
            .then((r) => r.json().catch(() => ({
              ok: false,
              error: r.status === 404
                ? '接口没有挂上（HTTP 404）：插件宿主半边未生效，请重启 DSH。'
                : `返回的不是 JSON（HTTP ${r.status}）`,
            })))
            .catch((e) => ({
              ok: false,
              error: e && e.name === 'AbortError' ? '请求超时' : String((e && e.message) || e),
            }))
            .then((d) => { done(); return d })
            .catch((e) => { done(); return { ok: false, error: String((e && e.message) || e) } })
        }
    
        const STATUS_STATE = {
          BUSY: { text: '占用中', border: 'rgba(217,83,79,.55)', bg: 'rgba(217,83,79,.12)', fg: '#c0392b', dot: '🔴' },
          WARM: { text: '近期活跃', border: 'rgba(200,150,40,.55)', bg: 'rgba(200,150,40,.12)', fg: '#9a6a00', dot: '🟡' },
          IDLE: { text: '闲置', border: 'rgba(60,160,90,.5)', bg: 'rgba(60,160,90,.12)', fg: '#2e7d4f', dot: '🟢' },
          INVALID: { text: '不可用', border: 'rgba(120,120,120,.5)', bg: 'rgba(120,120,120,.12)', fg: '#666', dot: '⚪' },
        }
    
        const SS = {
          row: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 },
          card: {
            border: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.1))',
            borderRadius: 10, padding: '10px 12px', marginBottom: 10,
            background: 'var(--dsw-alias-bg-layer-1, rgba(255,255,255,.6))',
          },
          dim: { opacity: 0.62, fontSize: 12 },
          mono: { fontFamily: 'var(--dsw-font-mono, ui-monospace, Consolas, monospace)', fontSize: 11.5 },
          chip: (c) => ({
            display: 'inline-block', padding: '0 7px', borderRadius: 999, fontSize: 11, lineHeight: '18px',
            border: '1px solid ' + c.border, background: c.bg, color: c.fg, whiteSpace: 'nowrap',
          }),
          table: { width: '100%', borderCollapse: 'collapse', fontSize: 12 },
          th: {
            textAlign: 'left', fontWeight: 600, opacity: 0.75, padding: '5px 6px',
            borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.12))', whiteSpace: 'nowrap',
          },
          td: { padding: '4px 6px', borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.06))', verticalAlign: 'top' },
        }
    
        /** 相对时间：3 秒前 / 12 分钟前 / 2 小时前 / 3 天前 */
        const statusAgo = (ms) => {
          if (!ms) return '—'
          const d = Math.max(0, Date.now() - Number(ms))
          const s = Math.round(d / 1000)
          if (s < 60) return s + ' 秒前'
          const m = Math.round(s / 60)
          if (m < 60) return m + ' 分钟前'
          const hh = Math.round(m / 60)
          if (hh < 24) return hh + ' 小时前'
          return Math.round(hh / 24) + ' 天前'
        }
    
        /** 冷却时长（闲置了多久） */
        const statusIdleText = (p) => {
          if (p.idleDurationMs === null || p.idleDurationMs === undefined) return '从未占用'
          const m = Math.round(p.idleDurationMs / 60000)
          if (m < 60) return '闲置 ' + m + 'm'
          const hh = Math.round(m / 60)
          if (hh < 48) return '闲置 ' + hh + 'h'
          return '闲置 ' + Math.round(hh / 24) + 'd'
        }
    
        const StatusBtn = (props) => h('button', {
          onClick: props.onClick,
          disabled: props.disabled,
          title: props.title || '',
          style: Object.assign({}, props.main ? S.btnMain : props.mini ? S.btnMini : S.btn,
            props.disabled ? { opacity: 0.5, cursor: 'default' } : null),
        }, props.children)
    
        /**
         * 状态标签的**纯逻辑**：状态名 → {文字, 颜色, 圆点}。
         *
         * 单独抽出来是为了能直接测 —— 早先 StatusChip 直接把 React 的 props
         * 当状态名查表，而 props 永远是对象，于是查不到、一律落到
         * INVALID（「不可用」），真机上 40 个渠道的状态灯全是灰的。
         * 抽成纯函数后，这个坑在单测里就能钉住。
         *
         * @param {any} stateOrProps 状态名，或带 state 字段的 props
         * @returns {{text:string, border:string, bg:string, fg:string, dot:string}}
         */
        const statusChipOf = (stateOrProps) => {
          const state = stateOrProps && typeof stateOrProps === 'object'
            ? stateOrProps.state
            : stateOrProps
          return STATUS_STATE[state] || STATUS_STATE.INVALID
        }

        // React 组件收到的永远是 props 对象，所以 state 要从 props.state 取。
        const StatusChip = (props) => {
          const c = statusChipOf(props)
          return h('span', { style: SS.chip(c) }, c.dot + ' ' + c.text)
        }
    
        /**
         * 状态面板主体。
         *
         * @param {object} props
         * @param {function} [props.onOpenSession] (sessionId) => void  跳到某个会话
         * @param {function} [props.onSelectModel]  ({providerId, modelId}) => void  选模型
         */
        function StatusPanel(props) {
          const [snap, setSnap] = React.useState(null)
          const [err, setErr] = React.useState('')
          const [busy, setBusy] = React.useState(false)
          const [auto, setAuto] = React.useState(true)
          const [warm, setWarm] = React.useState(20) // 分钟
          const [filter, setFilter] = React.useState('all') // all | idle | busy | warm
          const [group, setGroup] = React.useState('all')
          const [query, setQuery] = React.useState('')
          const [view, setView] = React.useState('cards') // cards | table
          const [expanded, setExpanded] = React.useState({})
    
          const load = React.useCallback(() => {
            setBusy(true)
            return statusGet('/status?warmWindowMs=' + (warm * 60000)).then((d) => {
              setBusy(false)
              if (!d || d.ok === false) { setErr((d && d.error) || '读不到状态'); return null }
              setSnap(d)
              setErr('')
              return d
            })
          }, [warm])
    
          // 轮询：页面隐藏时暂停，回前台立刻补一次
          React.useEffect(() => {
            let timer = null
            let stopped = false
            const tick = () => {
              if (stopped) return
              const hidden = typeof document !== 'undefined' && document.hidden
              if (auto && !hidden) load()
              if (auto) timer = setTimeout(tick, 3000)
            }
            load()
            timer = setTimeout(tick, 3000)
            const onVisible = () => { if (auto && !document.hidden) load() }
            if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
            return () => {
              stopped = true
              if (timer) clearTimeout(timer)
              if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
            }
          }, [auto, load])
    
          const providers = arr(snap && snap.providers)
          const summary = (snap && snap.summary) || {}

          // ── 筛选 ────────────────────────────────────────────────────────────
          // 「内置目录里的厂商」（anthropic / azure / bedrock…，你一个都没配）默认折叠。
          // 否则几十个没配的厂商会把真正能用的渠道淹掉。
          const [showDormant, setShowDormantState] = React.useState(() => {
            try { return localStorage.getItem('dsh-provider-status:showDormant') === '1' } catch { return false }
          })
          const setShowDormant = (v) => {
            try { localStorage.setItem('dsh-provider-status:showDormant', v ? '1' : '0') } catch { /* 忽略 */ }
            setShowDormantState(v)
          }
          const scoped = showDormant ? providers : providers.filter((p) => !p.dormant)
          const groups = (() => {
            const m = new Map()
            for (const p of scoped) {
              const g = p.groupPrefix || p.providerId
              if (!m.has(g)) m.set(g, 0)
              m.set(g, m.get(g) + 1)
            }
            return [...m.entries()].sort((a, b) => b[1] - a[1])
          })()

          const q = String(query || '').trim().toLowerCase()
          const visible = scoped.filter((p) => {
            if (filter === 'idle' && p.state !== 'IDLE') return false
            if (filter === 'busy' && p.state !== 'BUSY') return false
            if (filter === 'warm' && p.state !== 'WARM') return false
            if (group !== 'all' && (p.groupPrefix || p.providerId) !== group) return false
            if (q) {
              const hay = (p.providerId + ' ' + (p.displayName || '') + ' ' +
                p.models.map((m) => m.modelId).join(' ')).toLowerCase()
              if (!hay.includes(q)) return false
            }
            return true
          })
    
          // ── 推荐闲置（LRU：最久未用的排最前，从未用过的最前） ────────────────
          // 只推**当前配置里确实存在**的渠道 —— 配置删掉的 provider 推了也选不了
          const idlePicks = scoped.filter((p) => p.state === 'IDLE' && p.configured).slice(0, 8)
    
          const jump = (sessionId) => {
            try { if (props.onOpenSession) props.onOpenSession(sessionId) } catch { /* 忽略 */ }
          }
          const pick = (p, m) => {
            try { if (props.onSelectModel) props.onSelectModel({ providerId: p.providerId, modelId: m.modelId }) } catch { /* 忽略 */ }
          }
    
          /** 一个活跃会话行 */
          const SessionRow = (s) => h('div', {
            key: s.sessionId,
            style: { display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap', padding: '2px 0', fontSize: 12 },
          },
            h('span', { style: { fontWeight: 600, fontSize: 11 } },
              s.isStreaming ? '▶ 运行中' : s.state === 'BUSY' ? '▶ 占用' : '● 活跃'),
            s.isSubagent ? h('span', { style: SS.chip({ border: 'rgba(120,120,120,.4)', bg: 'rgba(120,120,120,.08)', fg: '#888' }) }, '[子]') : null,
            h('span', {
              style: { cursor: props.onOpenSession ? 'pointer' : 'default' },
              onClick: () => jump(s.sessionId),
              title: '跳到这个会话',
            }, s.title || '(无标题)'),
            s.awaitingInput ? h('span', { style: SS.dim }, '（等审批/等回答）') : null,
            h('span', { style: SS.dim }, statusAgo(s.lastActiveAt)),
          )
    
          /** 一个 provider 卡片 */
          const ProviderCard = (p) => {
            const c = STATUS_STATE[p.state] || STATUS_STATE.INVALID
            const isOpen = !!expanded[p.providerId]
            const activeModels = p.models.filter((m) => m.busyCount || m.warmCount)
            const shown = isOpen ? p.models : activeModels
            return h('div', { style: Object.assign({}, SS.card, { borderLeft: '3px solid ' + c.fg, opacity: p.dormant ? 0.55 : 1 }) },
              h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' } },
                h('span', { style: { fontWeight: 700, fontSize: 13 } }, p.providerId),
                p.displayName && p.displayName !== p.providerId
                  ? h('span', { style: SS.dim }, p.displayName) : null,
                h(StatusChip, { state: p.state }),
                p.dormant
                  ? h('span', { style: SS.chip({ border: 'rgba(120,120,120,.4)', bg: 'rgba(120,120,120,.08)', fg: '#888' }) }, '未配置')
                  : null,
                p.stale
                  ? h('span', { style: SS.chip({ border: 'rgba(217,83,79,.5)', bg: 'rgba(217,83,79,.1)', fg: '#d9534f' }) }, '配置已删除')
                  : null,
                p.busyCount >= 2
                  ? h('span', { style: { color: '#c0392b', fontWeight: 700, fontSize: 12 } }, p.busyCount + ' 并发冲突⚠')
                  : null,
                h('span', { style: { flex: 1 } }),
                h('span', { style: SS.dim }, statusIdleText(p)),
                p.state === 'IDLE' && p.configured
                  ? h(StatusBtn, { mini: true, onClick: () => pick(p, p.models[0] || { modelId: '' }), title: '把这个渠道选为当前会话的模型' }, '选用')
                  : null,
                h(StatusBtn, {
                  mini: true,
                  onClick: () => setExpanded(Object.assign({}, expanded, { [p.providerId]: !isOpen })),
                }, isOpen ? '收起' : (activeModels.length ? '展开' : '详情')),
              ),
              // 模型槽位
              shown.length ? shown.map((m) => h('div', {
                key: m.modelId,
                style: { marginTop: 6, paddingLeft: 8, borderLeft: '1px dashed var(--dsw-alias-border-l1, rgba(0,0,0,.1))' },
              },
                h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' } },
                  h('span', { style: SS.mono }, m.modelId),
                  m.busyCount ? h('span', { style: { color: '#c0392b', fontWeight: 600, fontSize: 11 } }, '占用 ' + m.busyCount) : null,
                  m.warmCount ? h('span', { style: { color: '#9a6a00', fontWeight: 600, fontSize: 11 } }, '活跃 ' + m.warmCount) : null,
                  m.historyCount ? h('span', { style: SS.dim }, '历史 ' + m.historyCount) : null,
                  m.declaredOnly ? h('span', { style: SS.dim }, '（配置里有，未用过）') : null,
                  h('span', { style: { flex: 1 } }),
                  m.declaredOnly || p.configured
                    ? h(StatusBtn, { mini: true, onClick: () => pick(p, m), title: '选这个模型' }, '选用')
                    : null,
                ),
                arr(m.busySessions).map((s) => h(SessionRow, { key: s.sessionId, ...s })),
                arr(m.warmSessions).map((s) => h(SessionRow, { key: s.sessionId, ...s })),
              )) : h('div', { style: SS.dim }, '（这个渠道没有活动中的会话）'),
              // 折叠时给历史会话一个出口
              !isOpen && activeModels.length === 0 && p.models.length
                ? h('div', { style: SS.dim }, '共 ' + p.models.length + ' 个模型，点击「详情」查看')
                : null,
            )
          }
    
          /** 紧凑表格视图：一行一个 provider，一屏扫完 20+ 个节点 */
          const TableView = () => {
            const cols = ['Provider', '状态', '活跃模型', '占用', '冷却', '']
            return h('table', { style: SS.table },
              h('thead', null, h('tr', null, cols.map((c) => h('th', { style: SS.th }, c)))),
              h('tbody', null, visible.map((p) => {
                const active = p.models.filter((m) => m.busyCount || m.warmCount)
                return h('tr', { key: p.providerId },
                  h('td', null,
                    h('div', { style: { fontWeight: 600 } }, p.providerId),
                    p.displayName && p.displayName !== p.providerId ? h('div', { style: SS.dim }, p.displayName) : null,
                  ),
                  h('td', null, h(StatusChip, { state: p.state })),
                  h('td', null, active.length
                    ? active.map((m) => h('div', { style: SS.mono }, m.modelId))
                    : h('span', { style: SS.dim }, '—')),
                  h('td', null, p.busyCount
                    ? h('span', { style: { color: '#c0392b', fontWeight: 600 } }, String(p.busyCount))
                    : h('span', { style: SS.dim }, '0')),
                  h('td', null, h('span', { style: SS.dim }, statusIdleText(p))),
                  h('td', null, p.state === 'IDLE'
                    ? h(StatusBtn, { mini: true, onClick: () => pick(p, p.models[0] || { modelId: '' }) }, '选用')
                    : null),
                )
              })),
            )
          }
    
          return h('div', { style: { padding: '2px 0 10px' } },
            // ── 工具栏 ────────────────────────────────────────────────────────
            h('div', { style: SS.row },
              h(StatusBtn, { onClick: load, disabled: busy }, busy ? '读取中…' : '立即刷新'),
              h(StatusBtn, {
                main: auto,
                onClick: () => setAuto(!auto),
                title: '每 3 秒自动刷新；页面切到后台会自动暂停',
              }, auto ? '自动刷新 ● 3s' : '自动刷新 ○'),
              h('span', { style: { flex: 1 } }),
              h('span', { style: SS.dim },
                snap ? ('更新于 ' + new Date(snap.generatedAt).toLocaleTimeString('zh-CN', { hour12: false })) : ''),
            ),
    
            err ? h('div', { style: { borderLeft: '3px solid #d9534f', padding: '6px 10px', margin: '8px 0', background: 'rgba(217,83,79,.08)', borderRadius: 6, fontSize: 12 } }, err) : null,
    
            // ── 概要数字 ──────────────────────────────────────────────────────
            h('div', { style: Object.assign({}, SS.card, { display: 'flex', gap: 18, flexWrap: 'wrap', alignItems: 'center' }) },
              h('span', null, '渠道 ', h('b', null, summary.configuredProviders == null ? (summary.totalProviders == null ? '—' : summary.totalProviders) : summary.configuredProviders)),
              h('span', { style: { color: '#2e7d4f', fontWeight: 600 } }, '闲置 ', h('b', null, summary.idleCount == null ? '—' : summary.idleCount)),
              h('span', { style: { color: '#9a6a00', fontWeight: 600 } }, '近期活跃 ', h('b', null, summary.warmCount == null ? '—' : summary.warmCount)),
              h('span', { style: { color: '#c0392b', fontWeight: 600 } }, '占用中 ', h('b', null, summary.busyCount == null ? '—' : summary.busyCount)),
              summary.conflictCount
                ? h('span', { style: { color: '#c0392b', fontWeight: 700 } }, '并发冲突 ', h('b', null, summary.conflictCount))
                : null,
              h('span', { style: SS.dim }, '会话 ', h('b', null, summary.totalSessions == null ? '—' : summary.totalSessions)),
              summary.dormantProviders
                ? h(StatusBtn, {
                    mini: true,
                    onClick: () => setShowDormant(!showDormant),
                    title: '内置目录里你还没配的厂商（默认折叠）',
                  }, showDormant ? '隐藏未配置厂商' : '显示未配置厂商 (' + summary.dormantProviders + ')')
                : null,
            ),
    
            // ── 推荐闲置（LRU） ───────────────────────────────────────────────
            idlePicks.length ? h('div', { style: Object.assign({}, SS.card, { borderLeft: '3px solid #2e7d4f' }) },
              h('div', { style: { fontWeight: 700, fontSize: 13, marginBottom: 6 } }, '⚡ 推荐闲置渠道（最久未用优先）'),
              h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                idlePicks.map((p) => h('div', {
                  key: p.providerId,
                  style: {
                    display: 'inline-flex', gap: 6, alignItems: 'baseline', flexWrap: 'wrap',
                    border: '1px solid rgba(60,160,90,.4)', background: 'rgba(60,160,90,.08)',
                    borderRadius: 999, padding: '2px 10px', fontSize: 12,
                  },
                },
                  h('span', { style: { fontWeight: 700 } }, '🟢 ' + p.providerId),
                  h('span', { style: SS.dim }, statusIdleText(p)),
                  h(StatusBtn, {
                    mini: true,
                    onClick: () => pick(p, p.models[0] || { modelId: '' }),
                    title: '选为当前会话的模型',
                  }, '选用'),
                )),
              ),
            ) : null,
    
            // ── 筛选栏 ────────────────────────────────────────────────────────
            h('div', { style: Object.assign({}, SS.card, { display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }) },
              h('span', { style: { fontWeight: 600, fontSize: 12 } }, '状态'),
              h('div', { style: { display: 'flex', gap: 4 } },
                [['all', '全部 ' + scoped.length], ['idle', '闲置 ' + (summary.idleCount || 0)],
                 ['warm', '活跃 ' + (summary.warmCount || 0)], ['busy', '占用 ' + (summary.busyCount || 0)]].map(([k, label]) =>
                  h(StatusBtn, {
                    key: k,
                    main: filter === k,
                    onClick: () => setFilter(k),
                  }, label)),
              ),
              h('span', { style: { fontWeight: 600, fontSize: 12 } }, '分组'),
              h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap' } },
                h(StatusBtn, { key: 'allg', main: group === 'all', onClick: () => setGroup('all') }, '全部'),
                groups.filter(([, n]) => n >= 2).map(([g, n]) =>
                  h(StatusBtn, { key: g, main: group === g, onClick: () => setGroup(g) }, g + '* (' + n + ')')),
              ),
              h('span', { style: { fontWeight: 600, fontSize: 12 } }, '窗口'),
              h('select', {
                value: String(warm),
                onChange: (e) => setWarm(Number((e && e.target && e.target.value) || 20)),
                style: Object.assign({}, S.btn, { padding: '3px 6px' }),
              },
                [5, 15, 20, 30, 60].map((m) => h('option', { key: m, value: String(m) }, m + ' 分钟')),
              ),
              h('input', {
                value: query,
                placeholder: '搜索 provider / 模型…',
                onChange: (e) => setQuery((e && e.target && e.target.value) || ''),
                style: Object.assign({}, S.btn, { padding: '3px 8px', minWidth: 160, cursor: 'text' }),
              }),
              h('span', { style: { flex: 1 } }),
              h(StatusBtn, { key: 'cards', main: view === 'cards', onClick: () => setView('cards') }, '卡片'),
              h(StatusBtn, { key: 'table', main: view === 'table', onClick: () => setView('table') }, '表格'),
            ),
    
            // ── 主体 ──────────────────────────────────────────────────────────
            !snap && !err ? h('div', { style: SS.dim }, '正在读取…') : null,
            snap && !visible.length ? h('div', { style: SS.dim }, '没有符合筛选条件的渠道') : null,
            view === 'table' ? h(TableView, null) : null,
            view === 'cards'
              ? h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 10 } },
                  visible.map((p) => h(ProviderCard, { key: p.providerId, ...p })))
              : null,
    
            h('div', { style: { marginTop: 14, fontSize: 11.5, opacity: 0.62 } },
              '状态口径：宿主活体 running / 会话日志 mtime（只追加）/ 最后发消息时间。' +
              '投影缓存 mtime 与 turnOpen 不参与判定（都会误报占用）。'),
          )
        }
    

    /**
     * ══════════════════════════════════════════════════════════════════════
     * ⭐ 累计用量统计
     * ══════════════════════════════════════════════════════════════════════
     *
     * 口径（与 lib/usage.js 严格一致）：
     *   · token 按 (provider, model) 精确分桶：uncached / cacheRead / cacheWrite / output
     *   · peak / off 是**计价时段**（高峰/非高峰），两套桶都计入，不是两种 token
     *   · 请求数只在「当天只有一个 provider（或模型）」时明确归属；
     *     多路由的日子标 requestsPartial，**不猜分摊比例**
     *   · 没有 provider/model 细分的会话**不补算**，单列 uncoveredActive
     *
     * 下面的纯函数（usageFmtNum / usageShare / usageRangeLabel）单独导出，
     * 好让契约测试能直接钉住数字格式，不靠真机肉眼。
     */
    const USAGE_RANGES_UI = [
      { key: 'today', label: '今天' },
      { key: '7d', label: '近 7 天' },
      { key: '30d', label: '近 30 天' },
      { key: 'all', label: '全部' },
    ]

    /** token 数缩写：1234 → 1.2K，12345678 → 12.35M（精确值放 title 里） */
    const usageFmtNum = (n) => {
      const v = Number(n) || 0
      const abs = Math.abs(v)
      if (abs < 1000) return String(v)
      if (abs < 1e6) return (v / 1e3).toFixed(1) + 'K'
      if (abs < 1e9) return (v / 1e6).toFixed(2) + 'M'
      return (v / 1e9).toFixed(2) + 'B'
    }

    /**
     * 占比：part / whole → '50.0%'（分母为 0 时返回 '—'）
     *
     * 精度规则：≥1% 保留 1 位小数（列表里各行宽度一致），<1% 保留 2 位，
     * 再小就写 '<0.1%'，免得显示成 0.00% 看着像没用过。
     */
    const usageShare = (part, whole) => {
      const p = Number(part) || 0
      const w = Number(whole) || 0
      if (w <= 0) return '—'
      const pct = (p / w) * 100
      if (pct > 0 && pct < 0.1) return '<0.1%'
      if (pct < 1) return pct.toFixed(2) + '%'
      return pct.toFixed(1) + '%'
    }

    /** 时间窗口的中文名 */
    const usageRangeLabel = (key) => {
      const hit = USAGE_RANGES_UI.find((r) => r.key === key)
      return hit ? hit.label : '全部'
    }

    /** 用量面板主体 */
    function UsagePanel() {
      const [snap, setSnap] = React.useState(null)
      const [err, setErr] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [range, setRange] = React.useState('30d')
      const [query, setQuery] = React.useState('')
      const [expanded, setExpanded] = React.useState({})

      const load = React.useCallback(() => {
        setBusy(true)
        return statusGet('/usage?range=' + encodeURIComponent(range)).then((d) => {
          setBusy(false)
          if (!d || d.ok === false) { setErr((d && d.error) || '读不到用量'); return null }
          setSnap(d)
          setErr('')
          return d
        })
      }, [range])

      React.useEffect(() => { load() }, [load])

      const providers = arr(snap && snap.providers)
      const summary = (snap && snap.summary) || {}
      const q = String(query || '').trim().toLowerCase()
      const visible = providers.filter((p) => {
        if (!q) return true
        const hay = (p.providerId + ' ' + arr(p.models).map((m) => m.modelId).join(' ')).toLowerCase()
        return hay.includes(q)
      })
      const grand = Number(summary.attributedTokens) || 0

      /** 一个 token 桶的彩色标签 */
      const BucketChips = (t) => {
        const b = t || {}
        const defs = [
          ['uncached', '未缓存', 'rgba(64,120,255,.5)', 'rgba(64,120,255,.12)', '#3a6fd8'],
          ['cacheRead', '缓存读', 'rgba(60,160,90,.5)', 'rgba(60,160,90,.12)', '#2e7d4f'],
          ['cacheWrite', '缓存写', 'rgba(200,150,40,.5)', 'rgba(200,150,40,.12)', '#9a6a00'],
          ['output', '输出', 'rgba(150,90,200,.5)', 'rgba(150,90,200,.12)', '#7d4fa8'],
        ]
        return h('span', { style: { display: 'inline-flex', gap: 5, flexWrap: 'wrap' } },
          defs.map(([k, label, border, bg, fg]) => {
            const v = Number(b[k]) || 0
            if (!v) return null
            return h('span', {
              key: k,
              title: label + ' ' + v.toLocaleString('zh-CN') + ' token',
              style: SS.chip({ border, bg, fg }),
            }, label + ' ' + usageFmtNum(v))
          }),
        )
      }

      const ProviderRow = (p) => {
        const isOpen = !!expanded[p.providerId]
        const models = arr(p.models)
        const t = p.tokens || {}
        return h('div', { style: Object.assign({}, SS.card, { borderLeft: '3px solid var(--dsw-alias-border-accent, rgba(64,120,255,.45))' }) },
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' } },
            h('span', { style: { fontWeight: 700, fontSize: 13 } }, p.providerId),
            h('span', { style: { fontWeight: 600, fontSize: 12 }, title: (t.total || 0).toLocaleString('zh-CN') + ' token' },
              usageFmtNum(t.total)),
            h('span', { style: SS.dim }, usageShare(t.total, grand)),
            p.requestsPartial
              ? h('span', { style: SS.chip({ border: 'rgba(200,150,40,.5)', bg: 'rgba(200,150,40,.12)', fg: '#9a6a00' }) }, '请求数不完整')
              : null,
            h('span', { style: { flex: 1 } }),
            h('span', { style: SS.dim }, p.requests ? (p.requests + ' 次请求') : ''),
            h('span', { style: SS.dim }, (Number(p.sessions) || 0) + ' 个会话'),
            h('span', { style: SS.dim }, models.length + ' 个模型'),
            h(StatusBtn, {
              mini: true,
              onClick: () => setExpanded(Object.assign({}, expanded, { [p.providerId]: !isOpen })),
            }, isOpen ? '收起' : '展开'),
          ),
          h('div', { style: { marginTop: 5 } }, BucketChips(t)),
          isOpen ? h('div', { style: { marginTop: 6, paddingLeft: 8, borderLeft: '1px dashed var(--dsw-alias-border-l1, rgba(0,0,0,.1))' } },
            models.map((m) => {
              const mt = m.tokens || {}
              return h('div', { key: m.modelId, style: { marginBottom: 8 } },
                h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' } },
                  h('span', { style: SS.mono }, m.modelId),
                  h('span', { style: { fontWeight: 600, fontSize: 12 }, title: (mt.total || 0).toLocaleString('zh-CN') + ' token' },
                    usageFmtNum(mt.total)),
                  h('span', { style: SS.dim }, usageShare(mt.total, grand)),
                  m.requestsPartial
                    ? h('span', { style: SS.chip({ border: 'rgba(200,150,40,.5)', bg: 'rgba(200,150,40,.12)', fg: '#9a6a00' }) }, '请求数不完整')
                    : (m.requests ? h('span', { style: SS.dim }, m.requests + ' 次请求') : null),
                  h('span', { style: SS.dim }, (Number(m.sessions) || 0) + ' 个会话'),
                  h('span', { style: SS.dim }, (Number(m.days) || 0) + ' 天'),
                ),
                h('div', { style: { marginTop: 3 } }, BucketChips(mt)),
              )
            }),
          ) : null,
        )
      }

      return h('div', { style: { padding: '2px 0 10px' } },
        // ── 工具栏 ────────────────────────────────────────────────────────
        h('div', { style: SS.row },
          h(StatusBtn, { onClick: load, disabled: busy }, busy ? '读取中…' : '立即刷新'),
          h('span', { style: { fontWeight: 600, fontSize: 12 } }, '时间窗口'),
          h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap' } },
            USAGE_RANGES_UI.map((r) => h(StatusBtn, {
              key: r.key,
              main: range === r.key,
              onClick: () => setRange(r.key),
            }, r.label)),
          ),
          h('input', {
            value: query,
            placeholder: '搜索 provider / 模型…',
            onChange: (e) => setQuery((e && e.target && e.target.value) || ''),
            style: Object.assign({}, S.btn, { padding: '3px 8px', minWidth: 160, cursor: 'text' }),
          }),
          h('span', { style: { flex: 1 } }),
          h('span', { style: SS.dim }, snap ? usageRangeLabel(snap.range) : ''),
        ),

        err ? h('div', { style: { borderLeft: '3px solid #d9534f', padding: '6px 10px', margin: '8px 0', background: 'rgba(217,83,79,.08)', borderRadius: 6, fontSize: 12 } }, err) : null,

        // ── 概要 ──────────────────────────────────────────────────────────
        snap ? h('div', { style: Object.assign({}, SS.card, {}) },
          h('div', { style: { display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 12, rowGap: 3 } },
            h('span', null, '窗口 ', h('b', null, usageRangeLabel(snap.range))),
            h('span', null, 'Token ', h('b', null, usageFmtNum(summary.attributedTokens))),
            h('span', null, '请求 ', h('b', null, String(summary.totalRequests || 0))),
            h('span', null, 'Provider ', h('b', null, String(summary.providerCount || 0))),
            h('span', null, '模型 ', h('b', null, String(summary.modelCount || 0))),
            h('span', null, '窗口内会话 ', h('b', null, String(summary.activeSessions || 0)),
              '（有细分 ' + String(summary.coveredSessions || 0) + '，全部 ' + String(summary.totalSessions || 0) + '）'),
            summary.uncoveredActive
              ? h('span', { style: { color: '#9a6a00', fontWeight: 600 } },
                h('b', null, String(summary.uncoveredActive)), ' 个会话无 provider/model 细分（未补算）')
              : null,
          ),
          summary.attributedTokens !== undefined && summary.totalTokens !== undefined
            && summary.attributedTokens < summary.totalTokens
            ? h('div', { style: { marginTop: 5, fontSize: 11.5, opacity: 0.62 } },
              '已归属 ' + usageFmtNum(summary.attributedTokens) + ' / 总计 ' + usageFmtNum(summary.totalTokens) +
              ' token（差额来自没有 provider/model 细分的会话，不按当前模型补算）')
            : null,
        ) : null,

        !snap && !err ? h('div', { style: SS.dim }, '正在读取…') : null,
        snap && !visible.length ? h('div', { style: SS.dim }, '这个窗口里没有用量数据') : null,

        visible.map((p) => h(ProviderRow, { key: p.providerId, ...p })),

        h('div', { style: { marginTop: 14, fontSize: 11.5, opacity: 0.62 } },
          '口径：token 按 (provider, model) 精确分桶，peak/off 是计价时段、两套桶都计入。' +
          '请求数只在当天只有一个 provider（或模型）时明确归属，多路由的日子不硬分摊。' +
          '没有细分的会话不补算。'),
      )
    }

    function PanelInner(props) {
      // 宿主上下文：跳会话 / 切模型要用（uiWorkspace / remote.session.selectModel）
      const ctx = (props && props.ctx) || null
      const [overview, setOverview] = React.useState(null)
      const [sessions, setSessions] = React.useState(null)
      const [refs, setRefs] = React.useState(null)
      const [plan, setPlan] = React.useState(null)
      const [receipts, setReceipts] = React.useState(null)
      const [st, setSt] = React.useState(null) // 偏好 / 已忽略 / 历史
      const [busy, setBusy] = React.useState('')
      const [err, setErr] = React.useState('')
      // ⭐ 换供应商（/rewrite）的临时状态：面板上改一处，同步到所有写着它的地方
      const [rw, setRw] = React.useState({ from: '', to: '', model: '', plan: null, receipts: null })
      // ⭐ 单条更换：正在改哪一行（key = file#line）+ 选好的目标
      const [rwRow, setRwRow] = React.useState(null)
      // ⭐ 视图切换：'status' = 实时占用状态（默认），'audit' = 原来的引用审计
      const [tab, setTab] = React.useState('status')

      const prefs = (st && st.prefs) || (overview && overview.prefs) || {}

      const loadState = React.useCallback(() => {
        return jget('/state').then((d) => {
          if (!d || d.ok === false) return
          setSt(d)
        })
      }, [])

      const loadOverview = React.useCallback(() => {
        setBusy('overview'); setErr('')
        return jget('/overview').then((d) => {
          setBusy('')
          if (!d || d.ok === false) { setErr((d && d.error) || '读不到配置'); return null }
          setOverview(d)
          if (d.warning) setErr(d.warning)
          return d // 返回给调用方，省掉一次额外请求
        })
      }, [])

      const scanSessions = () => {
        setBusy('sessions'); setErr('')
        jget('/sessions?limit=200').then((d) => {
          setBusy('')
          if (!d || d.ok === false) { setErr((d && d.error) || '扫描会话失败'); return }
          setSessions(d)
        })
      }

      const scanRefs = () => {
        setBusy('refs'); setErr('')
        jget('/refs').then((d) => {
          setBusy('')
          if (!d || d.ok === false) { setErr((d && d.error) || '扫描引用失败'); return }
          setRefs(d)
          setPlan(d.plan || { actions: [], blocked: [] })
          setReceipts(null)
          if (d.warning) setErr(d.warning)
        })
      }

      const dryRun = () => {
        setBusy('plan'); setErr('')
        jpost('/sync', { apply: false }).then((d) => {
          setBusy('')
          if (!d || d.ok === false) { setErr((d && d.error) || '预演失败'); return }
          setPlan(d.plan || { actions: [], blocked: [] })
          setReceipts(null)
        })
      }

      const applyNow = () => {
        const n = plan && Array.isArray(plan.actions) ? plan.actions.length : 0
        if (!n) return
        if (typeof window !== 'undefined' && window.confirm) {
          const lines = arr(plan.actions).map((a) => `· ${a.profile} ← +${arr(a.add).map((x) => x.name).join(', ')}`).join('\n')
          if (!window.confirm(`要写入下面这些 profile 的 cordis.patch.yml 吗？（写前会自动备份）\n\n${lines}\n\n改完需要重启 DSH 才生效。`)) return
        }
        setBusy('apply'); setErr('')
        jpost('/sync', { apply: true }).then((d) => {
          setBusy('')
          if (!d || d.ok === false) { setErr((d && d.error) || '同步失败'); return }
          setReceipts(arr(d.receipts))
          setPlan({ actions: [], blocked: arr(d.plan && d.plan.blocked) })
          if (d.historyError) setErr('同步成功，但记历史失败：' + d.historyError)
          loadOverview()
          loadState()
          jget('/refs').then((r2) => { if (r2 && r2.ok !== false) { setRefs(r2); setPlan(r2.plan || { actions: [], blocked: [] }) } })
        })
      }

      /**
       * ⭐ 换供应商（本插件的主用途）：把「provider: A」在**所有写着它的地方**改成 B。
       * 和上面的「补定义」是两个方向 —— 那个是"某处引用了 A 却没有 A 的定义"，
       * 这个是"我要换一家"。改完宿主会自动把 B 的定义补进还缺它的 profile。
       */
      const rwBody = (apply) => ({
        from: String(rw.from || '').trim(),
        to: { provider: String(rw.to || '').trim(), model: String(rw.model || '').trim() },
        apply: !!apply,
      })

      const rwPreview = () => {
        const b = rwBody(false)
        if (!b.from || !b.to.provider) { setErr('先选「从哪家」和「换成谁」'); return }
        setBusy('rw-plan'); setErr('')
        jpost('/rewrite', b).then((d) => {
          setBusy('')
          if (!d || d.ok === false) { setErr((d && d.error) || '预演失败'); return }
          setRw(Object.assign({}, rw, { plan: d, receipts: null }))
        })
      }

      const rwApply = () => {
        const b = rwBody(true)
        if (!b.from || !b.to.provider) { setErr('先选「从哪家」和「换成谁」'); return }
        const n = rw.plan && arr(rw.plan.edits).length
        if (!n) { setErr('先点「预演」看看会改哪些文件'); return }
        if (typeof window !== 'undefined' && window.confirm) {
          const lines = arr(rw.plan.edits).map((e) => `· ${e.profile || '—'} ${e.from} → ${e.toProvider}（${e.file}）`).join('\n')
          if (!window.confirm(`要把下面 ${n} 处引用换成 ${b.to.provider} 吗？\n\n${lines}\n\n写前会自动备份；改完需要重启 DSH 才生效。`)) return
        }
        setBusy('rw-apply'); setErr('')
        jpost('/rewrite', b).then((d) => {
          setBusy('')
          if (!d || d.ok === false) { setErr((d && d.error) || '换供应商失败'); return }
          setRw(Object.assign({}, rw, { receipts: arr(d.receipts), plan: null }))
          if (d.backfillError) setErr('引用换好了，但补定义失败：' + d.backfillError)
          loadOverview(); loadState()
          jget('/refs').then((r2) => { if (r2 && r2.ok !== false) { setRefs(r2); setPlan(r2.plan || { actions: [], blocked: [] }) } })
        })
      }

      /**
       * ⭐ 单条更换：只把「这一处引用」换成选定的 provider，别处一行不动。
       * 后端用 only:{file,line} 精确锁定；找不到就 409，让用户重扫，绝不猜着改。
       */
      const rwRowApply = () => {
        const cur = rwRow
        if (!cur) return
        const to = String(cur.to || '').trim()
        if (!to) { setErr('先选「换成谁」'); return }
        if (to === cur.from) { setErr('和现在一样，不用换'); return }
        setBusy('rw-row'); setErr('')
        jpost('/rewrite', {
          from: cur.from,
          to: { provider: to, model: String(cur.model || '').trim() },
          apply: true,
          only: { file: cur.file, line: cur.line },
        }).then((d) => {
          setBusy('')
          if (!d || d.ok === false) { setErr((d && d.error) || '这一处没换成'); return }
          // 复用上面那张「同步结果」表：把 rewrite 收据转成它认识的形状
          setReceipts(arr(d.receipts).map((r) => ({
            profile: r.profile || '—',
            ok: r.ok,
            skipped: false,
            added: r.ok ? [r.from + ' → ' + r.toProvider] : [],
            why: r.why,
            file: r.file,
            backup: r.backup,
          })))
          setRwRow(null)
          loadOverview(); loadState()
          jget('/refs').then((r2) => { if (r2 && r2.ok !== false) { setRefs(r2); setPlan(r2.plan || { actions: [], blocked: [] }) } })
        })
      }

      /** 忽略 / 取消忽略某条引用。失败只提示，不影响列表其他部分。 */
      const toggleIgnore = (row, remove) => {
        setBusy('ignore'); setErr('')
        jpost('/ignore', { provider: row.provider, profile: row.profile, remove }).then((d) => {
          setBusy('')
          if (!d || d.ok === false) { setErr((d && d.error) || '保存忽略项失败'); return }
          loadState()
          jget('/refs').then((r2) => { if (r2 && r2.ok !== false) { setRefs(r2); setPlan(r2.plan || { actions: [], blocked: [] }) } })
        })
      }

      /** 改偏好：先本地乐观更新，再落盘；失败回滚并提示。 */
      const setPref = (key, value) => {
        const prev = st
        if (st) setSt(Object.assign({}, st, { prefs: Object.assign({}, st.prefs, { [key]: value }) }))
        jpost('/prefs', { patch: { [key]: value } }).then((d) => {
          if (!d || d.ok === false) {
            setErr((d && d.error) || '保存偏好失败')
            if (prev) setSt(prev)
            return
          }
          if (key === 'showIgnored') {
            jget('/refs').then((r2) => { if (r2 && r2.ok !== false) { setRefs(r2); setPlan(r2.plan || { actions: [], blocked: [] }) } })
          }
        })
      }

      const clearHistory = () => {
        if (typeof window !== 'undefined' && window.confirm && !window.confirm('清空同步历史？（只删本插件记录，不动任何配置文件）')) return
        setBusy('history')
        jpost('/history', { clear: true }).then((d) => {
          setBusy('')
          if (!d || d.ok === false) { setErr((d && d.error) || '清空历史失败'); return }
          loadState()
        })
      }

      // 首次进页面：读偏好 + 概览；偏好里 autoScan 为真时顺手跑一次引用扫描
      React.useEffect(() => {
        loadState()
        let alive = true
        loadOverview().then((d) => {
          if (!alive) return
          const p = (d && d.prefs) || {}
          if (p.autoScan !== false) scanRefs()
        })
        return () => { alive = false } // 卸载后不再 setState（避免 React 警告）
      }, [loadState, loadOverview])

      const c = (overview && overview.counters) || {}
      const dangling = refs ? arr(refs.dangling).length : (c.dangling || 0)
      const diag = (overview && arr(overview.diagnostics)) || []

      // 可选的"换成谁"：已定义的 provider + 运行时注册的 + 两个内置
      const swapTargets = (function () {
        const s = new Set()
        for (const p of arr(overview && overview.providers)) if (p && p.name) s.add(p.name)
        for (const p of arr(overview && overview.registered)) if (p) s.add(p)
        s.add('deepseek-account'); s.add('deepseek-official')
        return Array.from(s).filter(Boolean).sort()
      })()

      // 下拉里每个供应商的显示名：设置页中文名 + 内部 id 小字（跟「设置→模型」对应，又能照着改）
      const providerOption = (id) => {
        const meta = metaOf(overview, id)
        const label = providerLabel(id, meta)
        return label === id ? id : `${label}（${id}）`
      }

      return h('div', { style: S.wrap },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' } },
          h('div', { style: { fontSize: 17, fontWeight: 700 } }, '供应商中心'),
          h('div', { style: S.dim }, '看会话在用谁、插件引用了谁、谁缺定义 —— 一键补齐 / 换供应商'),
        ),

        // ── 视图切换（三栏 Tab）────────────────────────────────────────────
        h('div', { style: { display: 'flex', gap: 6, marginTop: 10, borderBottom: '2px solid var(--dsw-alias-border-accent, rgba(64,120,255,.35))' } },
          h('button', {
            onClick: () => setTab('status'),
            title: '实时占用状态：哪些渠道正被占着、哪个最闲',
            style: Object.assign({}, S.btnMain, {
              borderBottom: tab === 'status' ? '2px solid var(--dsw-alias-border-accent, rgba(64,120,255,.6))' : '2px solid transparent',
              borderRadius: '7px 7px 0 0',
            }),
          }, '实时状态'),
          h('button', {
            onClick: () => setTab('usage'),
            title: '累计用量统计：token 与请求花在哪个 provider / 模型上',
            style: Object.assign({}, S.btn, {
              borderBottom: tab === 'usage' ? '2px solid var(--dsw-alias-border-accent, rgba(64,120,255,.6))' : '2px solid transparent',
              borderRadius: '7px 7px 0 0',
              fontWeight: tab === 'usage' ? 700 : 400,
            }),
          }, '用量统计'),
          h('button', {
            onClick: () => setTab('audit'),
            title: '引用审计：配置引用了谁、谁缺定义',
            style: Object.assign({}, S.btn, {
              borderBottom: tab === 'audit' ? '2px solid var(--dsw-alias-border-accent, rgba(64,120,255,.6))' : '2px solid transparent',
              borderRadius: '7px 7px 0 0',
              fontWeight: tab === 'audit' ? 700 : 400,
            }),
          }, '引用审计'),
        ),

        // ── 实时状态视图 ───────────────────────────────────────────────────
        tab === 'status'
          ? h(StatusPanel, {
              onOpenSession: (sessionId) => {
                // 跳到那个会话：宿主的工作区服务负责主视图切换
                try {
                  const ws = ctx.get('uiWorkspace')
                  if (ws && typeof ws.openSession === 'function') { ws.openSession(sessionId); return }
                } catch { /* 拿不到就退回下面的提示 */ }
                setErr('这个宿主版本没有 uiWorkspace.openSession，跳不过去（可以手动在会话列表里找）')
              },
              onSelectModel: ({ providerId, modelId }) => {
                // 把当前会话切到某个 provider/model
                try {
                  const remote = ctx.get('remote')
                  const list = ctx.get('sessions')
                  const sessionId = currentSessionId(list)
                  if (!sessionId) { setErr('当前没有打开的会话，先开一个再选模型'); return }
                  const result = remote.session.selectModel({ sessionId, provider: providerId, model: modelId })
                  if (result && typeof result.then === 'function') {
                    result.then((r) => {
                      if (r && r.ok === false) setErr('切换失败：' + ((r.error && r.error.message) || r.error))
                    }).catch((e) => setErr('切换失败：' + String((e && e.message) || e)))
                  }
                } catch (e) {
                  setErr('切换失败：' + String((e && e.message) || e))
                }
              },
            })
          : null,

        // ── 用量统计视图 ───────────────────────────────────────────────────
        tab === 'usage' ? h(UsagePanel, null) : null,

        tab === 'audit' ? h(React.Fragment, null,
          err ? h('div', { style: S.err }, err) : null,
  
          // ── 概览 + 工具栏（常驻，不折叠）──────────────────────────────────
          h('div', { style: Object.assign({}, S.card, { marginTop: 10 }) },
            h('div', { style: S.row },
              h(Btn, { onClick: loadOverview, disabled: busy === 'overview' }, busy === 'overview' ? '读取中…' : '刷新概览'),
              h(Btn, { onClick: scanSessions, disabled: busy === 'sessions' }, busy === 'sessions' ? '扫描中…' : '扫描对话'),
              h(Btn, { onClick: scanRefs, disabled: busy === 'refs' }, busy === 'refs' ? '扫描中…' : '扫描插件与配置'),
              h(Btn, {
                onClick: dryRun,
                main: true,
                disabled: busy === 'plan',
                title: '先出一份计划：哪些 profile 缺哪些 provider 定义（这一步不写盘）',
              }, busy === 'plan' ? '生成计划…' : '一键同步（补定义）'),
            ),
            h('div', { style: { display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 12, rowGap: 3 } },
              h('span', null, 'profile ', h('b', null, c.profiles == null ? '—' : c.profiles)),
              h('span', null, '已定义供应商 ', h('b', null, c.providers == null ? '—' : c.providers)),
              h('span', null, '引用点 ', h('b', null, c.refs == null ? '—' : c.refs)),
              h('span', { style: dangling ? { color: '#c0392b', fontWeight: 600 } : null },
                '悬空引用 ', h('b', null, dangling)),
              h('span', null, '已忽略 ', h('b', null, c.ignored == null ? 0 : c.ignored)),
            ),
          ),
  
          // ── 偏好（折叠，不常动）──────────────────────────────────────────
          h(Section, { title: '偏好设置', defaultOpen: false },
            h('div', { style: { display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center', marginTop: 8 } },
              h(Check, { checked: prefs.autoScan !== false, onChange: (v) => setPref('autoScan', v) }, '进页面自动扫描'),
              h(Check, { checked: !!prefs.showIgnored, onChange: (v) => setPref('showIgnored', v) }, '显示已忽略的引用'),
              h('span', { style: S.dim }, '历史保留'),
              h('select', {
                value: prefs.maxHistory || 50,
                onChange: (e) => setPref('maxHistory', Number(e && e.target && e.target.value) || 50),
                style: { fontSize: 12, padding: '1px 4px', borderRadius: 6, background: 'transparent', color: 'inherit' },
              }, [10, 20, 50, 100, 200].map((n) => h('option', { key: n, value: n }, n + ' 条'))),
              h(Btn, { mini: true, onClick: clearHistory, disabled: busy === 'history', title: '只删本插件的同步记录，不碰任何配置文件' }, '清空历史'),
            ),
            h('div', { style: Object.assign({}, S.dim, { marginTop: 6 }) },
              '偏好与历史存在 ', PathText(st && st.stateFile),
              ' —— 放在 DSH 数据目录里，不在插件安装目录，更新或重装插件都不会丢。'),
            st && st.recovered
              ? h('div', { style: S.warn }, '上次的状态文件损坏，已自动改名留证并用默认值继续：' + (st.warning || ''))
              : (st && st.warning ? h('div', { style: S.warn }, st.warning) : null),
          ),
  
          // ── 诊断（只在有问题时出现）────────────────────────────────────────
          diag.length
            ? h(Section, { title: '诊断', badge: diag.length + ' 条', defaultOpen: false },
              h('div', { style: Object.assign({}, S.dim, { marginTop: 8 }) }, '这些文件读失败被跳过了，其余结果仍然可用；不影响你的配置。'),
              h(Table, {
                cols: [
                  { title: '原因', key: 'message' },
                ],
                rows: diag,
                sub: (r) => h('div', { style: S.subLine }, SubItem('文件', PathText(r.where))),
              }),
            )
            : null,
  
          // ── 同步计划 / 结果（补定义）───────────────────────────────────────
          (plan && arr(plan.actions).length) || (plan && arr(plan.blocked).length) || (receipts && receipts.length)
            ? h(Section, { title: '同步计划与结果（补定义）', badge: plan && arr(plan.actions).length ? arr(plan.actions).length + ' 个待补' : null },
              plan && arr(plan.actions).length
                ? h('div', null,
                  h('div', { style: S.note },
                    '下面这些 profile 引用了某个 provider，但自己那份 patch 里没有定义（这就是 NO_ADAPTER 的来源）。' +
                    '同步只是把别处已有的定义原样追加进去，不改你写的任何一行，写前会备份。'),
                  h(Table, {
                    cols: [
                      { title: '目标 profile', render: (r) => h('b', null, r.profile) },
                      { title: '要补的 provider', render: (r) => arr(r.add).map((x, i) => h('div', { key: i }, providerLabel(x.name, metaOf(overview, x.name)), ' ', h('span', { style: S.dim }, '（定义取自 ' + x.from + '）'))) },
                    ],
                    rows: plan.actions,
                    // 路径放到副行：一项计划可能牵连多处引用，堆在一列里根本读不了
                    sub: (r) => h('div', { style: S.subLine },
                      SubItem('写入', PathText(r.file), 'w'),
                      arr(r.add).map((x, i) => SubItem('引用', PathText(x.refFile, x.refLine), 'rf' + i)),
                    ),
                  }),
                  h('div', { style: Object.assign({}, S.row, { marginTop: 10 }) },
                    h(Btn, {
                      onClick: applyNow,
                      main: true,
                      disabled: busy === 'apply',
                      title: '写前自动备份；只追加 llm-pi-ai.providers，不动你已有的行',
                    }, busy === 'apply' ? '写入中…' : `确认写入（${arr(plan.actions).length} 个文件）`),
                    h('span', { style: Object.assign({}, S.dim, { alignSelf: 'center' }) },
                      '写完要重启 DSH 才生效；备份文件在同目录 *.bak-provider-status-<时间>'),
                  ),
                )
                : null,
  
              plan && arr(plan.blocked).length
                ? h('div', null,
                  h('div', { style: S.h }, '无法自动补的引用'),
                  h(Table, {
                    cols: [
                      { title: 'provider', render: (r) => h('b', null, providerLabel(r.provider, metaOf(overview, r.provider))) },
                      { title: 'profile', key: 'profile' },
                      { title: '原因', key: 'why' },
                    ],
                    rows: plan.blocked,
                    sub: (r) => h('div', { style: S.subLine }, SubItem('位置', PathText(r.file, r.line))),
                  }),
                )
                : null,
  
              receipts && receipts.length
                ? h('div', null,
                  h('div', { style: S.h }, '同步结果'),
                  h(Table, {
                    cols: [
                      { title: 'profile', key: 'profile' },
                      { title: '结果', render: (r) => r.ok ? (r.skipped ? '已是最新，跳过' : '已写入') : h('span', { style: { color: '#c0392b' } }, r.why || '失败') },
                      { title: '补了哪些', render: (r) => arr(r.added).join(', ') || '—' },
                    ],
                    rows: receipts,
                    sub: (r) => (r.backup ? h('div', { style: S.subLine }, SubItem('备份', PathText(r.backup))) : null),
                  }),
                  receipts.some((r) => r && r.ok && !r.skipped)
                    ? h('div', { style: S.note }, '重启 DSH 后生效（loader 不会热读 cordis.patch.yml）。要回滚就用右边那列备份文件覆盖回去。')
                    : null,
                )
                : null,
            )
            : null,
  
          // ── 会话 ───────────────────────────────────────────────────────────
          h(Section, { title: '① 会话实际在用谁', badge: sessions && arr(sessions.byProvider).length ? arr(sessions.byProvider).length + ' 家' : null, defaultOpen: false },
            !sessions ? h('div', { style: S.dim }, '点「扫描对话」看结果（读 session_projcache 里每个会话的 modelSelection）')
              : h('div', null,
                h(Table, {
                  cols: [
                    { title: 'provider', render: (r) => h('b', null, providerLabel(r.provider, metaOf(overview, r.provider))) },
                    { title: '会话数', key: 'sessions', style: { width: 70 } },
                    { title: '用过的模型', render: (r) => arr(r.models).length ? arr(r.models).map((m, i) => h('div', { key: i }, m.model + ' × ' + m.sessions)) : h('span', { style: S.dim }, '—') },
                    { title: '最近一次', render: (r) => time(r.last) },
                  ],
                  rows: sessions.byProvider,
                  empty: '库里还没有带模型记录的会话',
                }),
                h('div', { style: Object.assign({}, S.dim, { margin: '6px 0 4px' }) }, '最近 12 个会话：'),
                h(Table, {
                  cols: [
                    { title: '更新时间', render: (r) => time(r.at), style: { whiteSpace: 'nowrap' } },
                    { title: 'provider / model', render: (r) => (r.provider ? h('span', null, providerLabel(r.provider, metaOf(overview, r.provider)) + ' / ' + r.model) : h('span', { style: S.dim }, '未记录')) },
                    { title: '标题', render: (r) => r.title || h('span', { style: S.dim }, '（无标题）') },
                  ],
                  rows: arr(sessions.rows).slice(0, 12),
                  sub: (r) => (r.cwd ? h('div', { style: S.subLine }, SubItem('工作目录', PathText(r.cwd))) : null),
                }),
              ),
          ),
  
          // ── 引用 ───────────────────────────────────────────────────────────
          h(Section, { title: '② 插件与配置引用了谁', badge: refs ? arr(refs.refs).length + ' 处' : null },
            !refs ? h('div', { style: S.dim }, '点「扫描插件与配置」看结果（profile patch、插件生成的 headless overlay、插件自带 patch、插件 config.json）')
              : h('div', null,
              h(Table, {
                cols: [
                  { title: '判定', render: (r) => (r.ignored ? Chip('ignored') : Chip(r.verdict)), style: { width: 86 } },
                  { title: 'provider', render: (r) => h('div', null, h('b', null, providerLabel(r.provider, metaOf(overview, r.provider))), providerLabel(r.provider, metaOf(overview, r.provider)) !== r.provider ? h('div', { style: Object.assign({}, S.dim, { fontSize: 11 }) }, r.provider) : null) },
                  { title: 'profile', key: 'profile' },
                  { title: '模型', render: (r) => r.model || h('span', { style: S.dim }, '—') },
                  { title: '来源', render: (r) => h('span', { style: S.dim }, ({ profile: 'profile 配置', overlay: '插件生成 overlay', 'plugin-patch': '插件自带 patch', 'plugin-config': '插件配置' })[r.kind] || r.kind) },
                  { title: '密钥变量', render: (r) => r.apiKeyEnv || h('span', { style: S.dim }, '—') },
                  {
                    title: '操作',
                    style: { width: 118 },
                    // ⭐ 每行都能单独换 —— 只想改这一处、不动别处的时候用这个
                    render: (r) => {
                      const key = r.file + '#' + r.line
                      const editing = !!rwRow && rwRow.key === key
                      return h('div', { style: { display: 'flex', gap: 4 } },
                        h(Btn, {
                          mini: true,
                          main: !editing,
                          disabled: busy === 'rw-row',
                          title: editing ? '收起' : '只把这一处换成别的供应商（别处不动）',
                          onClick: () => setRwRow(editing ? null : {
                            key, file: r.file, line: r.line, from: r.provider,
                            to: swapTargets.filter((x) => x !== r.provider)[0] || '',
                            model: '',
                          }),
                        }, editing ? '收起' : '换'),
                        h(Btn, {
                          mini: true,
                          disabled: busy === 'ignore',
                          title: r.ignored ? '恢复显示这条引用' : '忽略这条引用：不再计入悬空、不进同步计划',
                          onClick: () => toggleIgnore(r, !!r.ignored),
                        }, r.ignored ? '恢复' : '忽略'),
                      )
                    },
                  },
                ],
                rows: refs.refs,
                empty: '没有扫到任何 provider 引用',
                // 引用位置原来是一列，长路径把整行挤扁；现在独占第二行，显示完整路径 + 行号
                // 点「换」时，这一行的副行就地变成编辑条（整行宽度，放得下下拉和输入框）
                sub: (r) => {
                  const key = r.file + '#' + r.line
                  const editing = !!rwRow && rwRow.key === key
                  if (editing) {
                    const selStyle = { fontSize: 12, padding: '2px 6px', borderRadius: 6, background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,.4)' }
                    return h('div', { style: Object.assign({}, S.subLine, { gap: 8 }) },
                      SubItem('位置', PathText(r.file, r.line)),
                      h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                        h('span', { style: S.dim }, '把这一处换成'),
                        h('select', {
                          value: rwRow.to,
                          style: selStyle,
                          onChange: (e) => setRwRow(Object.assign({}, rwRow, { to: (e && e.target && e.target.value) || '' })),
                        }, [h('option', { key: '__none', value: '' }, '— 选一个 —')]
                          .concat(swapTargets.map((p) => h('option', { key: p, value: p }, providerOption(p))))),
                        h('input', {
                          value: rwRow.model,
                          placeholder: '模型（留空不改）',
                          onChange: (e) => setRwRow(Object.assign({}, rwRow, { model: (e && e.target && e.target.value) || '' })),
                          style: Object.assign({}, selStyle, { width: 150 }),
                        }),
                        h(Btn, { mini: true, main: true, onClick: rwRowApply, disabled: busy === 'rw-row' },
                          busy === 'rw-row' ? '写入中…' : '确定'),
                        h(Btn, { mini: true, onClick: () => setRwRow(null) }, '取消'),
                        h('span', { style: S.dim }, '只改这一行，别处不动；写前自动备份'),
                      ),
                    )
                  }
                  return h('div', { style: S.subLine },
                    SubItem('位置', PathText(r.file, r.line)),
                    r.ignored ? SubItem('说明', h('span', { style: S.dim }, '已忽略：不计入悬空，也不进同步计划')) : null,
                  )
                },
              }),
              // ⭐ 换供应商：这个插件存在的理由 —— 面板上换一家，所有写着旧家的地方一起换掉
              (function renderSwap() {
                const fromList = Array.from(new Set(arr(refs.refs).map((r) => r.provider).filter(Boolean))).sort()
                const toList = swapTargets
                const selStyle = { fontSize: 12, padding: '2px 6px', borderRadius: 6, background: 'transparent', color: 'inherit', border: '1px solid rgba(127,127,127,.4)' }
                const hit = rw.plan ? arr(rw.plan.edits) : []
                const volatile = hit.filter((e) => e.volatile)
                return h('div', {
                  style: { marginTop: 12, padding: '10px 12px', borderRadius: 8, border: '1px solid rgba(127,127,127,.28)' },
                },
                  h('div', { style: { fontWeight: 600, marginBottom: 4 } }, '换供应商：这里改一次，所有引用一起换'),
                  h('div', { style: S.dim },
                    '把「provider: A」在 profile 配置、插件生成的 overlay、插件自己的配置里一并改成 B；执行时会自动把 B 的定义补进还缺它的 profile（否则换完就是 NO_ADAPTER）。'),
                  h('div', { style: Object.assign({}, S.row, { marginTop: 8 }) },
                    h('span', { style: S.dim }, '从'),
                    h('select', {
                      value: rw.from,
                      style: selStyle,
                      onChange: (e) => setRw({ from: (e && e.target && e.target.value) || '', to: rw.to, model: rw.model, plan: null, receipts: null }),
                    }, [h('option', { key: '__none', value: '' }, '— 选要换掉的 —')]
                      .concat(fromList.map((p) => h('option', { key: p, value: p }, providerOption(p))))),
                    h('span', { style: S.dim }, '→'),
                    h('select', {
                      value: rw.to,
                      style: selStyle,
                      onChange: (e) => setRw({ from: rw.from, to: (e && e.target && e.target.value) || '', model: rw.model, plan: null, receipts: null }),
                    }, [h('option', { key: '__none', value: '' }, '— 换成谁 —')]
                      .concat(toList.map((p) => h('option', { key: p, value: p }, providerOption(p))))),
                    h('input', {
                      value: rw.model,
                      placeholder: '模型（留空不改）',
                      onChange: (e) => setRw({ from: rw.from, to: rw.to, model: (e && e.target && e.target.value) || '', plan: null, receipts: null }),
                      style: Object.assign({}, selStyle, { width: 160 }),
                    }),
                    h(Btn, { mini: true, onClick: rwPreview, disabled: busy === 'rw-plan' },
                      busy === 'rw-plan' ? '预演中…' : '预演'),
                    h(Btn, {
                      mini: true, main: true,
                      onClick: rwApply,
                      disabled: busy === 'rw-apply' || !(rw.plan && arr(rw.plan.edits).length),
                      title: '只改外面这一层选择，不动 provider 定义；写前自动备份',
                    }, busy === 'rw-apply' ? '写入中…' : '执行'),
                  ),
  
                  rw.plan
                    ? h('div', { style: { marginTop: 8 } },
                      arr(rw.plan.edits).length
                        ? h('div', null,
                          h('div', { style: S.dim }, '会改 ' + arr(rw.plan.edits).length + ' 处：'),
                          h(Table, {
                            cols: [
                              { title: 'profile', key: 'profile' },
                              { title: '改动', render: (e) => providerLabel(e.from, metaOf(overview, e.from)) + ' → ' + providerLabel(e.toProvider, metaOf(overview, e.toProvider)) + (e.toModel ? ' / ' + e.toModel : '') },
                              { title: '来源', render: (e) => h('span', { style: S.dim }, ({ profile: 'profile 配置', overlay: '插件生成 overlay', 'plugin-patch': '插件自带 patch', 'plugin-config': '插件配置' })[e.kind] || e.kind) },
                            ],
                            rows: arr(rw.plan.edits),
                            sub: (e) => h('div', { style: S.subLine },
                              SubItem('位置', PathText(e.file, e.line)),
                              e.volatile ? SubItem('注意', h('span', { style: S.warn }, '这个文件由插件生成/覆盖，改了可能被重写回去')) : null,
                            ),
                          }),
                          volatile.length
                            ? h('div', { style: S.warn }, '其中 ' + volatile.length + ' 处在插件自己生成的文件里：如果它是"跟随桌面端选中的模型"那种，改完桌面那份它下一轮会自己跟上；否则下次插件更新可能还原。')
                            : null,
                          rw.plan.hasDef === false
                            ? h('div', { style: S.warn }, '注意：' + (rw.plan.to && rw.plan.to.provider) + ' 现在在所有 profile 里都没有定义 —— 执行时会自动补，但如果连模板定义都找不到，补不进去，需要先去「模型供应商」页配一次。')
                            : null,
                        )
                        : h('div', { style: S.dim }, '没有一处引用 ' + (rw.from || '它') + '，不用改。'),
                      arr(rw.plan.skipped).length
                        ? h('div', { style: Object.assign({}, S.dim, { marginTop: 4 }) }, '跳过 ' + arr(rw.plan.skipped).length + ' 处：' + arr(rw.plan.skipped).map((s) => s.why).join('；'))
                        : null,
                    )
                    : null,
  
                  rw.receipts
                    ? h('div', { style: { marginTop: 8 } },
                      h(Table, {
                        cols: [
                          { title: '文件', render: (r) => baseName(r.file) },
                          { title: '结果', render: (r) => r.ok ? (r.from + ' → ' + r.toProvider) : h('span', { style: { color: '#c0392b' } }, r.why || '失败') },
                        ],
                        rows: arr(rw.receipts),
                        sub: (r) => h('div', { style: S.subLine },
                          SubItem('位置', PathText(r.file, r.line)),
                          r.backup ? SubItem('备份', PathText(r.backup)) : null,
                        ),
                      }),
                      arr(rw.receipts).some((r) => r && r.ok)
                        ? h('div', { style: S.note }, '重启 DSH 后生效。想回滚就用上面的备份文件覆盖回去。')
                        : null,
                    )
                    : null,
                )
              })(),
  
              h('div', { style: Object.assign({}, S.dim, { marginTop: 6 }) },
                '判定口径：按该 profile 自己有没有定义算。「悬空·可补」= 别处有定义、这份没有 → 一键同步能补；' +
                '「缺定义」= 哪儿都没有 → 先去模型供应商页配一次。忽略只影响本页统计与同步计划，不改任何配置。'),
            ),
          ),
  
          // ── 实际配置 ───────────────────────────────────────────────────────
          h(Section, { title: '③ 实际配置（各 profile 的定义与默认模型）', badge: overview ? arr(overview.profiles).length + ' 个 profile' : null, defaultOpen: false },
            overview
              ? h('div', null,
                h(Table, {
                  cols: [
                    { title: 'profile', render: (r) => h('b', null, r.name) },
                    { title: '默认模型', render: (r) => r.defaultModel ? (providerLabel(r.defaultModel.provider, metaOf(overview, r.defaultModel.provider)) + ' / ' + r.defaultModel.model) : h('span', { style: S.dim }, '未设置') },
                    { title: '已定义的 provider', render: (r) => arr(r.providers).length ? arr(r.providers).map((p, i) => h('div', { key: i }, providerLabel(p.name, p), ' ', h('span', { style: S.dim }, (p.models || 0) + ' 个模型'))) : h('span', { style: S.dim }, '无') },
                  ],
                  rows: overview.profiles,
                  // 接口地址（baseURL）也是长串，跟着 patch 路径一起放副行，主行只留名字和模型数
                  sub: (r) => h('div', { style: S.subLine },
                    SubItem('patch', PathText(r.patchFile)),
                    arr(r.providers).filter((p) => p && p.baseURL).map((p, i) => SubItem(providerLabel(p.name, p), h('span', { style: S.code }, p.baseURL), 'b' + i)),
                  ),
                }),
                arr(overview.overlays).length
                  ? h('div', null,
                    h('div', { style: Object.assign({}, S.dim, { margin: '10px 0 4px' }) }, '插件每轮重写的 overlay（这些文件不归你改，改了也会被覆盖）：'),
                    h(Table, {
                      cols: [
                        { title: '声明的 profile', key: 'declaredProfile' },
                        { title: '实际落到', render: (r) => h('b', null, r.targetProfile) },
                        { title: '指向的模型', render: (r) => r.provider ? providerLabel(r.provider, metaOf(overview, r.provider)) + ' / ' + r.model : h('span', { style: S.dim }, '—') },
                      ],
                      rows: overview.overlays,
                      sub: (r) => h('div', { style: S.subLine }, SubItem('文件', PathText(r.file))),
                    }),
                    h('div', { style: Object.assign({}, S.dim, { marginTop: 6 }) },
                      '提醒：overlay 里的模型来自「桌面当前选中的模型」。值班轮跑的是它落到那个 profile 的配置，所以桌面选了 A 家、值班 profile 没配 A 家，就会 NO_ADAPTER。'),
                  )
                  : null,
              )
              : h('div', { style: S.dim }, '读取中…'),
          ),
  
          // ── 历史 ───────────────────────────────────────────────────────────
          st && arr(st.history).length
            ? h(Section, { title: '④ 同步历史', badge: arr(st.history).length + ' 次', defaultOpen: false },
              arr(st.history).slice(0, 10).map((it, i) => h('div', { key: i, style: S.card },
                h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'baseline' } },
                  h('b', null, time(it.at)),
                  h('span', { style: S.dim }, it.applied ? `写入 ${it.total} 个文件` : '仅预演'),
                ),
                h(Table, {
                  cols: [
                    { title: 'profile', key: 'profile' },
                    { title: '结果', render: (r) => r.ok ? (r.skipped ? '已是最新' : '已写入') : h('span', { style: { color: '#c0392b' } }, r.why || '失败') },
                    { title: '补了哪些', render: (r) => arr(r.added).join(', ') || '—' },
                  ],
                  rows: arr(it.receipts),
                  sub: (r) => (r.backup ? h('div', { style: S.subLine }, SubItem('备份', PathText(r.backup))) : null),
                }),
              )),
            )
            : null,
  
          h('div', { style: Object.assign({}, S.dim, { marginTop: 18, fontSize: 11.5 }) },
            'dsh-provider-status · 只读扫描 + 补定义；不动你已有的配置行。 数据目录：',
            PathText(st && st.dataDir),
            ' 日志：provider-status/logs/provider-status.log'),
        ) : null,

      )
    }

    /**
     * 当前主视图里打开着的会话 id。
     * 用来做「把当前会话切到某个 provider/model」—— 没有打开的会话就没法切。
     * 拿不到就返回空字符串，调用方会提示用户先开一个会话。
     */
    const currentSessionId = (sessions) => {
      try {
        if (!sessions || typeof sessions.list !== 'function') return ''
        const snap = sessions.list.getSnapshot ? sessions.list.getSnapshot() : null
        const byId = (snap && snap.byId) || {}
        const ids = Object.keys(byId)
        // 优先「被主视图保留」的那个
        const main = ids.find((id) => ((byId[id] && byId[id].retainedBy && byId[id].retainedBy.mainView) || 0) > 0)
        if (main) return main
        return ids[0] || ''
      } catch { return '' }
    }

    /** 对外组件 = 错误边界包一层，任何渲染异常都关在里面。 */
    function Panel(props) {
      return h(ErrorBoundary, null, h(PanelInner, { ctx: (props && props.ctx) || null }))
    }

    /** 侧边栏行图标：中心节点 + 三条连线（供应商枢纽）。纯 SVG，不引图标库。 */
    function ProviderHubIcon(props) {
      const size = (props && props.size) || 16
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        xmlns: 'http://www.w3.org/2000/svg', 'aria-hidden': 'true',
      },
        h('circle', { cx: 8, cy: 8, r: 2.1, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('circle', { cx: 8, cy: 2.3, r: 1.4, stroke: 'currentColor', strokeWidth: 1.2 }),
        h('circle', { cx: 2.7, cy: 12.3, r: 1.4, stroke: 'currentColor', strokeWidth: 1.2 }),
        h('circle', { cx: 13.3, cy: 12.3, r: 1.4, stroke: 'currentColor', strokeWidth: 1.2 }),
        h('path', {
          d: 'M8 3.7v2.2M4.1 11.2l2-1.5M11.9 11.2l-2-1.5',
          stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round',
        }),
      )
    }

    function apply(ctx) {
      try {
        const slots = ctx && typeof ctx.get === 'function' ? ctx.get('slots') : null
        if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') {
          // 拿不到槽位系统说明 DSH 版本不匹配：安静退出，别抛异常影响其他插件
          try { console.warn('[provider-status] 没有 slots 服务，设置页未注册') } catch { /* 忽略 */ }
          return
        }
        // ① 设置页入口（原有行为）
        slots.inject('settings.section', () =>
          slots.register(
            { name: 'settings.section', id: 'provider-status', order: 54, label: () => '供应商中心' },
            function PaneWithCtx() { return h(Panel, { ctx }) },
          ),
        )
        // ② 侧边栏全局面板（独立保护：宿主版本没有这两个槽位时，不影响设置页）
        try {
          // main keyed 槽放页面内容；sidebar.panellist 放入口行。
          // 点击入口行由宿主侧边栏调 ctx.layout.selectPanel('provider-status')，不用自己接事件。
          function MainWithCtx() {
            return h('div', {
              style: {
                height: '100%', boxSizing: 'border-box', overflow: 'auto',
                padding: 'calc(var(--dsh-frame-top-clearance, 0px) + 20px) 28px 28px',
              },
            }, h(Panel, { ctx }))
          }
          slots.inject('main', () => slots.register({ name: 'main', key: 'provider-status' }, MainWithCtx))
          slots.inject('sidebar.panellist', () =>
            slots.register(
              { name: 'sidebar.panellist', id: 'provider-status', order: 20, label: () => '供应商中心' },
              ProviderHubIcon,
            ),
          )
        } catch (e) {
          try { console.warn('[provider-status] 侧边栏入口注册失败（不影响设置页）：', e) } catch { /* 忽略 */ }
        }
      } catch (e) {
        try { console.warn('[provider-status] 注册设置页失败：', e) } catch { /* 忽略 */ }
      }
    }

    exports.apply = apply
    // 导出状态面板与状态标签的纯逻辑，供契约测试直接验证
    // （真机上只是多两个导出，无副作用）
    exports.StatusPanel = StatusPanel
    exports.statusChipOf = statusChipOf
    // 用量面板的数字格式化与占比（纯逻辑，供契约测试直接验证）
    exports.UsagePanel = UsagePanel
    exports.usageFmtNum = usageFmtNum
    exports.usageShare = usageShare
    exports.usageRangeLabel = usageRangeLabel
    exports.inject = inject
    return module.exports
  },
})
