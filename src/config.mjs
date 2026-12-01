import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
export const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
export const DATA = path.join(ROOT, "data");
export const PORT = Number(process.env.FISH_CONTROL_PORT || 21940);
export const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
export const DEFAULTS = {
  durationMinutes: 120,
  world: "rehearsal",
  model: "deepseek-flash",
  maxOutputTokens: 4096,
  minecraftPort: 25586,
  mcpPort: 25587,
  bubbleMinSeconds: 180,
  bubbleMaxSeconds: 300,
  bubbleDurationSeconds: 8,
  nativeHudEnabled: false,
  streamingEnabled:false,
  minecraftHome:'',
  minecraftVersion:'auto',
  executor: {
    provider: "deepseek",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-flash",
  },
  commander: {
    mode: "off",
    intervalSeconds: 180,
    provider: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-2.5-pro",
    godView: true,
  },
};
export function readSettings() {
  const legacyVersion=fs.existsSync(path.join(ROOT,'runtime/native-client/launch.json'))?'1.21.4':undefined;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(DATA, "settings.json"), "utf8"));
    const merged = {
      ...DEFAULTS,
      ...(legacyVersion?{resolvedVersion:legacyVersion}:{}),
      ...raw,
      executor: {
        ...DEFAULTS.executor,
        ...(raw.model ? { model: raw.model } : {}),
        ...(raw.executor || {}),
      },
      commander: {
        ...DEFAULTS.commander,
        ...(raw.commander || {}),
      },
    };
    merged.model = merged.executor.model || merged.model;
    return merged;
  } catch {
    return {
      ...DEFAULTS,
      ...legacyVersion?{resolvedVersion:legacyVersion}:{},
      executor: { ...DEFAULTS.executor },
      commander: { ...DEFAULTS.commander },
    };
  }
}
// The /api/dev developer hooks can run any server console command, so they stay off unless the
// local operator turns them on ("devApi": true in data/settings.json, or FISH_DEV_API=1).
export function devApiEnabled(settings = {}, env = process.env) {
  return env.FISH_DEV_API === "1" || settings?.devApi === true;
}
export function saveSettings(settings) {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(
    path.join(DATA, "settings.json"),
    JSON.stringify(settings, null, 2),
  );
}
export const FIXED_NOTE =
  "大肥鱼的Minecraft直播，有一级生命回复怕她一直死";
