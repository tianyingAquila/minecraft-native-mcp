# Minecraft Native MCP

[![M8ven Score](https://m8ven.ai/badge/mcp/tianyingaquila-minecraft-native-mcp-16hc3z?v=e65ccf78034beeeb7eb5c91e1fba6ca2)](https://m8ven.ai/mcp/tianyingaquila-minecraft-native-mcp-16hc3z?s=readme)

[English](docs/README.en.md) · [兼容与验证](docs/compatibility.md) · [架构与开发](docs/architecture.md) · [直播扩展](docs/streaming.md)

让 DeepSeek 或其他 MCP 客户端操作真正的 Minecraft Java 生存玩家。保留原生第一视角、血条、饱食度和物品栏，提供空间概览、采集合成、寻路战斗、连续矿道和异常截图诊断。容器观察统一提供真实槽位/用途、空格、光标持物、原生取放条件和可用进度；熔炉等窗口会给出明确阻塞原因。移动镜头跟随寻路方向，空间摘要包含真实群系和可见环境线索；遇到新线索时，长段机械任务会提前交回模型评估探索机会。

## DSH 安装与开始

```powershell
dsh plugin --profile desktop add https://github.com/tianyingAquila/minecraft-native-mcp/releases/latest/download/minecraft-native-mcp.tgz
```

重新打开 DSH，在输入框上方 **标准模式右侧**点 **Minecraft**，浏览器会打开控制台。[插件目录收录申请 #11252](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/11252)已合并，当前目录的`fun`分类已包含本插件；也可使用上面的一行安装命令，不需要自行编译源码。

需要你准备两项：

- 已在启动器安装 **Minecraft Java1.21系列正式版本**。插件识别1.21至1.21.11，自动选择或由你指定；第三方启动器可以点“选择文件夹”。它复用已安装的原版客户端文件，创建独立Fabric实例。
- 控制台内置 **AI 模型与指挥者配置**，可直接填写执行者 API Key（支持 DeepSeek 官方、阿里云百炼、OpenAI 及兼容接口、Gemini 原生、Claude 原生与自定义网关），留空时自动复用 DSH 官方 DeepSeek 凭据；密钥仅保存在本地 gitignore 的 `data/credentials.json`，不提交仓库。
- 可选启用 **上帝视角指挥者**（内置定时巡检，或免 Key 交由外部 Agent 通过 `/api/commander/brief` 与 `/api/commander/log` 接管），首屏常驻滚动指挥日志、人类指令输入框与双端余额/用量（未启用或外部接管显示“无消耗”），一次性的密钥/环境/存档面板在配置就绪后默认折叠。

在控制台按顺序使用：

1. **环境检查**直接显示游戏、Java、账户配置和运行文件的情况，缺失项旁边给出处理方法。
2. 点 **准备游戏**，先确认已有Java21、运行库、服务器和对应版本模组，直接复用校验通过的文件；只有缺失或文件不完整时才下载补齐。同一版本继续使用原目录和缓存，不会每次另建一套环境。进度可见，也可取消重试。
3. 实际启动、连接玩家并保存冻结后，才显示 **准备完成**并允许 **开始冒险**。准备详情会收起，随时可以展开。

第一次需要联网访问Mojang、Fabric、GitHub和Maven等下载源，可能耗时数分钟。普通用户无需安装Git、Python或JDK，也不需要构建模组。失败时会显示发生在哪一步、具体原因和重试/选择目录等操作；“复制诊断信息”便于反馈问题。

支持版本的 Fabric 启动清单及运行库校验值随插件提供，正常准备不再向 Fabric 配置接口逐次请求；已有运行文件仍按校验值复用。仅内置清单和缓存都缺失或损坏时才联网补取，单次请求15秒超时、最多尝试3次，成功后缓存；缺少的运行库本身仍需下载。

默认是普通自主游玩。默认每场120分钟，到时保存暂停；可以调整。辅助规则包含生命回复I、抗性提升I、夜视I和死亡不掉落，模型已知。暂停保存冻结整局；保存停止关闭游戏；退出控制台释放其进程。

自主游戏历史已取消85KB直接裁剪：约10万输入token触发自动整理，保留约2.4万token近期完整记录和长期摘要。整理时冻结游戏并暂停计时，直播气泡持续显示“正在压缩上下文”；成功后继续，失败保留原记录并暂停。API实报校准估量，未测量时用保守字节上界，控制台注明估计；摘要请求照常计费。控制台及`/api/advisor`支持实时发送或清空可选“外部宏观建议”，未设置时完全不注入提示词。这只作用于自主游戏循环，不修改DSH聊天设置。见[上下文记忆](docs/architecture.md#上下文记忆)。

开发源码提供按需定位（含下界堡垒、烈焰人刷怪笼、末影人、末地要塞与末地传送门精确坐标）、埋藏矿石开采、一键安全回地表（`return_to_surface`）、水桶浇灌岩浆并安全采集黑曜石（`make_obsidian`）、烈焰人刷怪笼自动封顶围笼并内置低血后撤掩体回血（`farm_blaze_spawner`）、2 格高 3×3 安全伞盖刷末影人拾取末影珍珠（`hunt_enderman`）、近战猪灵交易、副手装盾（`equip_item` 支持 `offhand:true`）、背包合并、批量挖坑丢弃多格杂物（`drop_items` 支持 `slots`/`items` 数组与满包 36 格完整清单）、提速矿道挖掘（`dig_tunnel` 平道疾跑与并行安全检查）、多燃料批量烹饪（排除烈焰棒防误烧）、传送门建造与穿越、短桥、搭柱、拆水晶和龙落地近战。执行者自行决定阶段、路线和何时使用工具；可选指挥者每次巡检均可从 `/api/commander/brief` 自动获取全量 MCP 工具与参数清单、通关流程概览、世界规则与当前动作，并基于全图概览给出战略建议或保持静默。动作检查实际材料、位置和结果；随机世界照常生成，已有辅助规则见[辅助通关](docs/architecture.md#辅助通关)。这些改动尚未进入旧发布包。

近战可由模型选择目标和背包中的武器，程序连续追击并按原生冷却挥击；仍可手动攻击。危险、目标丢失或武器将损坏时交回决策，弓箭和爆炸类目标需要其他战术。短等最多5秒、连续两次；反复无进展会诊断、重新规划或尝试已验证的局部脱困，不再仅因停滞结束整局。手动暂停、时长、余额和连接保护仍有效。

在“我的世界存档”点 **新建世界**，填写名称、游戏版本及可选种子，创建后再准备游戏。可选择旧存档并点 **切换世界**；每个世界独立保存地图、背包和AI记忆，新建世界另有独立客户端身份与寻路缓存，复用游戏本体和运行库。切换、新建或删除前先保存并停止。**删除…**会再次显示世界名称，确认后将存档、AI记忆及专属缓存打包移入Windows回收站，包内附恢复说明；已有备份保留。

## 可选直播扩展

先装基础版，需要直播显示时再装：

```powershell
dsh plugin --profile desktop add https://github.com/tianyingAquila/minecraft-native-mcp/releases/latest/download/dsh-minecraft-stream.tgz
```

重开DSH，暂停后点 **Minecraft旁的直播扩展**，启用小鲸鱼、动态行动/事件气泡、偶尔的余额显示和直播预览。抖音直播伴侣添加 **游戏进程 → Minecraft的java.exe**，缩放到画布即可捕获游戏内挂件；备用绿幕绑定方法见[直播说明](docs/streaming.md)。其他直播软件由使用者自行配置捕获方式。当前没有弹幕接收、语音或自动推流。

左上角“当前肥鱼的目标”常驻展示模型自己维护的阶段成果，与每步行动气泡独立；长句自动换行，完成或策略改变后才更新。模型每轮也会读回当前目标。普通矿道支持水平、向下和向上阶梯，向上会清理起步头顶并正常跳上，不是垂直盲挖。

暂停后点“关闭直播扩展，返回普通游玩”即可关闭显示。两种模式共用同一套游戏，不多开一套控制服务。

## 作为通用MCP使用

完成游戏准备后，在兼容stdio MCP的客户端配置实际路径：

```json
{"mcpServers":{"minecraft-native":{"command":"node","args":["C:/projects/minecraft-native-mcp/src/mcp-server.mjs","--launch"]}}}
```

`--launch`会启动游戏并等待工具指令，不启动DeepSeek自主循环，也不要求DeepSeek密钥。独立MCP需要Node22.16+。已有运行中的原生实例可以省略`--launch`，用`FISH_BRIDGE_CONFIG`指定其本机认证配置；退出时释放操作而不关闭外部游戏。避免多个控制器同时控制一个角色。

空间摘要覆盖周围16格、上下12格，区分可见表面与保守地面连通；复杂洞穴可查询多层切片。`dig_tunnel`一次推进1–12格、最多90秒，危险或卡住时提前交回决策。自主提示词优先地表探索与建筑资源机会。截图只取游戏画面，允许探索远处地形/建筑及异常诊断，成功间隔15秒，无每小时张数限制，不是定时自动截图。完整参数以MCP工具列表为准。

## 文件、升级与卸载

默认工作目录是`$DSH_HOME/minecraft-native-mcp`（通常在用户目录`.dsh`下）：`data`保存世界和记忆，`runtime`保存便携工具及下载缓存，`logs`保存运行日志。不同游戏版本使用独立世界和记忆，原1.21.4世界继续沿用原位置。

升级前保存停止并退出控制台，再更新插件并重开DSH。默认托管目录会备份旧源码后更新，保留世界和配置；自行配置`config.projectDirectory`的外部项目不会被自动覆盖。DSH已安装的依赖在项目内通过目录链接复用，避免再次下载。

卸载基础版：`dsh plugin --profile desktop remove minecraft-native-mcp`。可选扩展使用`... remove dsh-minecraft-stream`。重开DSH后生效；需要清理工作目录时先备份世界再移走目录。插件只停止自己启动的进程。没有系统服务、开机启动、管理员安装或全局PATH修改。

## 验证与边界

2026-11-05：当前源码将Zod更新至4.6.7，并修正背包装备与寻路组件快捷栏整理的冲突；117项自动测试、12版本客户端/服务端重新编译和构建产物完整性检查通过，`npm audit`报告0个已知漏洞。此结果仅针对当前源码依赖，不覆盖旧发布包；M8ven徽章显示其平台当前的发布者验证状态，扫描详情及时间以链接页面为准。第三方检查的接入状态、权限与撤销方式见[仓库检查](docs/architecture.md#第三方仓库检查)。

2026-11-10：Minecraft 1.21.4 的九项受控阶段有实机通过记录，包括两种获取珍珠路线、裸水晶和铁栏杆水晶，以及自然落地时的一轮龙近战与撤离。龙战专项使用靠近龙头的起点，普通进场仍曾失败。细节见[分段验收](docs/compatibility.md#2026-11-10开发源码分段生存验收)。

2026-12-01：Minecraft 1.21.4 双 AI 架构（执行者 + 上帝视角指挥者）在随机生存存档中实机走通全流程终局：12 眼激活末地门、过虚空桥上主岛、拆光 10/10 末地水晶（含铁笼塔与 40 格高塔四面围墙防击落）、无甲铁剑按外圈绕飞 + 落地进基岩坑输出击杀末影龙解锁 `[Free the End]`，并跃入中央返回传送门带 51 级经验安全回到主世界；同时补齐了 `fight_dragon` 外圈低头防对视末影人与 `cross_portal` 末地返回传送门跨碗沿直跳修复（均为开发源码，尚未打入旧发布包；全新随机存档单次无人值守从零通关仍待长局复验）。

Windows x64为当前支持平台，DSH0.2.0-rc.2为本机验证版本。逐游戏版本的编译/真实启动/挖掘/截图证据见[兼容表](docs/compatibility.md)。自动测试、构建和打包通过后才生成发布产物。

核心基于[mcpfabric](https://github.com/denfry/mcpfabric)和[Baritone](https://github.com/cabaletta/baritone)，鲸鱼素材来自[DeepSeek Balance Whale Widget](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget)。介绍结构参考[minecraft-mcp-server](https://github.com/yuniko-software/minecraft-mcp-server)。新增代码MIT许可，依赖许可见[第三方说明](THIRD_PARTY.md)。
