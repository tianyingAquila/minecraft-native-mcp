# Native Client and Visual Diagnosis Implementation Plan

> 2026-10-31后续变更：用户将截图规则改为两次成功至少间隔30秒，无每小时张数限制。下文保留原实施计划，旧120秒/12张不再适用；当前实现与验收统一见docs/使用说明.md及docs/验收.md。

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans。用户已认可并选择当前会话连续实施、最后独立复查。2026-10-27 已完成本地实现和独立复查修复，正在交付；手机20分钟私密直播待验收。

执行差异：Task1已完成；Task2实际采用采石捡拾而非新一轮采木验证，桶/传送门/射箭仅有通用原生物品工具，完整链路未测。Task3游戏帧/失焦/数据链路已验证，真实窗口最小化仍未测。Task4核心图片消息链和官方看图已完成。Task5核心暂停/复活/开始竞态已验证，全部列举的故障组合未逐项实机覆盖。Task6本地短局/独立复查已完成，伴侣最终合成、手机实看和真实评论仍等待人工验收。未完整覆盖的步骤保留未勾选，不以代码存在替代验收。

**Goal:** 用真正生存客户端取代摄影账号，接通 DeepSeek 低频截图诊断，并通过本地测试及用户手机 20 分钟私密直播验收。

**Architecture:** 保留控制台、余额、弹幕筛选和独立服务端；替换游戏执行后端为 Fabric 客户端。游戏适配层统一调度 MCP 与 Baritone，通过同一个本机桥取得真实状态、执行动作和截取游戏渲染帧。图片只临时附到下一条 user 消息，持久记录不含图像。

**Tech Stack:** Node.js 24 / ESM、Minecraft Java 1.21.4 / Java 21、Fabric、mcpfabric v0.8.0、Baritone v1.13.1、DeepSeek Flash Chat Completions、现有 HTML/CSS 控制页。

**Spec:** [已审阅设计](../specs/2026-10-27-native-client-design.md)。冲突按设计与用户当前指令裁定，不以旧计划推翻当前要求。

## Global Constraints

- 不修改现有 1.19.4 Forge 建筑实例；排练与正式世界隔离，迁移前保存备份。
- DeepSeek 是唯一策略决策者；程序辅助动作，无一键通关脚本，无 OP、任意代码或本机操作工具。
- 真正第一视角及原生 HUD；模型收到的是游戏客户端截图，不是桌面图或另一个模型的代读报告。
- 截图一次一张，成功捕获间隔至少 120 秒、滚动一小时最多 12 张；暂存 60 秒、最长边 1280、单图最多 2 MiB。
- 每分钟至多一次有限游戏互动；默认每场 120 分钟；无语音合成，只播放游戏声音。
- 真正生命回复 I、抗性提升 I、死亡不掉落；模型知道三个规则，固定观众小字说明两个 Buff。
- 新模型请求前检查官方 CNY 总可用余额与费用预留，低于 1 元或查询失败时停止；内部原因不播给观众。
- 端口保持 21940 / 25586 / 25587；进程手动启动/停止，无新增自启、计划任务或系统环境变量。
- 凭据留在原本机私有位置；图像、完整请求体、世界、依赖不提交、不进入观众接口。
- 用户手机连续看 20 分钟的仅自己可见直播是最终验收；等待用户确认期间不得宣布全部完成或开放直播间。

## Review Focus

- 游戏客户端退出但控制台还活着：停止模型请求，取消旧任务，不向错误的玩家或世界继续发动作（Task 2 / 5）。
- 同批先截图后挖掘，或截图抓取期间点击暂停：后续动作不执行，图片不跨暂停/恢复流入新请求（Task 3 / 4）。
- 上游工具返回图片或大段 base64：不能被通用 JSON 截断、日志、历史保存误处理（Task 3 / 4）。
- 原生按键控制与 Baritone 同时工作或连接断开：先释放全部动作所有权，暂停后不残留行走、攻击或右键（Task 2 / 5）。
- 图片被官方接口拒绝或请求超时：不假称看图成功、不盲目重试、保持费用保留线，能向模型如实解释或保存暂停（Task 4 / 6）。

## Files and interfaces

| 文件 | 职责 |
|---|---|
| `scripts/prepare_native_client.py`, `scripts/setup_native.ps1` | 固定并校验原版/Fabric/Mod 依赖，生成独立客户端启动参数 |
| `client-addon/` | 小型 Fabric 辅助 Mod，在 mcpfabric 的同一 router 注册 Baritone 与游戏截图约束；不增加监听端口 |
| `src/native-client.mjs` | 启动/结束本项目拥有的真实客户端，读取桥配置，确认世界与玩家 |
| `src/client-bridge.mjs` | 固定本机 HTTP RPC 连接，认证、超时和类型化结果；令牌不进入错误文本 |
| `src/client-actions.mjs`, `src/client-state.mjs` | 有界状态摘要、工具目录、单任务执行与取消 |
| `src/vision.mjs` | 截图校验、冷却/配额、临时图像与清理 |
| `src/agent.mjs`, `src/runtime.mjs`, `src/deepseek.mjs` | 看图消息顺序、生命周期与费用控制 |
| `tests/client.test.mjs`, `tests/vision.test.mjs`, 现有 agent/runtime 测试 | 少量长期保留的接口与关键行为回归 |

共同返回类型：`ActionResult={state:'succeeded'|'failed'|'cancelled', result?, error?}`。桥端 RPC 遵循上游 `{method,params}` 请求与 `{ok,result,error}` 回复。复杂任务只由适配层串行持有一次执行权。

## Task 1: 可回退的真正生存客户端

**Files:** 修改 `vendor-lock.json`, `THIRD_PARTY.md`, `.gitignore`；新增 `scripts/prepare_native_client.py`, `scripts/setup_native.ps1`, `src/native-client.mjs`；运行数据放 `runtime/native-client`, `data/native-client`。

**Interfaces:** `NativeClient.start(settings)`, `NativeClient.close()`, `NativeClient.running()`；`start` 只在客户端正常进入同一服务端并可读 `DeepSeekFish` 状态后返回，失败不启动模型。

- [x] **Step 1:** 检查现有工作区未提交内容和忽略规则，提交本项目已有运行代码为迁移前检查点；不混入世界、日志、凭据。新建功能分支/隔离工作区，并保持当前运行入口能回退。命令 `git status --short; git diff --check; node --test tests/*.test.mjs`。Expected: 旧测试通过，暂存内容只含本项目代码文档。
- [x] **Step 2:** 先保存并停止旧服务，复制 `data/worlds/rehearsal` 和现有启动/设置文件到忽略的 `data/backups/native-migration-<timestamp>`，记录文件数量及关键存档 SHA256。Expected: 备份独立可读，旧 Forge 路径无变化。
- [x] **Step 3:** 固定 mcpfabric `75c9cb2eb4ff7865b4a9afe8930269ba67280c66`，核对 1.21.4 JAR SHA256 `c93fb180c79d99b395a6ad41c9688717d5ca9fe28749541ea71d5b15bb5ac3b7`；Baritone API Fabric 1.13.1 SHA256 `bfb79c3cdb8fe1f7697999b1f9c7f08ea29775f3b69d48ad90c387690ee67b05`。从 Fabric 官方元数据选择满足 `>=0.19.5` 的加载器及对应 1.21.4 Fabric API，并把实际版本与摘要写入锁文件。下载失败只重试该依赖，不安装到全局实例。
- [x] **Step 4:** 复用现有官方客户端资源下载逻辑，以 Fabric 客户端主类生成启动参数；账号改为 `DeepSeekFish`，使用标准离线 UUID，游戏目录独立。配置 `pauseOnLostFocus:false`、中文、1280×720 起始窗口、游戏音乐关闭，保留音效。桥绑定 `127.0.0.1:25587`、认证开启、worldWrite/commands/UI 通用操作关闭，playerControl/vision 开启。DSH API key 不复制进游戏配置。
- [x] **Step 5:** 在复制出来的排练世界验证：旧账号退出后新客户端生存入服，同一个玩家 UUID、背包与位置保留，截图可见原生血条/饱食度/快捷栏。读取桥 `session.info` / `player.getState`，Expected: `player=DeepSeekFish`、`gameMode=survival`，与服务端和画面一致。
- [x] **Step 6:** 提交安装与启动代码，更新计划勾选及证据。命令 `git diff --check; node --check src/native-client.mjs`。Expected: 无语法错误、无依赖/凭据入库。

## Task 2: 统一游戏动作和状态，保持可暂停

**Files:** 新增 `src/client-bridge.mjs`, `src/client-state.mjs`, `src/client-actions.mjs`, `client-addon/`；修改 `src/mcp.mjs`, `prompts/game.md`；新增 `tests/client.test.mjs`。

**Interfaces:** `ClientBridge.call(method,params,{signal}={})`；`ClientActions.connect()`, `status()`, `tools()`, `execute(name,args,{signal,remainingMs})`, `cancel()`, `close()`；`ClientActions.catalogue` 只包含已实现且当前可用的游戏工具。

- [ ] **Step 1:** 写失败用例：HTTP 401、非 JSON、连接关闭、错误玩家、任务未取消时第二个任务拒绝，以及取消后所有按键释放；运行 `node --test tests/client.test.mjs`，Expected: 新接口未实现导致失败。

```js
test('第二个主要任务不得抢占第一个', async () => {
  const bridge = new ClientBridge({url:'http://127.0.0.1:25587', token:'test', fetchImpl: async () => new Response(JSON.stringify({ok:true,result:{}}))});
  const actions = new ClientActions({bridge});
  actions.active = {id:'first'};
  await assert.rejects(actions.execute('travel_to',{x:0,y:64,z:0},{}), /BUSY/);
});
```

- [x] **Step 2:** 实现固定回环桥与清洗过的错误，不允许模型指定 RPC 方法。`status()` 合并 `player.getState`, `player.getInventory`, `perception.entities`, `nav.status` 为现有 `result.situation` 格式；保留实际非空格，生物最多 16 组、近处敌人优先，省略时给 `omitted` 计数，不截断 JSON。
- [x] **Step 3:** 复用上游 MIT 的采集、合成、容器和记忆能力，工具白名单包括真实状态/局部感知/配方、旅行、采集、合成、装备、进食、容器、单目标交互、任务取消。新底座的 action/job 结果转换为 `ActionResult`，不能继续按旧 Mineflayer 的 actionId 字段盲目轮询。
- [x] **Step 4:** 编写小型 Fabric addon，通过 `McpFabric.router().register(...)` 和 `ClientMc.call(...)` 注册 `fish.navigate`, `fish.navigationStatus`, `fish.cancel`, `fish.eat`, `fish.equip`, `fish.attack`, `fish.useBlock`。导航使用 `BaritoneAPI.getProvider().getPrimaryBaritone().getCustomGoalProcess().setGoalAndPath(new GoalNear(x,y,z,reach))`，取消调用 Baritone pathing behavior 并释放原生移动、攻击、使用键。先停止 MCP 原生导航，确保一个动作所有者；客户端失联后旧控制权不能恢复。
- [ ] **Step 5:** 暴露熔炼、桶、传送门、投掷/射箭等游戏技能时，仅使用实际物品和原生交互；每个动作都读取真实状态核实结果。主线缺失能力必须先补齐或明确标为缺失，不添加虚假的打龙工具或整局通关程序。
- [ ] **Step 6:** 实际移动、采木并捡拾、工作台合成、吃东西、装备、熔炼、攻击测试目标，并在导航时暂停和断开桥各一次。Expected: 工具结果与背包/坐标/画面一致；危险测试只在独立排练副本进行，保留人工介入记录。运行 `node --test tests/client.test.mjs` 和 addon 对应版本 Gradle build，Expected: 全通过；提交本任务。

## Task 3: 仅游戏帧的截图与频率控制

**Files:** 新增 `src/vision.mjs`, `tests/vision.test.mjs`；修改 `client-addon/` 与游戏工具目录。

**Interfaces:** `VisionDiagnostics({capture,now})`；`request({reason,symptom},{signal}) -> metadata`；`peek() -> {id,at,mime,base64,width,height}|null`；`consumed(id)`, `clear()`。`capture` 调用游戏桥，不接受窗口/路径参数。`metadata` 不含 base64 或文件路径。

- [ ] **Step 1:** 写关键失败用例，运行 `node --test tests/vision.test.mjs`，Expected: 尚未实现而失败。

```js
const PNG_1X1='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS1cAAAAASUVORK5CYII=';
test('成功截图后冷却且过期图片不再可用', async () => {
  let now=0, captures=0;
  const v=new VisionDiagnostics({now:()=>now,capture:async()=>{captures++;return {format:'png',width:1,height:1,base64:PNG_1X1};}});
  const first=await v.request({reason:'持续挖掘却没有方块变化，需要核对游戏画面',symptom:'unexpected_failure'},{});
  await assert.rejects(v.request({reason:'同一个位置仍然不理解为何失败，需要再次核对',symptom:'confused'},{}),/COOLDOWN/);
  now=60001;
  assert.equal(v.peek(),null);
  assert.equal(captures,1);
  assert.ok(!JSON.stringify(first).includes(PNG_1X1));
});
```

`PNG_1X1` 在测试文件中定义为真实单像素 PNG base64，只用于协议测试；另外测试随机字节、尺寸伪报、超过 2 MiB、未来时间、滚动一小时第 13 张、重叠请求、capture 异常、暂停中清理和相同图像摘要。

- [x] **Step 2:** 注册 `inspect_game_screen`，参数和描述遵循设计；目录中不得同时开放无约束的原始 screenshot 工具。冷却与配额在程序执行，失败不谎报成功。
- [x] **Step 3:** addon 通过游戏 framebuffer 主线程截帧，拒绝不可渲染/最小化状态；用 Java 图像 API 等比例限制最长边 1280，输出 PNG/JPEG。临时文件在 finally 清理；不调用桌面截图 API。Node 端检查文件头、像素尺寸、解码后体积与类型，才放入单张内存槽；通过 Hash 标记重复帧。
- [ ] **Step 4:** 真客户端分别在游戏中、背包界面、失焦、最小化/退出状态调用截图。Expected: 正常图有 HUD/游戏界面，失效时明确错误，无桌面或直播伴侣画面；运行图像测试并提交本任务。

## Task 4: 图片真正反馈给 DeepSeek，且只发送一次

**Files:** 修改 `src/agent.mjs`, `src/deepseek.mjs`, `tests/agent.test.mjs`, `tests/core.test.mjs`；使用 Task 3 的 `VisionDiagnostics`。

**Interfaces:** `Agent.execute` 可调用 `runtime.vision.request`；`Agent.run` 在下一次请求取得 `vision.peek()`，完成后 `vision.consumed(id)`；`reserveFor(body)` 区分文本与图像，不按 base64 长度估算图像 token。

- [ ] **Step 1:** 写假模型返回“截图 + 采集”同批请求的测试：采集不得执行，所有 tool_call_id 都有 tool 结果，图片在紧接着的 user 消息中只出现一次；下一轮和保存历史里没有图片。增加截图等待中 pause、API 400/timeout、余额刚好不足、停止后恢复不发送旧图的测试。运行 `node --test tests/agent.test.mjs tests/core.test.mjs`，Expected: 新场景先失败。

```js
function assertVisionMessage(body) {
  const last=body.messages.at(-1);
  assert.equal(last.role,'user');
  assert.equal(last.content.filter(x=>x.type==='image_url').length,1);
  assert.match(last.content.find(x=>x.type==='image_url').image_url.url,/^data:image\/(png|jpeg);base64,/);
  assert.ok(body.messages.filter(x=>x.role==='tool').every(x=>typeof x.content==='string'));
}
```

- [x] **Step 2:** 构造 user `content=[{type:'text',text:latestStateAndReason},{type:'image_url',image_url:{url:dataUrl,detail:'original'}}]`；不得把图片塞进 tool/system/assistant。补齐同批工具响应后再看图，后续主要动作返回尚未执行。图像内容不送 `compactHistory`/`Agent.save`，只持久化截图 ID、时间、原因与模型本轮结论。API 未成功时不标“模型已看过”；超时保存暂停，不自动重复付费调用。
- [x] **Step 3:** `reserveFor` 遍历消息中的图像块，图像 token 预留 `imageCount*1024`，文字仍采用现有保守字节上界；未知多模态块拒绝或给清晰错误。使用一张约 1 MiB 的假 base64 验证预留不随 base64 长度膨胀，同时大于图像与输出上限所需费用。
- [x] **Step 4:** 在新排练客户端实际执行一次截图工具并送官方 DeepSeek，要求它说明当前是否打开背包、看到哪些 HUD/障碍，并与图像核对。记录实际 model、prompt/completion/cache token 和是否拒图，不保存完整含图请求；执行两轮确认第二轮不重发旧图。Expected: 官方确实接受游戏图片；一次捕获一次图像上传；本机暂停和费用门槛仍生效。通过测试并提交本任务。

## Task 5: 运行编排、原有规则与直播画面

**Files:** 修改 `src/runtime.mjs`, `src/server.mjs`, `src/state.mjs`, `src/config.mjs`, `src/minecraft.mjs`, `web/control.mjs`, `web/index.html`, `web/overlay.css`, `tests/runtime.test.mjs`；保留旧后端回退入口。

**Interfaces:** `Runtime.prepare/start/pause/stop/close` 保持控制页 API；`pause` 先 abort 和 `vision.clear`，再取消所有动作并 freeze/save；暂停保持真正客户端画面，stop 才退出该客户端。后台连接检查只复用已有 timer，不另加守护进程。

- [ ] **Step 1:** 增加“截图中暂停”“准备中退出”“两个暂停请求重叠”“客户端死掉”“不同世界/玩家身份”的失败测试，观察先失败；运行 `node --test tests/runtime.test.mjs`。Expected: 没有并发关闭/重开或旧任务复活，测试失败明确指向缺失保护。
- [x] **Step 2:** 准备顺序为停旧角色→服务端→真客户端→桥和身份→状态与辅助规则→冻结→ready。开始前刷新余额与状态；暂停使用共享 promise，不在准备中强行清 busy 导致启动与退出竞态。客户端断线停止新模型请求，重连必须明确读到同一玩家世界才继续。
- [x] **Step 3:** 检查数据包只给 DeepSeekFish 两个 I 级效果、keepInventory true；对新客户端做死亡/复活检查。窗口失焦时不打开暂停菜单、不截黑帧冒充成功。不向模型开放摄像机、OP 或后台系统指令。
- [ ] **Step 4:** 面板显示截图次数/最近诊断原因/失败状态，观众接口继续只给固定小字、筛选回复和普通余额气泡；图片和暂停原因不进入观众接口。小鲸鱼左下朝右，位置避开原生 HUD；复用用户已调好的游戏素材和缩放，必要时只重新选择客户端窗口。
- [ ] **Step 5:** 运行 `node --test tests/*.test.mjs`，保留原 Python 评论协议烟测；实测开始/暂停/继续、到时、客户端断开、关闭控制台。Expected: 不残留模型请求、按键、项目进程或监听端口；通过后提交本任务。

## Task 6: 本地实测、20 分钟仅自己可见直播及交付

**Files:** 更新 `README.md`, `docs/使用说明.md`, `docs/验收.md`, `docs/方案.md`，同步本机知识库的项目入口及本机系统改动记录的运行环境/历史；清理 `outputs` 一次性探针与便携工具解压缓存。

- [ ] **Step 1:** 无人工策略输入的有限短局：模型读取状态、采集、合成、恢复失败并能按需截图；核对 tool 结果和画面。记录真实调用次数与 token；实际失败就修根因，不以启动成功作为验收。
- [ ] **Step 2:** 真游戏画面加入直播伴侣场景三，确认第一视角、HUD、角色与气泡、游戏应用音频及麦克风状态；与用户核对标题和 Minecraft 分类。保持用户设置的仅自己可见，不擅自开放直播间。
- [ ] **Step 3:** 安排一场 20 分钟排练，只在启动前将本次时长临时设为 20；用户开始仅自己可见推流并用手机连续观察。记录首次/末次状态与计时暂停；检查是否冻结卡顿、HUD变化、音效、气泡至少显示数次及一次截图诊断后的正常继续。真实弹幕若无实际输入，仍单独标未验收。
- [ ] **Step 4:** 到时保存暂停，核对后续没有新模型请求，用户处理结束推流。询问用户手机实看是否通过；未答复时明确保持“待手机验收”，不将整个任务标完成。恢复默认 120 分钟设置，但不自行开始下一场。
- [ ] **Step 5:** 保留少量核心回归；清理本任务一次性探针和临时图像，保留用户存档、回退备份和几项验收证据。更新当前总览，把旧摄影架构说明移为历史；记录进程入口、端口、停止/卸载方法，不复制凭据。
- [ ] **Step 6:** 新上下文整体代码审查，优先解决影响实际行为的发现；运行最终检查。命令 `node --test tests/*.test.mjs; git diff --check; git status --short`。Expected: 核心测试通过、代码文档一致、无密钥/图片/世界/依赖进提交；地狱、末地、打龙、2 小时稳定性未测就继续列未验证。提交代码，不擅自推远程或开放直播间。

## Plan self-review

书面设计的客户端、单任务、真实截图、费用、暂停、复活、直播与手机验收均落到对应任务；五项 Review Focus 分别进入 client/vision/agent/runtime 的测试与实际运行检查。图片消息限定 user，任务结果类型在 Tasks 2–5 保持一致。计划不把任何未安装底座、组合依赖或未执行测试称为可用。Task 6 的人工手机验收是外部完成条件，代码完成后仍等待用户实际确认。
