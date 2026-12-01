import fs from "node:fs";
import path from "node:path";
import { DATA, DEFAULTS, FIXED_NOTE, readSettings, saveSettings } from "./config.mjs";
import {SetupState} from './setup-state.mjs';
import {ActionLog} from './action-log.mjs';
import {SUPPORTED_VERSIONS,validateWorldId} from './versions.mjs';
import {
  PROVIDER_PRESETS,
  VALID_PROVIDERS,
  isOfficialDeepSeek,
  normalizeRoleConfig,
  resolveRoleCredential,
} from "./llm.mjs";
export class Store {
  constructor({ persist = true } = {}) {
    this.persist = persist;
    this.settings = persist ? readSettings() : structuredClone(DEFAULTS);
    // Durable per-world record of who changed the game (tools, instructions, developer hooks, deaths).
    this.actionLog = persist ? new ActionLog({ world: () => this.settings.world }) : null;
    this.status = "idle";
    this.setup=new SetupState();this.environment=null;
    this.reason = "";
    this.balance = null;
    this.balanceError = "";
    this.commanderBalance = null;
    this.commanderBalanceError = "";
    this.commanderStatus = "idle";
    this.commanderLastInspectAt = null;
    this.commanderLogs = [];
    this.commanderLogSeq = 0;
    this.commanderUsage = {
      calls: 0,
      prompt: 0,
      completion: 0,
      cached: 0,
      adviseCount: 0,
      silentCount: 0,
    };
    this.modelProvider = this.settings.executor?.provider === "bailian" ? "bailian" : "official";
    this.advisor = null;
    this.goal = "准备踏上击杀末影龙的旅程";
    this.health = null;
    this.hunger = null;
    this.position = null;
    this.inventory = [];
    this.deaths = 0;
    this.runningMs = 0;
    this.startedAt = null;
    this.events = [];
    this.reply = null;
    this.replySeq = 0;
    this.commentary = null;
    this.commentarySeq = 0;
    this.reaction = null;
    this.reactionSeq = 0;
    this.performance = {};
    this.tools = 0;
    this.calls = 0;
    this.usage = { prompt: 0, completion: 0, cached: 0 };
    this.connected = false;
    if (persist) {
      try {
        const saved = JSON.parse(
          fs.readFileSync(path.join(DATA, "run-state.json"), "utf8"),
        );
        if (saved.settings?.world === this.settings.world && (saved.settings?.resolvedVersion||'1.21.4')===(this.settings.resolvedVersion||'1.21.4')) {
          this.goal = saved.goal || this.goal;
          this.advisor = saved.advisor?.text ? saved.advisor : null;
          if (saved.status !== "stopped")
            this.runningMs = Number(saved.runningMs) || 0;
          this.usage = saved.usage || this.usage;
          if (saved.commanderUsage) {
            this.commanderUsage = { ...this.commanderUsage, ...saved.commanderUsage };
          }
          if (Array.isArray(saved.commanderLogs)) {
            this.commanderLogs = saved.commanderLogs.slice(-120);
            this.commanderLogSeq = this.commanderLogs.reduce((m, x) => Math.max(m, Number(x.seq) || 0), 0);
          }
        }
      } catch {}
    }
  }
  elapsed(now = Date.now()) {
    return this.runningMs + (this.startedAt ? now - this.startedAt : 0);
  }
  remaining(now = Date.now()) {
    return Math.max(
      0,
      this.settings.durationMinutes * 60000 - this.elapsed(now),
    );
  }
  startClock() {
    if (!this.startedAt) this.startedAt = Date.now();
  }
  stopClock() {
    if (this.startedAt) {
      this.runningMs += Date.now() - this.startedAt;
      this.startedAt = null;
    }
  }
  event(text) {
    this.events.push({ at: Date.now(), text: String(text).slice(0, 220) });
    this.events = this.events.slice(-80);
    this.save();
  }
  say(text,action){
    if(!text)return;
    this.commentary={seq:++this.commentarySeq,text,action,at:Date.now()};
  }
  sayReaction(text,eventId){
    if(text)this.reaction={seq:++this.reactionSeq,text,eventId,at:Date.now()};
  }
  addCommanderLog({
    source = "指挥者",
    kind = "external",
    decision = "silent",
    observation = "",
    text = "",
    elapsedMs = null,
  } = {}) {
    const entry = {
      seq: ++this.commanderLogSeq,
      at: Date.now(),
      source: String(source || "指挥者").replace(/\s+/g, " ").trim().slice(0, 60) || "指挥者",
      kind: ["builtin", "external", "human", "system"].includes(kind) ? kind : "external",
      decision: ["advise", "silent", "clear", "error"].includes(decision) ? decision : "silent",
      observation: String(observation || "").replace(/\s+/g, " ").trim().slice(0, 260),
      text: String(text || "").replace(/\s+/g, " ").trim().slice(0, 500),
      ...(Number.isFinite(elapsedMs) ? { elapsedMs } : {}),
    };
    this.commanderLogs.push(entry);
    this.commanderLogs = this.commanderLogs.slice(-120);
    // The console keeps only the latest 120 entries; the action log keeps every instruction for review.
    this.actionLog?.append({
      source: entry.kind === "human" ? "human" : "commander",
      kind: "instruction",
      by: entry.source,
      decision: entry.decision,
      text: entry.text || undefined,
    });
    this.save();
    return entry;
  }
  setAdvisor(text, source = "人类指挥", meta = {}) {
    const clean = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
    const label = String(source || "人类指挥").replace(/\s+/g, " ").trim().slice(0, 60) || "人类指挥";
    const kind = meta.kind || (label.includes("人类") || label === "控制台" || label === "console" ? "human" : "external");
    if (!clean) {
      if (this.advisor) {
        this.advisor = null;
        this.addCommanderLog({
          source: label,
          kind,
          decision: "clear",
          observation: meta.observation || "已清空当前指挥指令，执行者恢复自主推进。",
          text: "",
        });
        this.event("已清空指挥指令，AI 恢复自主决策。");
      } else {
        this.save();
      }
      return this.advisor;
    }
    this.advisor = {
      text: clean,
      source: label,
      kind,
      updatedAt: Date.now(),
      seq: (this.advisor?.seq || 0) + 1,
    };
    this.addCommanderLog({
      source: label,
      kind,
      decision: "advise",
      observation: meta.observation || "",
      text: clean,
      elapsedMs: meta.elapsedMs,
    });
    this.event("更新指挥指令（" + label + "）：" + clean);
    return this.advisor;
  }
  save() {
    if (!this.persist) return;
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(
      path.join(DATA, "run-state.json"),
      JSON.stringify(
        {
          status: this.status,
          runningMs: this.elapsed(),
          settings: this.settings,
          goal: this.goal,
          advisor: this.advisor,
          usage: this.usage,
          commanderUsage: this.commanderUsage,
          commanderLogs: this.commanderLogs.slice(-120),
          updatedAt: Date.now(),
        },
        null,
        2,
      ),
    );
  }
  configureModels({ executor, commander } = {}) {
    if (executor) {
      if (["running", "preparing", "pausing"].includes(this.status)) {
        throw new Error("请先暂停游戏，再修改执行者模型配置。");
      }
      const prev = this.settings.executor || {};
      const provider = VALID_PROVIDERS.includes(executor.provider)
        ? executor.provider
        : prev.provider || "deepseek";
      const preset = PROVIDER_PRESETS[provider];
      const baseUrl = String(executor.baseUrl ?? preset.baseUrl).trim().replace(/\/+$/, "");
      const model = String(executor.model ?? preset.defaultExecutorModel).trim();
      if (!baseUrl) throw new Error("请填写执行者 API 接口地址（Base URL）。");
      if (!model) throw new Error("请填写执行者模型名称。");
      this.settings.executor = { provider, baseUrl, model };
      this.settings.model = model;
      this.modelProvider = provider === "bailian" ? "bailian" : "official";
    }
    if (commander) {
      const prev = this.settings.commander || {};
      const mode = ["off", "builtin", "external"].includes(commander.mode)
        ? commander.mode
        : prev.mode || "off";
      const intervalSeconds = Number(commander.intervalSeconds ?? prev.intervalSeconds ?? 180);
      if (!Number.isFinite(intervalSeconds) || intervalSeconds < 30 || intervalSeconds > 1800) {
        throw new Error("指挥者巡检间隔可设为 30–1800 秒（0.5–30 分钟）。");
      }
      const provider = VALID_PROVIDERS.includes(commander.provider)
        ? commander.provider
        : prev.provider || "gemini";
      const preset = PROVIDER_PRESETS[provider];
      const baseUrl = String(commander.baseUrl ?? prev.baseUrl ?? preset.baseUrl).trim().replace(/\/+$/, "");
      const model = String(commander.model ?? prev.model ?? preset.defaultCommanderModel).trim();
      if (mode === "builtin") {
        if (!baseUrl) throw new Error("内置指挥者需要填写接口地址（Base URL）。");
        if (!model) throw new Error("内置指挥者需要填写模型名称。");
      }
      this.settings.commander = {
        mode,
        intervalSeconds: Math.round(intervalSeconds),
        provider,
        baseUrl: baseUrl || preset.baseUrl,
        model: model || preset.defaultCommanderModel,
        godView: commander.godView !== undefined ? Boolean(commander.godView) : prev.godView !== false,
      };
    }
    saveSettings(this.settings);
    this.save();
  }
  modelOverview() {
    const exCfg = normalizeRoleConfig(this.settings.executor, "executor");
    const exCred = resolveRoleCredential("executor", exCfg.provider);
    const cmRaw = this.settings.commander || {};
    const cmMode = ["off", "builtin", "external"].includes(cmRaw.mode) ? cmRaw.mode : "off";
    const cmCfg = normalizeRoleConfig(cmRaw, "commander");
    const cmCred = resolveRoleCredential("commander", cmCfg.provider);
    const commanderNoCost = cmMode !== "builtin" || !cmCred.hasKey;
    return {
      executor: {
        provider: exCfg.provider,
        label: exCfg.label,
        protocol: exCfg.protocol,
        baseUrl: exCfg.baseUrl,
        model: exCfg.model,
        supportsBalance: isOfficialDeepSeek(exCfg),
        hasKey: exCred.hasKey,
        keySource: exCred.source,
        keyMask: exCred.mask,
      },
      commander: {
        mode: cmMode,
        intervalSeconds: Math.max(30, Math.min(1800, Number(cmRaw.intervalSeconds) || 180)),
        godView: cmRaw.godView !== false,
        provider: cmCfg.provider,
        label: cmCfg.label,
        protocol: cmCfg.protocol,
        baseUrl: cmCfg.baseUrl,
        model: cmCfg.model,
        supportsBalance: cmMode === "builtin" && isOfficialDeepSeek(cmCfg) && cmCred.hasKey,
        noCost: commanderNoCost,
        hasKey: cmCred.hasKey,
        keySource: cmCred.source,
        keyMask: cmCred.mask,
      },
      presets: PROVIDER_PRESETS,
    };
  }
  configure(patch) {
    if (["running","preparing","pausing"].includes(this.status))
      throw new Error("请先暂停，再修改时长或世界。");
    if(patch.streamingEnabled!==undefined){if(typeof patch.streamingEnabled!=='boolean')throw new Error('直播扩展开关无效');this.settings.streamingEnabled=patch.streamingEnabled;}
    if(patch.minecraftHome!==undefined){if(typeof patch.minecraftHome!=='string'||patch.minecraftHome.length>1024)throw new Error('游戏目录无效');this.settings.minecraftHome=patch.minecraftHome.trim();}
    if(patch.minecraftVersion!==undefined){if(patch.minecraftVersion!=='auto'&&!SUPPORTED_VERSIONS.includes(patch.minecraftVersion))throw new Error('请选择支持的1.21系列正式版本。');this.settings.minecraftVersion=patch.minecraftVersion;}
    if (patch.nativeHudEnabled !== undefined) {
      if (typeof patch.nativeHudEnabled !== "boolean") throw new Error("游戏内挂件开关无效。");
      this.settings.nativeHudEnabled = patch.nativeHudEnabled;
    }
    if (patch.durationMinutes !== undefined) {
      const n = Number(patch.durationMinutes);
      if (!Number.isInteger(n) || n < 1 || n > 720)
        throw new Error("每场时长可设为 1–720 分钟。");
      this.settings.durationMinutes = n;
    }
    if (patch.world !== undefined) {
      this.settings.world = validateWorldId(patch.world);
    }
    saveSettings(this.settings);
    this.save();
  }
  publicState() {
    return {
      status: this.status,
      reason: this.reason,
      balance: this.balance
        ? {
            total: this.balance.total,
            currency: this.balance.currency,
            checkedAt: this.balance.checkedAt,
          }
        : null,
      balanceError: this.balanceError,
      commanderBalance: this.commanderBalance,
      commanderBalanceError: this.commanderBalanceError,
      commanderStatus: this.commanderStatus,
      commanderLastInspectAt: this.commanderLastInspectAt,
      commanderLogs: this.commanderLogs,
      commanderUsage: this.commanderUsage,
      models: this.modelOverview(),
      modelProvider: this.modelProvider,
      advisor: this.advisor,
      goal: this.goal,
      health: this.health,
      hunger: this.hunger,
      position: this.position,
      actionPlan:this.commentary?.text??'',
      setup:this.setup.snapshot(),environment:this.environment,
      inventory: this.inventory,
      deaths: this.deaths,
      remainingMs: this.remaining(),
      elapsedMs: this.elapsed(),
      settings: this.settings,
      events: this.events,
      tools: this.tools,
      calls: this.calls,
      usage: this.usage,
      performance: this.performance,
      lastRequest: this.lastRequest??null,
      contextPressure:this.contextPressure??null,
      contextCompaction:this.contextCompaction??null,
      spatial: this.spatial??null,
      connected: this.connected,
      diagnostics: this.diagnostics || {
        captured: 0,
        delivered: 0,
        last: null,
      },
    };
  }
  overlayState() {
    return {
      hudEnabled: this.settings.streamingEnabled === true && this.settings.nativeHudEnabled !== false,
      streamingEnabled:this.settings.streamingEnabled===true,
      contextCompacting:this.contextCompaction?.state==='running',
      note: FIXED_NOTE,
      goal: this.goal,
      balance:
        this.balance && Date.now() - this.balance.checkedAt < 120000
          ? { total: this.balance.total, checkedAt: this.balance.checkedAt }
          : null,
      commentary:
        this.commentary && Date.now()-this.commentary.at<20000?this.commentary:null,
      reaction: this.reaction && Date.now()-this.reaction.at<16000?this.reaction:null,
      bubble: {
        minSeconds: this.settings.bubbleMinSeconds,
        maxSeconds: this.settings.bubbleMaxSeconds,
        durationSeconds: this.settings.bubbleDurationSeconds,
      },
    };
  }
}
