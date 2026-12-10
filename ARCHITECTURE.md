# ARCHITECTURE

面向接手这个仓库的 AI 助手（以及人类维护者）。README 讲**用户怎么用**，本文讲**代码为什么长成这样**、**哪些地方不能凭直觉改**。

改任何代码前，请先读完 [Trap list](#trap-list-先读这个)：这个仓库历史上一半的 bug 都来自「看名字推断用法、没读宿主实现」。

---

## 1. 一句话模型

插件在**每一步开始之前**，按「当前模型的权重表」抽一个思考档位（`reasoningEffort`），写进宿主的模型选择，让这一步真正用那个档位跑。

```
宿主 agent-loop 准备一步
   ↓
插件在这个时点抽签 → agent.model.select(effort)
   ↓
宿主读到新的 selection，用该档位发起请求
```

插件**不修改消息内容**，只改选择；不发明档位，只从模型真实声明的档位里抽。

---

## 2. 目录与职责

单文件不超过 250 行是硬约束。职责边界如下。

### `src/shared/` —— 两端共用

| 文件 | 职责 |
| --- | --- |
| `types.ts` | 唯一的公共类型中心。`TierId` / `StatePayload` / `SessionEntry`(服务端会话记录) / `SessionMode` 等 |
| `math.ts` | 纯函数：权重归一化、加权抽样。无副作用，可单测 |
| `ids.ts` | **两个不同的 sessionId 提取函数**，见 §5 |

### `src/server/` —— 服务端

| 文件 | 职责 |
| --- | --- |
| `index.ts` | 插件入口：`inject` 声明、`apply()`、装配所有模块、注册投影与路由。只做组装 |
| `controller.ts` | 核心：`decideAndApply`（抽签并应用）、`adoptModelSwitch`（接管切模型） |
| `hooks.ts` | 挂宿主事件：`agent/inbox/claimed`、`session/event(step/end)`、`llm/stream` |
| `effort.ts` | 能力表：向 adapter 询问某个 provider/model 真实支持哪些档位，带缓存 |
| `sampler.ts` | 抽签策略与 `agent.model.select()` 的写入 |
| `session-state.ts` | 会话级状态：`stateOf(agent)`、手动选档与自动抽签的区分 |
| `store.ts` | 模型节点存储（`models[modelKey]` + `sessions[sid]`），纯内存 |
| `profile.ts` | 三层解析：会话记录 → 模型默认 → 动态初始化 |
| `persistence.ts` | 单文件 JSON 原子写、防抖、损坏恢复、容量裁剪入口 |
| `state-file.ts` | 状态文档的 schema 校验与 `applyLimits` |
| `payload.ts` | 组装 UI 读的 payload（纯投影，无缓存无写入） |
| `patch.ts` | 把前端 body 解析成 `SessionPatch`（纯函数） |
| `hits.ts` | 命中投影：折叠 `model/selection` 得到分模型分档位计数 |
| `routes.ts` | HTTP 路由（`/state` `/stats` `/storage`），`?session=` 契约 |
| `config.ts` | 插件配置 schema、默认值、设置桥接 |
| `log.ts` | 日志（走 `ctx.logger`，不是 console） |
| `stream.ts` | `llm/stream` 拦截：把 `reasoningEffort` 镜像到 `thinking` 字段 |
| `tool.ts` | 工具失败判定、人类消息判定 |
| `objects.ts` | `asObject<T>` 类型收窄 |

### `src/client/` —— 浏览器端

| 文件 | 职责 |
| --- | --- |
| `index.tsx` | 插件入口：`inject` 声明、注册 slot |
| `entries.tsx` | slot 路由分发 |
| `api.ts` | `stateStore` / `statsStore`（可观察 store）+ 轮询 |
| `store.ts` | 通用 store 基础设施（`Store<T>` / `createStore`） |
| `http.ts` | fetch 封装、`?session=` 拼接、滑块写盘防抖 |
| `catalog.ts` | 模型目录类型与 `modelNameOf` / `reasoningOf`（唯一权威实现） |
| `display.ts` | payload → 显示行的纯投影 |
| `hooks.ts` | `useSessionState` 等 React hook |
| `seat/` | 接管宿主的**模型选择器**（seat 机制），含模型面板、档位面板、Stochastic 面板 |
| `ComposerDockBadge.tsx` | 输入框底部徽章 + 命中次数弹层 |
| `settings.tsx` | 设置页卡片 |
| `locale.ts` | 中英文案 |
| `css.ts` | 注入的样式 |

---

## 3. 关键流程

### 3.1 每一步的抽签（`controller.ts#decideAndApply`）

1. 读 `agent.model.current()` 拿 provider/model/当前档位
2. `noteSelection()` 记住宿主刚读到的选择 —— 供后续区分「切模型」和「手动选档」
3. 向能力表要 `offered`（该模型真实支持的档位）
4. 读一次性的 `toolError` 标志并清零（一次失败只影响一步）
5. **会话未开启采样 → 直接返回，绝不覆盖用户手选**
6. `offered` 为空/未知 → 不抽签、不改写
7. `decideWeighted()` 抽档位；首步可强制、工具报错可强制
8. 手选档位只能被**调低**，不能被抽签抬高
9. `agent.model.select()` 写入 → 回读确认，没生效则记日志

### 3.2 切模型的接管（`controller.ts#adoptModelSwitch`）

宿主在切模型时会把档位设成**新模型的默认档位**，因此 `model/selection` 里档位也变了 —— 看起来像用户手动选档。区分办法见 §5 和 trap list。接管流程：解析新模型档位 → 初始化/加载配置 → 立即抽签 → 写回。

### 3.3 命中统计（`hits.ts`）

**不写任何插件自有记录。** 每次抽签都会经由 `agent.model.select()` 在会话日志里留下 `model/selection` 事件，插件注册一个会话投影去折叠它：

```ts
ctx.inject(['sessionProjections'], (innerCtx) => {
  const registry = innerCtx.sessionProjections
  registry.register(hitProjection)   // key: 'dshStochasticThinking', stateVersion: 2
})
```

统计的是**实际执行步数**，不是抽签次数，所以折叠是个状态机：`model/selection` 只移动一个游标（下一步用哪个档位），每条 `step/start` 才给游标所指档位计一步。选一次可以覆盖很多步（宿主在档位不变时不追加事件），也可以一步都不跑（只在选择器里点选）。

- `apply` 对无关事件**必须返回同一引用**（否则投影框架会重复渲染）
- 投影在会话恢复时重放日志 → 计数天然跨重启保留
- **没有内存计数器兜底**：统计只有一个数据源，同一会话不会出现两个互相矛盾的数字

`wire` 块让视图随会话基线下发、实时推送到客户端，前端 `useProjection` 直接读取：

- `view(state)` 只暴露 `models`，内部游标不下发
- 只有游标变化时（`models` 引用未变）`view` **必须返回同一对象引用**，宿主的 `Object.is` 变更检测才不会推送无意义更新（用 `WeakMap` 以 `models` 数组为键）
- `summary: false` 让这些计数不进入左侧会话列表摘要

这条通道让命中记录**完全脱离 `Agent` 生命周期**：历史会话冷打开时只有一条检查点记录，宿主照样能产出完整视图。

### 3.4 连续保底（`sampler.ts` + `controller.ts` + `session-state.ts`）

"连续 `X` 步都落在档位 `A`，下一步强制切到 `B` 一次"。

**规则不保存档位名。** 不同 adapter 的档位词汇不同（`none/low/high/max`、`minimal/low/high/max`、`off/none/...`），存一个名字换个模型就失效。`PityRule.fromEffort` / `toEffort` 默认是空串，运行时由 `resolvePityFrom` / `resolvePityTo` 解析：认识的档位原样用，空值或不认识的回退到模型列表的一端——**`A` 回退最低档，`B` 回退最高档**。

方向必须显式传（`resolveOfferedTier(tier, offered, 'lowest' | 'highest')` 的第三个参数是必填的）：两端都回退到同一项会让保底「开了却强制切到本来就生效的档位」，等于空转。把方向做成默认参数正是这个 bug 的来源。前端面板与 payload 用的是同一组函数，所以显示的就是实际会用的。

判定顺序（`decideWeighted`）：

1. 首步强制 → `first-step`（失效档位回退**最高档**）
2. 报错强制 → `tool-error`（失效档位回退**最低档**）
3. 保底：`enabled && streak >= maxStreak && resolvePityTo(toEffort) !== undefined` → `pity`
4. 常规加权抽样

前两条优先，因为那是用户为特定时刻定下的规则，保底正是用来打断长连续的。

**每个强制档位在交给宿主之前都必须解析。** 存档比模型活得久，直接下发一个 provider 不认识的档位就是 `UNSUPPORTED_REASONING_EFFORT`；权重全指向失效档位时 `normalizeWeightsOver` 会按等权兜底（`even`），仍然落到一个合法档位。

`streak` **只在内存**（`AgentState.streak`），不写配置、不写日志——它描述的是当前连续状态，不是偏好。计数以**实际生效**的档位为准（`applied`，而非 `decision.effort`）：手动上限会把抽签压低，按想抽的档位计数会统计出模型从未运行过的连续。

清零时机：切模型、开启或关闭采样（关闭时计数只是冻结，恢复会续上旧计数，所以两个方向都要清）、修改保底规则、保底触发。

### 3.5 首次激活落盘与档位集合不变量（`types.ts#isConfigConsistent`）

存档可能比模型活得久：Provider 改名或删掉一个档位（存着 `off`，模型只认 `none`；或删掉 `minimal`）。

**激活即落地。** `profile.ts#initWeights` 现在两种策略都生成**具体表**：`equal` 给每个 `offered` 档位 `1`，`random` 给 `0.5 + random()`；首步与报错档位在 `source === 'init'` 时取 `offered` 最后一项。用户一切到 Stochastic，`store.patch` 就把这张表连同两个档位写进会话与模型两层记录，`controller.applyStatePatch` / `adoptModelSwitch` 随后 `persist`。因此处于采样模式时，内存里不存在「待解析」的空表。

**唯一不变量：集合严格相等。** `isConfigConsistent(config, offered)`（`src/shared/types.ts`）是服务端校验与面板处理共用的**唯一**判据：

- `new Set(Object.keys(weights))` 与 `new Set(offered)` **size 相同、一一对应**（多余或缺失都算失效；值为 0 的键仍在集合里）
- 非空的首步 / 报错档位，以及启用的保底两端，必须都在 `offered` 中

比较的是**集合**而非「有没有正权重」，这一点专门防住了「档位被删」：旧 `minimal` 权重残留时 4 个键对 3 个档位，size 不等立刻判失效，不会继续拿旧分母算出 75.7% 这种残缺比例。

**服务端拦截点 = `agent/pre-step`。** `config-check.ts#assertConfigMatchesOffered` 只是把 `isConfigConsistent` 的 false 变成中文报错，不含第二套判定。真正拦截挂在 `agent/pre-step` waterfall（`hooks.ts`）：宿主对 `agent/inbox/claimed` 与 `session/event` 每个 listener 都做 try/catch、只写 `logger.warn`（`dsh-agent/src/dispatch.ts:120-137`、`dsh-session/src/index.ts:403-421`），所以在那些钩子里 `throw` 既不中止轮次也不让前端看见。`agent/pre-step` 则由 Cordis waterfall 用 `Reflect.apply` 直接调用、不包 try/catch：在其中 `throw` 会冒泡到 loop 的 `turn()` catch，生成 `turn/end{reason:{kind:'error'}}`，前端渲染可见错误行，**当前轮次立即结束**。该钩子只读 `sessions.mode()` / `capabilities.offered()`，在任何 `noteSelection` / `persist` 之前抛错，故 agent 状态、store 与 JSON 文件全部原样不动。`offered` 为空或非采样会话直接放行。

**档位解析不缓存（`effort.ts`）。** `capabilities.offered(provider, model)` 每次调用都 `await llm.resolveModelInfo(...)`，插件侧没有任何 Map、TTL、失效监听。原因有二：
- 宿主 `resolveModelInfo` 内部本就没有缓存，`pi-ai` 的 `resolveModel` 是纯内存读快照（`dsh-llm-pi-ai/src/adapter.ts:365`），无 IO、无网络，每次问一遍比维护缓存更便宜；
- 宿主**不会**在用户编辑 `reasoningEfforts` 时发事件：`pi-ai` 的 `registrationFacts()` 只含 `provider/displayName/retryPolicy`，不 re-register，因此 `llm/adapters-updated` 不触发；`llm/models-updated` 只有 DeepSeek 适配器发；`loader/volatile-update` 带 owner 过滤器（`cordis-plugin-loader/src/config/entry.ts:192`），本插件收不到。任何依赖事件的缓存都会长期陈旧——这正是「删掉 `minimal` 后 `/state` 仍返回 4 档」的根因。

所以 `offered()` 是 `async`，四个调用点全部 `await`：`payload.ts`（`/state`）、`hooks.ts`（pre-step 守卫）、`controller.ts#decideAndApply` 与 `applyStatePatch`。`statePayload` / `applyStatePatch` / `decideAndApply` 随之返回 Promise，`routes.ts` 的 handler 与 hooks 的调用点都已对齐。

**前端同样按集合判。** `StochasticPanel` 渲染时先算 `isConfigConsistent`：不一致就**丢弃服务端算的 `tiers[].percent`**，改用等权（每个当前档位 `1/N`，总和严格 100%）渲染滑块，并显示「模型档位已变更，请重新调整并保存」。用户拖动任一滑块，`writeWeights` 只写当前 `offered` 的键集合（替换语义），旧键随之消失，配置恢复一致、提示自动消失。下拉框四个控件始终用共享 resolve 函数基于当前 `offered` 解析，天然不会给出被服务端拒绝的值。

四个控件的默认方向由共享函数统一：首步 / 报错 / 保底目标 → `'highest'`（`offered[offered.length - 1]`），保底条件 → `'lowest'`（`offered[0]`）。

---

## 4. 数据流与存储

### 4.1 三层解析（`profile.ts#resolveProfile`）

```
sessions[sid]  →  models[modelKey]  →  按 weightInitMode 动态生成（不落盘）
   会话覆盖           模型默认                没存过时的初始值
```

**双写**：用户改一次配置，同时写会话记录和模型默认，新会话继承模型默认。

### 4.2 存储文件

`<DSH_HOME>/dsh-stochastic-thinking.json`，单文件。规则：

- 原子写（临时文件 + rename）
- 200 ms 防抖
- 损坏文件改名 `.corrupt-<时间戳>` 后重建，**不阻断启动**
- **容量裁剪只在每次写盘时执行**，不在启动时 —— 启动只读，绝不改写用户文件
- **`dispose` 里绝不删除文件**；「清空」= 写回空文档，文件仍在
- **绝不根据模型目录自动删除模型记录**（网络抖动会误删）

### 4.3 抽签不算偏好

抽中只更新计数器和 `updatedAt`，**绝不**创建会话配置记录。否则每次抽签都会污染存储。

---

## 5. 结构性易错点

### 两个 `sessionIdOf`，故意不同

| 位置 | 读什么 | 字段优先级 |
| --- | --- | --- |
| `shared/ids.ts#slotSessionIdOf`（client） | slot props | `sessionId` → `session.sessionId` → `session.id` |
| `shared/ids.ts#agentSessionIdOf`（server） | live agent | `session.id` → `sessionId` → `id` |

**不要合并成一个。** 客户端测试要求 `{ id: 'x' }` 返回 `''`（slot 的 `id` 是 cell key，不是 session id，用过它会产生 `?session=stochastic-thinking` 这种幽灵请求）；服务端 mock 是 `{ id, session: { id } }`，只能按服务端顺序命中。强行统一会让混合对象取值翻转。

### 两个 `hitsOf`，故意不同

| 函数 | 数据源 | 模型排序 |
| --- | --- | --- |
| `hits.ts#hitsOfProjection` | 会话投影（持久） | 折叠顺序（首次出现） |
| `runtime.ts#hitsOfCounters` | 内存计数器 | 最近使用优先 |

**不要为了"看起来没重复"而统一排序。** 前者是主路径（跨重启），后者只在投影不可用时兜底。

### 两个 `SessionEntry`

- `shared/types.ts#SessionEntry` —— 服务端会话记录（id/weights/draws…）
- `client/api.ts#SessionStateEntry` —— 客户端 store 条目（status/data/error）

名字已区分，**改的时候看清楚在哪个文件**。

---

## Trap list（先读这个）

按「踩过的坑和代价」排序。每条都是真实事故。

### 1. Cordis 服务只能 `ctx.get()`，裸读必抛

```ts
ctx.sessionProjections        // ❌ throws "cannot get property ... without inject"
ctx['sessionProjections']     // ❌ 计算属性同样被 Proxy 拦截
ctx.sessionProjections?.x     // ❌ 可选链也抛，判空也抛
ctx.get('sessionProjections') // ✅ 唯一安全读法
```

- 必需依赖写进 `export const inject = [...]`
- 可选依赖用 `ctx.inject(['name'], cb)`，回调在服务就绪后才执行
- **不要写「安全探测」辅助函数**：本项目曾有一个 `service()` 助手，它自己就是 bug 源 —— 内部用 `host[serviceName]` 裸读，带着它要防的问题

### 2. 插件不得 `import` 宿主包

插件 bundle 解析不到 `@deepseek-ai/dsh-*`（宿主包只在 DSH 自己的 node_modules）。需要宿主 facility 时靠注入的服务名，或直接构造它要求的普通对象。

`defineDomain` 只校验并原样返回，所以 storage domain spec 可以直接构造，无需 import。

### 3. 不给自定义记录另开存储

曾用 `appendPluginRecord` 写抽签记录，约 450 行代码，全是 bug：
- `Session.append()` 会静默丢弃第三参数的 `ignorable`
- `appendPluginRecord` 是 `@deepseek-ai/dsh-session` 的**自由函数**，不是 `Session` 方法
- 最致命：**数据本来就是重复的** —— `model/selection` 已经完整记录了每次抽签

结论：**永远优先折叠宿主已有事件**，不要双写。

### 3b. `agent.model.select()` 在档位不变时什么都不写

```ts
// dsh-agent/src/model-selection.ts
select(selection) {
  if (sameModelSelection(this.recordedSelection(), selection)) return   // ← 静默 no-op
  this.session.append('model/selection', ...)
}
```

所以**「投影为空」不等于「没有抽签」**：权重集中在一档时，抽签一直在发生，日志却一条都没有。
`payload.ts#preferHits` 因此在投影为空时回退到内存计数器。

**不要**为了补记这种情况而自己 `session.append('model/selection', ...)`：
- 在 `step/end` 的发布过程中 append 会抛 `session append cannot reenter while another append is being published`
- 借用 `selfSelection` 标记会让下一次真实的手动选档被误认成插件自己的写入

### 3c. 「一步一签」的键必须来自宿主

`agent/inbox/claimed` 的 payload 是 `{ message, turn }`，**没有 `step`**（`inbox.ts:111`）。
只有 `step/start` / `step/end` 带真实 `{ turn, step }`。曾用编造的 `turn:0` 做去重键，
结果第一步被抽两次 / 后续重复 claim 不设防。**不要编造宿主事件的字段。**

### 4. 抽签时点不能挪到 `agent/pre-step`

`dsh-agent-loop` 在私有 `preStep()` 的**开头**读 `agent.model.current()`，之后才分发 `agent/pre-step`。写在瀑布里 = 影响**下一步**，当步不变。

正确时点（两者都先于那次读取）：
- `agent/inbox/claimed` —— 覆盖开启新 turn 的一步
- `session/event` 的 `step/end` —— 覆盖不 claim 输入的普通工具续步

### 5. 档位只能从 `resolveModelInfo` 读

`llm.listModels()` 返回的 `LlmModelInfo` **没有** `reasoning` 字段。档位只在：

```ts
llm.resolveModelInfo(provider, model).reasoning.efforts
```

拿不到真实档位时**不抽签、不改写**。曾有一份 `FALLBACK_EFFORTS` 兜底表，已彻底删除 —— 猜出来的档位会让 provider 直接报错。

### 6. `offered` 的 `undefined` 和 `[]` 含义不同

- `undefined` = 还没解析出来 → 不动
- `[]` = 该模型确实没有可选档位 → 不动

两者都「不动」，但**原因不同**，日志要能区分。

### 7. 切模型会被误判成手动选档

宿主切模型时把档位设成新模型默认值，`model/selection` 里 `reasoningEffort` 也变。只比对前后状态无法区分。

正确判定：**看该档位是否来自插件自己的抽样**。并且 `stochasticActive` 是**会话级**的 —— 同一会话换任何模型都保持开启。

### 8. `stochasticActive` 默认必须是 `false`

曾把它错设成 `true`，导致所有从未配置过的会话都被当成 Stochastic 模式在采样。

### 9. `llm/stream` listener 必须返回 `AsyncIterable`

返回 `Promise` 会让 `yield*` 抛 `is not async iterable`。禁用状态下也要返回**可消费**的流。

### 10. 测试必须挂真实 Cordis `Context`

纯 mock 桩发现不了 Proxy 的严格性。`test/cordis.test.js` 用真实的 `@deepseek-ai/cordis`，通过 `root.plugin(...)` 真正挂载插件。

**判断一个测试是否有效的方法：先让它对着旧代码跑一遍，确认它会失败。** 通过本身不能证明什么。

### 11. 测试从 `dist/` 加载

改完源码必须先 `node build.mjs` 再 `node --test`。Node 不能直接 import `.tsx`。

### 12. 桩比宿主宽松，测试就失去了意义

`test/index.test.js` 的假 session 曾是 `append: (type, data) => appended.push(...)`，永远不抛。
真实宿主在发布期间 append 会抛重入错误 —— 于是「修复」在测试里通过、在线上被 `catch` 吞掉。
**涉及宿主契约的测试必须复现宿主的拒绝行为**，或者用真实 `Context` / `Session`。

### 13. 纯重构 commit 不许混入语义变更

`7506354` / `1ecd83d` 合计改动 80 个文件，message 写「no behaviour change」，
但其中包含「49 个符号去掉 export」这类导出语义变更。之后任何 bug 的 bisect 都落在一个
「几百行看不出差异」的 commit 上，只能靠人肉读代码 —— 这直接助长了「猜」。

---

## 6. 开发与验证

```bash
node build.mjs                                        # 产出 dist/index.js, dist/client.js, dist/client-test.js
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node --test test/*.test.js                            # 必须先 build
```

当前基线（2026-12-10 12:20 实测）：**typecheck 0 错、131 个测试全过**。任何改动都要保持这个基线。
但注意 trap 12：测试全过只说明桩允许的行为成立，不说明宿主也允许。

类型 shim 在 `types/shims.d.ts` 手写（没有 `@types/node`，因为浏览器 bundle 与 `src/` 共用）。要用新的 Node API 需要先在 shim 里声明。

---

## 7. 改动纪律

1. **先读宿主实现，再动手。** 不确定的行为用 `node` 动态 import 宿主 `lib/index.js` 实测，不要猜。
2. **改动规模受控。** 拒绝在单文件里追加逻辑；超过 250 行先拆职责。
3. **消除重复优先于拆分文件。** 同一个逻辑有两个副本 = 未来两处都要修，且必然漏一处。
4. **注释只写「为什么」。** `@param x - the x` 这类复述签名的话不要写。当前注释率约 20%，往上加要有理由。
5. **导出面最小化。** 只在文件内用的符号不要 `export`。
6. **验证要真跑。** tsc + build + test 三条都过才算完成；涉及行为变更的要先写一个会失败的测试。
