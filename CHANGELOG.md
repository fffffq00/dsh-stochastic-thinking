# Changelog

本文件记录所有值得注意的变更。格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.1.0] - 2026-12-10

### 新增

- 按权重抽签决定每一步的思考档位，权重按模型独立配置。
- 只从模型自己声明的档位中抽签，不会产生 provider 不认识的值。
- 按会话开关采样；切换模型后采样状态跟随会话保留。
- 首步档位与工具报错档位可分别强制指定，也可关闭。
- 输入框模型菜单内的 Stochastic 面板，实时调整权重并显示归一化百分比。
- 点击状态徽章查看本次对话各档位命中次数，按模型分组，重启后保留。
- 设置项：插件总开关、新模型初始权重算法、模型与对话容量上限、抽签日志。

[Unreleased]: https://github.com/fffffq00/dsh-stochastic-thinking/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/fffffq00/dsh-stochastic-thinking/releases/tag/v0.1.0
