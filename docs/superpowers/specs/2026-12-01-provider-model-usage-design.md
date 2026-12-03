# 分 Provider / Model 累计用量统计设计

日期：2026-12-01
状态：已获用户批准

## 目标

在「供应商中心」增加第三个标签页「用量统计」，统一展示各 provider 及其模型的累计请求数与 token 用量，支持时间窗口筛选与排序，帮助用户判断消耗集中在哪些渠道和模型。

## 数据证据与约束

- 复用 `dsh-context` 已写入会话投影缓存的 `contextActivity.days`，不重新解压、回放全部会话日志。
- 每条日记录包含 `tokens`、`requests`，以及 `cost[provider][model].peak/off` 下的 `uncached`、`cacheRead`、`cacheWrite`、`output`。
- 本机取证：1888 个会话均可解析，1336 个含 provider/model 细分，覆盖率 70.8%；34 个 provider、151991 次请求。
- 552 个无 provider/model 细分的会话属于**未覆盖**，不得按会话当前 `modelSelection.lastUsed` 补算，否则会把历史用量错误归因到最新模型。
- 严格按精确 providerId 分桶，不合并同一厂商的不同 Key 或路由。

## 方案比较

1. **采用：聚合现有 `contextActivity` 投影。** 数据已是 provider/model 双粒度，读取成本与现有状态页一致，可复用增量文件缓存；未覆盖会话单独计数。
2. 不采用：全量回放原始日志。理论上可补齐更多历史，但首次扫描、增量 checkpoint 与容错成本显著更高，可作为以后独立的补算功能。
3. 不采用：`tokenUsage + modelSelection.lastUsed`。实现最短，但会把同一会话历史模型的用量归到当前模型，统计口径错误。

## 已确定的实现形态

- 新增纯数据模块 `lib/usage.js`：按今天、近 7 天、近 30 天、全部四种窗口聚合；输出 provider 汇总行与模型子行。
- 每行包含请求数、非缓存输入、缓存读取、缓存写入、输出、总 tokens、占比；支持按总量、请求数、名称排序。
- 新增 `GET /dsh-provider-status/usage` 路由，复用现有安全闸门与统一错误处理。
- `lib/client.js` 增加「用量统计」标签页，与「实时状态」「引用审计」并列；provider 行可展开查看模型明细。
- 页面明确显示覆盖会话数与未覆盖数；未覆盖不按零用量处理，也不参与 provider 归因。
- 首版只统计用量，不做价格估算，不新增依赖。

## 验收

- 聚合引擎覆盖时间边界、peak/off 合并、缺失字段、未覆盖会话、精确 providerId、排序和占比。
- 路由测试验证四种窗口与错误降级。
- 前端契约测试验证第三标签页、provider/model 双层展示与覆盖说明。
- 全部既有测试继续通过；本机 `/usage` 返回真实非零数据，页面刷新后可见。
