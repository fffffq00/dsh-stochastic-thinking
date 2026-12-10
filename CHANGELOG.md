# Changelog

本文件记录所有值得注意的变更。格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.1.1] - 2026-12-10

### 修复

- **命中统计不再显示为空。** 统计折叠的是 `model/selection` 事件，而该事件只在抽到的档位与当前档位不同时才追加。权重集中在当前档位时（例如 86% 抽中 `minimal` 而模型本来就是 `minimal`），抽签一直在发生却一次都不留痕，面板因此显示「尚无抽签记录」。现在投影为空时回退到内存计数器，如实反映抽签次数。
- 同一个步骤只抽一次签。宿主可能对同一步骤重复发出结束事件（回合边界与 `step/end` 都会决定它，重试的步骤也会以相同标识重新进入），每次抽签都会写入一条选择记录，导致档位被重复改写、命中统计也被放大。实测修复前约 44% 的请求出现 0 次或 2 次抽签，两档权重表因此呈现接近 50/50 的分布，与配置的概率无关。

## [0.1.0] - 2026-12-10

### 新增

- 按权重抽签决定每一步的思考档位，权重按模型独立配置。
- 只从模型自己声明的档位中抽签，不会产生 provider 不认识的值。
- 按会话开关采样；切换模型后采样状态跟随会话保留。
- 首步档位与工具报错档位可分别强制指定，也可关闭。
- 输入框模型菜单内的 Stochastic 面板，实时调整权重并显示归一化百分比。
- 点击状态徽章查看本次对话各档位命中次数，按模型分组，重启后保留。
- 设置项：插件总开关、新模型初始权重算法、模型与对话容量上限、抽签日志。

[Unreleased]: https://github.com/fffffq00/dsh-stochastic-thinking/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/fffffq00/dsh-stochastic-thinking/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/fffffq00/dsh-stochastic-thinking/releases/tag/v0.1.0