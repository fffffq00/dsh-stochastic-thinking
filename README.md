# dsh-stochastic-thinking

DeepSeek Harness 插件：**按权重随机抽取每一步的思考等级**。

与「固定用一个推理档位」不同，这个插件让每一步的思考等级从一个按模型独立配置的权重表里抽出来。比如把 `low/high/max` 设成 1/1/2，那么四步里大约一步 `low`、一步 `high`、两步 `max` —— 简单步骤不浪费算力，复杂步骤也不会被压到低档。

```
[stochastic-thinking] p=0.10 roll=0.07 -> THINK (high)
[stochastic-thinking] adopted model switch to tianxun/deepseek-v4.1: sample -> high
```

## 核心概念

- **档位（tier）**：模型自己声明的思考等级，如 `off` / `low` / `medium` / `high` / `max`。插件**只从模型真实声明的档位里抽**，绝不凭空发明一个 provider 不认的值。
- **权重表**：每个模型一张，键是档位名、值是相对权重。只有比例有意义，`{low:1, high:3}` 与 `{low:10, high:30}` 等价。
- **开关是按会话的**：在一个会话里打开采样，换任何模型都保持打开。权重、首步档位、报错档位则按模型独立保存。
- **未配置不等于开启**：从未配置过的会话不会被采样，保持你手选的档位。

## 界面

在输入框的**模型菜单 → 思考模式**里选择 Stochastic，进入二级面板：

- 每个档位一个滑块，右侧显示归一化后的百分比
- **首步必思考**、**工具报错必思考** 两个档位选择器（选项只来自当前模型支持的档位）
- 底部显示「本步：high (100%) · sampled」

**点击底部那行徽章**会弹出本次对话各思考等级的命中次数，按模型分组、组内按次数从多到少排列：

```
current-model
  high      3
  low       1

another-model
  max       2
```

只用一个模型时只显示一个分组。

命中统计**重启后保留**：插件不另写记录，而是用一个会话投影折叠宿主本来就会写入的 `model/selection` 事件（每次抽签经由 `agent.model.select()` 必定产生一条）。投影在恢复会话时重放日志，因此计数天然持久。内存计数器只在投影尚未注册时兜底。

## 配置项

在 DSH 设置面板（或 profile 的 `cordis.patch.yml`）中配置。这里**只有与具体模型无关的设置**——档位和权重是按模型的，存在状态文件里。

| 键 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | 插件总开关；关闭后完全不介入请求。 |
| `weightInitMode` | `'equal' \| 'random'` | `'equal'` | 模型还没有任何保存过的配置时如何初始化权重：`equal` = 该模型声明的档位等权；`random` = 在该模型的档位里随机取权重。 |
| `maxModels` | number ≥ 1 | `10` | 最多保留多少个模型的配置。超出时按最近使用时间淘汰最旧的（连带其名下对话记录）。 |
| `maxSessionsPerModel` | number ≥ 1 | `100` | 每个模型名下最多保留多少个对话的覆盖记录。超出时淘汰最旧的。 |
| `log` | boolean | `true` | 打印每次抽签结果。 |

设置页底部还有一个**「清空所有已保存模型与对话配置」**按钮，需要二次确认。

## 状态存储

单文件 JSON：`<DSH_HOME>/dsh-stochastic-thinking.json`（`DSH_HOME` 默认 `~/.dsh`）。

```json
{
  "version": 1,
  "models": {
    "provider/model": {
      "stochasticActive": true,
      "weights": { "low": 1, "high": 3 },
      "firstTurnEffort": "max",
      "toolErrorEffort": "high",
      "updatedAt": 1700000000000,
      "sessions": {
        "<sessionId>": { "weights": { "low": 2 }, "updatedAt": 1700000000001 }
      }
    }
  }
}
```

- 每个 `models[modelKey]` 节点是该模型的**全局默认**，其下 `sessions` 是各对话的覆盖记录
- **读取顺序**：`sessions[sid]` → `models[key]` → 按 `weightInitMode` 动态生成（不落盘）
- **双写**：用户改一次配置，同时写入该对话记录和该模型的全局默认，新对话直接继承
- **原子写**：写临时文件再 `rename` 覆盖，崩溃不会留下半截文档；损坏的文件会被改名备份为 `.corrupt-<时间戳>` 后重建
- **容量上限在每次写盘时检查**，不是启动时。文件永远不超限，也绝不因为启动就改写用户的文件
- **抽签不算偏好**：抽中只更新计数器和 `updatedAt`，不会创建配置记录

## 实现要点

**抽签落点。** `dsh-agent-loop` 在私有 `preStep()` 的**开头**读取 `agent.model.current()`，之后才分发 `agent/pre-step` 瀑布；`agent/request` 里改推理强度会被直接抛错（`use agent.model.select() before step preparation`）。所以插件挂在两个先于那次读取的时刻：

- `agent/inbox/claimed` —— `inbox.claim()` 内触发，覆盖开启新 turn 的那一步
- `session/event` 的 `step/end` —— 覆盖不 claim 任何输入的普通工具续步

两者都是循环会等待的同步/并行分发，因此 effort 总在请求头固定之前写入。

**档位只从 `resolveModelInfo` 读。** `llm.listModels()` 返回的 `LlmModelInfo` **没有** `reasoning` 字段；档位只在 `llm.resolveModelInfo(provider, model).reasoning.efforts` 里。拿不到真实档位时插件不抽签、不改写选择，而不是猜一组档位——猜出来的值会让 provider 直接报错。

**切换模型与切换档位走同一套判断。** `model/selection` 事件同时携带 `provider`/`model`/`reasoningEffort`，而用户只能操作两个控件：

- route 变了 → 用户切了**模型**，档位是宿主为新模型重算的，不是用户选的
- route 没变 → 用户切了**思考等级**，这是手动选档

然后统一分流：效果来自插件自己的抽样 → 只记录；否则切模型则接管（解析新模型档位 → 初始化/加载配置 → 立即抽签 → 写回），切档位则关闭采样、按用户所选运行。**切到从未见过的模型时，插件会先向 adapter 询问它的档位**再抽签，不会因为缓存里没有而放弃。

**双协议适配。** pi-ai 适配器由**同一个** effort id 同时派生 OpenAI 兼容字段 `reasoning_effort` 与 DeepSeek 扩展字段 `thinking`，所以插件只写 `reasoningEffort`，两个协议天然不会打架。`llm/stream` 拦截钩子只对可变的、手工构造的请求把已有 `reasoningEffort` 镜像到 `thinking: { type }`，绝不凭空发明 effort。

**多轮工具调用安全。** 插件只调用 `agent.model.select()`，从不改写消息内容，历史 assistant 消息里已有的 `reasoning_content` 原样保留，thinking / non-thinking 交替的 tool-calling 轮次不会触发接口 400 校验错误。

**注入依赖。** `export const inject = ['llm', 'agents']`：没有 `inject` 声明的插件会在 `llm` 就绪前激活，能力表为空，之后每一步都会因「路由未知」而放行不干预。声明依赖后 `apply()` 一定在 `llm` 存在时执行，挂载时即预热能力表，并在 `llm/models-updated` / `llm/adapters-updated` 时刷新。

## 安装

```bash
dsh plugin --profile web add github:fffffq00/dsh-stochastic-thinking
```

也可以先克隆到本地，再从路径安装（把下面的路径换成你自己的克隆位置）：

```bash
git clone https://github.com/fffffq00/dsh-stochastic-thinking.git
dsh plugin --profile web add link:/path/to/dsh-stochastic-thinking
```

Windows 下路径形如 `link:E:\path\to\dsh-stochastic-thinking`。

## 开发

```bash
pnpm install
pnpm run build       # node build.mjs -> dist/index.js, dist/client.js
pnpm run typecheck   # tsc --noEmit
pnpm test            # node --test test/*.test.js
```

测试从 `dist/` 加载插件，所以改完源码要先 `build` 再 `test`。

## License

MIT
