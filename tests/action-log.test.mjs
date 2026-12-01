import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ActionLog, summarizeToolResult } from "../src/action-log.mjs";
import { ClientActions } from "../src/client-actions.mjs";
import { Store } from "../src/state.mjs";
import { devApiEnabled } from "../src/config.mjs";

function tempLog(world = "world-test") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fish-action-log-"));
  const log = new ActionLog({ dir, world: () => world });
  const read = () => fs.readFileSync(log.file(), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  return { dir, log, read, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test("行动日志按世界追加 JSON 行，标明来源并截短参数", () => {
  const { log, read, cleanup } = tempLog("world-a/../b");
  try {
    log.append({ source: "executor", kind: "tool", tool: "travel_to", args: { x: 1, note: "很长".repeat(400) } });
    log.append({ source: "unknown-source", kind: "note" });
    const [first, second] = read();
    assert.equal(path.basename(log.file()), "world-a_.._b.jsonl");
    assert.equal(first.source, "executor");
    assert.equal(first.tool, "travel_to");
    assert.ok(first.args.length <= 301 && first.args.endsWith("…"));
    assert.equal(second.source, "system");
    assert.ok(Date.parse(first.at));
  } finally {
    cleanup();
  }
});

test("工具调用无论成功还是抛错都记下来源与结果", async () => {
  const { log, read, cleanup } = tempLog();
  try {
    const actions = new ClientActions({ actionLog: log });
    actions.executeTool = async (name) => {
      if (name === "mine_block") throw Object.assign(new Error("挖不动"), { code: "GAME_TOOL" });
      return { state: "succeeded", result: { status: "succeeded", reason: "crystal_removed", healthBefore: 20, healthAfter: 13.4 } };
    };
    await actions.execute("break_end_crystal", { uuid: "abc" }, { source: "executor" });
    await assert.rejects(actions.execute("mine_block", { x: 1, y: 2, z: 3 }, { source: "dev" }));
    const [ok, failed] = read();
    assert.deepEqual([ok.source, ok.tool, ok.state, ok.reason, ok.health], ["executor", "break_end_crystal", "succeeded", "crystal_removed", [20, 13]]);
    assert.deepEqual([failed.source, failed.state, failed.reason, failed.message], ["dev", "error", "GAME_TOOL", "挖不动"]);
  } finally {
    cleanup();
  }
});

test("没有指明来源的工具调用记为外部 MCP 客户端", async () => {
  const { log, read, cleanup } = tempLog();
  try {
    const actions = new ClientActions({ actionLog: log });
    actions.executeTool = async () => ({ state: "failed", result: "blocked" });
    await actions.execute("travel_to", {});
    assert.deepEqual([read()[0].source, read()[0].state, read()[0].message], ["mcp-client", "failed", "blocked"]);
  } finally {
    cleanup();
  }
});

test("指挥者与人类指令都进入行动日志", () => {
  const { log, read, cleanup } = tempLog();
  try {
    const store = new Store({ persist: false });
    store.actionLog = log;
    store.setAdvisor("先拆最矮的水晶", "Claude 指挥者", { kind: "external" });
    store.setAdvisor("先回家", "控制台", { kind: "human" });
    const [commander, human] = read();
    assert.deepEqual([commander.source, commander.by, commander.decision, commander.text], ["commander", "Claude 指挥者", "advise", "先拆最矮的水晶"]);
    assert.deepEqual([human.source, human.kind], ["human", "instruction"]);
  } finally {
    cleanup();
  }
});

test("测试接口默认关闭，只有本机设置或环境变量明确打开", () => {
  assert.equal(devApiEnabled({}, {}), false);
  assert.equal(devApiEnabled({ devApi: "true" }, {}), false);
  assert.equal(devApiEnabled({ devApi: true }, {}), true);
  assert.equal(devApiEnabled({}, { FISH_DEV_API: "1" }), true);
});

test("结果摘要只保留状态、原因和短消息", () => {
  assert.deepEqual(summarizeToolResult(null), {});
  assert.deepEqual(summarizeToolResult({ state: "not_executed", error: "SCREEN_ALREADY_CLOSED", message: "已关闭" }), {
    state: "not_executed",
    reason: "SCREEN_ALREADY_CLOSED",
    message: "已关闭",
  });
});
