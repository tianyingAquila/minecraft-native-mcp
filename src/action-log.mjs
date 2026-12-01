import fs from "node:fs";
import path from "node:path";
import { DATA } from "./config.mjs";

// Append-only record of everything that changed the game, one JSON object per line, one file per world.
// It answers "who did this step": the executor model, a commander or human instruction, a developer
// test hook, or an outside MCP client. It never stores API keys, images or full model prompts.
export const ACTION_SOURCES = ["executor", "commander", "human", "dev", "mcp-client", "game", "system"];
const TEXT_LIMIT = 300;

function clip(value, limit = TEXT_LIMIT) {
  if (value === undefined || value === null) return undefined;
  let text;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    text = String(value);
  }
  text = String(text).replace(/\s+/g, " ").trim();
  return text.length > limit ? text.slice(0, limit) + "…" : text;
}

export function safeWorldName(world) {
  return String(world || "external").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) || "external";
}

// Keep the parts of a tool result that matter for a later review: outcome, reason and a short message.
export function summarizeToolResult(result) {
  if (result === undefined || result === null) return {};
  if (typeof result !== "object") return { message: clip(result, 200) };
  const inner = result.result && typeof result.result === "object" ? result.result : {};
  const summary = {
    state: result.state || inner.status,
    reason: inner.reason || result.reason || result.error,
    message: clip(typeof result.result === "string" ? result.result : result.message, 200),
  };
  if (Number.isFinite(inner.healthBefore) && Number.isFinite(inner.healthAfter))
    summary.health = [Math.round(inner.healthBefore), Math.round(inner.healthAfter)];
  for (const key of Object.keys(summary)) if (summary[key] === undefined) delete summary[key];
  return summary;
}

export class ActionLog {
  constructor({ dir = path.join(DATA, "action-logs"), world = () => "external", now = () => new Date() } = {}) {
    this.dir = dir;
    this.world = typeof world === "function" ? world : () => world;
    this.now = now;
  }
  file() {
    return path.join(this.dir, safeWorldName(this.world()) + ".jsonl");
  }
  append(entry = {}) {
    const source = ACTION_SOURCES.includes(entry.source) ? entry.source : "system";
    const line = { at: this.now().toISOString(), ...entry, source };
    if (line.args !== undefined) line.args = clip(line.args);
    if (line.text !== undefined) line.text = clip(line.text, 500);
    for (const key of Object.keys(line)) if (line[key] === undefined) delete line[key];
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.appendFileSync(this.file(), JSON.stringify(line) + "\n");
    } catch {
      // A full disk or locked file must never stop the game; the record is best effort.
    }
    return line;
  }
}
