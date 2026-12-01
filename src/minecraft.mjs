import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT, DATA } from "./config.mjs";
import {readPrepared,gameWorldName,versionEntry} from './versions.mjs';
import {worldInfo} from './worlds.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Piglin bartering ender_pearl weight override inside the world datapack (fish-rules).
// Vanilla 1.21 weight is 10 out of 459 (~2.18%). Weight 193 out of 642 yields ~30.1%.
// Change back to 10 (or remove piglin_bartering.json from the world datapack) for pure vanilla rates.
export const PIGLIN_ENDER_PEARL_WEIGHT = 193;

export function buildPiglinBarterLootTable(pearlWeight = PIGLIN_ENDER_PEARL_WEIGHT) {
  return {
    type: "minecraft:barter",
    pools: [
      {
        bonus_rolls: 0.0,
        entries: [
          { type: "minecraft:item", functions: [{ function: "minecraft:enchant_randomly", options: "minecraft:soul_speed" }], name: "minecraft:book", weight: 5 },
          { type: "minecraft:item", functions: [{ function: "minecraft:enchant_randomly", options: "minecraft:soul_speed" }], name: "minecraft:iron_boots", weight: 8 },
          { type: "minecraft:item", functions: [{ function: "minecraft:set_potion", id: "minecraft:fire_resistance" }], name: "minecraft:potion", weight: 8 },
          { type: "minecraft:item", functions: [{ function: "minecraft:set_potion", id: "minecraft:fire_resistance" }], name: "minecraft:splash_potion", weight: 8 },
          { type: "minecraft:item", functions: [{ function: "minecraft:set_potion", id: "minecraft:water" }], name: "minecraft:potion", weight: 10 },
          { type: "minecraft:item", functions: [{ add: false, count: { type: "minecraft:uniform", max: 36.0, min: 10.0 }, function: "minecraft:set_count" }], name: "minecraft:iron_nugget", weight: 10 },
          { type: "minecraft:item", functions: [{ add: false, count: { type: "minecraft:uniform", max: 4.0, min: 2.0 }, function: "minecraft:set_count" }], name: "minecraft:ender_pearl", weight: pearlWeight },
          { type: "minecraft:item", functions: [{ add: false, count: { type: "minecraft:uniform", max: 9.0, min: 3.0 }, function: "minecraft:set_count" }], name: "minecraft:string", weight: 20 },
          { type: "minecraft:item", functions: [{ add: false, count: { type: "minecraft:uniform", max: 12.0, min: 5.0 }, function: "minecraft:set_count" }], name: "minecraft:quartz", weight: 20 },
          { type: "minecraft:item", name: "minecraft:obsidian", weight: 40 },
          { type: "minecraft:item", functions: [{ add: false, count: { type: "minecraft:uniform", max: 3.0, min: 1.0 }, function: "minecraft:set_count" }], name: "minecraft:crying_obsidian", weight: 40 },
          { type: "minecraft:item", name: "minecraft:fire_charge", weight: 40 },
          { type: "minecraft:item", functions: [{ add: false, count: { type: "minecraft:uniform", max: 4.0, min: 2.0 }, function: "minecraft:set_count" }], name: "minecraft:leather", weight: 40 },
          { type: "minecraft:item", functions: [{ add: false, count: { type: "minecraft:uniform", max: 8.0, min: 2.0 }, function: "minecraft:set_count" }], name: "minecraft:soul_sand", weight: 40 },
          { type: "minecraft:item", functions: [{ add: false, count: { type: "minecraft:uniform", max: 8.0, min: 2.0 }, function: "minecraft:set_count" }], name: "minecraft:nether_brick", weight: 40 },
          { type: "minecraft:item", functions: [{ add: false, count: { type: "minecraft:uniform", max: 12.0, min: 6.0 }, function: "minecraft:set_count" }], name: "minecraft:spectral_arrow", weight: 40 },
          { type: "minecraft:item", functions: [{ add: false, count: { type: "minecraft:uniform", max: 16.0, min: 8.0 }, function: "minecraft:set_count" }], name: "minecraft:gravel", weight: 40 },
          { type: "minecraft:item", functions: [{ add: false, count: { type: "minecraft:uniform", max: 16.0, min: 8.0 }, function: "minecraft:set_count" }], name: "minecraft:blackstone", weight: 40 },
        ],
        rolls: 1.0,
      },
    ],
    random_sequence: "minecraft:gameplay/piglin_bartering",
  };
}
export async function stopChildTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32") {
    await new Promise((r) => {
      const p = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      p.once("exit", r);
      p.once("error", r);
    });
    return;
  }
  child.kill();
  await Promise.race([new Promise((r) => child.once("exit", r)), sleep(2500)]);
  if (child.exitCode === null) child.kill("SIGKILL");
}
export function createWorldFiles(worldDir, settings) {
  const modernRules=(settings.resolvedVersion||'1.21.4')==='1.21.11';
  fs.mkdirSync(worldDir, { recursive: true });
  fs.writeFileSync(path.join(worldDir, "eula.txt"), "eula=true\n");
  fs.writeFileSync(
    path.join(worldDir, "server.properties"),
    [
      "server-ip=127.0.0.1",
      "server-port=" + settings.minecraftPort,
      "online-mode=false",
      "gamemode=survival",
      "difficulty=normal",
      "max-players=4",
      "spawn-protection=0",
      "view-distance=8",
      "simulation-distance=6",
      "enable-rcon=false",
      "enable-query=false",
      "level-name=world",
      ...(settings.worldSeed?['level-seed='+settings.worldSeed]:[]),
      "motd=DeepSeek Minecraft Live",
      "sync-chunk-writes=true",
      "enable-command-block=false",
      "pause-when-empty-seconds=0",
    ].join("\n") + "\n",
  );
  const pack = path.join(worldDir, "world", "datapacks", "fish-rules");
  const write = (name, value) => {
    const dest = path.join(pack, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, value);
  };
  write(
    "pack.mcmeta",
    JSON.stringify({
      pack: {
        pack_format: versionEntry(settings.resolvedVersion||'1.21.4').dataPackVersion?.major||61,
        ...(versionEntry(settings.resolvedVersion||'1.21.4').dataPackVersion?.minor!==undefined?{min_format:[versionEntry(settings.resolvedVersion||'1.21.4').dataPackVersion.major,versionEntry(settings.resolvedVersion||'1.21.4').dataPackVersion.minor],max_format:[versionEntry(settings.resolvedVersion||'1.21.4').dataPackVersion.major,versionEntry(settings.resolvedVersion||'1.21.4').dataPackVersion.minor]}:{}),
        description:
          "DeepSeekFish: regeneration I, resistance I, night vision I, keepInventory",
      },
    }),
  );
  write(
    "data/minecraft/tags/function/load.json",
    JSON.stringify({ values: ["fish:load"] }),
  );
  for(const name of ['fortress','stronghold'])write('data/fish/tags/worldgen/structure/'+name+'.json',JSON.stringify({values:['minecraft:'+name]}));
  write(
    "data/minecraft/tags/function/tick.json",
    JSON.stringify({ values: ["fish:tick"] }),
  );
  write(
    "data/fish/function/load.mcfunction",
    'gamerule '+(modernRules?'minecraft:keep_inventory':'keepInventory')+" true\nscoreboard objectives add fish_clock dummy\nscoreboard players set #clock fish_clock 0\n",
  );
  write(
    "data/fish/function/tick.mcfunction",
    "scoreboard players add #clock fish_clock 1\nexecute if score #clock fish_clock matches 20.. run function fish:effects\nexecute if score #clock fish_clock matches 20.. run function fish:camera\nexecute if score #clock fish_clock matches 20.. run scoreboard players set #clock fish_clock 0\n",
  );
  write(
    "data/fish/function/camera.mcfunction",
    "gamemode spectator @a[name=FishCamera,gamemode=!spectator]\nexecute as @a[name=FishCamera] at @s unless entity @a[name=DeepSeekFish,distance=..128] at @a[name=DeepSeekFish,limit=1] run tp @s ~ ~ ~\nexecute as @a[name=FishCamera] run spectate @a[name=DeepSeekFish,limit=1] @s\n",
  );
  write(
    "data/fish/function/effects.mcfunction",
    'execute as @a[name=DeepSeekFish] unless data entity @s active_effects[{id:"minecraft:regeneration"}] run effect give @s minecraft:regeneration infinite 0 true\nexecute as @a[name=DeepSeekFish] unless data entity @s active_effects[{id:"minecraft:resistance"}] run effect give @s minecraft:resistance infinite 0 true\nexecute as @a[name=DeepSeekFish] unless data entity @s active_effects[{id:"minecraft:night_vision"}] run effect give @s minecraft:night_vision infinite 0 true\n',
  );
  write(
    "data/minecraft/loot_table/gameplay/piglin_bartering.json",
    JSON.stringify(buildPiglinBarterLootTable(), null, 2) + "\n",
  );
}
export class Minecraft {
  constructor(store,{onDisconnect=()=>{}}={}) {
    this.store = store;
    this.onDisconnect=onDisconnect;
    this.child = null;
    this.lines = [];
    this.world = null;
  }
  command(text) {
    if (!this.child || this.child.exitCode !== null)
      throw new Error("Minecraft 服务端尚未运行。");
    this.child.stdin.write(text + "\n");
  }
  // Overworld day time (0–23999) read from the dedicated server console.
  // The client bridge does not expose world time, so night/sleep decisions
  // rely on `time query daytime`. Cached briefly to avoid console spam.
  async queryDayTime({ maxAgeMs = 8000, timeoutMs = 1500 } = {}) {
    if (this.dayTimeCache && Date.now() - this.dayTimeCache.at < maxAgeMs) return this.dayTimeCache.value;
    if (!this.child || this.child.exitCode !== null) return null;
    if (!this.dayTimePending) {
      this.dayTimePending = new Promise((resolve) => {
        const listeners = (this.lineListeners ||= new Set());
        const done = (value) => { clearTimeout(timer); listeners.delete(listener); this.dayTimePending = null; resolve(value); };
        const listener = (line) => {
          const match = /The time is (\d+)/.exec(line);
          if (match) {
            const value = Number(match[1]) % 24000;
            this.dayTimeCache = { at: Date.now(), value };
            done(value);
          }
        };
        const timer = setTimeout(() => done(null), timeoutMs);
        listeners.add(listener);
        try { this.command("time query daytime"); } catch { done(null); }
      });
    }
    return this.dayTimePending;
  }
  async start({signal}={}) {
    signal?.throwIfAborted();
    if (this.child?.exitCode === null) {
      if (this.world !== this.store.settings.world)
        throw new Error("请先保存停止，再切换世界。");
      return;
    }
    const prepared=readPrepared();
    const jar = prepared?.serverJar||path.join(ROOT, "runtime", "server-1.21.4.jar");
    if (!fs.existsSync(jar))
      throw new Error("缺少 Minecraft 服务端，请先运行准备环境。");
    this.world = this.store.settings.world;
    const cwd = path.join(DATA, "worlds", gameWorldName(this.store.settings));
    const info=worldInfo(this.store.settings);
    createWorldFiles(cwd, {...this.store.settings,worldSeed:info.seed});
    const nativeProfile = prepared?.serverProfile||path.join(ROOT, "runtime/native-server/launch.json");
    let javaArgs = [
      '-Dfish.assistDirectory='+path.join(cwd,'fish-assist'),
      "-Xms512M",
      "-Xmx2G",
      "-Dfile.encoding=UTF-8",
      "-jar",
      jar,
      "nogui",
    ];
    if (process.env.FISH_GAME_BACKEND !== "legacy") {
      const pauseMod = prepared?.pauseMod||path.join(
        ROOT,
        "runtime/native-server/fish-pause-server.jar",
      );
      if (!fs.existsSync(nativeProfile) || !fs.existsSync(pauseMod))
        throw new Error("真正客户端的暂停服务端尚未准备。");
      javaArgs = ['-Dfish.assistDirectory='+path.join(cwd,'fish-assist'),...JSON.parse(fs.readFileSync(nativeProfile, "utf8")).args];
      fs.mkdirSync(path.join(cwd, "mods"), { recursive: true });
      fs.copyFileSync(pauseMod, path.join(cwd, "mods/fish-pause-server.jar"));
    }
    const logDir = path.join(ROOT, "logs");
    fs.mkdirSync(logDir, { recursive: true });
    const log = fs.createWriteStream(path.join(logDir, "minecraft.log"), {
      flags: "a",
    });
    const child = spawn(process.env.FISH_JAVA || "java", javaArgs, {
      cwd,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    let pending = "";
    const ready = new Promise((resolve, reject) => {
      const abort=()=>{void stopChildTree(child);reject(signal.reason);};signal?.addEventListener('abort',abort,{once:true});
      const timeout = setTimeout(
        () => reject(new Error("Minecraft 启动超时，请查看运行日志。")),
        120000,
      );
      const handle = (data) => {
        const text = data.toString("utf8");
        log.write(text);
        pending += text;
        const lines = pending.split(/\r?\n/);
        pending = lines.pop();
        for (const line of lines) {
          this.lines.push(line);
          this.lines = this.lines.slice(-120);
          for (const listener of this.lineListeners || []) {
            try { listener(line); } catch {}
          }
          if (line.includes("Done (")) {
            clearTimeout(timeout);
            signal?.removeEventListener('abort',abort);
            resolve();
          }
          if (
            /DeepSeekFish.*(was slain|was blown|was doomed|was killed|was shot|was fireballed|was burnt|was struck|was squashed|was pummeled|fell|drowned|burned|tried to|hit the ground|died|withered|suffocated|starved|experienced kinetic|walked into|went up in flames|didn't want to live|left the confines|was impaled|was skewered|was stung|was poked|was pricked|was frozen|froze to death|was obliterated|was squished|was smashed|was roasted|was speared|was stabbed|was sniped|discovered the floor was lava)/.test(
              line,
            )
          ) {
            this.store.deaths++;
            this.store.event("大肥鱼死亡，已保留背包；复活后会恢复辅助效果。");
            this.store.actionLog?.append({ source: "game", kind: "death", text: line.replace(/^.*?\]: /, "") });
          } else if (/DeepSeekFish has (made the advancement|completed the challenge|reached the goal)/.test(line)) {
            this.store.actionLog?.append({ source: "game", kind: "advancement", text: line.replace(/^.*?\]: /, "") });
          }
        }
      };
      child.stdout.on("data", handle);
      child.stderr.on("data", handle);
      child.once("error", () => {
        clearTimeout(timeout);
        reject(new Error("Java 启动失败，请检查 Java 21。"));
      });
      child.once("exit", (code) => {
        signal?.removeEventListener('abort',abort);
        clearTimeout(timeout);
        log.end();
        reject(new Error("Minecraft 服务端退出，代码 " + code));
        if(this.child===child)this.onDisconnect();
      });
    });
    try {
      await ready;
      const modern=this.store.settings.resolvedVersion==='1.21.11';
      this.command('gamerule '+(modern?'minecraft:keep_inventory':'keepInventory')+' true');
      this.command('gamerule '+(modern?'minecraft:send_command_feedback':'sendCommandFeedback')+' false');
      this.command('gamerule '+(modern?'minecraft:log_admin_commands':'logAdminCommands')+' false');
      this.store.event("Minecraft " + info.name + " 世界已准备。");
    } catch (e) {
      await stopChildTree(child);
      this.child = null;
      throw e;
    }
  }
  async freeze() {
    if (this.child?.exitCode === null) {
      this.command("tick freeze");
      this.command("save-all flush");
    }
  }
  resume() {
    this.command("tick unfreeze");
  }
  async stop() {
    const child = this.child;
    if (!child || child.exitCode !== null) {
      this.child = null;
      return;
    }
    try {
      this.command("tick unfreeze");
      this.command("save-all flush");
      this.command("stop");
      await Promise.race([
        new Promise((r) => child.once("exit", r)),
        sleep(20000),
      ]);
    } finally {
      await stopChildTree(child);
      this.child = null;
    }
  }
}
