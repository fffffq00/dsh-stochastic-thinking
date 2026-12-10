# dsh-stochastic-thinking

给 DeepSeek Harness 用的思考档位随机采样插件：**每一步的思考等级按你设定的概率抽签决定**，而不是整个会话固定用一档。

简单步骤不必浪费算力，复杂步骤也不会被压到低档；长期看，实际分布会贴近你设定的权重。

```
[stochastic-thinking] p=0.10 roll=0.07 -> THINK (high)
[stochastic-thinking] adopted model switch to tianxun/deepseek-v4.1: sample -> high
```

---

## 功能

- **按权重抽签**：给每个思考档位（`off` / `low` / `medium` / `high` / `max`）设一个权重，权重比例就是命中概率。`{low:1, high:3}` 和 `{low:10, high:30}` 完全等价。
- **只抽模型真的支持的档位**：插件从模型自己声明的档位里抽，不会凭空造一个 provider 不认识的值。
- **按模型分别配置**：每个模型一套档位和权重，互不干扰。
- **按会话开关**：在一个会话里开启采样后，这个会话换任何模型都保持开启；其他会话不受影响。
- **首步必思考 / 工具报错必思考**：可分别指定档位，也可以关掉。新问题的第一步、工具报错后的下一步不会因为抽到低档而掉链子。
- **实时调权重**：拖动滑块即时生效，右侧显示归一化后的实际百分比。
- **命中统计**：点击底部状态徽章，查看本次对话里各档位**实际执行了多少步**，按模型分组。**重启后仍然保留**，打开历史对话时首屏即可显示。
- **可选抽签日志**：想核对各档位的实际执行分布时可以打开。

## 安装

从 npm 安装最新版（命令不带版本号，自动装最新一版）：

```bash
dsh plugin --profile <profile> add @fffffq00/dsh-stochastic-thinking
```

也可以装 [Releases](https://github.com/fffffq00/dsh-stochastic-thinking/releases) 里的最新安装包，或下载后用本地路径安装（文件名带版本号）：

```bash
dsh plugin --profile <profile> add https://github.com/fffffq00/dsh-stochastic-thinking/releases/latest/download/dsh-stochastic-thinking.tgz
dsh plugin --profile <profile> add /path/to/dsh-stochastic-thinking-<版本>.tgz
```

- `<profile>` 是要安装到的 profile，例如 `web`
- 安装后重启 DSH 生效
- **升级**：先 `dsh plugin --profile <profile> remove @fffffq00/dsh-stochastic-thinking`，再用上面的命令安装
- **DSH Desktop**：`desktop` profile 不能用命令行管理，请在「插件管理」→「添加插件」里填入 `@fffffq00/dsh-stochastic-thinking`

## 使用

### 1. 打开采样

在输入框的**模型菜单 → 思考模式**里选择 **Stochastic 多档位采样**。

进入二级面板后可以逐档调整：

- 每个档位一个滑块，右侧是它实际被抽中的百分比
- **首步档位**：每条新消息的第一步用哪个档位（不想要就选「不强制」）
- **报错档位**：工具调用报错后，下一步用哪个档位
- 底部徽章显示当前这一步的结果，例如 `本步：high (100%) · sampled`

### 2. 调权重

把想要的档位往上推即可，百分比会自动重新归一化。

- **全部等分**：一键把所有档位拉平
- 清空所有权重后，插件会对当前模型支持的所有档位自动等分

改动会立刻作用到这个会话，同时写入该模型的全局默认，**新会话直接继承**。

### 3. 看命中统计

点击底部那行状态徽章，弹出本次对话各档位**实际执行了多少步**，按模型分组、组内从多到少排列：

```
current-model
  high      3
  low       1

another-model
  max       2
```

只用一个模型时只显示一组。统计的是**真正跑过的步数**，不是抽签次数：档位没变时宿主不会重复记录选择，而仅仅在选择器里点选档位并不会执行任何一步——这两种情况都不会虚增计数。数据由 DSH 的会话投影随会话一起下发，所以重启后依然在，打开历史对话时也能立刻看到。

### 4. 关掉采样

在同一个面板里选回普通档位模式（或「跟随全局默认」），这个会话就恢复成你手动选的固定档位。

> 从没配置过的会话不会被采样，一直保持你手选的档位——**未配置 ≠ 已开启**。

## 设置项

在 DSH 设置面板里配置，这里只有**与具体模型无关**的开关；档位和权重是按模型保存的。

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| 启用插件 | 开 | 总开关，关闭后完全不介入请求 |
| 新模型初始权重 | 等权 | 模型还没有保存过配置时怎么起步：`等权` = 它支持的档位平分；`随机权重` = 在它的档位里随机取 |
| 最多保留模型数 | 10 | 超出的模型按最近使用时间淘汰（连带其名下对话记录） |
| 每个模型最多保留对话数 | 100 | 每个模型下最多记住多少个会话的覆盖设置，超出的按时间淘汰 |
| 打印抽签日志 | 开 | 在日志里输出每次抽签结果 |

设置页底部还有一个**「清空所有已保存模型与对话配置」**按钮，需要二次确认。

## 说明

- **配置存在哪**：`<DSH_HOME>/dsh-stochastic-thinking.json`（默认 `~/.dsh`），单文件原子写入，写坏了会自动备份成 `.corrupt-<时间戳>` 再重建。抽签本身不会写配置，只有你手动改动才会落盘。
- **切换模型时**：采样状态跟着会话走，档位和权重跟着模型走。切到新模型时插件会先问适配器它支持哪些档位，再抽签。
- **不会破坏多轮工具调用**：插件只改思考档位，不动消息内容，历史里的 `reasoning_content` 原样保留，不会触发接口 400。

## 开发

```bash
pnpm install
pnpm run build       # 构建 dist/index.js 与 dist/client.js
pnpm run typecheck
pnpm test
```

测试从 `dist/` 加载插件，改完源码要先 `build` 再 `test`。

发布：

```bash
pnpm run release            # 只打包到 release/，检查产物
pnpm run release --publish  # npm publish + 创建 GitHub Release
```

`npm pack` 会先跑 `prepack` 自动构建，所以发布产物一定是新构建的。Release 同时上传版本化文件名与固定文件名 `dsh-stochastic-thinking.tgz`，后者供 `releases/latest/download` 直链使用。

## License

MIT
