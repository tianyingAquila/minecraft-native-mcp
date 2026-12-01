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
import { isFurnaceFuel } from "../src/cook.mjs";
import { farmBlazeSpawner } from "../src/blaze-farm.mjs";
import { buildCanopyPlan, huntEnderman } from "../src/enderman-hunt.mjs";
import { barterPiglins, hasGoldArmor } from "../src/barter.mjs";
import { ClientActions, describeToolsForCommander } from "../src/client-actions.mjs";
import { buildPiglinBarterLootTable, createWorldFiles, PIGLIN_ENDER_PEARL_WEIGHT } from "../src/minecraft.mjs";
import { normalizeToolArgs } from "../src/tool-args.mjs";
import { digToPosition } from "../src/dig-to.mjs";
import { ensureSmoothClientOptions } from "../src/native-client.mjs";
import { fightEntity } from "../src/combat.mjs";
import { activateEndPortal } from "../src/portals.mjs";
import { sleepInBed } from "../src/sleep.mjs";
import { filterAgentTools } from "../src/agent.mjs";
import { mineBlock } from "../src/mining.mjs";
import { pillar, breakCrystal } from "../src/end-build.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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

  // Build brief works without key for external agent and includes full toolCatalog & workflowOverview
  runtime.agent.currentAction = { name: "dig_to_position", args: '{"x":10,"y":60,"z":10}', startedAt: Date.now() - 4000 };
  const brief = await commander.buildBrief({ includeGodView: false });
  assert.equal(brief.executorMemory.notes, "已有铁镐");
  assert.equal(brief.recentActions.length, 1);
  assert.equal(brief.currentAction.name, "dig_to_position");
  assert.match(brief.worldRules, /生命回复/);
  assert.match(brief.workflowOverview, /hunt_enderman/);
  assert.ok(Array.isArray(brief.toolCatalog) && brief.toolCatalog.some((t) => t.name === "hunt_enderman"));
  assert.ok(brief.toolCatalog.some((t) => t.name === "equip_item" && t.params.includes("offhand?")));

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

test("cook 燃料不再自动消耗烈焰棒，equip_item 支持副手装盾", async () => {
  assert.equal(isFurnaceFuel("minecraft:blaze_rod"), false);
  assert.equal(isFurnaceFuel("blaze_rod"), false);
  assert.equal(isFurnaceFuel("minecraft:coal"), true);
  assert.equal(isFurnaceFuel("minecraft:spruce_planks"), true);

  let offhand = null;
  const clicks = [];
  const actions = new ClientActions({
    bridge: {
      call: async (method, args = {}) => {
        if (method === "screen.close") return {};
        if (method === "player.getInventory") {
          return {
            selectedSlot: 0,
            hotbar: offhand ? [] : [{ slot: 7, id: "minecraft:shield", count: 1 }],
            main: [],
            offhand,
          };
        }
        if (method === "container.click") {
          clicks.push(args);
          if (args.slot === 45) offhand = { id: "minecraft:shield", count: 1 };
          return {};
        }
        return {};
      },
    },
  });
  const res = await actions.custom("equip_item", { slot: 7, offhand: true }, new AbortController().signal);
  assert.equal(res.offhand, true);
  assert.equal(res.item, "minecraft:shield");
  assert.ok(clicks.some((c) => c.slot === 43 && c.mode === "pickup"));
  assert.ok(clicks.some((c) => c.slot === 45 && c.mode === "pickup"));
  assert.ok(describeToolsForCommander().some((t) => t.name === "hunt_enderman"));
});

test("farmBlazeSpawner 低血时自动后撤搭掩体回血后再续刷，不再原地暴毙", async () => {
  let hp = 18;
  let rods = 0;
  let fightCalls = 0;
  let placedCover = 0;
  let simTime = 1_000_000;
  const call = async (method, args = {}) => {
    if (method === "fish.cancel" || method === "screen.close" || method === "fish.navigate") return {};
    if (method === "player.getState") {
      return { x: -245, y: 58, z: -233, health: hp, food: 18, dimension: "minecraft:the_nether", inLava: false };
    }
    if (method === "player.getInventory") {
      return {
        selectedSlot: 0,
        hotbar: [
          { slot: 0, id: "minecraft:iron_sword", count: 1 },
          { slot: 1, id: "minecraft:netherrack", count: 32 },
          ...(rods ? [{ slot: 2, id: "minecraft:blaze_rod", count: rods }] : []),
        ],
        main: [],
      };
    }
    if (method === "fish.probeBlocks") {
      return {
        blocks: (args.positions || []).map((p) => ({
          ...p,
          loaded: true,
          air: false,
          id: p.x === -249 && p.y === 58 && p.z === -233 ? "minecraft:spawner" : "minecraft:nether_bricks",
        })),
      };
    }
    if (method === "perception.entities") {
      return {
        entities: [
          { uuid: "11111111-1111-1111-1111-111111111111", type: "minecraft:blaze", x: -248, y: 58, z: -233, distance: 3 },
        ],
      };
    }
    return {};
  };

  const res = await farmBlazeSpawner(
    { x: -249, y: 58, z: -233, targetRods: 2, seconds: 60 },
    {
      call,
      now: () => simTime,
      sleep: async (ms) => {
        simTime += ms;
        if (hp < 18) hp = Math.min(20, hp + 3);
      },
      place: async () => {
        placedCover++;
      },
      fight: async () => {
        fightCalls++;
        if (fightCalls === 1) {
          hp = 8;
          rods = 1;
          return { status: "interrupted", reason: "player_danger", deathObserved: false };
        }
        rods = 2;
        return { status: "succeeded", reason: "target_defeated", deathObserved: true };
      },
    },
  );
  assert.equal(res.status, "succeeded");
  assert.equal(res.rodsGained, 2);
  assert.equal(res.recoveries, 1);
  assert.ok(placedCover >= 2);
});

test("huntEnderman 自动搭 2 格高 3x3 伞盖、对视拉仇恨击杀末影人并拾取末影珍珠", async () => {
  const plan = buildCanopyPlan({ x: 10, y: 64, z: 20 });
  assert.equal(plan.filter((c) => c.role === "roof").length, 9);
  assert.ok(plan.filter((c) => c.role === "roof").every((c) => c.y === 66));

  let pearls = 0;
  let endermanAlive = true;
  let endermanDist = 14;
  let pearlDropped = false;
  let lookedAtEyes = false;
  let placed = new Set();
  let simTime = 2_000_000;

  const call = async (method, args = {}) => {
    if (method === "fish.cancel" || method === "screen.close" || method === "fish.equip") return {};
    if (method === "fish.navigate") {
      if (pearlDropped) {
        pearls = 1;
        pearlDropped = false;
      }
      return {};
    }
    if (method === "fish.lookAt") {
      if (args.y >= 66) {
        lookedAtEyes = true;
        endermanDist = 3.0;
      }
      return {};
    }
    if (method === "fish.attack") {
      endermanAlive = false;
      pearlDropped = true;
      return { attacked: true, deathObserved: true };
    }
    if (method === "player.getState") {
      return { x: 10.5, y: 64, z: 20.5, health: 20, food: 20, dimension: "minecraft:the_nether", inLava: false };
    }
    if (method === "player.getInventory") {
      return {
        selectedSlot: 0,
        hotbar: [
          { slot: 0, id: "minecraft:iron_sword", count: 1 },
          { slot: 1, id: "minecraft:cobblestone", count: 32 },
          ...(pearls ? [{ slot: 2, id: "minecraft:ender_pearl", count: pearls }] : []),
        ],
        main: [],
      };
    }
    if (method === "fish.probeBlocks") {
      return {
        blocks: (args.positions || []).map((p) => {
          const key = `${p.x},${p.y},${p.z}`;
          return { ...p, loaded: true, air: !placed.has(key) };
        }),
      };
    }
    if (method === "perception.entities") {
      const entities = [];
      if (endermanAlive) {
        entities.push({
          uuid: "22222222-2222-2222-2222-222222222222",
          type: "minecraft:enderman",
          x: 10.5 + endermanDist,
          y: 64,
          z: 20.5,
          distance: endermanDist,
        });
      }
      if (pearlDropped) {
        entities.push({
          uuid: "33333333-3333-3333-3333-333333333333",
          type: "minecraft:item",
          item: { id: "minecraft:ender_pearl", count: 1 },
          x: 12.5,
          y: 64,
          z: 20.5,
          distance: 2.0,
        });
      }
      return { entities };
    }
    return {};
  };

  const res = await huntEnderman(
    { targetPearls: 1, seconds: 60 },
    {
      call,
      now: () => simTime,
      sleep: async (ms) => {
        simTime += ms;
      },
      place: async (pos) => {
        placed.add(`${pos.x},${pos.y},${pos.z}`);
      },
    },
  );
  assert.equal(res.status, "succeeded");
  assert.equal(res.canopyBuilt, true);
  assert.equal(res.killedEndermen, 1);
  assert.equal(res.pearlsGained, 1);
  assert.equal(lookedAtEyes, true);

  // Unreachable Enderman triggers 28s early exit instead of burning 150s
  let simTime2 = 3_000_000;
  const stuckRes = await huntEnderman(
    { targetPearls: 2, seconds: 120, buildCanopy: false },
    {
      call: async (method) => {
        if (method === "player.getState") {
          return { x: 0, y: 64, z: 0, health: 20, food: 20, dimension: "minecraft:overworld", inLava: false };
        }
        if (method === "player.getInventory") {
          return { selectedSlot: 0, hotbar: [{ slot: 0, id: "minecraft:iron_sword", count: 1 }], main: [] };
        }
        if (method === "perception.entities") {
          return {
            entities: [
              { uuid: "44444444-4444-4444-4444-444444444444", type: "minecraft:enderman", x: 18, y: 64, z: 0, distance: 18 },
            ],
          };
        }
        return {};
      },
      now: () => simTime2,
      sleep: async (ms) => {
        simTime2 += ms;
      },
    },
  );
  assert.equal(stuckRes.status, "interrupted");
  assert.equal(stuckRes.reason, "unreachable_enderman");
  assert.ok(simTime2 - 3_000_000 < 35000);
});

test("barterPiglins 穿金装备时自动走平地直换模式（支持持弩猪灵、免搭台、原地捡珍珠）", async () => {
  assert.equal(hasGoldArmor({ armor: [{ id: "minecraft:golden_boots" }] }), true);
  assert.equal(hasGoldArmor({ armor: [{ id: "minecraft:iron_chestplate" }] }), false);

  let clock = 0;
  let gold = 4;
  let pearls = 0;
  let offers = 0;
  let offhand = "minecraft:air";
  let ticksAfterOffer = 0;
  let dropPicked = false;
  let placedTower = 0;
  const piglin = {
    uuid: "55555555-5555-5555-5555-555555555555",
    type: "minecraft:piglin",
    x: 2.5,
    y: 74,
    z: 0.5,
    distance: 2.5,
    baby: false,
    health: 16,
    mainhand: "minecraft:crossbow",
  };

  const call = async (method) => {
    if (method === "player.getState") {
      return { x: 0.5, y: 74, z: 0.5, dimension: "minecraft:the_nether", onGround: true, health: 20, inLava: false, inWater: false };
    }
    if (method === "player.getInventory") {
      return {
        selectedSlot: 0,
        hotbar: [
          ...(gold > 0 ? [{ slot: 0, id: "minecraft:gold_ingot", count: gold }] : []),
          ...(pearls > 0 ? [{ slot: 1, id: "minecraft:ender_pearl", count: pearls }] : []),
        ],
        main: [],
        armor: [{ id: "minecraft:golden_boots" }],
      };
    }
    if (method === "fish.placeBlock") placedTower++;
    if (method === "fish.offerGold") {
      offers++;
      gold--;
      offhand = "minecraft:gold_ingot";
      ticksAfterOffer = 0;
      dropPicked = false;
    }
    if (method === "fish.navigate") {
      if (offers > 0 && !dropPicked) {
        pearls += 3;
        dropPicked = true;
      }
    }
    return {};
  };

  const query = async () => {
    if (offers > 0 && ++ticksAfterOffer > 1) offhand = "minecraft:air";
    return {
      entities: [
        { ...piglin, offhand },
        ...(offers > 0 && ticksAfterOffer > 1 && !dropPicked
          ? [{ uuid: `pearl-${offers}`, item: "minecraft:ender_pearl", count: 3, x: 2.2, y: 74, z: 0.5, distance: 1.8 }]
          : []),
      ],
    };
  };

  const res = await barterPiglins(
    { item: "ender_pearl", count: 3, goldBudget: 4, seconds: 60 },
    { call, query, now: () => clock, sleep: async (ms) => { clock += ms; } },
  );
  assert.equal(res.mode, "gold_armor_flat");
  assert.equal(res.towerBlocks, 0);
  assert.equal(placedTower, 0);
  assert.equal(res.status, "succeeded");
  assert.equal(res.gained, 3);
  assert.equal(res.goldSpent, 1);
});

test("barterPiglins 平地模式过滤不同高度层(>3.5格)猪灵并在连续2次未收金后拉黑该猪灵", async () => {
  let clock = 1000;
  let gold = 5;
  let offers = 0;
  const failCache = new Map();
  const baseCall = async (method) => {
    if (method === "player.getState") {
      return { x: 0.5, y: 93, z: 0.5, dimension: "minecraft:the_nether", onGround: true, health: 20, inLava: false, inWater: false };
    }
    if (method === "player.getInventory") {
      return {
        selectedSlot: 0,
        hotbar: [{ slot: 0, id: "minecraft:gold_ingot", count: gold }],
        main: [],
        armor: [{ id: "minecraft:golden_boots" }],
      };
    }
    if (method === "fish.offerGold") {
      offers++;
      gold--;
    }
    return {};
  };

  // 1) Piglin 6 blocks above (Y=99 vs Y=93) must be rejected before throwing any gold
  await assert.rejects(
    barterPiglins(
      { item: "ender_pearl", count: 2, goldBudget: 4, seconds: 60 },
      {
        call: baseCall,
        query: async () => ({
          entities: [
            { uuid: "66666666-6666-6666-6666-666666666666", type: "minecraft:piglin", x: 1, y: 99, z: 0.5, distance: 6.1, baby: false, health: 16 },
          ],
        }),
        now: () => clock,
        sleep: async (ms) => { clock += ms; },
        failCache,
      },
    ),
    /同高度层/,
  );
  assert.equal(offers, 0);

  // 2) Same-floor piglin that ignores 2 offers gets blacklisted on the 3rd call
  const stubbornPiglin = {
    uuid: "77777777-7777-7777-7777-777777777777",
    type: "minecraft:piglin",
    x: 2.5,
    y: 93,
    z: 0.5,
    distance: 2,
    baby: false,
    health: 16,
    offhand: "minecraft:air",
  };
  const r1 = await barterPiglins(
    { item: "ender_pearl", count: 2, goldBudget: 1, seconds: 30 },
    { call: baseCall, query: async () => ({ entities: [stubbornPiglin] }), now: () => clock, sleep: async (ms) => { clock += ms; }, failCache },
  );
  assert.equal(r1.reason, "gold_recipient_not_confirmed");
  const r2 = await barterPiglins(
    { item: "ender_pearl", count: 2, goldBudget: 1, seconds: 30 },
    { call: baseCall, query: async () => ({ entities: [stubbornPiglin] }), now: () => clock, sleep: async (ms) => { clock += ms; }, failCache },
  );
  assert.equal(r2.reason, "gold_recipient_not_confirmed");
  assert.equal(offers, 2);

  // 3rd call within 90s must reject without wasting another gold ingot
  await assert.rejects(
    barterPiglins(
      { item: "ender_pearl", count: 2, goldBudget: 1, seconds: 30 },
      { call: baseCall, query: async () => ({ entities: [stubbornPiglin] }), now: () => clock, sleep: async (ms) => { clock += ms; }, failCache },
    ),
    /同高度层/,
  );
  assert.equal(offers, 2);
});

test("createWorldFiles 写入约30%末影珍珠概率的猪灵交易战利品表", () => {
  const table = buildPiglinBarterLootTable();
  const entries = table.pools[0].entries;
  const totalWeight = entries.reduce((sum, e) => sum + e.weight, 0);
  const pearl = entries.find((e) => e.name === "minecraft:ender_pearl");
  assert.equal(pearl.weight, PIGLIN_ENDER_PEARL_WEIGHT);
  assert.ok(pearl.weight / totalWeight >= 0.295 && pearl.weight / totalWeight <= 0.305);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fish-barter-loot-"));
  try {
    createWorldFiles(tmp, { minecraftPort: 25586, resolvedVersion: "1.21.4" });
    const lootFile = path.join(tmp, "world", "datapacks", "fish-rules", "data", "minecraft", "loot_table", "gameplay", "piglin_bartering.json");
    assert.equal(fs.existsSync(lootFile), true);
    const parsed = JSON.parse(fs.readFileSync(lootFile, "utf8"));
    assert.equal(parsed.pools[0].entries.find((e) => e.name === "minecraft:ender_pearl").weight, 193);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("completeChat 对 OpenAI 兼容网关（如阿里云百炼）自动把 null/undefined 的 content 兜底为空字符串", async () => {
  let sentBody = null;
  const fakeFetch = async (_url, opts) => {
    sentBody = JSON.parse(opts.body);
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { role: "assistant", content: "ok" } }],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      }),
    };
  };
  await completeChat(
    {
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: null, tool_calls: [{ id: "tc1", type: "function", function: { name: "observe", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "tc1", content: undefined },
      ],
    },
    {
      config: { provider: "bailian", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "deepseek-v4.1-flash-1017" },
      apiKey: "test-key",
      fetchImpl: fakeFetch,
    },
  );
  assert.equal(sentBody.messages[1].content, "");
  assert.equal(sentBody.messages[2].content, "");
});

test("completeChat 网络瞬断与 503 自动重试成功，400 不重试", async () => {
  let attempts = 0;
  const flakyFetch = async () => {
    attempts++;
    if (attempts === 1) throw new TypeError("fetch failed");
    if (attempts === 2) return { ok: false, status: 503, text: async () => "busy" };
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { role: "assistant", content: "recovered" } }], usage: {} }),
    };
  };
  const res = await completeChat(
    { messages: [{ role: "user", content: "ping" }] },
    { config: { provider: "bailian", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "deepseek-v4.1-flash-1017" }, apiKey: "k", fetchImpl: flakyFetch, retries: 2, retryDelayMs: [1, 1] },
  );
  assert.equal(attempts, 3);
  assert.equal(res.choices[0].message.content, "recovered");

  let badAttempts = 0;
  await assert.rejects(
    completeChat(
      { messages: [{ role: "user", content: "ping" }] },
      {
        config: { provider: "bailian", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "deepseek-v4.1-flash-1017" },
        apiKey: "k",
        fetchImpl: async () => {
          badAttempts++;
          return { ok: false, status: 400, text: async () => "bad request" };
        },
        retries: 2,
        retryDelayMs: [1, 1],
      },
    ),
    /HTTP 400/,
  );
  assert.equal(badAttempts, 1);
});

test("normalizeToolArgs 自动拍平 travel_to 嵌套坐标对象或数组到顶层 x/y/z", () => {
  const travelSchema = {
    type: "object",
    properties: { x: { type: "number" }, y: { type: "number" }, z: { type: "number" }, reach: { type: "number" } },
  };
  assert.deepEqual(
    normalizeToolArgs({ position: { x: "-1382", y: "68", z: 183 }, reach: "4" }, travelSchema),
    { x: -1382, y: 68, z: 183, reach: 4 },
  );
  assert.deepEqual(
    normalizeToolArgs({ coords: [-100, 64, 200] }, travelSchema),
    { x: -100, y: 64, z: 200 },
  );
  assert.deepEqual(
    normalizeToolArgs({ target: { x: 13, z: 108 } }, travelSchema),
    { x: 13, z: 108 },
  );
});

test("digToPosition 连续零挖掘原地空转时提前退出，不耗尽整段时限", async () => {
  let clock = 0;
  let digCalls = 0;
  const call = async (method) => {
    if (method === "player.getState") {
      return { x: -3.5, y: 56, z: 15.5, dimension: "minecraft:the_nether", health: 20, onGround: true, inLava: false, inWater: false };
    }
    return {};
  };
  const res = await digToPosition(
    { x: 25, y: 95, z: 12, seconds: 120 },
    {
      call,
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
      dig: async () => {
        digCalls++;
        clock += 2000;
        return { status: "interrupted", completedSteps: 0, brokenBlocks: 0, reason: "ceiling_blocked" };
      },
    },
  );
  assert.equal(res.status, "interrupted");
  assert.equal(digCalls, 4);
  assert.ok(res.elapsedMs < 20000);
});

test("ensureSmoothClientOptions 关闭 1.21.2+ 挂机降帧与垂直同步，防止 AI 无鼠标输入被锁 10–30 FPS", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fish-opts-"));
  try {
    const file = path.join(tmp, "options.txt");
    fs.writeFileSync(file, 'maxFps:60\nenableVsync:true\ninactivityFpsLimit:"afk"\n');
    ensureSmoothClientOptions(tmp);
    const updated = fs.readFileSync(file, "utf8");
    assert.match(updated, /^inactivityFpsLimit:"minimized"$/m);
    assert.match(updated, /^enableVsync:false$/m);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("fightEntity 躲在 2 格高掩体下打末影人时绝不走出掩体送死，而是原地对视拉近", async () => {
  let clock = 0;
  let navigated = 0;
  let looked = 0;
  const call = async (method) => {
    if (method === "player.getState") {
      return { x: 0.5, y: 16, z: 0.5, dimension: "minecraft:overworld", gameMode: "survival", health: 20, inLava: false, air: 300 };
    }
    if (method === "player.getInventory") {
      return { selectedSlot: 0, hotbar: [{ slot: 0, id: "minecraft:iron_sword", count: 1 }], main: [] };
    }
    if (method === "perception.entities") {
      return { entities: [{ uuid: "88888888-8888-8888-8888-888888888888", type: "minecraft:enderman", x: 5.5, y: 16, z: 0.5, distance: 5 }] };
    }
    if (method === "fish.probeBlocks") {
      return { blocks: [{ x: 0, y: 18, z: 0, loaded: true, air: false, collision: true }] };
    }
    if (method === "fish.navigate") navigated++;
    if (method === "fish.lookAt") looked++;
    return {};
  };
  const res = await fightEntity(
    { uuid: "88888888-8888-8888-8888-888888888888", seconds: 8 },
    { call, now: () => clock, sleep: async (ms) => { clock += ms; } },
  );
  assert.equal(navigated, 0);
  assert.ok(looked > 0);
  assert.equal(res.status, "interrupted");
});

test("equip_item(armor:true) 在已有同类护甲时通过 pickup 正确互换（如铁靴换金靴）并核对 armor 生效", async () => {
  const clicks = [];
  let armor = [{ id: "minecraft:iron_boots" }];
  let main = [{ slot: 9, id: "minecraft:golden_boots", count: 1 }];
  let cursor = null;
  const actions = new ClientActions({});
  actions.bridge = {
    call: async (method, params) => {
      if (method === "player.getInventory") return { selectedSlot: 0, hotbar: [], main, armor, offhand: null };
      if (method === "container.click") {
        clicks.push(params);
        if (params.slot === 9 && !cursor) {
          cursor = main[0];
          main = [];
        } else if (params.slot === 8) {
          const old = armor[0];
          armor = [cursor];
          cursor = old;
        } else if (params.slot === 9 && cursor) {
          main = [{ slot: 9, id: cursor.id, count: 1 }];
          cursor = null;
        }
      }
      return {};
    },
  };
  const res = await actions.custom("equip_item", { slot: 9, armor: true });
  assert.equal(res.armor, true);
  assert.equal(res.item, "minecraft:golden_boots");
  assert.equal(res.replaced, "minecraft:iron_boots");
  assert.deepEqual(clicks.map(c => `${c.slot}:${c.mode}`), ["9:pickup", "8:pickup", "9:pickup"]);
  assert.equal(armor[0].id, "minecraft:golden_boots");
  assert.equal(main[0].id, "minecraft:iron_boots");
});

test("activateEndPortal 支持原版要塞传送门房低一格(frame.y-1)的走廊站位并顺利插满12眼激活", async () => {
  const center = { x: 0, y: -35, z: 0 };
  const frames = new Map();
  for (const offset of [-1, 0, 1]) {
    frames.set(`${offset},-35,-2`, { x: offset, y: -35, z: -2, id: "minecraft:end_portal_frame", facing: "south", hasEye: false });
    frames.set(`${offset},-35,2`, { x: offset, y: -35, z: 2, id: "minecraft:end_portal_frame", facing: "north", hasEye: false });
    frames.set(`-2,-35,${offset}`, { x: -2, y: -35, z: offset, id: "minecraft:end_portal_frame", facing: "east", hasEye: false });
    frames.set(`2,-35,${offset}`, { x: 2, y: -35, z: offset, id: "minecraft:end_portal_frame", facing: "west", hasEye: false });
  }
  let pos = { x: 0.5, y: -36, z: -3.5 };
  let eyes = 12;
  let lit = false;
  const call = async (method, params = {}) => {
    if (method === "player.getState") return { ...pos, dimension: "minecraft:overworld", onGround: true, health: 20, inLava: false };
    if (method === "player.getInventory") return { hotbar: [{ slot: 0, id: "minecraft:ender_eye", count: eyes }], main: [] };
    if (method === "fish.navigate") { pos = { x: params.x, y: params.y, z: params.z }; return {}; }
    if (method === "fish.useBlock") {
      const f = frames.get(`${params.x},${params.y},${params.z}`);
      if (f && !f.hasEye && eyes > 0) { f.hasEye = true; eyes--; }
      if ([...frames.values()].every(v => v.hasEye)) lit = true;
      return {};
    }
    if (method === "fish.probeBlocks") {
      return {
        blocks: params.positions.map((p) => {
          const k = `${p.x},${p.y},${p.z}`;
          if (frames.has(k)) return { ...frames.get(k), loaded: true, fullSupport: true, collision: true, fluid: false };
          if (lit && p.y === -35 && Math.abs(p.x) <= 1 && Math.abs(p.z) <= 1) {
            return { ...p, id: "minecraft:end_portal", loaded: true, collision: false, fluid: false };
          }
          // Vanilla Stronghold walkway: floor stone is at y=-37, so player stands at y=-36 (frame.y - 1)!
          if (p.y <= -37) return { ...p, id: "minecraft:stone_bricks", loaded: true, fullSupport: true, collision: true, fluid: false, falling: false };
          return { ...p, id: "minecraft:air", loaded: true, air: true, fullSupport: false, collision: false, fluid: false };
        }),
      };
    }
    return {};
  };
  const res = await activateEndPortal(center, { call });
  assert.equal(res.status, "succeeded");
  assert.equal(res.inserted, 12);
  assert.equal(eyes, 0);
});

test("activateEndPortal 在原版要塞后墙紧贴门框+前侧石砖楼梯+两侧岩浆槽结构下，可从侧走廊/楼梯/相邻门框插满全部12眼", async () => {
  const center = { x: -1382, y: -35, z: 183 };
  const frames = new Map();
  for (const offset of [-1, 0, 1]) {
    frames.set(`${center.x + offset},${center.y},${center.z - 2}`, { x: center.x + offset, y: center.y, z: center.z - 2, id: "minecraft:end_portal_frame", facing: "south", hasEye: false });
    frames.set(`${center.x + offset},${center.y},${center.z + 2}`, { x: center.x + offset, y: center.y, z: center.z + 2, id: "minecraft:end_portal_frame", facing: "north", hasEye: false });
    frames.set(`${center.x - 2},${center.y},${center.z + offset}`, { x: center.x - 2, y: center.y, z: center.z + offset, id: "minecraft:end_portal_frame", facing: "east", hasEye: false });
    frames.set(`${center.x + 2},${center.y},${center.z + offset}`, { x: center.x + 2, y: center.y, z: center.z + offset, id: "minecraft:end_portal_frame", facing: "west", hasEye: false });
  }
  let pos = { x: center.x - 3 + 0.5, y: center.y - 1, z: center.z + 0.5 };
  let eyes = 12;
  let lit = false;
  const call = async (method, params = {}) => {
    if (method === "player.getState") return { ...pos, dimension: "minecraft:overworld", onGround: true, health: 20, inLava: false };
    if (method === "player.getInventory") return { hotbar: [{ slot: 0, id: "minecraft:ender_eye", count: eyes }], main: [] };
    if (method === "fish.navigate") { pos = { x: params.x, y: params.y, z: params.z }; return {}; }
    if (method === "fish.useBlock") {
      // Enforce real vanilla 4.5-block reach from player eyes!
      const eyeDist = Math.hypot(pos.x - (params.x + 0.5), (pos.y + 1.62) - (params.y + 0.5), pos.z - (params.z + 0.5));
      if (eyeDist > 4.5) throw new Error("Block is out of interaction reach.");
      const f = frames.get(`${params.x},${params.y},${params.z}`);
      if (f && !f.hasEye && eyes > 0) { f.hasEye = true; eyes--; }
      if ([...frames.values()].every(v => v.hasEye)) lit = true;
      return {};
    }
    if (method === "fish.probeBlocks") {
      assert.ok(params.positions.length <= 64, "fish.probeBlocks batch must not exceed 64");
      return {
        blocks: params.positions.map((p) => {
          const ox = p.x - center.x;
          const oz = p.z - center.z;
          const dy = p.y - center.y;
          const k = `${p.x},${p.y},${p.z}`;
          if (frames.has(k)) return { ...frames.get(k), loaded: true, fullSupport: false, collision: true, fluid: false, falling: false };
          if (lit && dy === 0 && Math.abs(ox) <= 1 && Math.abs(oz) <= 1) {
            return { ...p, id: "minecraft:end_portal", loaded: true, collision: false, fluid: false };
          }
          // Back wall (oz <= -3): completely solid stone bricks flush behind north frames!
          if (oz <= -3) return { ...p, id: "minecraft:stone_bricks", loaded: true, fullSupport: true, collision: true, fluid: false, falling: false };
          // Front side (oz === 3): stone_brick_stairs at dy === -1 (fullSupport === false!)
          if (oz === 3 && Math.abs(ox) <= 1 && dy === -1) {
            return { ...p, id: "minecraft:stone_brick_stairs", loaded: true, fullSupport: false, collision: true, fluid: false, falling: false };
          }
          // Lava pool under 3x3 portal interior
          if (Math.abs(ox) <= 1 && Math.abs(oz) <= 1 && dy === -2) {
            return { ...p, id: "minecraft:lava", loaded: true, fullSupport: false, collision: false, fluid: true, falling: false };
          }
          // Side lava troughs at ox === ±4
          if (Math.abs(ox) === 4 && dy === -2) {
            return { ...p, id: "minecraft:lava", loaded: true, fullSupport: false, collision: false, fluid: true, falling: false };
          }
          // Narrow 1-block-wide side walkways at ox === ±3, floor at dy === -2
          if (dy <= -2) return { ...p, id: "minecraft:stone_bricks", loaded: true, fullSupport: true, collision: true, fluid: false, falling: false };
          return { ...p, id: "minecraft:air", loaded: true, air: true, fullSupport: false, collision: false, fluid: false };
        }),
      };
    }
    return {};
  };
  const res = await activateEndPortal(center, { call });
  assert.equal(res.status, "succeeded");
  assert.equal(res.inserted, 12);
  assert.equal(eyes, 0);
});

test("activateEndPortal 优先挖掉楼梯上的蠹虫刷怪笼，并支持站上门框补角绕环一次插满全部12眼", async () => {
  const center = { x: -5, y: 1, z: 2078 };
  const frames = new Map();
  for (const offset of [-1, 0, 1]) {
    frames.set(`${center.x + offset},${center.y},${center.z - 2}`, { x: center.x + offset, y: center.y, z: center.z - 2, id: "minecraft:end_portal_frame", facing: "south", hasEye: false });
    frames.set(`${center.x + offset},${center.y},${center.z + 2}`, { x: center.x + offset, y: center.y, z: center.z + 2, id: "minecraft:end_portal_frame", facing: "north", hasEye: false });
    frames.set(`${center.x - 2},${center.y},${center.z + offset}`, { x: center.x - 2, y: center.y, z: center.z + offset, id: "minecraft:end_portal_frame", facing: "east", hasEye: false });
    frames.set(`${center.x + 2},${center.y},${center.z + offset}`, { x: center.x + 2, y: center.y, z: center.z + offset, id: "minecraft:end_portal_frame", facing: "west", hasEye: false });
  }
  const spawnerKey = `${center.x},${center.y},${center.z - 4}`;
  let spawnerAlive = true;
  const placedCorners = new Set();
  let pos = { x: center.x + 0.5, y: center.y, z: center.z - 5 + 0.5 };
  let eyes = 12;
  let cobble = 16;
  let lit = false;
  let minedSpawnerBeforeAnyEye = false;
  const place = async ({ x, y, z, item }) => {
    assert.equal(item, "minecraft:cobblestone");
    assert.ok(cobble > 0);
    cobble--;
    placedCorners.add(`${x},${y},${z}`);
    return { block: item };
  };
  const call = async (method, params = {}) => {
    if (method === "player.getState") return { ...pos, dimension: "minecraft:overworld", onGround: true, health: 20, inLava: false, sneaking: false };
    if (method === "player.getInventory") {
      return {
        hotbar: [
          { slot: 0, id: "minecraft:iron_pickaxe", count: 1 },
          { slot: 1, id: "minecraft:ender_eye", count: eyes },
          { slot: 2, id: "minecraft:cobblestone", count: cobble },
        ],
        main: [],
      };
    }
    if (method === "fish.navigate") { pos = { x: params.x, y: params.y, z: params.z }; return {}; }
    if (method === "interact.breakBlock") {
      const k = `${params.x},${params.y},${params.z}`;
      if (k === spawnerKey) {
        assert.equal(eyes, 12, "应先拆刷怪笼再插眼");
        spawnerAlive = false;
        minedSpawnerBeforeAnyEye = true;
      }
      return { broken: true };
    }
    if (method === "fish.useBlock") {
      const eyeDist = Math.hypot(pos.x - (params.x + 0.5), (pos.y + 1.62) - (params.y + 0.5), pos.z - (params.z + 0.5));
      if (eyeDist > 4.5) throw new Error("Block is out of interaction reach.");
      const f = frames.get(`${params.x},${params.y},${params.z}`);
      if (f && !f.hasEye && eyes > 0) { f.hasEye = true; eyes--; }
      if ([...frames.values()].every(v => v.hasEye)) lit = true;
      return {};
    }
    if (method === "fish.probeBlocks" || method === "perception.blocks") {
      return {
        blocks: params.positions.map((p) => {
          const ox = p.x - center.x, oz = p.z - center.z, dy = p.y - center.y;
          const k = `${p.x},${p.y},${p.z}`;
          if (frames.has(k)) return { ...frames.get(k), loaded: true, fullSupport: false, collision: true, fluid: false, falling: false };
          if (spawnerAlive && k === spawnerKey) return { ...p, id: "minecraft:spawner", loaded: true, air: false, fullSupport: true, collision: true, fluid: false, hardness: 5, bestSlot: 0 };
          if (placedCorners.has(k)) return { ...p, id: "minecraft:cobblestone", loaded: true, fullSupport: true, collision: true, fluid: false, falling: false };
          if (lit && dy === 0 && Math.abs(ox) <= 1 && Math.abs(oz) <= 1) return { ...p, id: "minecraft:end_portal", loaded: true, collision: false, fluid: false };
          // Front entrance stairs on north side (oz <= -3, |ox| <= 1)
          if (oz === -3 && Math.abs(ox) <= 1 && dy <= 0) return { ...p, id: "minecraft:stone_bricks", loaded: true, fullSupport: true, collision: true, fluid: false, falling: false };
          if (oz <= -4 && Math.abs(ox) <= 2 && dy <= -1) return { ...p, id: "minecraft:stone_bricks", loaded: true, fullSupport: true, collision: true, fluid: false, falling: false };
          // Three sides suspended over lava!
          if (dy <= -2) return { ...p, id: "minecraft:lava", loaded: true, fullSupport: false, collision: false, fluid: true, falling: false };
          return { ...p, id: "minecraft:air", loaded: true, air: true, fullSupport: false, collision: false, fluid: false };
        }),
      };
    }
    return {};
  };
  const res = await activateEndPortal(center, { call, place });
  assert.equal(res.status, "succeeded");
  assert.equal(res.spawnersBroken, 1);
  assert.equal(minedSpawnerBeforeAnyEye, true);
  assert.equal(res.inserted, 12);
  assert.equal(eyes, 0);
  assert.ok(placedCorners.size >= 1, "应自动补角把门框连成环道");
});

test("sleepInBed 主世界夜晚自动放床跳过夜晚并拆床收回；白天 keep:true 仅设重生点；下界/末地拒绝且隐藏工具", async () => {
  // 1. Dimension tool filtering hides sleep_in_bed in nether & end
  const fakeTools = [{ function: { name: "sleep_in_bed" } }, { function: { name: "travel_to" } }];
  assert.deepEqual(filterAgentTools(fakeTools, "minecraft:overworld").map((t) => t.function.name), ["sleep_in_bed", "travel_to"]);
  assert.deepEqual(filterAgentTools(fakeTools, "minecraft:the_nether").map((t) => t.function.name), ["travel_to"]);
  assert.deepEqual(filterAgentTools(fakeTools, "minecraft:the_end").map((t) => t.function.name), ["travel_to"]);

  // 2. Night sleep skips to morning and recovers bed back into inventory
  let currentTicks = 14000;
  let hasBed = true;
  const placedBlocks = new Map();
  let useCount = 0;
  const makeCall = ({ dim = "minecraft:overworld", hostiles = [] } = {}) => async (method, params = {}) => {
    if (method === "player.getState") return { x: 10.5, y: 64, z: 10.5, dimension: dim, health: 20, onGround: true };
    if (method === "player.getInventory") return { hotbar: hasBed ? [{ slot: 2, id: "minecraft:white_bed", count: 1 }] : [], main: [], selectedSlot: 0 };
    if (method === "perception.entities") return { entities: hostiles };
    if (method === "fish.probeBlocks") {
      return {
        blocks: params.positions.map((p) => {
          const k = `${p.x},${p.y},${p.z}`;
          if (placedBlocks.has(k)) return { ...p, id: placedBlocks.get(k), loaded: true, air: false, collision: true, fluid: false, fullSupport: false };
          if (p.y <= 63) return { ...p, id: "minecraft:grass_block", loaded: true, air: false, fullSupport: true, collision: true, fluid: false, falling: false };
          return { ...p, id: "minecraft:air", loaded: true, air: true, fullSupport: false, collision: false, fluid: false };
        }),
      };
    }
    if (method === "perception.blocks") {
      return {
        blocks: params.positions.map((p) => {
          const k = `${p.x},${p.y},${p.z}`;
          if (placedBlocks.has(k)) return { ...p, id: placedBlocks.get(k), loaded: true, air: false, hardness: 0.2, canHarvest: true };
          return { ...p, id: "minecraft:air", loaded: true, air: true };
        }),
      };
    }
    if (method === "fish.useBlock") {
      useCount++;
      if (currentTicks >= 12542 && currentTicks <= 23459) currentTicks = 0; // skipped to dawn!
      return { result: "SUCCESS" };
    }
    if (method === "interact.breakBlock") {
      placedBlocks.clear();
      hasBed = true;
      return {};
    }
    return {};
  };
  const place = async ({ x, y, z, item }) => {
    hasBed = false;
    placedBlocks.set(`${x},${y},${z}`, item);
    placedBlocks.set(`${x + 1},${y},${z}`, item);
    return { block: item };
  };
  const noopSleep = async () => {};
  const nightRes = await sleepInBed({}, { call: makeCall(), dayTime: async () => currentTicks, place, sleep: noopSleep });
  assert.equal(nightRes.status, "succeeded");
  assert.equal(nightRes.bedRecovered, true);
  assert.equal(currentTicks, 0);
  assert.equal(useCount, 1);

  // 3. Daytime keep:true places bed and sets respawn point without rejecting
  currentTicks = 6000;
  hasBed = true;
  placedBlocks.clear();
  const keepRes = await sleepInBed({ keep: true }, { call: makeCall(), dayTime: async () => currentTicks, place, sleep: noopSleep });
  assert.equal(keepRes.status, "succeeded");
  assert.equal(keepRes.respawnSetOnly, true);
  assert.equal(keepRes.kept, true);
  assert.equal(hasBed, false); // kept on the ground!

  // 4. Nearby hostile interrupts cleanly before placing bed
  currentTicks = 15000;
  hasBed = true;
  const monsterRes = await sleepInBed({}, { call: makeCall({ hostiles: [{ kind: "hostile", type: "minecraft:zombie", uuid: "z1", distance: 5, y: 64 }] }), dayTime: async () => currentTicks, place, sleep: noopSleep });
  assert.equal(monsterRes.status, "interrupted");
  assert.equal(monsterRes.reason, "monsters_nearby");

  // 5. Nether/End explicitly throws to prevent bed explosion
  await assert.rejects(() => sleepInBed({}, { call: makeCall({ dim: "minecraft:the_end" }), dayTime: async () => 15000, place, sleep: noopSleep }), /主世界睡觉/);

  // 6. Daytime keep:true waits for sneaking=false before fish.useBlock, and refuses PASS as unconfirmed
  currentTicks = 6000;
  hasBed = true;
  placedBlocks.clear();
  let sneaking = true;
  let sawSneakingOnUse = null;
  const sneakCall = async (method, params = {}) => {
    if (method === "control.setInput" && params.sneak === false) { sneaking = false; return {}; }
    if (method === "player.getState") return { x: 10.5, y: 64, z: 10.5, dimension: "minecraft:overworld", health: 20, onGround: true, sneaking };
    if (method === "fish.useBlock") { sawSneakingOnUse = sneaking; return { result: "PASS" }; }
    return makeCall()(method, params);
  };
  const unconfirmedRes = await sleepInBed({ keep: true }, { call: sneakCall, dayTime: async () => currentTicks, place, sleep: noopSleep });
  assert.equal(sawSneakingOnUse, false);
  assert.equal(unconfirmedRes.status, "interrupted");
  assert.equal(unconfirmedRes.reason, "respawn_not_confirmed");
});

test("mineBlock 放行 spawner 与 infested_stone_bricks（即使 canHarvest=false），但仍拦截无掉落矿石/黑曜石", async () => {
  const makeMiningCall = (blockId, canHarvest) => {
    let broken = false;
    return async (method, params = {}) => {
      if (method === "perception.blocks") {
        return { blocks: params.positions.map(p => ({ ...p, loaded: true, air: broken, id: broken ? "minecraft:air" : blockId, hardness: 5, canHarvest, bestSlot: 0 })) };
      }
      if (method === "player.getInventory") return { hotbar: [{ slot: 0, id: "minecraft:stone_pickaxe", count: 1, damage: 0, maxDamage: 131 }], main: [], selectedSlot: 0 };
      if (method === "interact.breakBlock") { broken = true; return {}; }
      return {};
    };
  };
  const spRes = await mineBlock(makeMiningCall("minecraft:spawner", false), { x: -1382, y: -35, z: 179 }, { sleep: async () => {} });
  assert.equal(spRes.broke, "minecraft:spawner");
  const infRes = await mineBlock(makeMiningCall("minecraft:infested_stone_bricks", false), { x: -1385, y: -30, z: 180 }, { sleep: async () => {} });
  assert.equal(infRes.broke, "minecraft:infested_stone_bricks");
  await assert.rejects(
    () => mineBlock(makeMiningCall("minecraft:obsidian", false), { x: 0, y: 0, z: 0 }, { sleep: async () => {} }),
    /现有工具无法得到该方块的掉落/,
  );
  await assert.rejects(
    () => mineBlock(makeMiningCall("minecraft:diamond_ore", false), { x: 0, y: 0, z: 0 }, { sleep: async () => {} }),
    /现有工具无法得到该方块的掉落/,
  );
});

test("pillar(down) 略微偏离方块中心时自动居中并拆柱下降；breakCrystal 自动放置挡脚防爆块并在高血下安全击爆水晶", async () => {
  // 1. pillar(down) auto-centers from off-center x=45.92 -> 45.5 instead of throwing
  let pPos = { x: 45.92, y: 76, z: 2.15 };
  let blockY75Broken = false;
  const pillarCall = async (method, params = {}) => {
    // Health 8 after a crystal blast: descending must still work so the player is not stranded on the pillar top (R12 death).
    if (method === "player.getState") return { ...pPos, dimension: "minecraft:the_end", onGround: true, health: 8, inLava: false };
    if (method === "fish.navigate") { pPos = { x: params.x, y: params.y, z: params.z }; return {}; }
    if (method === "fish.probeBlocks") {
      return {
        blocks: params.positions.map((p) => {
          if (p.y === 75 && blockY75Broken) return { ...p, id: "minecraft:air", loaded: true, air: true, fullSupport: false };
          return { ...p, id: "minecraft:cobblestone", loaded: true, air: false, fullSupport: true, collision: true, fluid: false, falling: false };
        }),
      };
    }
    if (method === "perception.blocks") {
      return {
        blocks: params.positions.map((p) => ({
          ...p,
          loaded: true,
          air: p.y === 75 && blockY75Broken,
          id: p.y === 75 && blockY75Broken ? "minecraft:air" : "minecraft:cobblestone",
          hardness: 2,
          canHarvest: true,
          bestSlot: 0,
        })),
      };
    }
    if (method === "player.getInventory") return { hotbar: [{ slot: 0, id: "minecraft:stone_pickaxe", count: 1 }], main: [], selectedSlot: 0 };
    if (method === "interact.breakBlock") { blockY75Broken = true; pPos.y = 75; return {}; }
    return {};
  };
  const pRes = await pillar({ direction: "down", height: 1 }, { call: pillarCall });
  assert.equal(pRes.status, "succeeded");
  assert.equal(pRes.advanced, 1);

  // 2. breakCrystal auto-places foot-level blast shield when exposure > 0.22 and succeeds when exposure drops to 0.35 at 20 HP
  const uuid = "33ee37d9-878b-40bb-b2af-ceb48134f728";
  let shieldPlaced = false;
  let crystalAlive = true;
  const crystalCall = async (method, params = {}) => {
    if (method === "player.getState") return { x: 45.5, y: 75, z: 2.5, dimension: "minecraft:the_end", onGround: true, health: 20, inLava: false };
    if (method === "player.getInventory") return { hotbar: [{ slot: 1, id: "minecraft:cobblestone", count: 64 }], main: [], selectedSlot: 1 };
    if (method === "fish.crystalExposure") {
      return { found: crystalAlive, x: 43.5, y: 77, z: 1.5, distance: 2.8, exposure: shieldPlaced ? 0.35 : 0.72 };
    }
    if (method === "fish.probeBlocks") {
      return {
        blocks: params.positions.map((p) => ({
          ...p,
          loaded: true,
          air: !shieldPlaced,
          id: shieldPlaced ? "minecraft:cobblestone" : "minecraft:air",
          collision: shieldPlaced,
          fluid: false,
        })),
      };
    }
    if (method === "fish.attack") { crystalAlive = false; return { attacked: true }; }
    if (method === "fish.assistInfo") return { available: false };
    if (method === "perception.entities") return { entities: [] };
    return {};
  };
  const placeShield = async () => { shieldPlaced = true; return { block: "minecraft:cobblestone" }; };
  const cRes = await breakCrystal({ uuid }, { call: crystalCall, place: placeShield, query: async () => ({ entities: [] }) });
  assert.equal(shieldPlaced, true);
  assert.equal(cRes.status, "succeeded");
  assert.equal(cRes.destroyed, true);
});

test("pillar(up, enclose) 爬柱时逐层四面围墙防龙击落，只在最后两层朝水晶一侧留空", async () => {
  const placed = new Map();
  const key = (p) => `${p.x},${p.y},${p.z}`;
  let state = { x: 10.5, y: 60, z: 10.5, onGround: true };
  let level = 60;
  const solid = (p) => p.y < 60 || placed.has(key(p));
  const call = async (method, params = {}) => {
    if (method === "player.getState") return { ...state, dimension: "minecraft:the_end", health: 20, inLava: false };
    if (method === "player.getInventory") return { hotbar: [{ slot: 1, id: "minecraft:cobblestone", count: 64 }], main: [] };
    if (method === "control.setInput" && params.jump) { state = { ...state, y: level + 1.1, onGround: false }; return {}; }
    if (method === "fish.placeBlock") {
      const cell = { x: params.x, y: params.y + 1, z: params.z };
      placed.set(key(cell), true);
      if (cell.x === 10 && cell.z === 10) { level = cell.y + 1; state = { ...state, y: level, onGround: true }; }
      return {};
    }
    if (method === "fish.probeBlocks") {
      return {
        blocks: params.positions.map((p) =>
          solid(p)
            ? { ...p, id: "minecraft:cobblestone", loaded: true, air: false, fullSupport: true, collision: true, fluid: false, falling: false }
            : { ...p, id: "minecraft:air", loaded: true, air: true, fullSupport: false, collision: false, fluid: false }),
      };
    }
    return {};
  };
  const res = await pillar({ direction: "up", height: 3, enclose: true, openToward: { x: 13.5, z: 10.5 } }, { call });
  assert.equal(res.status, "succeeded");
  assert.equal(res.advanced, 3);
  for (const y of [60, 61, 62, 63, 64]) {
    for (const [x, z] of [[9, 10], [10, 11], [10, 9]]) assert.ok(placed.has(`${x},${y},${z}`), `wall ${x},${y},${z}`);
    // Crystal side: walled on the way up, open only at the final feet/head levels (63, 64).
    assert.equal(placed.has(`11,${y},10`), y < 63, `crystal side at y=${y}`);
  }
  assert.equal(res.walls, 18);
});
