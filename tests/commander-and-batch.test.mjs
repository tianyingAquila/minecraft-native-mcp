import test from "node:test";
import assert from "node:assert/strict";
import { digTunnel } from "../src/tunnel.mjs";
import { dropItemsSafe } from "../src/drop.mjs";
import {
  buildAnthropicPayload,
  buildGeminiPayload,
  completeChat,
  maskApiKey,
  parseAnthropicResponse,
  parseGeminiResponse,
} from "../src/llm.mjs";
import { Commander, parseCommanderDecision } from "../src/commander.mjs";
import { Store } from "../src/state.mjs";

test("dropItemsSafe 支持批量 slots 与 items 一次挖坑全部丢完，且兼容旧单格参数", async () => {
  const hotbar = [
    { slot: 0, id: "minecraft:diamond_pickaxe", count: 1, damage: 10, maxDamage: 1561 },
  ];
  let main = [
    { slot: 9, id: "minecraft:cobblestone", count: 64 },
    { slot: 10, id: "minecraft:diorite", count: 48 },
    { slot: 11, id: "minecraft:granite", count: 32 },
    { slot: 12, id: "minecraft:dirt", count: 20 },
  ];
  let digCount = 0;
  const droppedCalls = [];
  const call = async (method, args = {}) => {
    if (method === "player.getState") {
      return { x: 10.5, y: 64, z: 10.5, health: 20, inWater: false, inLava: false };
    }
    if (method === "player.getInventory") {
      return { selectedSlot: 0, hotbar, main };
    }
    if (method === "fish.probeBlocks") {
      return {
        blocks: args.positions.map((p) => {
          // Solid walls on east side so it digs a single side pit
          const isEastWall = p.x === 11 && p.z === 10;
          return {
            ...p,
            loaded: true,
            air: !isEastWall && p.y >= 64,
            fluid: false,
            blockEntity: false,
            falling: false,
            hardness: isEastWall ? 1.5 : 0,
            id: isEastWall ? "minecraft:stone" : "minecraft:air",
          };
        }),
      };
    }
    if (method === "fish.dropAimed") {
      droppedCalls.push(args);
      main = main
        .map((s) => {
          if (s.slot !== args.slot) return s;
          if (args.wholeStack || args.count >= s.count) return null;
          return { ...s, count: s.count - args.count };
        })
        .filter(Boolean);
      return { ok: true };
    }
    return {};
  };
  const mine = async () => {
    digCount++;
    return { broke: "minecraft:stone" };
  };

  // Batch via slots + items
  const res = await dropItemsSafe(
    {
      slots: [9, 10],
      items: [{ slot: 12, count: 12 }],
    },
    { call, mine, sleep: async () => {} },
  );
  assert.equal(res.batch, true);
  assert.equal(res.method, "dug_pit");
  assert.equal(digCount, 3, "only digs one 3-block side pit for the entire batch");
  assert.equal(droppedCalls.length, 3);
  assert.equal(res.totalDropped, 64 + 48 + 12);
  assert.equal(main.find((s) => s.slot === 12)?.count, 8);
  assert.equal(main.find((s) => s.slot === 11)?.count, 32);
  assert.equal(res.freeSlots, 33);
});

test("digTunnel 满包中断时返回完整 36 格背包摘要，且安全平道允许疾跑提速", async () => {
  let clock = 0;
  let aim = { x: 0.5, y: 65.62, z: 0.5 };
  const air = new Set(["0,64,0", "0,65,0"]);
  const self = {
    x: 0.5,
    y: 64,
    z: 0.5,
    health: 20,
    food: 20,
    air: 300,
    inWater: false,
    onGround: true,
    dimension: "minecraft:overworld",
    gameMode: "survival",
  };
  const sprints = [];
  const call = async (method, args = {}) => {
    if (method === "player.getState") return { ...self };
    if (method === "player.getInventory") {
      return {
        selectedSlot: 0,
        hotbar: [{ slot: 0, id: "minecraft:iron_pickaxe", count: 1, maxDamage: 250, damage: 10 }],
        main: [],
      };
    }
    if (method === "perception.entities") return { entities: [] };
    if (method === "fish.probeBlocks" || method === "perception.blocks") {
      return {
        blocks: args.positions.map((p) => {
          const empty = air.has(`${p.x},${p.y},${p.z}`);
          return {
            ...p,
            loaded: true,
            id: empty ? "minecraft:air" : "minecraft:stone",
            air: empty,
            hardness: empty ? 0 : 1.5,
            fullSupport: !empty,
            falling: false,
            fluid: false,
            blockEntity: false,
            canHarvest: true,
            bestSlot: 0,
          };
        }),
      };
    }
    if (method === "interact.breakBlock") air.add(`${args.x},${args.y},${args.z}`);
    if (method === "control.lookAt") aim = args;
    if (method === "control.setInput" && args.forward) {
      sprints.push(Boolean(args.sprint));
      self.x = aim.x;
      self.z = aim.z;
    }
    return {};
  };
  const res = await digTunnel(
    { direction: "east", length: 2, slope: "level" },
    { call, now: () => clock, sleep: async (ms) => { clock += ms; } },
  );
  assert.equal(res.status, "completed");
  assert.equal(res.completedSteps, 2);
  assert.ok(sprints.some(Boolean), "level safe tunnel should allow sprinting");

  // Full inventory test
  const fullInv = {
    selectedSlot: 0,
    hotbar: Array.from({ length: 9 }, (_, i) => ({ slot: i, id: "minecraft:cobblestone", count: 64 })),
    main: Array.from({ length: 27 }, (_, i) => ({ slot: i + 9, id: "minecraft:diorite", count: 64 })),
  };
  const fullRes = await digTunnel(
    { direction: "east", length: 1, slope: "level" },
    {
      call: async (m, a) => (m === "player.getInventory" ? fullInv : call(m, a)),
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
    },
  );
  assert.equal(fullRes.reason, "inventory_full");
  assert.equal(fullRes.inventory.length, 36);
  assert.equal(fullRes.inventory[0].location, "hotbar");
  assert.equal(fullRes.inventory[9].location, "main");
});

test("llm.mjs 支持 Gemini 与 Anthropic 原生协议转换、OpenAI 兼容清理 thinking 以及 Key 脱敏", async () => {
  assert.equal(maskApiKey("sk-1234567890abcdef"), "sk-1***cdef");
  assert.equal(maskApiKey("short"), "***");
  assert.equal(maskApiKey(""), "");

  const req = {
    model: "gemini-2.5-pro",
    messages: [
      { role: "system", content: "你是教练" },
      { role: "user", content: "汇报状态" },
    ],
    tools: [
      {
        type: "function",
        function: {
          name: "drop_items",
          description: "丢弃物品",
          parameters: {
            type: "object",
            additionalProperties: false,
            properties: { slots: { type: "array", items: { type: "integer" } } },
          },
        },
      },
    ],
    tool_choice: "required",
    max_tokens: 1024,
    temperature: 0.3,
    thinking: { type: "disabled" },
  };

  const gPayload = buildGeminiPayload(req, { responseMimeType: "application/json" });
  assert.equal(gPayload.systemInstruction.parts[0].text, "你是教练");
  assert.equal(gPayload.toolConfig.functionCallingConfig.mode, "ANY");
  assert.equal(gPayload.tools[0].functionDeclarations[0].parameters.additionalProperties, undefined);
  assert.equal(gPayload.generationConfig.responseMimeType, "application/json");

  const gParsed = parseGeminiResponse({
    candidates: [
      {
        finishReason: "STOP",
        content: {
          parts: [
            { text: "内部思考", thought: true },
            { text: '{"decision":"silent","observation":"稳步推进"}' },
          ],
        },
      },
    ],
    usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 80, cachedContentTokenCount: 400 },
  });
  assert.equal(gParsed.choices[0].message.content, '{"decision":"silent","observation":"稳步推进"}');
  assert.equal(gParsed.usage.prompt_tokens, 1200);
  assert.equal(gParsed.usage.prompt_cache_hit_tokens, 400);

  const aPayload = buildAnthropicPayload(req, "claude-sonnet-4-6");
  assert.equal(aPayload.system, "你是教练");
  assert.equal(aPayload.tool_choice.type, "any");
  const aParsed = parseAnthropicResponse({
    stop_reason: "end_turn",
    content: [
      { type: "text", text: "准备丢弃" },
      { type: "tool_use", id: "toolu_1", name: "drop_items", input: { slots: [9, 10] } },
    ],
    usage: { input_tokens: 500, cache_read_input_tokens: 300, output_tokens: 45 },
  });
  assert.equal(aParsed.choices[0].message.tool_calls[0].function.name, "drop_items");
  assert.equal(aParsed.usage.prompt_tokens, 800);
  assert.equal(aParsed.usage.prompt_cache_hit_tokens, 300);

  // OpenAI custom endpoint strips DeepSeek-only thinking field
  let capturedBody;
  await completeChat(req, {
    config: { provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-5" },
    apiKey: "sk-test-openai",
    fetchImpl: async (_url, init) => {
      capturedBody = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { role: "assistant", content: "ok" } }],
          usage: { prompt_tokens: 10, completion_tokens: 2 },
        }),
      };
    },
  });
  assert.equal(capturedBody.thinking, undefined);
  assert.equal(capturedBody.model, "gpt-5");
});

test("Commander 正确区分 silent / advise、维护滚动日志，外部/未启用模式显示无消耗", async () => {
  assert.deepEqual(
    parseCommanderDecision('```json\n{"decision":"silent","observation":"正在高效挖铁","instruction":""}\n```'),
    { decision: "silent", observation: "正在高效挖铁", instruction: "" },
  );
  assert.deepEqual(
    parseCommanderDecision('{"decision":"advise","observation":"缺食物","instruction":"去东边平原杀牛"}'),
    { decision: "advise", observation: "缺食物", instruction: "去东边平原杀牛" },
  );

  const store = new Store({ persist: false });
  store.settings.commander = {
    mode: "external",
    intervalSeconds: 180,
    provider: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-2.5-pro",
    godView: true,
  };
  const runtime = {
    store,
    mcp: { bridge: null },
    agent: {
      currentSnapshot: null,
      notes: "已有铁镐",
      memory: "主世界平原出生",
      recentActionLog: [{ at: "23:10:00", tool: "travel_to", state: "succeeded", ms: 3200 }],
    },
  };
  const commander = new Commander(runtime, {
    chatFn: async () => ({
      choices: [
        {
          message: {
            content: JSON.stringify({
              decision: "silent",
              observation: "正在正常采集原木，暂不打扰。",
              instruction: "",
            }),
          },
        },
      ],
      usage: { prompt_tokens: 1500, completion_tokens: 40 },
    }),
  });

  // External mode -> noCost
  const extBal = await commander.refreshBalance();
  assert.equal(extBal.noCost, true);
  assert.match(extBal.label, /无消耗/);

  // Build brief works without key for external agent
  const brief = await commander.buildBrief({ includeGodView: false });
  assert.equal(brief.executorMemory.notes, "已有铁镐");
  assert.equal(brief.recentActions.length, 1);

  // Builtin mode with mocked credential
  store.settings.commander.mode = "builtin";
  commander.credential = () => ({ apiKey: "fake-key", hasKey: true, source: "local", mask: "fake***key" });

  // 1st inspect: silent -> does not set advisor, logs silent
  await commander.inspectOnce({ trigger: "manual" });
  assert.equal(store.advisor, null);
  assert.equal(store.commanderUsage.silentCount, 1);
  assert.equal(store.commanderLogs.at(-1).decision, "silent");

  // 2nd inspect: advise -> updates advisor and logs advise
  commander.chatFn = async () => ({
    choices: [
      {
        message: {
          content: JSON.stringify({
            decision: "advise",
            observation: "原木只有2根就下矿容易缺木",
            instruction: "先回地表砍半组原木再一次性下矿。",
          }),
        },
      },
    ],
    usage: { prompt_tokens: 1600, completion_tokens: 55 },
  });
  await commander.inspectOnce({ trigger: "timer" });
  assert.equal(store.advisor.text, "先回地表砍半组原木再一次性下矿。");
  assert.equal(store.commanderUsage.adviseCount, 1);
  assert.equal(store.commanderLogs.at(-1).decision, "advise");
});
