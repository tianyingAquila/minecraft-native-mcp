import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { ROOT, PORT, devApiEnabled } from "./config.mjs";
import { Runtime } from "./runtime.mjs";
import {runOwned} from './downloads.mjs';
export const runtime = new Runtime();
let balanceBubbleSeq = 0;
const overlayVersion = createHash("sha256")
  .update(fs.readFileSync(path.join(ROOT, "web", "overlay.mjs")))
  .update(fs.readFileSync(path.join(ROOT, "web", "overlay.css")))
  .digest("hex").slice(0, 12);
const mime = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
};
function json(res, status, value) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(value));
}
async function body(req) {
  let text = "";
  for await (const piece of req) {
    text += piece;
    if (text.length > 12000) throw new Error("请求内容过长。");
  }
  return JSON.parse(text || "{}");
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://127.0.0.1:" + PORT);
    if (!["127.0.0.1:" + PORT, "localhost:" + PORT].includes(req.headers.host))
      return json(res, 403, { error: "本机入口无效。" });
    if (
      req.method === "POST" &&
      req.headers.origin &&
      !["http://127.0.0.1:" + PORT, "http://localhost:" + PORT].includes(
        req.headers.origin,
      )
    )
      return json(res, 403, { error: "请在本机控制页操作。" });
    if (url.pathname === "/api/ping")
      return json(res, 200, {
        app: "deepseek-minecraft-live",
        pid: process.pid,
      });
    if (url.pathname === "/api/state")
      return json(res, 200, runtime.store.publicState());
    if (url.pathname === "/api/advisor" && req.method === "GET")
      return json(res, 200, { advisor: runtime.store.advisor });
    if (url.pathname === "/api/advisor" && req.method === "POST") {
      const value = await body(req);
      const advisor = runtime.store.setAdvisor(
        value.clear ? "" : value.text,
        value.source || "外部 Agent",
        { observation: value.observation || value.reason || "", kind: value.kind || "external" },
      );
      return json(res, 200, { ok: true, advisor, state: runtime.store.publicState() });
    }
    // Developer test hooks (127.0.0.1 only, like the whole console): drive a test world directly
    // without the executor AI. Used to iterate on single tools such as break_end_crystal.
    // They can run any server console command, so they are off unless the operator turns them on,
    // and every call is written to the action log as source "dev" so it is never mistaken for the AI.
    if (url.pathname === "/api/dev" && req.method === "POST") {
      if (!devApiEnabled(runtime.store.settings))
        return json(res, 403, { error: "测试接口默认关闭。开发时在 data/settings.json 写入 \"devApi\": true（或设置环境变量 FISH_DEV_API=1），重启控制台后生效。" });
      const value = await body(req);
      if (runtime.store.status === "running")
        return json(res, 409, { error: "自主游玩进行中，先暂停再用测试接口。" });
      const devLog = (entry) => runtime.store.actionLog?.append({ source: "dev", ...entry });
      if (value.action === "command") {
        const lines = [];
        const listener = (line) => lines.push(line);
        (runtime.minecraft.lineListeners ||= new Set()).add(listener);
        try {
          const commands = [].concat(value.commands || value.command || []).map(String);
          devLog({ kind: "command", text: commands.join(" ; ") });
          for (const text of commands) runtime.minecraft.command(text);
          await new Promise((r) => setTimeout(r, Math.min(3000, Number(value.waitMs) || 700)));
        } finally {
          runtime.minecraft.lineListeners.delete(listener);
        }
        return json(res, 200, { ok: true, lines: lines.slice(-40) });
      }
      if (value.action === "unfreeze") {
        devLog({ kind: "unfreeze" });
        runtime.minecraft.resume();
        await runtime.mcp.resume();
        return json(res, 200, { ok: true });
      }
      if (value.action === "freeze") {
        devLog({ kind: "freeze" });
        await runtime.mcp.freeze();
        await runtime.minecraft.freeze();
        return json(res, 200, { ok: true });
      }
      if (value.action === "bridge") {
        devLog({ kind: "bridge", tool: String(value.method), args: value.params || {} });
        const result = await runtime.mcp.bridge.call(String(value.method), value.params || {});
        return json(res, 200, { ok: true, result });
      }
      if (value.action === "tool") {
        const started = Date.now();
        try {
          const result = await runtime.mcp.execute(String(value.name), value.args || {}, { remainingMs: () => 280000, source: "dev" });
          return json(res, 200, { ok: true, ms: Date.now() - started, result });
        } catch (error) {
          return json(res, 200, { ok: false, ms: Date.now() - started, error: error.message });
        }
      }
      return json(res, 400, { error: "未知测试操作。" });
    }
    if (url.pathname === "/api/commander/brief" && req.method === "GET") {
      const includeGodView = url.searchParams.get("scan") !== "0";
      const brief = await runtime.commander.buildBrief({ includeGodView });
      return json(res, 200, brief);
    }
    if (url.pathname === "/api/commander/logs" && req.method === "GET") {
      return json(res, 200, {
        advisor: runtime.store.advisor,
        status: runtime.store.commanderStatus,
        usage: runtime.store.commanderUsage,
        logs: runtime.store.commanderLogs,
      });
    }
    if (url.pathname === "/api/commander/log" && req.method === "POST") {
      const value = await body(req);
      const decision = String(value.decision || (value.clear ? "clear" : value.text ? "advise" : "silent")).toLowerCase();
      const source = String(value.source || "外部 Agent").trim() || "外部 Agent";
      const kind = ["human", "external", "builtin", "system"].includes(value.kind) ? value.kind : "external";
      const observation = String(value.observation || value.reason || "").trim();
      if (decision === "clear") {
        runtime.store.setAdvisor("", source, { observation, kind });
      } else if (decision === "advise") {
        const text = String(value.text || value.instruction || "").trim();
        if (!text) return json(res, 400, { error: "decision=advise 时必须提供 text 或 instruction。" });
        runtime.store.commanderUsage.calls++;
        runtime.store.commanderUsage.adviseCount++;
        runtime.store.commanderLastInspectAt = Date.now();
        runtime.store.setAdvisor(text, source, { observation, kind });
      } else {
        runtime.store.commanderUsage.calls++;
        runtime.store.commanderUsage.silentCount++;
        runtime.store.commanderLastInspectAt = Date.now();
        runtime.store.addCommanderLog({
          source,
          kind,
          decision: "silent",
          observation: observation || "巡检完毕，当前推进正常，保持沉默不打扰。",
          text: "",
        });
      }
      return json(res, 200, {
        ok: true,
        advisor: runtime.store.advisor,
        logs: runtime.store.commanderLogs.slice(-20),
      });
    }
    if (url.pathname === "/api/models" && req.method === "GET") {
      return json(res, 200, runtime.store.modelOverview());
    }
    if (url.pathname === '/api/environment')return json(res,200,await runtime.checkEnvironment());
    if (url.pathname === '/api/worlds')return json(res,200,runtime.worldList());
    if (url.pathname === "/api/overlay") {
      return json(res, 200, {
        ...runtime.store.overlayState(),
        balanceBubbleSeq,
        overlayVersion,
      });
    }
    if (url.pathname === "/api/control" && req.method === "POST") {
      const value = await body(req);
      switch (value.action) {
        case 'check_environment':
          await runtime.checkEnvironment();
          break;
        case 'choose_directory': {
          const folder=(await runOwned('powershell.exe',['-NoProfile','-STA','-ExecutionPolicy','Bypass','-File',path.join(ROOT,'scripts/select_folder.ps1')],{timeoutMs:180000})).trim();
          return json(res,200,{folder});
        }
        case "prepare":
          void runtime.prepare().catch(() => {});
          break;
        case "start":
          await runtime.start();
          break;
        case "pause":
          await runtime.pause();
          break;
        case "stop":
          await runtime.stop();
          break;
        case "settings":
          if (
            value.settings?.world &&
            value.settings.world !== runtime.store.settings.world &&
            runtime.minecraft.child?.exitCode === null
          )
            throw new Error("切换世界前请先保存并停止。");
          runtime.configure(value.settings || {});
          break;
        case 'create_world':
          runtime.createWorld({name:value.name,version:value.version,seed:value.seed||''});
          break;
        case 'select_world':
          runtime.selectWorld(value.world,value.version);
          break;
        case 'delete_world':
          await runtime.deleteWorld(value.world,value.version);
          break;
        case "balance":
          await runtime.refreshBalance();
          break;
        case "show_balance":
          await runtime.refreshBalance();
          balanceBubbleSeq++;
          break;
        case "show_commentary":
          runtime.store.say("气泡测试：接下来去收集木头。", "preview");
          break;
        case "set_advisor":
        case "commander_send":
          runtime.store.setAdvisor(value.text, value.source || "人类指挥", {
            observation: value.observation || "",
            kind: value.kind || "human",
          });
          break;
        case "clear_advisor":
        case "commander_clear":
          runtime.store.setAdvisor("", value.source || "人类指挥", {
            kind: "human",
          });
          break;
        case "save_models":
          runtime.configureModels({
            executor: value.executor,
            commander: value.commander,
          });
          break;
        case "commander_inspect": {
          const result = await runtime.commander.inspectOnce({ trigger: "manual" });
          return json(res, 200, { ok: true, result, state: runtime.store.publicState() });
        }
        case "observer":
          if (runtime.minecraft.child?.exitCode !== null)
            throw new Error("请先准备游戏。");
          if (runtime.legacy) runtime.observer.start();
          else await runtime.observer.start(runtime.store.settings);
          break;
        case "companion": {
          // The path is per-machine: an environment variable, or "companionPath" in the local data/settings.json.
          const companion = process.env.FISH_COMPANION_PATH || runtime.store.settings.companionPath;
          if (!companion)
            throw new Error("请手动打开直播软件；如需此按钮启动，可在 data/settings.json 的 companionPath 写入直播软件的程序路径（OBS、直播伴侣等均可），或设置环境变量 FISH_COMPANION_PATH。");
          const p = spawn(companion, [], {
            detached: true,
            stdio: "ignore",
            windowsHide: false,
          });
          p.unref();
          break;
        }
        case "exit":
          setTimeout(() => void close(), 150);
          break;
        default:
          return json(res, 400, { error: "未知操作。" });
      }
      return json(res, 200, { ok: true, state: runtime.store.publicState() });
    }
    let file;
    if (url.pathname === "/") file = path.join(ROOT, "web", "index.html");
    else if (url.pathname === "/overlay")
      file = path.join(ROOT, "web", "overlay.html");
    else if (url.pathname.startsWith("/web/"))
      file = path.resolve(ROOT, "." + url.pathname);
    else if (url.pathname.startsWith("/assets/"))
      file = path.resolve(ROOT, "." + url.pathname);
    if (
      !file ||
      (!file.startsWith(path.join(ROOT, "web") + path.sep) &&
        !file.startsWith(path.join(ROOT, "assets") + path.sep))
    )
      return json(res, 404, { error: "页面不存在。" });
    if (!fs.existsSync(file)) return json(res, 404, { error: "文件不存在。" });
    res.writeHead(200, {
      "Content-Type": mime[path.extname(file)] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    json(res, 400, { error: e.message || "操作失败。" });
  }
});
server.listen(PORT, "127.0.0.1", () => {
  console.log("DeepSeek Minecraft control: http://127.0.0.1:" + PORT);
  void runtime.refreshBalance().catch(() => {});
});
const balanceTimer = setInterval(() => {
  const overview = runtime.store.modelOverview();
  if (!overview.executor.supportsBalance || runtime.store.modelProvider === "bailian") {
    void runtime.commander.refreshBalance().catch(() => {});
    return;
  }
  void runtime
    .refreshBalance()
    .then((balance) => {
      if (balance && runtime.store.status === "running" && runtime.store.modelProvider !== "bailian" && balance.micros < 1e6)
        void runtime.pause("low_balance", "账户余额低于 1 元，已保存暂停。");
    })
    .catch(() => {
      if (runtime.store.status === "running" && runtime.store.modelProvider !== "bailian")
        void runtime.pause("balance_error", "余额查询失败，已保存暂停。");
    });
}, 60000);
balanceTimer.unref();
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  clearInterval(balanceTimer);
  await runtime.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.once("SIGINT", () => void close());
process.once("SIGTERM", () => void close());
