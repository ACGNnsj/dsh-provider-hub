# Plan: 分 Provider / Model 累计用量统计

**Done means:** 「供应商中心」出现「用量统计」页，真实本机数据可按四种时间窗口查看 provider/model token 用量；全部自动化测试通过，`GET /dsh-provider-status/usage` 返回非零真实数据，刷新页面可见。

**Not doing:** 不做价格估算；不全量回放原始日志；不把无细分会话按当前模型补算；不新增依赖；本轮不发布新 npm 版本。

| # | Step | Verification (how I'll know) | Produces |
|---|---|---|---|
| 1 | 先写聚合引擎测试：fixture 覆盖 peak/off、时间边界、单/多路由日、缺失与坏数据 | 测试先证明多路由请求不能被硬分摊；随后引擎实现让 `tests/usage.mjs` 全绿 | `lib/usage.js` 与可重复验证的统计口径 |
| 2 | 实现增量投影聚合：按 `contextActivity.days` 汇总 provider/model tokens、活跃天数和可明确归属请求数 | `node tests/usage.mjs` 通过；本机冒烟输出 totalSessions=1888、coveredSessions=1336（all 窗口） | 纯函数 `buildUsageSnapshot` |
| 3 | 增加 `GET /usage`，接入现有安全闸门与统一错误处理 | `tests/routes.mjs` 覆盖 today/7d/30d/all 与非法窗口；`node tests/routes.mjs` 通过 | 前端可用数据接口 |
| 4 | 增加第三标签页：时间筛选、排序、provider 展开模型、token 分拆、覆盖说明 | `tests/client_contract.mjs` 与 `tests/layout.mjs` 通过；不破坏原有两个标签页 | 完整可见界面 |
| 5 | 全量回归与本机验收 | `node tests/run-all.mjs` 全绿；带认证请求 `/usage?range=all` 返回真实非零数据；浏览器读屏确认用量页 | 可交付的本机插件 |

**统计口径补充：** `ActivityDay.requests` 只有会话当日总数。provider 行仅在当日只有一个 provider 时计入这些请求；模型行仅在当日只有一个模型时计入。出现多路由的日期设置 `requestsPartial=true`，不猜测分摊比例；页面总请求数仍取原始日总量，精确展示。

**Risks & tripwires**

| Risk | Early signal | Reaction |
|---|---|---|
| 把日总请求错误归到每个模型 | 多路由 fixture 出现重复计数 | 多路由日请求不分摊，标 partial；总请求另算 |
| 时间键与滚动毫秒窗口不一致 | 边界 fixture 把昨天算进今天 | 按本地日历的 YYYY-MM-DD 比较，today/7d/30d 都包含今天 |
| 未覆盖会话被当成零用量 | all 窗口覆盖率变成 100% 或缺失归因 | 分开返回 total/covered/active/uncoveredActive，不补算 |
| 页面 bundle 过大或破坏旧页 | 契约/版式测试失败，刷新后旧标签异常 | 复用现有 S/Btn/Chip/Table，失败先修结构不重写页面 |

**Stop conditions:** 若真实投影没有 `contextActivity.days.cost`，停止并改方案，不用当前模型伪造历史；若需要解压全部日志才能完成本页，暂停并报告成本变化；本轮不得加入价格、远程同步或全量日志回放。

**Est. checkpoints:** 引擎测试绿一次；路由与界面绿一次；本机验收后收口。
