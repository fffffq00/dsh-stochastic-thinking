# dsh-stochastic-thinking

DeepSeek Harness 插件：**基于概率采样的动态思考控制器**。

每一步模型请求前抽一次签，决定这一步是 `THINK`（用配置的推理强度思考）还是 `SKIP`（关闭思考）。抽签结果会打印一行日志，方便观察实际命中率。

```
[stochastic-thinking] p=0.10 roll=0.07 -> THINK (high)
[stochastic-thinking] p=0.10 roll=0.83 -> SKIP
```

## 配置项

在 DSH 设置面板（或 profile 的 `cordis.patch.yml`）中配置：

| 键 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | 插件总开关；关闭后完全不介入请求。 |
| `probability` | number (0–1, 步长 0.05) | `0.1` | 每步开启思考的采样概率。`0.1` = 10% 思考、90% 跳过。 |
| `thinkEffort` | `'low' \| 'high' \| 'max'` | `'high'` | 命中思考时的推理强度。 |
| `alwaysThinkOnFirstTurn` | boolean | `true` | 用户新消息的第 1 步强制思考（定方向、拆解任务）；关闭后退化为全链路纯随机抽签。 |
| `alwaysThinkOnToolError` | boolean | `true` | 上一条工具调用报错或返回非 0 退出码时，下一步强制思考。 |
| `log` | boolean | `true` | 打印每次抽签结果。 |

## 实现要点

**抽签落点。** `dsh-agent-loop` 在私有 `preStep()` 的**开头**读取 `agent.model.current()`，之后才分发 `agent/pre-step` 瀑布；`agent/request` 里改推理强度会被直接抛错（"use agent.model.select() before step preparation"）。所以 `agent/pre-step` 监听器写入的 selection 只对**下一步**生效。插件改为挂在两个先于那次读取的时刻：

- `agent/inbox/claimed` —— `inbox.claim()` 内触发，循环紧接着读 selection，覆盖开启新 turn 的那一步。
- `session/event` 的 `step/end` —— 一步结束即决定下一步，覆盖**不 claim 任何输入**的普通工具续步。

两者都是循环会等待的同步/并行分发，因此 effort 总在请求头固定之前写入：请求、日志头、上下文窗口计算、工具集四者看到的强度一致。

**双协议适配。** pi-ai 适配器由**同一个** effort id 同时派生 OpenAI 兼容字段 `reasoning_effort` 与 DeepSeek 扩展字段 `thinking`（`adapter.ts`：`const enabledReasoning = reasoning === 'off' ? undefined : reasoning`），所以插件只写 `reasoningEffort` 到会话的模型选择里，两个协议天然不会打架。命中 `THINK` 时选 `thinkEffort`（`low`/`high`/`max`）；命中 `SKIP` 时优先选 `off`，模型没声明 `off` 时降级到它自己声明的**最低档**（例如本机 `tianxun/deepseek-v4.1-flash-fastest` 的「不思考」档就是 `minimal`），模型完全不支持推理则保持原选择不动。`thinkEffort` 不被支持时按 `max → high → low` 降级。

`llm/stream` 拦截钩子作为兜底：loop 构造的请求是深冻结的（内容必须是会话日志的纯函数），插件只对可变的、手工构造的请求把已有 `reasoningEffort` 镜像到 `thinking: { type }` 字段，绝不凭空发明 effort。

**多轮工具调用安全。** 插件只调用 `agent.model.select()`，从不改写消息内容，历史 assistant 消息里已有的 `reasoning_content` 原样保留，因此 thinking / non-thinking 交替的 tool-calling 轮次不会触发接口 400 校验错误。

**注入依赖。** `export const inject = ['llm', 'agents']`：没有 `inject` 声明的插件会在 `llm` 就绪前激活，能力表为空，之后每一步都会因「路由未知」而放行不干预。声明依赖后 `apply()` 一定在 `llm` 存在时执行，挂载时即预热能力表，并在 `llm/models-updated` / `llm/adapters-updated` 时刷新。

## 安装

```bash
dsh plugin --profile web add link:E:\GitHub\dsh-stochastic-thinking
```

## 开发

```bash
pnpm install
pnpm run build   # node --check
pnpm test        # node --test
```
