<div align="center">

# Minecraft Native MCP

**让 AI 真的去玩 Minecraft：从撸第一棵树，一路打到末影龙。**

[English](README.en.md) · [通关复盘](docs/通关复盘与独立验收.md) · [换种子实测](docs/场景验收-2026-12.md) · [直播接入](docs/streaming.md) · [更新记录](CHANGELOG.md)

[![Build](https://github.com/tianyingAquila/minecraft-native-mcp/actions/workflows/build.yml/badge.svg)](https://github.com/tianyingAquila/minecraft-native-mcp/actions/workflows/build.yml)
[![Release](https://img.shields.io/github/v/release/tianyingAquila/minecraft-native-mcp)](https://github.com/tianyingAquila/minecraft-native-mcp/releases/latest)
[![License](https://img.shields.io/github/license/tianyingAquila/minecraft-native-mcp)](LICENSE)
![Minecraft Java](https://img.shields.io/badge/Minecraft_Java-1.21_~_1.21.11-62B47A)
![Platform](https://img.shields.io/badge/platform-Windows_x64-0078D6)
[![M8ven Score](https://m8ven.ai/badge/mcp/tianyingaquila-minecraft-native-mcp-16hc3z?v=e65ccf78034beeeb7eb5c91e1fba6ca2)](https://m8ven.ai/mcp/tianyingaquila-minecraft-native-mcp-16hc3z?s=readme)

![DeepSeek 击杀末影龙后，站在返回传送门前](.github/assets/end-victory.jpg)

<sub>2026-12-01 20:18，刚打完末影龙。柱顶是龙蛋，脚下是回家的传送门；身上没穿盔甲，手里是那把铁剑。</sub>

</div>

这是一套 MCP 工具，加上一个本地控制台。它接管一个**真正的 Minecraft Java 客户端**，就是你平时玩的那个，有第一人称画面、血条和背包，然后交给大模型去玩。

2026 年 12 月 1 日，DeepSeek V4.1 Flash 在一个随机种子的生存世界里，从空手开局一路打到击杀末影龙，最后跳进返回传送门回家。存档里留着 `[Free the End]` 成就。

> [!NOTE]
> 先说清楚：这不是 DeepSeek 一个人单挑。世界开了几条辅助规则（常驻回血、死亡不掉落等），后半程还有一个更强的 AI 当“教练”，每三分钟看一眼全局给建议；拆水晶、打龙这类高难操作也提前写成了现成的招式。游戏里的操作基本都是 DeepSeek 自己调用工具完成的，有两步是开发时人工代做的。谁做了哪一步，[通关复盘](docs/通关复盘与独立验收.md)里都写着。

## 这一局是怎么打下来的

| 时间 | 发生了什么 |
|---|---|
| 11-27 14:12 | 新世界开局，做出第一个工作台 |
| 11-27 15:46 | 挖到第一颗钻石 |
| 11-28 03:47 | 浇水做出黑曜石，搭好地狱门，进入下界 |
| 11-29 00:14 | 找到下界要塞，刷到第一根烈焰棒 |
| 11-29 05:11 | 回主世界跑了一千多格，找到要塞 |
| 11-30 04:17 | 插满 12 颗末影之眼，进入末地 |
| 12-01 20:18 | 拆光 10 颗末地水晶，不穿甲用铁剑击杀末影龙 |

角色累计在线约 14 小时，死了 73 次（开着死亡不掉落），打死 13 只烈焰人，合成了 12 颗末影之眼。前后跨了四天，中间是边玩边修工具：哪里卡住就停下来改，改完接着跑。之后又换了 8 个随机种子分段复测，最卡的“进末地”和“末地拆水晶”都明显顺了，见[换种子实测](docs/场景验收-2026-12.md)。

## 它和一般的 Minecraft 机器人有什么不一样

- **是真玩家，不是后台机器人。** 很多 AI 玩 MC 的项目用 Mineflayer 这类协议机器人，没有画面。这里控制的是真正的游戏客户端，你在屏幕上看到的，就是 AI 正在玩的那个世界，可以直接拿去直播。
- **主意 AI 自己拿。** 先砍树还是先挖矿、什么时候下界、去哪找要塞，都由模型决定。程序只负责把“怎么做”做好：寻路、挖矿道、合成、连着砍怪。
- **难的地方有招式。** 拆末地水晶要搭柱子爬上去，还得防着被龙撞下来；打龙要知道站哪、什么时候冲。这种很难让模型一步步手搓的事，都封装成了一次调用。打龙的站位是照着人类玩家手打一遍录下来的。
- **便宜的手，聪明的脑。** 执行者用便宜的模型高频操作；可以再挂一个强模型当指挥者，每三分钟纵观全局，该说就说，没事就不打扰。指挥者可以填 Gemini、Claude 的 key，也可以直接让你手边的 Claude Code、Codex、Antigravity 来当，你自己也能随时插一句。
- **看得见，能复盘。** 控制台实时滚动指挥记录；每局还会留一份行动日志，哪一步是 AI 做的、哪一步是指挥或人做的，一查就知道。

<div align="center">
<img src=".github/assets/console.png" width="760" alt="控制台：当前目标、指挥日志和人类插话框">
<br><sub>控制台。中间是指挥者的巡检记录，下面那个框是给你插话用的。</sub>
</div>

## 快速开始

你需要：Windows x64 电脑、已安装的正版 Minecraft Java（1.21 到 1.21.11 都行），以及一个模型的 API key（DeepSeek 官方、阿里云百炼、OpenAI 兼容接口、Gemini、Claude 都支持）。Java、Git、Python 都不用自己装。

### 方式一：用 DSH（推荐）

1. 安装插件：

   ```powershell
   dsh plugin --profile desktop add https://github.com/tianyingAquila/minecraft-native-mcp/releases/latest/download/minecraft-native-mcp.tgz
   ```

2. 重开 DSH，点输入框上方“标准模式”右边的 **Minecraft**，浏览器会打开控制台。
3. 填执行者的 key（用 DeepSeek 官方的话可以留空，直接复用 DSH 里的），选个存档，点 **准备游戏**。第一次要下载游戏运行库，等几分钟。
4. 准备好以后点 **开始冒险**，然后就可以看它玩了。想要指挥者，在“AI 模型与指挥者配置”里打开。

### 方式二：接到你自己的 AI 客户端

不想要内置的自动循环，只想让 Claude、Cursor 之类的客户端直接操作游戏，也可以。先按方式一装好，在控制台准备过一次游戏，再把下面这段加进客户端的 MCP 配置（路径换成你的插件目录，默认在用户目录的 `.dsh\minecraft-native-mcp` 下）：

```json
{
  "mcpServers": {
    "minecraft": {
      "command": "node",
      "args": ["C:/Users/你的用户名/.dsh/minecraft-native-mcp/src/mcp-server.mjs", "--launch"]
    }
  }
}
```

`--launch` 会把游戏一起拉起来，然后等你的 AI 下指令。这种用法不需要 DeepSeek key，需要 Node 22.16 或更高版本。别让两个 AI 同时控制同一个角色。

<details>
<summary>Claude Code 一行命令</summary>

```powershell
claude mcp add minecraft -- node C:/Users/你的用户名/.dsh/minecraft-native-mcp/src/mcp-server.mjs --launch
```

</details>

## 整体结构

```mermaid
flowchart LR
    subgraph PC["你的电脑"]
        C["控制台<br/>127.0.0.1:21940"] --> E["执行者模型<br/>DeepSeek 等"]
        E -- "调用工具" --> T["MCP 工具层"]
        T --> M["客户端模组<br/>+ Baritone 寻路"]
        M --> G["真正的 Minecraft 客户端"]
        S["本地服务端<br/>+ 辅助模组"] --- G
    end
    X["指挥者<br/>强模型 / 外部 Agent / 你"] -. "每 3 分钟看一次全局" .-> C
    O["其他 MCP 客户端<br/>Claude、Cursor……"] -. "stdio" .-> T
    G -. "捕获游戏窗口" .-> L["OBS / 直播伴侣"]
```

想看细节，比如上下文怎么压缩、每个工具做了什么，读[架构说明](docs/architecture.md)。

## 想直播的话

<div align="center">
<img src=".github/assets/stream-hud.jpg" width="640" alt="直播挂件：AI 用气泡说刚发生的事">
<br><sub>气泡里是 AI 自己说的话：“骷髅总算倒了，刚才那一下掉了小半颗心。缓一口气，然后继续找矿。”</sub>
</div>

再装一个直播扩展，游戏画面左下角就会出现主播形象“大肥鱼”，用气泡说出 AI 正在干什么、刚遇到了什么；左上角还有一块目标板，写着它给自己定的当前目标。这些都直接画在游戏画面里，所以 OBS、抖音直播伴侣、B 站直播姬之类的软件，捕获游戏窗口就行。

```powershell
dsh plugin --profile desktop add https://github.com/tianyingAquila/minecraft-native-mcp/releases/latest/download/dsh-minecraft-stream.tgz
```

开播和下播在你的直播软件里操作。暂时没有弹幕互动。具体设置见[直播接入](docs/streaming.md)。

## 和原版生存不一样的地方

为了让一局能在合理时间里打完，世界做了这些调整，AI 自己也知道：

- 常驻生命恢复 I、抗性提升 I、夜视；死亡不掉落。
- 拿弩的猪灵不会主动打你。
- 猪灵交易出末影珍珠的概率约 30%（原版约 2%）。
- 矿石、下界要塞、末地要塞、末地门都可以直接查到坐标，不用到处丢末影之眼。

这些都在代码里写明了，想玩纯原版可以改回去，见[辅助通关](docs/architecture.md#辅助通关)。

## 目前还做不到的

- 只支持 Windows x64。
- 下界、末地的高级工具只在 1.21.4 上实战过；其他 1.21.x 版本能编译、能跑基本操作，但没打过完整流程。
- 完整通关只有上面那一次，而且有指挥者帮忙；换种子是分段测试的，还没在新种子上从零一口气打穿过。
- 运行时别把游戏窗口最小化（被别的窗口挡住没关系）。

更多已知问题和取舍，见[通关复盘](docs/通关复盘与独立验收.md)的第八、九节。

## 文档

- [通关复盘与独立验收](docs/通关复盘与独立验收.md)：这一局的完整过程、四个 AI 怎么接力开发、问题出在哪
- [换种子实测（2026-12）](docs/场景验收-2026-12.md)：8 个随机种子的分段测试和修复
- [使用与恢复](docs/使用说明.md)：存档管理、升级卸载、备份恢复、本机设置、行动日志
- [架构说明](docs/architecture.md) · [兼容与验证](docs/compatibility.md) · [直播接入](docs/streaming.md) · [验收记录](docs/验收.md)

## 接下来想做的

- 在新种子上从零一口气通关一次，并留下完整录像
- 不带指挥者、只靠一个便宜模型打通整局
- 下界刷烈焰人更稳（现在没有抗火药水时容易吃大伤害）
- 其他 1.21.x 版本的末地实测

## 致谢与许可

核心基于 [mcpfabric](https://github.com/denfry/mcpfabric) 和 [Baritone](https://github.com/cabaletta/baritone)。主播形象素材来自 [DeepSeek Balance Whale Widget](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget)，介绍结构参考了 [minecraft-mcp-server](https://github.com/yuniko-software/minecraft-mcp-server)。本项目代码采用 MIT 许可，依赖的许可见[第三方说明](THIRD_PARTY.md)。

遇到问题或有想法，欢迎开 [Issue](https://github.com/tianyingAquila/minecraft-native-mcp/issues)。
