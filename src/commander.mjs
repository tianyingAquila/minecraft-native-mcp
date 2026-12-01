import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./config.mjs";
import { assistanceQuery } from "./assistance.mjs";
import { describeToolsForCommander } from "./client-actions.mjs";
import {
  completeChat,
  fetchOfficialDeepSeekBalance,
  isOfficialDeepSeek,
  normalizeRoleConfig,
  resolveRoleCredential,
} from "./llm.mjs";

const FOOD_MOBS = new Set([
  "minecraft:cow",
  "minecraft:pig",
  "minecraft:sheep",
  "minecraft:chicken",
  "minecraft:rabbit",
  "minecraft:mooshroom",
  "minecraft:salmon",
  "minecraft:cod",
]);

const KEY_MOBS = new Set([
  "minecraft:villager",
  "minecraft:iron_golem",
  "minecraft:piglin",
  "minecraft:piglin_brute",
  "minecraft:blaze",
  "minecraft:enderman",
  "minecraft:wither_skeleton",
  "minecraft:ender_dragon",
  "minecraft:end_crystal",
]);

const HOSTILE_MOBS = new Set([
  "minecraft:zombie",
  "minecraft:skeleton",
  "minecraft:creeper",
  "minecraft:spider",
  "minecraft:cave_spider",
  "minecraft:witch",
  "minecraft:drowned",
  "minecraft:phantom",
  "minecraft:ghast",
  "minecraft:magma_cube",
  "minecraft:hoglin",
  "minecraft:piglin_brute",
  "minecraft:blaze",
  "minecraft:wither_skeleton",
  "minecraft:zombified_piglin",
]);

function roundPos(p) {
  if (!p) return null;
  return { x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) };
}

function summarizeEntities(entities = []) {
  const byType = (set, limit = 6) => {
    const groups = new Map();
    for (const e of entities) {
      if (!set.has(e.type)) continue;
      const short = e.type.replace(/^minecraft:/, "");
      let g = groups.get(short);
      if (!g) {
        g = { type: short, count: 0, nearest: { x: Math.round(e.x), y: Math.round(e.y), z: Math.round(e.z), dist: Math.round(e.distance ?? 0) } };
        groups.set(short, g);
      }
      g.count++;
      if ((e.distance ?? 999) < g.nearest.dist) {
        g.nearest = { x: Math.round(e.x), y: Math.round(e.y), z: Math.round(e.z), dist: Math.round(e.distance ?? 0) };
      }
    }
    return [...groups.values()].sort((a, b) => a.nearest.dist - b.nearest.dist).slice(0, limit);
  };
  return {
    foodAnimals: byType(FOOD_MOBS, 8),
    keyEntities: byType(KEY_MOBS, 8),
    nearbyHostiles: byType(HOSTILE_MOBS, 8),
  };
}

function summarizeInventoryForCommander(stacks = [], armor = [], offhand = null) {
  const counts = new Map();
  const fullSlots = [];
  for (const s of stacks || []) {
    const name = String(s.name || s.id || "").replace(/^minecraft:/, "");
    counts.set(name, (counts.get(name) || 0) + (s.count || 0));
    fullSlots.push({
      slot: s.slot,
      loc: s.slot < 9 ? "hotbar" : "main",
      item: name,
      count: s.count,
      ...(s.durability ? { dur: `${s.durability.remaining}/${s.durability.maximum}` } : {}),
    });
  }
  const totals = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([item, count]) => ({ item, count }));
  return {
    usedSlots: fullSlots.length,
    freeSlots: Math.max(0, 36 - fullSlots.length),
    armor: (armor || []).map((a) => String(a?.id || a?.name || a || "").replace(/^minecraft:/, "")).filter(Boolean),
    offhand: offhand?.id ? String(offhand.id).replace(/^minecraft:/, "") : null,
    totals,
    slots: fullSlots,
  };
}

export function parseCommanderDecision(rawText) {
  const text = String(rawText || "").trim();
  if (!text) {
    return { decision: "silent", observation: "指挥者未返回内容，保持沉默。", instruction: "" };
  }
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const candidates = [cleaned];
  const braceMatch = cleaned.match(/\{[\s\S]*\}/);
  if (braceMatch && braceMatch[0] !== cleaned) candidates.push(braceMatch[0]);
  for (const cand of candidates) {
    try {
      const obj = JSON.parse(cand);
      const decision = String(obj.decision || "").toLowerCase() === "advise" ? "advise" : "silent";
      const observation = String(obj.observation || obj.reason || "").replace(/\s+/g, " ").trim().slice(0, 220);
      const instruction = decision === "advise"
        ? String(obj.instruction || obj.advice || obj.text || "").replace(/\s+/g, " ").trim().slice(0, 500)
        : "";
      if (decision === "advise" && !instruction) {
        return { decision: "silent", observation: observation || "无需干预。", instruction: "" };
      }
      return {
        decision,
        observation: observation || (decision === "advise" ? "已给出战略调整建议。" : "推进正常，暂不打扰。"),
        instruction,
      };
    } catch {}
  }
  // Plain text fallback
  if (/无需干预|保持沉默|暂不打扰|推进正常|无需建议/.test(cleaned) && cleaned.length < 120) {
    return { decision: "silent", observation: cleaned.slice(0, 200), instruction: "" };
  }
  return {
    decision: "advise",
    observation: "指挥者返回纯文本建议。",
    instruction: cleaned.replace(/\s+/g, " ").slice(0, 420),
  };
}

export class Commander {
  constructor(runtime, { chatFn = completeChat, balanceFn = fetchOfficialDeepSeekBalance } = {}) {
    this.runtime = runtime;
    this.store = runtime.store;
    this.chatFn = chatFn;
    this.balanceFn = balanceFn;
    this.timer = null;
    this.busy = false;
    this.controller = null;
    this.scanCache = { key: "", at: 0, data: null };
  }

  config() {
    const raw = this.store.settings.commander || {};
    const mode = ["off", "builtin", "external"].includes(raw.mode) ? raw.mode : "off";
    const intervalSeconds = Math.max(30, Math.min(1800, Number(raw.intervalSeconds) || 180));
    const godView = raw.godView !== false;
    const role = normalizeRoleConfig(raw, "commander");
    return { mode, intervalSeconds, godView, ...role };
  }

  credential() {
    return resolveRoleCredential("commander", this.config().provider);
  }

  start() {
    this.stop();
    const cfg = this.config();
    if (cfg.mode !== "builtin") return;
    const cred = this.credential();
    if (!cred.hasKey) {
      this.store.addCommanderLog({
        source: "系统提示",
        decision: "error",
        observation: "指挥者设为内置自动模式但未填 API Key，已保持静默不消耗额度。",
      });
      return;
    }
    this.scheduleNext(cfg.intervalSeconds * 1000);
  }

  scheduleNext(delayMs) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.store.status !== "running") return;
      const cfg = this.config();
      if (cfg.mode !== "builtin") return;
      void this.inspectOnce({ trigger: "timer" }).finally(() => {
        if (this.store.status === "running" && this.config().mode === "builtin") {
          this.scheduleNext(this.config().intervalSeconds * 1000);
        }
      });
    }, delayMs);
    this.timer.unref();
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
    this.controller?.abort();
    this.controller = null;
  }

  async refreshBalance() {
    const cfg = this.config();
    const cred = this.credential();
    if (cfg.mode !== "builtin" || !cred.hasKey) {
      this.store.commanderBalance = {
        mode: cfg.mode,
        supported: false,
        noCost: true,
        label: cfg.mode === "external" ? "无消耗（外部 Agent）" : "无消耗",
      };
      this.store.commanderBalanceError = "";
      return this.store.commanderBalance;
    }
    if (!isOfficialDeepSeek(cfg)) {
      this.store.commanderBalance = {
        mode: cfg.mode,
        supported: false,
        noCost: false,
        label: `${cfg.label}（按厂商计费）`,
      };
      this.store.commanderBalanceError = "";
      return this.store.commanderBalance;
    }
    try {
      const bal = await this.balanceFn(cred.apiKey);
      this.store.commanderBalance = { ...bal, mode: cfg.mode, noCost: false, label: `¥${Number(bal.total).toFixed(2)}` };
      this.store.commanderBalanceError = "";
      return this.store.commanderBalance;
    } catch (e) {
      this.store.commanderBalanceError = e.message;
      throw e;
    }
  }

  async collectGodViewScan({ signal, invTotals = [] } = {}) {
    if (!this.runtime.mcp?.bridge || !this.store.connected) {
      return { available: false, reason: "游戏客户端尚未连接" };
    }
    const call = (method, args = {}) => this.runtime.mcp.bridge.call(method, args, { signal });
    const pos = this.store.position;
    const dim = pos?.dimension || this.runtime.agent?.currentSnapshot?.result?.situation?.dimension || "minecraft:overworld";
    const out = { available: true, dimension: dim, scannedAt: Date.now() };

    const safeAssist = async (target, opts = {}) => {
      try {
        return await assistanceQuery(call, target, { signal, timeoutMs: 4500, ...opts });
      } catch (e) {
        return { error: e.message };
      }
    };

    // 1. Live wide-range entity scan (radius 128) — fast single-tick server read
    const entRes = await safeAssist("entities", { radius: 128 });
    if (Array.isArray(entRes?.entities)) {
      out.entitiesRadius128 = summarizeEntities(entRes.entities);
    }

    // 2. Structure & key resource scan with 4-minute / 64-block spatial cache
    const cacheKey = `${dim}:${Math.floor((pos?.x || 0) / 64)},${Math.floor((pos?.z || 0) / 64)}`;
    const cacheValid = this.scanCache.key === cacheKey && Date.now() - this.scanCache.at < 240000 && this.scanCache.data;
    if (cacheValid) {
      out.worldResources = { ...this.scanCache.data, cached: true };
      return out;
    }

    const has = (name) => (invTotals.find((t) => t.item === name)?.count || 0);
    const resources = {};
    if (dim === "minecraft:overworld") {
      const village = await safeAssist("village", { structureChunks: 32 });
      if (village?.found) resources.nearestVillage = { x: village.position.x, z: village.position.z };
      const ruined = await safeAssist("ruined_portal", { structureChunks: 24 });
      if (ruined?.found) resources.nearestRuinedPortal = { x: ruined.position.x, z: ruined.position.z };
      if (has("ender_eye") >= 4 || has("blaze_rod") >= 5) {
        const sh = await safeAssist("stronghold", { structureChunks: 48 });
        if (sh?.found) resources.nearestStronghold = { x: sh.position.x, z: sh.position.z };
        const ep = await safeAssist("end_portal", { radius: 160 });
        if (ep?.found) resources.endPortal = { pos: ep.position, eyesPresent: ep.eyesPresent, lit: ep.lit };
      }
      if (has("iron_ingot") + has("raw_iron") < 12 && !has("diamond_pickaxe")) {
        const iron = await safeAssist("iron_ore", { radius: 48 });
        if (iron?.found) resources.nearestIronOre = { pos: iron.position, veinSize: iron.veinSize, nearLava: iron.nearLava };
      }
      if (!has("diamond_pickaxe") && has("diamond") < 3) {
        const dia = await safeAssist("diamond_ore", { radius: 64 });
        if (dia?.found) resources.nearestDiamondOre = { pos: dia.position, veinSize: dia.veinSize, nearLava: dia.nearLava };
      }
      if (has("obsidian") < 10) {
        const obs = await safeAssist("obsidian", { radius: 48 });
        if (obs?.found) resources.nearestObsidian = { pos: obs.position };
        const lava = await safeAssist("lava_lake", { radius: 64 });
        if (lava?.found) resources.nearestLavaLake = { pos: lava.position };
      }
    } else if (dim === "minecraft:the_nether") {
      const fort = await safeAssist("nether_fortress", { structureChunks: 32 });
      if (fort?.found) resources.nearestNetherFortress = { x: fort.position.x, z: fort.position.z };
      const spawner = await safeAssist("blaze_spawner", { radius: 192 });
      if (spawner?.found) resources.nearestBlazeSpawner = { pos: spawner.position, count: spawner.spawners?.length || 1 };
      if (has("gold_ingot") < 12) {
        const gold = await safeAssist("gold_ore", { radius: 48 });
        if (gold?.found) resources.nearestNetherGold = { pos: gold.position, veinSize: gold.veinSize };
      }
      if (has("ender_pearl") + has("ender_eye") < 12) {
        const em = await safeAssist("enderman", { radius: 160 });
        if (em?.found) resources.nearestEnderman = { pos: em.position, count: em.count || 1 };
      }
    } else if (dim === "minecraft:the_end" && Array.isArray(entRes?.entities)) {
      const crystals = entRes.entities
        .filter((e) => e.type === "minecraft:end_crystal")
        .sort((a, b) => (a.distance ?? 999) - (b.distance ?? 999))
        .slice(0, 12)
        .map((e) => ({ uuid: e.uuid, x: Math.round(e.x), y: Math.round(e.y), z: Math.round(e.z), dist: Math.round(e.distance ?? 0) }));
      const dragon = entRes.entities.find((e) => e.type === "minecraft:ender_dragon");
      resources.endCrystals = crystals;
      resources.endCrystalCount = crystals.length;
      if (dragon) {
        resources.enderDragon = {
          uuid: dragon.uuid,
          x: Math.round(dragon.x),
          y: Math.round(dragon.y),
          z: Math.round(dragon.z),
          health: dragon.health ?? null,
          dist: Math.round(dragon.distance ?? 0),
        };
      }
    }

    this.scanCache = { key: cacheKey, at: Date.now(), data: resources };
    out.worldResources = resources;
    return out;
  }

  async buildBrief({ includeGodView = true, signal } = {}) {
    const snap = this.runtime.agent?.currentSnapshot?.result?.situation || null;
    const invSummary = summarizeInventoryForCommander(
      snap?.inventory?.stacks || this.store.inventory || [],
      snap?.inventory?.armor || [],
      snap?.inventory?.offhand || null,
    );
    const recentActions = (this.runtime.agent?.recentActionLog || []).slice(-25);
    const recentEvents = (this.store.events || []).slice(-20).map((e) => ({
      time: new Date(e.at).toLocaleTimeString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" }),
      text: e.text,
    }));
    const runningAct = this.runtime.agent?.currentAction;
    const currentAction = runningAct
      ? {
          name: runningAct.name,
          args: runningAct.args,
          elapsedSec: Math.max(0, Math.round((Date.now() - runningAct.startedAt) / 1000)),
        }
      : null;
    const liveTools = typeof this.runtime.mcp?.tools === "function" ? this.runtime.mcp.tools() : [];
    const toolCatalog = describeToolsForCommander(liveTools);

    // The snapshot/store position only refreshes between executor turns; read the live player during long actions.
    let live = null;
    if (this.runtime.mcp?.bridge && this.store.connected) {
      try {
        live = await Promise.race([
          this.runtime.mcp.bridge.call("player.getState", {}, { signal }),
          new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 1500)),
        ]);
      } catch {}
    }
    const dimension = live?.dimension || snap?.dimension || this.store.position?.dimension || "unknown";
    let worldTime = Number.isFinite(snap?.worldTime) ? snap.worldTime % 24000 : null;
    if (worldTime === null && dimension === "minecraft:overworld" && typeof this.runtime.minecraft?.queryDayTime === "function") {
      try {
        worldTime = await this.runtime.minecraft.queryDayTime();
      } catch {}
    }

    const brief = {
      generatedAt: new Date().toISOString(),
      status: this.store.status,
      elapsedMinutes: Number((this.store.elapsed() / 60000).toFixed(1)),
      remainingMinutes: Number((this.store.remaining() / 60000).toFixed(1)),
      goal: this.store.goal,
      deaths: this.store.deaths,
      activeAdvisor: this.store.advisor || null,
      currentAction,
      worldRules:
        "死亡不掉落(keepInventory)、永久生命回复I、抗性提升I、永久夜视I；普通持弩猪灵对玩家中立，近战猪灵未穿金装备时敌对；主世界/下界/末地常规生存机制生效。",
      workflowOverview:
        "主线通关路线：食物+原木+早做一张床（主世界开局路过羊群/村庄尽早备床，天黑或长途赶路遇夜用sleep_in_bed跳过夜晚防刷怪并自动收床带走）+铁工具/护甲/盾(equip_item offhand:true)+水桶 → locate_resource(diamond_ore)+dig_to_position采3钻做钻镐 → make_obsidian采10黑曜石 → build_nether_portal+cross_portal进下界 → 穿金装备防猪灵 → locate_resource(nether_fortress→blaze_spawner)+farm_blaze_spawner刷齐7+烈焰棒 → 凑齐12+末影珍珠（穿金甲用barter_piglins平地交易，或在开阔诡异森林/主世界夜晚同层用hunt_enderman刷末影人）→ 合末影之眼回主世界 → 带床全速前往末地要塞/末地门（遇夜先sleep_in_bed跳过夜晚防夜怪秒杀）→ locate_resource(stronghold→end_portal)+dig_to_position到达 → 把床带到末地门所在的门厅、在传送门旁几格内的安全平地用sleep_in_bed({keep:true})留床设定重生点（白天也可只设重生点；床放在地表会让每次死亡多花3–5分钟挖回门厅；严禁在下界或末地睡床）→ activate_end_portal进末地 → break_end_crystal拆水晶 → fight_dragon击杀末影龙。",
      player: {
        dimension,
        position: roundPos(live && Number.isFinite(live.x) ? live : snap?.position || this.store.position),
        health: live?.health ?? snap?.vitals?.health ?? this.store.health,
        food: live?.food ?? snap?.vitals?.food ?? this.store.hunger,
        onGround: live?.onGround ?? snap?.position?.onGround ?? null,
        live: Boolean(live),
        inWater: snap?.position?.inWater ?? null,
        biome: snap?.spatial?.environment?.biome?.name || null,
        timeOfDay: Number.isFinite(worldTime) ? worldTime : null,
        isNight: Number.isFinite(worldTime) ? worldTime >= 12542 && worldTime <= 23459 : null,
      },
      inventory: invSummary,
      executorMemory: {
        notes: (this.runtime.agent?.notes || "").slice(0, 1800),
        longTermSummary: (this.runtime.agent?.memory || "").slice(0, 2200),
      },
      recentActions,
      recentEvents,
      recentCommanderLogs: (this.store.commanderLogs || []).slice(-6),
      toolCatalog,
    };

    if (includeGodView) {
      brief.godViewScan = await this.collectGodViewScan({ signal, invTotals: invSummary.totals });
    }
    return brief;
  }

  async inspectOnce({ trigger = "manual" } = {}) {
    if (this.busy) {
      return { skipped: true, reason: "指挥者正在巡检中" };
    }
    const cfg = this.config();
    if (cfg.mode !== "builtin") {
      throw new Error(
        cfg.mode === "external"
          ? "当前为外部 Agent 接管模式，请由外部 Agent 调用 /api/commander/brief 与 /api/commander/log，或切回内置思考模型。"
          : "指挥者当前已关闭；请先在控制台切换为“内置思考模型”并配置 Key。",
      );
    }
    const cred = this.credential();
    if (!cred.hasKey) {
      throw new Error("未填写指挥者 API Key；如使用外部 Agent 接管，请切换到外部 Agent 模式。");
    }

    this.busy = true;
    this.store.commanderStatus = "inspecting";
    this.controller = new AbortController();
    const startedAt = Date.now();
    try {
      const brief = await this.buildBrief({ includeGodView: cfg.godView, signal: this.controller.signal });
      const system = fs.readFileSync(path.join(ROOT, "prompts", "commander.md"), "utf8");
      const response = await this.chatFn(
        {
          model: cfg.model,
          messages: [
            { role: "system", content: system },
            {
              role: "user",
              content:
                `触发方式：${trigger === "timer" ? "定时巡检" : "手动巡检"}\n以下是当前完整上帝视角全局简报（JSON）：\n` +
                JSON.stringify(brief),
            },
          ],
          max_tokens: 1024,
          temperature: 0.3,
        },
        {
          config: cfg,
          apiKey: cred.apiKey,
          signal: this.controller.signal,
          timeoutMs: 90000,
          responseMimeType: "application/json",
          role: "commander",
        },
      );

      const u = response.usage || {};
      this.store.commanderUsage.calls++;
      this.store.commanderUsage.prompt += u.prompt_tokens || 0;
      this.store.commanderUsage.completion += u.completion_tokens || 0;
      this.store.commanderUsage.cached +=
        u.prompt_cache_hit_tokens || u.prompt_tokens_details?.cached_tokens || 0;

      const rawText = response.choices?.[0]?.message?.content || "";
      const decision = parseCommanderDecision(rawText);
      const sourceLabel = `内置指挥者 · ${cfg.model}`;
      const elapsedMs = Date.now() - startedAt;

      if (decision.decision === "advise" && decision.instruction) {
        this.store.commanderUsage.adviseCount++;
        this.store.setAdvisor(decision.instruction, sourceLabel, {
          observation: decision.observation,
          kind: "builtin",
          elapsedMs,
        });
      } else {
        this.store.commanderUsage.silentCount++;
        this.store.addCommanderLog({
          source: sourceLabel,
          kind: "builtin",
          decision: "silent",
          observation: decision.observation,
          text: "",
          elapsedMs,
        });
      }
      this.store.commanderLastInspectAt = Date.now();
      if (isOfficialDeepSeek(cfg)) {
        void this.refreshBalance().catch(() => {});
      }
      return { ok: true, decision, elapsedMs };
    } catch (e) {
      if (e.name !== "AbortError") {
        this.store.addCommanderLog({
          source: `内置指挥者 · ${cfg.model}`,
          kind: "builtin",
          decision: "error",
          observation: e.message || "指挥者巡检调用失败",
          text: "",
          elapsedMs: Date.now() - startedAt,
        });
      }
      if (trigger === "manual") throw e;
      return { ok: false, error: e.message };
    } finally {
      this.busy = false;
      this.controller = null;
      this.store.commanderStatus = this.config().mode === "builtin" && this.store.status === "running" ? "watching" : "idle";
    }
  }
}
