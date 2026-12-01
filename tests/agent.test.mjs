import test from "node:test";
import assert from "node:assert/strict";
import { Agent } from "../src/agent.mjs";
import { Store } from "../src/state.mjs";
import { VisionDiagnostics } from "../src/vision.mjs";
function fakeRuntime() {
  const store = new Store({ persist: false });
  store.status = "running";
  return {
    store,
    mcp: {
      status: async () => ({ health: 20 }),
      tools: () => [],
      catalogue: [],
    },
    observe() {},
    async pause(code) {
      store.status = "paused";
      this.paused = code;
      this.agent.abort();
    },
  };
}

test('只更新阶段目标时保留旧地点记忆，显式更新notes才替换',async()=>{
 const r=fakeRuntime(),a=new Agent(r);a.notes='地狱门在10,64,20';a.save=()=>{};
 await a.execute('set_goal',{goal:'收集珍珠'});assert.equal(a.notes,'地狱门在10,64,20');
 await a.execute('set_goal',{goal:'寻找末地门',notes:'已收集14颗珍珠'});assert.equal(a.notes,'已收集14颗珍珠');
 await assert.rejects(a.execute('set_goal',{goal:''}));
});
test('连续两次短等后要求实际动作，过滤等待；不再原地等20秒',async()=>{
 const r=fakeRuntime();let rounds=0;const executed=[];
 r.mcp.tools=()=>['wait_for_game','fight_entity'].map(name=>({type:'function',function:{name,parameters:{type:'object',properties:{},additionalProperties:false}}}));r.mcp.execute=async(name,args)=>{executed.push(name);return {state:'succeeded',result:{}};};
 const a=new Agent(r,{balanceFn:async()=>({micros:20000000,currency:'CNY',available:true,checkedAt:Date.now()}),chatFn:async body=>{
  rounds++;if(rounds===3){assert.equal(body.tool_choice,'required');assert.ok(!body.tools.some(t=>t.function.name==='wait_for_game'));}
  return {choices:[{message:{tool_calls:[{id:'step-'+rounds,type:'function',function:{name:rounds<3?'wait_for_game':'fight_entity',arguments:JSON.stringify({seconds:5,say:'先核对一下眼前的情况。'})}}]}}]};
 }});a.load=()=>{};a.save=()=>{};r.agent=a;await a.begin({maxRounds:3});assert.deepEqual(executed,['wait_for_game','wait_for_game','fight_entity']);assert.equal(r.paused,'test_complete');
});
test('模型不选动作时进入主动恢复和强制工具选择，不因无进展结束冒险',async()=>{
 const r=fakeRuntime();let rounds=0;
 r.mcp.tools=()=>[{type:'function',function:{name:'recover_position',parameters:{type:'object',properties:{}}}}];r.mcp.execute=async()=>({state:'interrupted',result:{reason:'no_verified_exit'}});
 const a=new Agent(r,{balanceFn:async()=>({micros:20000000,currency:'CNY',available:true,checkedAt:Date.now()}),chatFn:async body=>{rounds++;if(rounds>1)assert.equal(body.tool_choice,'required');assert.equal(r.store.status,'running');return {choices:[{message:{content:'继续观察'}}]};}});
 a.load=()=>{};a.save=()=>{};r.agent=a;await a.begin({maxRounds:5});assert.equal(rounds,5);assert.equal(r.paused,'test_complete');assert.ok(r.store.events.some(e=>e.text.includes('主动诊断')));
});
test('恢复不能在尚未查看截图时自动移动，也不在近敌时自动截图耽误行动',async()=>{
 const r=fakeRuntime();let captures=0,moves=0;r.mcp.tools=()=>[{function:{name:'recover_position'}}];r.mcp.execute=async()=>{moves++;return {state:'interrupted',result:{reason:'enemy_nearby'}};};
 let pending={id:'pending-image'};r.vision={peek:()=>pending,availability:()=>({available:true}),request:async()=>{captures++;}};
 const a=new Agent(r);a.controller=new AbortController();a.save=()=>{};r.agent=a;await a.recoverActivity();assert.equal(moves,0);assert.equal(captures,0);
 pending=null;a.currentSnapshot={result:{situation:{vitals:{health:20},nearby:{hostiles:[{distance:3}]}}}};await a.recoverActivity();assert.equal(captures,0);assert.equal(moves,1);
});
test('人工取消不会被播报为游戏失败，也不会覆盖原本的行动短句',async()=>{
 const r=fakeRuntime(),a=new Agent(r);a.controller=new AbortController();r.agent=a;r.mcp.execute=async()=>{throw new DOMException('paused','AbortError');};
 await assert.rejects(a.gameAction('wait_for_game',{seconds:5},'等一下熔炉产出。'),e=>e.name==='AbortError');
 assert.equal(r.store.commentary.text,'等一下熔炉产出。');assert.equal(a.lastAction.result.state,'cancelled');assert.ok(r.store.events.at(-1).text.endsWith('cancelled'));
});
test("余额等待期间客户端断线，不再发送计费请求", async () => {
  const r = fakeRuntime();
  let connected = true, charged = 0;
  r.mcp.assertReady = async () => { if (!connected) throw new Error("客户端已断线"); };
  const a = new Agent(r, {
    balanceFn: async () => { connected = false; return {micros: 20000000, currency: "CNY", available: true, checkedAt: Date.now()}; },
    chatFn: async () => { charged++; return {choices: [{message: {content: "waiting"}}]}; },
  });
  r.agent = a;
  await a.begin({maxRounds: 1});
  assert.equal(charged, 0);
  assert.equal(r.store.status, "paused");
});
test('动作短句与动作共用一次模型请求，say不泄漏给严格游戏参数',async()=>{
 const r=fakeRuntime();let charged=0;
 r.store.goal='收集铁锭并制作全套铁装备';
 r.mcp.tools=()=>[{type:'function',function:{name:'collect_blocks',parameters:{type:'object',properties:{count:{type:'integer'}},required:['count'],additionalProperties:false}}}];
 r.mcp.execute=async(name,args)=>{assert.deepEqual(args,{count:1});return {state:'succeeded',result:'picked up'};};
 const a=new Agent(r,{balanceFn:async()=>({micros:20000000,currency:'CNY',available:true,checkedAt:Date.now()}),chatFn:async body=>{charged++;assert.ok(body.messages.at(-1).content.includes('当前阶段目标（直播目标板持续显示，阶段未改变时不要重写）：收集铁锭并制作全套铁装备'));assert.ok(body.tools[0].function.parameters.required.includes('say'));return {choices:[{message:{tool_calls:[{id:'action',type:'function',function:{name:'collect_blocks',arguments:'{"count":1,"say":"先去收集一些木头。"}'}}]}}]};}});
 a.load=()=>{};a.save=()=>{};r.agent=a;await a.begin({maxRounds:1});assert.equal(charged,1);assert.equal(r.store.overlayState().commentary.text,'先去收集一些木头。');
});
test('新环境信息进入决策并允许反应，同一发现不在下一轮重复标新',async()=>{
 const r=fakeRuntime();let calls=0;const event={id:'mine-1',sequence:1,at:Date.now(),salient:true,label:'疑似废弃矿井'};
 r.mcp.status=async()=>({result:{situation:{vitals:{health:20},spatial:{environment:{updates:[event]}}}}});
 r.mcp.tools=()=>[{type:'function',function:{name:'travel_to',parameters:{type:'object',properties:{},additionalProperties:false}}}];
 r.mcp.execute=async()=>({state:'succeeded',result:'moved'});
 const a=new Agent(r,{balanceFn:async()=>({micros:20000000,currency:'CNY',available:true,checkedAt:Date.now()}),chatFn:async body=>{calls++;const current=body.messages.at(-1).content;assert.ok(calls===1?current.includes('mine-1'):!current.includes('mine-1'));return {choices:[{message:{tool_calls:[{id:'env-'+calls,type:'function',function:{name:'travel_to',arguments:JSON.stringify({say:'先靠近看看有没有安全的入口。',...(calls===1?{reaction:'诶，这里好像有废弃矿井！'}:{})})}}]}}]};}});
 a.load=()=>{};a.save=()=>{};r.agent=a;await a.begin({maxRounds:2});assert.equal(r.store.reactionSeq,1);assert.equal(r.store.reaction.text,'诶，这里好像有废弃矿井！');
});
test('真实事件反应与下一步行动共用决策，元数据不传给严格游戏工具',async()=>{
 const r=fakeRuntime();let calls=0,executed=0;
 r.mcp.tools=()=>[{type:'function',function:{name:'attack_entity',parameters:{type:'object',properties:{uuid:{type:'string'}},required:['uuid'],additionalProperties:false}}}];
 r.mcp.status=async()=>({result:{situation:{vitals:{health:calls?19:20,airSupplyTicks:300},position:{inWater:false},nearby:{hostiles:[]}}}});
 r.mcp.execute=async(name,args)=>{executed++;assert.deepEqual(args,{uuid:'target'});if(executed===2){assert.equal(r.store.reaction.text,'刚才吓我一跳，还好血量撑住了。');assert.equal(r.store.commentary.text,'继续往下面探索。');}return {state:'succeeded',result:{missing:true,attacks:1},evidence:{healthBefore:20,lowestHealthObserved:18,healthAfter:19,targetType:'minecraft:skeleton',targetDeathObserved:false}};};
 const a=new Agent(r,{balanceFn:async()=>({micros:20000000,currency:'CNY',available:true,checkedAt:Date.now()}),chatFn:async body=>{calls++;if(calls===2){assert.ok(body.messages.at(-1).content.includes('"lowestObserved":18'));assert.ok(body.messages.at(-1).content.includes('"deathObserved":false'));}return {choices:[{message:{tool_calls:[{id:'event-'+calls,type:'function',function:{name:'attack_entity',arguments:JSON.stringify({uuid:'target',say:calls===1?'先应付眼前的敌人。':'继续往下面探索。',...(calls===2?{reaction:'刚才吓我一跳，还好血量撑住了。'}:{})})}}]}}]};}});
 a.load=()=>{};a.save=()=>{};r.agent=a;await a.begin({maxRounds:2});assert.equal(calls,2);assert.equal(executed,2);assert.equal(r.store.reactionSeq,1);
});

test("低余额时不请求模型且只在控制侧暂停", async () => {
  const r = fakeRuntime();
  let calls = 0;
  const a = new Agent(r, {
    balanceFn: async () => ({
      total: "0.99",
      micros: 990000,
      currency: "CNY",
      available: true,
      checkedAt: Date.now(),
    }),
    chatFn: async () => {
      calls++;
    },
  });
  r.agent = a;
  await a.begin();
  assert.equal(calls, 0);
  assert.equal(r.paused, "low_balance");
  assert.ok(!JSON.stringify(r.store.overlayState()).includes("low_balance"));
});
test("余额查询失败不会进入计费请求", async () => {
  const r = fakeRuntime();
  let calls = 0;
  const a = new Agent(r, {
    balanceFn: async () => {
      throw new Error("余额查询失败");
    },
    chatFn: async () => {
      calls++;
    },
  });
  r.agent = a;
  await a.begin();
  assert.equal(calls, 0);
  assert.equal(r.paused, "agent_error");
});
test("时长到期在读取余额与模型调用前停止", async () => {
  const r = fakeRuntime();
  r.store.runningMs = r.store.settings.durationMinutes * 60000;
  const a = new Agent(r, {
    balanceFn: async () => {
      throw new Error("不应执行");
    },
    chatFn: async () => {
      throw new Error("不应执行");
    },
  });
  r.agent = a;
  await a.begin();
  assert.equal(r.paused, "duration");
});
test("截图后先把图像交给模型，阻止同批后续行动且不重复上传或持久化图像", async () => {
  const r = fakeRuntime();
  let moves = 0;
  r.mcp.catalogue = [
    { name: "move", inputSchema: { type: "object", properties: {} } },
  ];
  r.mcp.execute = async () => {
    moves++;
    return { state: "succeeded" };
  };
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS1cAAAAASUVORK5CYII=";
  r.vision = new VisionDiagnostics({
    capture: async () => ({ format: "png", width: 1, height: 1, base64: png }),
  });
  const requests = [];
  const a = new Agent(r, {
    balanceFn: async () => ({
      total: "20",
      micros: 20000000,
      currency: "CNY",
      available: true,
      checkedAt: Date.now(),
    }),
    chatFn: async (body) => {
      requests.push(structuredClone(body));
      return {
        choices: [
          {
            message:
              requests.length === 1
                ? {
                    content: null,
                    tool_calls: [
                      {
                        id: "photo",
                        type: "function",
                        function: {
                          name: "inspect_game_screen",
                          arguments: JSON.stringify({
                            reason:
                              "游戏动作连续失败，需要观察当前是不是被界面遮挡",
                            symptom: "unexpected_failure",
                          }),
                        },
                      },
                      {
                        id: "after",
                        type: "function",
                        function: { name: "move", arguments: "{}" },
                      },
                    ],
                  }
                : { content: "已经观察诊断画面。" },
          },
        ],
      };
    },
  });
  a.load = () => {};
  let persisted = "";
  a.save = () => {
    persisted = JSON.stringify(a.history);
  };
  r.agent = a;
  await a.begin({ maxRounds: 3 });
  assert.equal(moves, 0);
  const second = requests[1].messages;
  assert.equal(second.at(-1).role, "user");
  assert.equal(
    second.at(-1).content.filter((x) => x.type === "image_url").length,
    1,
  );
  assert.match(
    second.find((x) => x.tool_call_id === "after").content,
    /OBSERVATION_REQUIRED/,
  );
  assert.ok(!JSON.stringify(requests[2]).includes("data:image/"));
  assert.ok(!persisted.includes(png));
});
test('停在死亡界面时程序自动点重生并告诉模型，不占用一次模型决策',async()=>{
 const r=fakeRuntime();let rounds=0;const executed=[];let screen='death';
 r.mcp.bridge={call:async method=>method==='screen.get'?{screen}:{}};
 r.mcp.tools=()=>['fight_entity'].map(name=>({type:'function',function:{name,parameters:{type:'object',properties:{},additionalProperties:false}}}));
 r.mcp.execute=async(name,args,options)=>{executed.push([name,options?.source]);if(name==='close_game_screen')screen='none';return {state:'succeeded',result:{}};};
 const a=new Agent(r,{balanceFn:async()=>({micros:20000000,currency:'CNY',available:true,checkedAt:Date.now()}),chatFn:async body=>{
  rounds++;const prompt=JSON.stringify(body.messages.at(-1));
  assert.equal(prompt.includes('刚刚死亡'),rounds===1);
  return {choices:[{message:{tool_calls:[{id:'step-'+rounds,type:'function',function:{name:'fight_entity',arguments:JSON.stringify({say:'回去继续打。'})}}]}}]};
 }});a.load=()=>{};a.save=()=>{};r.agent=a;await a.begin({maxRounds:2});
 assert.deepEqual(executed,[['close_game_screen','system'],['fight_entity','executor'],['fight_entity','executor']]);
});
