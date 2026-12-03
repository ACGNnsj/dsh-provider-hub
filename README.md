# dsh-provider-status · 供应商中心

给 [DeepSeek Harness](https://github.com/deepseek-ai)（`dsh`）加一页设置：**看清「模型提供商」这三个真相，并把不一致补齐。**

位置：**设置 → 供应商中心**，侧边栏也有入口（点侧栏那个节点图标直接开同一页）。

面板有三栏：

- **实时状态**（默认）—— 现在哪个渠道正被占着、哪个最闲、每个 provider 具体在跑哪个模型
- **用量统计** —— token 与请求花在哪个 provider / 模型上（按天累计，精确到模型）
- **引用审计** —— 原来的三个动作（扫描对话 / 扫描插件与配置 / 一键同步 / 换供应商）

> 它解决的是这类故障：
>
> ```
> dsh: NO_ADAPTER: no adapter registered for provider "acme"
> ```
>
> 也就是「桌面端好好的，命令行 / 定时那一轮一启动就退」。

## 实时状态：哪个渠道能分

你手上有十几个渠道（同一家的多个 Key 各算一个），要开新会话时想知道**哪个还空着**。这一页按「能不能立刻分配」排：

- 顶部 **⚡ 推荐闲置渠道** —— 按「最久没用」排序，从没用过的排最前。点「选用」直接把它设为当前会话的模型。
- 主体按 provider 分卡片，provider 内再按**具体模型**列槽位。卡片显示状态灯、活跃会话数、会话标题、距上次活动时间。
- 筛选：状态（全部 / 闲置 / 活跃 / 占用）、编号族分组（`nvidia* (12)` 这种自动识别）、活跃窗口（5/15/20/30/60 分钟）、搜索。
- 卡片 / 表格双视图 —— 渠道超过一屏时切表格，一行一个 provider。

### 四态怎么判的

| 状态 | 含义 | 判定 |
|---|---|---|
| 🔴 占用中 | 正在消耗并发与 RPM，**新会话禁止分配** | 宿主活体 agent 是 `running`，或会话日志 / 最后发消息在 2 分钟内 |
| 🟡 近期活跃 | 大概率还在连续对话，缓存尚热，建议避开 | 无占用，但活动在活跃窗口内（默认 20 分钟） |
| 🟢 闲置 | **推荐分配** | 以上都没有 |
| ⚪ 不可用 | 配置缺失 / 没有适配器 | 沿用引用审计的判定口径 |

同一 provider 下有 ≥2 个占用会话会标红「并发冲突」。

### 活跃度用哪些信号（实测得出，别乱改）

| 信号 | 用不用 | 为什么 |
|---|---|---|
| 宿主活体 `agents` 注册表 `status === 'running'` | ✅ 用 | 唯一能证明「此刻真在占用」——投影是落盘的，正在生成的那一轮还没写进去 |
| 会话日志 `session.v4.jsonl.zstd` 的 mtime | ✅ 用 | 只追加的事件日志，每来一个事件就 append 一次，从不整体重写 |
| `sessionListMetadata.lastPromptAt` | ✅ 用 | 用户最后一次**发消息**的时间 |
| 投影缓存文件的 mtime | ❌ **不用** | 那是**投影缓存的写入时间**，不是活动时间。DSH 定期重写投影文件 —— 实测 `\|lastPromptAt − 缓存mtime\|` 的中位数是**约 25 小时**。用它判活跃会把几十个渠道全误标成「占用中」，真正能用的全被藏起来 |
| `approvalState.turnOpen` | ❌ **不用** | 会话结束后**不会清**。实测 44 个 `turnOpen=true` 的会话里，年龄中位数 27 分钟、最老的 10 天。单独拿它判 BUSY 纯属假阳性 |

### provider 全集从哪来

**不解析 YAML**，直接读宿主运行时：

- `ctx.llm.listConfigurableProviders()` —— llm-pi-ai 声明的**全部**路由（含配置了但当前没注册的），带 displayName
- `ctx.llm.listProviders()` —— 当前已注册适配器的路由
- `ctx.settings.describe()` 的 `llm-pi-ai` 命名空间 —— 每个 provider 声明的模型全集

这样 provider / 模型列表**天然跟着宿主的配置走**，你改了模型列表立刻生效，不用等插件重扫。

### 「已配置」怎么判（别把历史当现状）

状态页只承认**当前运行态的真实配置**：

| 来源 | 含义 | 算「已配置」吗 |
|---|---|---|
| `settings` | `settings.describe()` 的 `llm-pi-ai` 命名空间里确实有它 | ✅ |
| `registered` | 宿主确实给它注册了适配器 | ✅ |
| `configurable` | 只是 llm-pi-ai 的**内置目录**里列着（anthropic、azure、bedrock…几十个），跟你配没配无关 | ❌ 折叠 |
| 只有会话历史 | provider 删了以后旧会话还留着它的 `modelSelection` | ❌ 折叠（进行中则标「配置已删除」） |

历史会话**不是**配置证据。曾经拿「被会话用过」当证据，结果删掉的 provider（比如内置目录里的裸 `nvidia`）会一直挂在「已配置渠道」里 —— 那是假的。

三种显示状态：

- **已配置** —— 默认显示，带「选用」按钮
- **未配置**（dormant）—— 内置目录厂商或只剩历史痕迹的，默认折叠，点「显示未配置厂商 (N)」展开
- **配置已删除**（stale）—— 配置已经没了、但此刻还有会话在用它：不折叠（占用不能凭空消失），但不提供「选用」

⚠️ 运行态可用时，静态扫描出来的 provider 定义**不参与**判定 —— 那是别的 profile 的定义，不是当前宿主的现状。纯文件模式（拿不到 `ctx`）才回退到静态扫描。

### 主键纪律

**严格以精确 providerId 为主键**，绝不按厂商名或 baseURL 合并。`nvidia5`–`nvidia11` 是同一个 NVIDIA 站点上的 7 个独立 Key，各自独立核算占用与冷却；合并成一个「NVIDIA」会让限流判断彻底失真。

## 用量统计：token 与请求花在哪儿

想知道「这个月到底烧了多少、烧在哪个 Key 上」，看这一栏。

- **时间窗口**：今天 / 近 7 天 / 近 30 天 / 全部（按**本地日历日**切，都包含今天）。
- **按 provider 排**（token 降序），点「展开」看**每个模型**的分账。
- 四个桶分开显示：**未缓存 / 缓存读 / 缓存写 / 输出**，一眼看出是不是全靠缓存撑着。
- 顶部给出窗口内总 token、总请求数、provider 数、模型数、会话覆盖情况。

### 口径（改之前先读）

| 口径 | 说明 |
|---|---|
| 数据来源 | 会话投影里的 `contextActivity.days`（宿主自己写的按天累计用量），**不**回放原始日志 |
| `peak` / `off` | **计价时段**（高峰 / 非高峰），不是两种 token —— 两套桶都计入总量 |
| 归属粒度 | 严格按精确 `providerId` + `modelId`，不同 Key 不合并 |
| 请求数 | `ActivityDay.requests` 只是**会话当日总请求数**，不是某个模型的请求数。所以某天只走了**一个** provider → 这天的请求数全归它；走了多个 → 谁也不归（标「请求数不完整」），**不猜分摊比例** |
| 总请求数 | 取原始日总量，**精确**；provider / 模型行的请求数只是「能明确归属」的那部分 |
| 没有细分的会话 | **不补算**（不用「当前模型」倒推历史），单列「N 个会话无 provider/model 细分（未补算）」 |

⚠️ **本版不做价格估算** —— 计价随时段、地区、套餐而变，插件里硬编码一张价格表只会给出看起来精确的错数。要算钱请拿这里的 token 分桶去你自己那张价目表上算。

### 覆盖数怎么理解

- **窗口内会话** —— 这个时间窗口里有活动的会话数。
- **有细分 N** —— 其中能精确拆到 provider / 模型的那部分。
- **全部 M** —— 扫到的全部会话（全时段，不随窗口变）。

`有细分 N` 随窗口变化，`全部 M` 不变 —— 换窗口时这两个数一起看才有意义。

## 引用审计

### 为什么会有 NO_ADAPTER

DSH 的 provider 引用散在三个地方，改一处其余不动：

| 位置 | 谁在写 |
|---|---|
| `profiles/<name>/cordis.patch.yml` 里的 `agent-default-model` | 你在模型选择器里选的那一下 |
| `~/.dsh/<状态目录>/headless-overlay.yml` | 插件每轮重写（值班轮、定时任务那类） |
| `profiles/<name>/cordis.patch.yml` 里的 `llm-pi-ai.providers` | 你在「模型供应商」页配的定义 |

典型链路：某个插件把「桌面当前选中的模型」原样抄进 overlay → overlay 是最后一层补丁（bundle → profile → `--patch`）→ 它指向的 profile 里根本没有那个 provider 的定义 → 那一轮 `NO_ADAPTER` 退出，连报告都不写。

### 面板上的四个动作

| 动作 | 做什么 | 数据来源 |
|---|---|---|
| **扫描对话** | 每个会话最后一次实际用的 provider/model，并按 provider 汇总 | `storages/session_projcache/sessions/*.json` 的 `modelSelection.lastUsed` |
| **扫描插件与配置** | 谁引用了哪个 provider，按「该 profile 自己有没有定义」判定：正常 / 悬空·可补 / 仅运行时 / 缺定义 | profile patch、插件生成的 overlay、插件自带 patch、插件 `config.json` |
| **换供应商** | 面板上选「从 A → 换成 B（+模型）」，把所有写着 A 的地方**一起改掉**；并把 B 的定义补进还缺它的 profile | 写目标：profile patch、插件生成的 overlay、插件 `config.json` |
| **一键同步（补定义）** | 先出计划（不写盘），确认后把**别处已定义的 provider** 原样追加进**引用了它却没定义的 profile** | 写目标：`profiles/<name>/cordis.patch.yml` |

**换供应商**和**补定义**是两个方向，别搞混：

- 补定义治的是「这份配置引用了 A，但自己没有 A 的定义」→ 把定义搬过来（治 `NO_ADAPTER`）。
- 换供应商做的是「我不想用 A 了，改用 B」→ 把 `provider: A` 这一行改成 `provider: B`，再顺带把 B 的定义补上。
  只改「选择」，**不删** A 的定义（你随时可以换回来）。


## 判定口径（重要）

「悬空」**按该 profile 自己有没有定义**算，不看别的 profile。

桌面端（`desktop`）注册了 `acme`，不代表 `demo-profile` 那一轮也有 —— headless 跑的是它自己那份配置。把「全局有定义」当成「没问题」，正是这类故障一直查不出来的原因。

| 判定 | 含义 | 你能做什么 |
|---|---|---|
| 正常 | 内置供应商（`deepseek-official`、`deepseek-account`）或本 profile 已定义 | — |
| 悬空·可补 | 别处有定义、本 profile 没有 | 点「一键同步」 |
| 仅运行时 | 静态配置里没有，但运行时注册表里有（插件动态注册） | 不用管 |
| 缺定义 | 哪儿都没有 | 先去「模型供应商」页配一次 |

只扫 `agent-default-model` 条目里的 `provider:`。别的条目里也有 `provider:`（子代理的 `spawn` / `fork` / `codex`、工具提供方…），那些不是模型供应商，扫进来只会制造假红。

## 写入的行为边界

两种写入（换供应商 / 补定义）共用同一套安全规则：

- **写前自检**：新文本必须能被重新解析、且真的改成了目标值 / 真的带上那些 provider，否则**放弃写入**，原文件保持原样。
- **先备份**：写前复制 `*.bak-provider-status-<时间>`，回滚就是覆盖回去；备份数量按偏好自动清理（默认每个文件留 20 个，只删本插件自己造的那种文件名）。
- **原子替换**：先写同目录临时文件再 `rename`，中途被杀也不会留下一份被截断的 patch。
- **一个文件失败不影响其它文件**；单个文件内多行改动从后往前改，行号不会互相错位。
- **行号对不上就拒改**：如果那一行已经不是 `provider: <原值>`（文件被别的东西改过），这条判失败并要求重新扫描，绝不猜。

补定义额外遵守：

- **只追加**：在 `llm-pi-ai` 条目的 `providers:` 末尾追加缺的那几个块；不重排、不改你写的任何一行。
- **幂等**：已经有定义的不重复加，连点几次都安全。

换供应商额外遵守：

- **只改选择，不删定义**：把 `provider: A` 改成 `B`，`A` 的 `providers:` 块原样留着，换回来很容易。
- **两种粒度**：底部的「换供应商」是批量（把某家的所有引用一起换）；引用表**每行右侧还有一个「换」**，
 点了就在那一行的副行里展开编辑区，只改这一处、别处一行不动。批量怕误伤时就用逐行。
- **逐行是精确锁定的**：后端按 `file + line` 定位，那一行如果已经不是 `provider: A` 了（刚被别的东西改过），
  直接 409 让你重扫，不会照着行号瞎改。
- **overlay 会被改，也会被提醒**：插件生成的 `headless-overlay.yml` 属于"每轮重写的文件"，换了它下次可能被重写回去。
  如果那个 overlay 是「跟随桌面端选中的模型」那种，改完 `desktop` 那份它下一轮就自己跟上了 —— 页面会把这类文件单独标出来。
- **旧计划不能重放**：同一份计划再执行一次会全部判失败（因为行上的值已经不是原来那个），防手抖连点。
- **要重启才生效**：loader 不热读 `cordis.patch.yml`。定时 / 值班那类每轮新起进程的任务会立刻用上新配置。


## 数据存哪（重装不丢）

```
<DSH_HOME>/provider-status/                 ← 数据目录，和代码目录分居
  state.json          偏好 / 已忽略项 / 同步历史
  state.json.bak      上一次的内容（手工可回滚）
  logs/provider-status.log  运行日志（超 1MB 自动轮转）
```

`<DSH_HOME>` 默认 `~/.dsh`，插件安装目录通常在 `%LOCALAPPDATA%\dsh-plugins\` 或 profile 的 `node_modules` 下 —— **更新或重装插件是整目录替换**，所以数据一律不放代码目录。可用环境变量覆盖：

| 变量 | 作用 |
|---|---|
| `DSH_HOME` | DSH 根目录，默认 `~/.dsh` |
| `DSH_PROVIDER_STATUS_DATA` | 本插件数据目录，默认 `$DSH_HOME/provider-status` |

可靠性：原子写（临时文件 + rename）、写前留 `.bak`、坏 JSON 自动改名留证并退回默认值、结构版本迁移（降级安装也不丢数据）、每个字段强制类型兜底。

## 错误处理

插件被设计成「**一个坏文件不能把设置页弄崩**」：

- 每次读文件 / 列目录 / 解析 JSON 都单独 `try/catch`，失败只记一条诊断并跳过；
- 页面顶部有「诊断」区，直接告诉你哪个文件读失败、为什么；
- 所有请求 20 秒超时，失败一律转成 `{ok:false,error}`，不会 reject 到渲染层；
- 组件外面套 `ErrorBoundary`：万一渲染抛错，只在本区内显示错误并提供「重试」，不会带白屏；
- 路由层统一 `try/catch` → 500 JSON；请求体超限返回 413（而不是把连接掐了让你看到「网络错误」）；
- 日志写不进去也不会抛（只在控制台说一句，之后不再重试）；
- 拿不到 `slots` 服务（DSH 版本不匹配）时安静退出，不影响其他插件。

## 安装

插件目录放到 DSH 能解析到的位置，然后在 profile 的 `package.json` 里登记：

```jsonc
{
  "dependencies": { "dsh-provider-status": "^1.0.0" },
  "dsh": { "profile": { "bundles": ["dsh-provider-status"] } }
}
```

本地开发可以直接用目录联接（Windows `mklink /J`、macOS `ln -s`）链到 `profiles/<name>/node_modules/dsh-provider-status`，改完重启 DSH 即可。

**重启 DSH 生效。**

## 测试

9 个用例，覆盖扫描、实时占用状态、累计用量、持久化、容错、注入契约、路由、前端契约、版式；全部不依赖 DSH 运行时，也不碰你真实的配置和偏好。

```bash
npm test                                  # 跑全部
npm run test:scan                         # 扫描 + 纯函数 + 沙盒端到端（临时目录里真写）
npm run test:activity                     # 实时占用状态：四态判定 / 反假阳性 / LRU 聚合
npm run test:usage                        # 累计用量：peak/off 合并 / 窗口边界 / 请求归属不硬分摊
npm run test:store                        # 持久化：原子写 / 坏文件自愈 / 类型兜底
npm run test:errors                       # 容错：坏文件不崩、校验不过不写盘
npm run test:inject                       # 注入契约：inject 声明 / 严格 ctx 挂载 / 缺服务降级
npm run test:routes                       # 路由：起真 http 打全部接口（临时数据目录）
npm run test:client                       # 前端契约：自注册 / 槽位 / 错误边界 / 状态标签 / 用量数字格式
npm run test:layout                       # 版式：长路径独占副行、主行不再被挤压
```

`tests/inject.mjs` 与 `tests/fake-ctx.mjs` 是专门为一次真实事故加的：v1.0.0 忘了
`export const inject = ['webServer']`，cordis 拒绝 `ctx.webServer`，路由压根没挂上，
表现是**设置页能打开、但每个接口都 404**。假 ctx 如果「要什么给什么」就永远测不出来，
所以现在复刻了 cordis 的注入规则——没写进 `inject` 的服务，访问属性会直接抛。

在没装 Node 的机器上（比如只有 DSH 自带运行时），用 Electron 的 Node 跑：

```bash
ELECTRON_RUN_AS_NODE=1 "/path/to/DeepSeek Harness.exe" tests/run-all.mjs
```

## 命令行等价物

设置页那几个按钮的同一份逻辑，也能在终端跑（DSH 没开的时候尤其方便）：

```bash
node tests/sync.mjs           # 只看计划
node tests/sync.mjs --apply   # 真写（先备份）
```

## 路由

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/dsh-provider-status/health` | 版本 / 目录 / 运行时长（无副作用，排查用） |
| GET | `/dsh-provider-status/overview` | 各 profile 的定义与默认模型、overlay、运行时注册表、计数、诊断 |
| GET | `/dsh-provider-status/sessions?limit=200` | 会话实际在用谁 |
| GET | `/dsh-provider-status/refs` | 引用与悬空判定 + 同步计划 |
| GET | `/dsh-provider-status/state` | 偏好 / 已忽略项 / 同步历史 / 数据目录 |
| GET | `/dsh-provider-status/status?warmWindowMs=&busyGraceMs=&limit=` | 实时占用状态：每个 provider/model 的 BUSY / WARM / IDLE、活跃会话、冷却时长 |
| GET | `/dsh-provider-status/usage?range=today\|7d\|30d\|all` | 累计用量：按 provider/model 分桶的 token（未缓存/缓存读/缓存写/输出）、请求数、覆盖情况 |
| POST | `/dsh-provider-status/sync` | `{apply:false}` 预演 / `{apply:true}` 写盘（先备份）—— **补定义** |
| POST | `/dsh-provider-status/rewrite` | `{from, to:{provider,model}, apply, kinds?, only?:{file,line}}` —— **换供应商**：把所有引用 from 的地方改成 to（带 `only` 就只改那一行），随后自动补 to 的定义 |
| POST | `/dsh-provider-status/prefs` | 改偏好 `{patch:{...}}` |
| POST | `/dsh-provider-status/ignore` | 忽略 / 取消忽略一条引用 |
| POST | `/dsh-provider-status/history` | 清空同步历史 `{clear:true}` |

全部走本机同源校验 + DSH 信任栅栏（`connection.requestRejection`，拿不到就退回同源判定）。

## 故障排查

### 设置页红字「接口没有挂上（HTTP 404）」

意思是**宿主半边没把路由挂上**，前端请求打到了 DSH Host 的兜底 404（返回 HTML，所以「不是 JSON」）。
先看日志，原因都写在里面：

```
~/.dsh/provider-status/logs/provider-status.log
```

按出现频率排：

| 日志里看到 | 含义 | 处理 |
|---|---|---|
| `cannot get property "webServer" without inject` | `host.js` 没声明 `export const inject = ['webServer']`（v1.0.0 的原始 bug） | 升级到 1.0.1+ |
| 完全没有 `已注册路由 /dsh-provider-status/*` 这行 | 插件没被加载，或加载后立刻退出了 | 托盘退出 DSH 再开（loader 不热读插件代码） |
| `宿主没有可用的 webServer 服务` | DSH 版本没有这个服务 | 升级 DSH |

想不打开界面就确认路由在不在（`401` = 挂了且在鉴权，`404` = 没挂）：

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:5488/dsh-provider-status/health
```

### 强依赖：`export const inject`

cordis 里**只有写进 `inject` 数组的服务才能用 `ctx.<name>` 访问**，没写的会直接抛异常（不是返回 undefined）。
本插件的 `host.js` 顶部有 `export const inject = ['webServer']`，删掉它页面就会全 404。
`tests/inject.mjs` 专门守这条。

## 已知边界

- 插件目录只扫一层 `node_modules/*/cordis.patch.yml`，不钻子目录（避免把上千个文件全读一遍）。
- overlay 落到哪个 profile 是**推断**的：读同目录 `config.json` 的 `headlessProfile`；写的是 `headless` 或空时，按「存在 `demo-profile` 就用 `demo-profile`」处理。
- 会话里没有 `modelSelection` 记录的老会话显示「未记录」，不做猜测反推。
- 单文件超过 4MB（会话缓存 8MB）直接跳过并记诊断，不尝试读。
- 不做热更新：改完 patch 一律要重启。
- 表格里的长路径（引用位置、patch 文件、备份文件、工作目录）统一放在**主行下面的副行**：
  主行只留短字段，路径整行显示、可换行，并按「目录淡 / 文件名重 / 行号淡」区分层次。
  这样长路径既不会被截断，也不会把其他列挤成一条缝。

## License

MIT
