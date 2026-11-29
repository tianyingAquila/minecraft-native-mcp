import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import YAML from "yaml";
import { DATA, DSH_HOME } from "./config.mjs";
import { ServiceError, amountMicros } from "./deepseek.mjs";

export const PROVIDER_PRESETS = {
  deepseek: {
    id: "deepseek",
    label: "DeepSeek 官方",
    protocol: "openai",
    baseUrl: "https://api.deepseek.com",
    defaultExecutorModel: "deepseek-flash",
    defaultCommanderModel: "deepseek-reasoner",
    supportsBalance: true,
  },
  bailian: {
    id: "bailian",
    label: "阿里云百炼",
    protocol: "openai",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultExecutorModel: "deepseek-v4.1-flash-1017",
    defaultCommanderModel: "qwen3-max",
    supportsBalance: false,
  },
  openai: {
    id: "openai",
    label: "OpenAI（GPT / o 系列）",
    protocol: "openai",
    baseUrl: "https://api.openai.com/v1",
    defaultExecutorModel: "gpt-4.1-mini",
    defaultCommanderModel: "gpt-5",
    supportsBalance: false,
  },
  gemini: {
    id: "gemini",
    label: "Google Gemini（原生）",
    protocol: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultExecutorModel: "gemini-2.5-flash",
    defaultCommanderModel: "gemini-2.5-pro",
    supportsBalance: false,
  },
  anthropic: {
    id: "anthropic",
    label: "Anthropic Claude（原生）",
    protocol: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    defaultExecutorModel: "claude-haiku-4-5",
    defaultCommanderModel: "claude-sonnet-4-6",
    supportsBalance: false,
  },
  custom: {
    id: "custom",
    label: "自定义 OpenAI 兼容接口",
    protocol: "openai",
    baseUrl: "",
    defaultExecutorModel: "",
    defaultCommanderModel: "",
    supportsBalance: false,
  },
};

export const VALID_PROVIDERS = Object.keys(PROVIDER_PRESETS);

export function credentialsPath() {
  return path.join(DATA, "credentials.json");
}

export function readCredentials() {
  try {
    const raw = JSON.parse(fs.readFileSync(credentialsPath(), "utf8"));
    return {
      executor: { apiKey: String(raw?.executor?.apiKey || "").trim() },
      commander: { apiKey: String(raw?.commander?.apiKey || "").trim() },
    };
  } catch {
    return {
      executor: { apiKey: "" },
      commander: { apiKey: "" },
    };
  }
}

export function saveCredentials(patch = {}) {
  const current = readCredentials();
  const next = {
    executor: { ...current.executor },
    commander: { ...current.commander },
  };
  if (patch.executor && Object.prototype.hasOwnProperty.call(patch.executor, "apiKey")) {
    next.executor.apiKey = String(patch.executor.apiKey || "").trim();
  }
  if (patch.commander && Object.prototype.hasOwnProperty.call(patch.commander, "apiKey")) {
    next.commander.apiKey = String(patch.commander.apiKey || "").trim();
  }
  fs.mkdirSync(DATA, { recursive: true });
  const target = credentialsPath();
  const tmp = target + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, target);
  return next;
}

export function maskApiKey(key) {
  const text = String(key || "").trim();
  if (!text) return "";
  if (text.length <= 8) return "***";
  return text.slice(0, 4) + "***" + text.slice(-4);
}

function readDshRef(refName) {
  try {
    const doc = YAML.parse(
      fs.readFileSync(path.join(DSH_HOME, ".credentials.yaml"), "utf8"),
    );
    const val = doc?.refs?.[refName];
    return typeof val === "string" && val.trim() ? val.trim() : "";
  } catch {
    return "";
  }
}

export function resolveRoleCredential(role, provider = "deepseek") {
  const creds = readCredentials();
  const localKey = creds?.[role]?.apiKey || "";
  if (localKey) {
    return { apiKey: localKey, source: "local", hasKey: true, mask: maskApiKey(localKey) };
  }
  if (role === "commander") {
    const envCommander = (process.env.FISH_COMMANDER_API_KEY || "").trim();
    if (envCommander) {
      return { apiKey: envCommander, source: "env", hasKey: true, mask: maskApiKey(envCommander) };
    }
    return { apiKey: "", source: "none", hasKey: false, mask: "" };
  }
  // Executor fallback: environment variable or DSH credentials for seamless backward compatibility.
  if (provider === "deepseek") {
    if (process.env.DEEPSEEK_API_KEY?.trim()) {
      const k = process.env.DEEPSEEK_API_KEY.trim();
      return { apiKey: k, source: "env", hasKey: true, mask: maskApiKey(k) };
    }
    const dsh = readDshRef("DEEPSEEK_API_KEY");
    if (dsh) {
      return { apiKey: dsh, source: "dsh", hasKey: true, mask: maskApiKey(dsh) };
    }
  } else if (provider === "bailian") {
    if (process.env.ALIYUN_BAILIAN_API_KEY?.trim()) {
      const k = process.env.ALIYUN_BAILIAN_API_KEY.trim();
      return { apiKey: k, source: "env", hasKey: true, mask: maskApiKey(k) };
    }
    const dsh = readDshRef("ALIYUN_BAILIAN_API_KEY");
    if (dsh) {
      return { apiKey: dsh, source: "dsh", hasKey: true, mask: maskApiKey(dsh) };
    }
  } else if (provider === "openai" && process.env.OPENAI_API_KEY?.trim()) {
    const k = process.env.OPENAI_API_KEY.trim();
    return { apiKey: k, source: "env", hasKey: true, mask: maskApiKey(k) };
  } else if (provider === "gemini" && process.env.GEMINI_API_KEY?.trim()) {
    const k = process.env.GEMINI_API_KEY.trim();
    return { apiKey: k, source: "env", hasKey: true, mask: maskApiKey(k) };
  } else if (provider === "anthropic" && process.env.ANTHROPIC_API_KEY?.trim()) {
    const k = process.env.ANTHROPIC_API_KEY.trim();
    return { apiKey: k, source: "env", hasKey: true, mask: maskApiKey(k) };
  }
  return { apiKey: "", source: "none", hasKey: false, mask: "" };
}

export function normalizeRoleConfig(raw = {}, role = "executor") {
  const fallbackProvider = role === "commander" ? "gemini" : "deepseek";
  const provider = VALID_PROVIDERS.includes(raw?.provider) ? raw.provider : fallbackProvider;
  const preset = PROVIDER_PRESETS[provider];
  const baseUrl = String(raw?.baseUrl ?? preset.baseUrl).trim().replace(/\/+$/, "");
  const defaultModel = role === "commander" ? preset.defaultCommanderModel : preset.defaultExecutorModel;
  const model = String(raw?.model ?? defaultModel).trim() || defaultModel;
  return {
    provider,
    protocol: preset.protocol,
    baseUrl: baseUrl || preset.baseUrl,
    model,
    label: preset.label,
    supportsBalance:
      provider === "deepseek" &&
      (!baseUrl || baseUrl.startsWith("https://api.deepseek.com")),
  };
}

export function isOfficialDeepSeek(cfg) {
  return (
    cfg?.provider === "deepseek" &&
    (!cfg.baseUrl || cfg.baseUrl.replace(/\/+$/, "").startsWith("https://api.deepseek.com"))
  );
}

export async function fetchOfficialDeepSeekBalance(apiKey, { fetchImpl = fetch, signal } = {}) {
  if (!apiKey) {
    throw new ServiceError("NO_CREDENTIAL", "未配置 DeepSeek API Key。");
  }
  let response;
  try {
    response = await fetchImpl("https://api.deepseek.com/user/balance", {
      headers: { Authorization: "Bearer " + apiKey },
      redirect: "error",
      signal: signal || AbortSignal.timeout(12000),
    });
  } catch (e) {
    if (e instanceof ServiceError) throw e;
    throw new ServiceError("BALANCE_NETWORK", "余额查询失败，已停止新的模型请求。");
  }
  if (!response.ok) {
    throw new ServiceError("BALANCE_HTTP_" + response.status, "余额查询返回 HTTP " + response.status + "。");
  }
  let info, body;
  try {
    body = await response.json();
    info = body.balance_infos?.find((x) => x.currency === "CNY");
    if (!info) throw 0;
    amountMicros(info.total_balance);
  } catch {
    throw new ServiceError("BALANCE_SHAPE", "没有取得有效的人民币余额。");
  }
  return {
    supported: true,
    currency: "CNY",
    total: String(info.total_balance),
    micros: amountMicros(info.total_balance),
    available: body.is_available === true,
    checkedAt: Date.now(),
  };
}

function parseDataUrl(url) {
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(String(url || ""));
  if (!m) return null;
  return { mime: m[1], data: m[2] };
}

function sanitizeSchemaForGemini(schema) {
  if (!schema || typeof schema !== "object") return { type: "object", properties: {} };
  if (Array.isArray(schema)) return schema.map(sanitizeSchemaForGemini);
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === "additionalProperties" || k === "$schema" || k === "default") continue;
    if (k === "properties" && v && typeof v === "object") {
      out.properties = Object.fromEntries(
        Object.entries(v).map(([pk, pv]) => [pk, sanitizeSchemaForGemini(pv)]),
      );
    } else if (k === "items" && v && typeof v === "object") {
      out.items = sanitizeSchemaForGemini(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function toGeminiParts(content) {
  if (typeof content === "string") return content ? [{ text: content }] : [];
  if (!Array.isArray(content)) return [];
  const parts = [];
  for (const part of content) {
    if (part?.type === "text" && part.text) {
      parts.push({ text: part.text });
    } else if (part?.type === "image_url") {
      const parsed = parseDataUrl(part.image_url?.url);
      if (parsed) {
        parts.push({ inlineData: { mimeType: parsed.mime, data: parsed.data } });
      }
    }
  }
  return parts;
}

export function buildGeminiPayload(body, { responseMimeType = null } = {}) {
  const systemTexts = [];
  const contents = [];
  const toolIdToName = new Map();

  for (const msg of body.messages || []) {
    if (msg.role === "system") {
      const txt = typeof msg.content === "string"
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content.filter((p) => p.type === "text").map((p) => p.text).join("\n")
          : "";
      if (txt) systemTexts.push(txt);
      continue;
    }
    if (msg.role === "user") {
      const parts = toGeminiParts(msg.content);
      if (!parts.length) continue;
      if (contents.length && contents.at(-1).role === "user") {
        contents.at(-1).parts.push(...parts);
      } else {
        contents.push({ role: "user", parts });
      }
      continue;
    }
    if (msg.role === "assistant") {
      const parts = toGeminiParts(msg.content);
      for (const tc of msg.tool_calls || []) {
        const name = tc.function?.name;
        if (!name) continue;
        if (tc.id) toolIdToName.set(tc.id, name);
        let parsedArgs = {};
        try {
          parsedArgs = JSON.parse(tc.function.arguments || "{}");
        } catch {}
        parts.push({ functionCall: { name, args: parsedArgs } });
      }
      if (!parts.length) continue;
      if (contents.length && contents.at(-1).role === "model") {
        contents.at(-1).parts.push(...parts);
      } else {
        contents.push({ role: "model", parts });
      }
      continue;
    }
    if (msg.role === "tool") {
      const name = toolIdToName.get(msg.tool_call_id) || msg.name || "tool";
      let responseObj;
      try {
        const parsed = JSON.parse(msg.content || "{}");
        responseObj = parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? parsed
          : { result: parsed };
      } catch {
        responseObj = { result: String(msg.content || "") };
      }
      const part = { functionResponse: { name, response: responseObj } };
      if (contents.length && contents.at(-1).role === "user") {
        contents.at(-1).parts.push(part);
      } else {
        contents.push({ role: "user", parts: [part] });
      }
    }
  }

  const payload = {
    contents,
    generationConfig: {
      ...(Number.isFinite(body.max_tokens) ? { maxOutputTokens: body.max_tokens } : {}),
      ...(Number.isFinite(body.temperature) ? { temperature: body.temperature } : {}),
      ...(responseMimeType ? { responseMimeType } : {}),
    },
  };
  if (systemTexts.length) {
    payload.systemInstruction = { parts: [{ text: systemTexts.join("\n\n") }] };
  }
  if (Array.isArray(body.tools) && body.tools.length) {
    payload.tools = [
      {
        functionDeclarations: body.tools.map((t) => ({
          name: t.function.name,
          description: t.function.description || "",
          parameters: sanitizeSchemaForGemini(t.function.parameters),
        })),
      },
    ];
    if (body.tool_choice === "required") {
      payload.toolConfig = { functionCallingConfig: { mode: "ANY" } };
    } else if (body.tool_choice === "none") {
      payload.toolConfig = { functionCallingConfig: { mode: "NONE" } };
    } else {
      payload.toolConfig = { functionCallingConfig: { mode: "AUTO" } };
    }
  }
  return payload;
}

export function parseGeminiResponse(data) {
  const candidate = data?.candidates?.[0];
  const parts = candidate?.content?.parts || [];
  let text = "";
  const toolCalls = [];
  let idx = 0;
  for (const part of parts) {
    if (typeof part.text === "string" && !part.thought) {
      text += part.text;
    } else if (part.functionCall?.name) {
      toolCalls.push({
        id: "gemini_call_" + (++idx) + "_" + Date.now(),
        type: "function",
        function: {
          name: part.functionCall.name,
          arguments: JSON.stringify(part.functionCall.args ?? {}),
        },
      });
    }
  }
  const um = data?.usageMetadata || {};
  const finish = candidate?.finishReason === "MAX_TOKENS" ? "length" : "stop";
  return {
    choices: [
      {
        finish_reason: finish,
        message: {
          role: "assistant",
          content: text || null,
          ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
        },
      },
    ],
    usage: {
      prompt_tokens: um.promptTokenCount ?? 0,
      completion_tokens: um.candidatesTokenCount ?? 0,
      prompt_cache_hit_tokens: um.cachedContentTokenCount ?? 0,
    },
  };
}

function toAnthropicBlocks(content) {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];
  const blocks = [];
  for (const part of content) {
    if (part?.type === "text" && part.text) {
      blocks.push({ type: "text", text: part.text });
    } else if (part?.type === "image_url") {
      const parsed = parseDataUrl(part.image_url?.url);
      if (parsed) {
        blocks.push({
          type: "image",
          source: { type: "base64", media_type: parsed.mime, data: parsed.data },
        });
      }
    }
  }
  return blocks;
}

export function buildAnthropicPayload(body, model) {
  const systemTexts = [];
  const messages = [];

  const pushMsg = (role, blocks) => {
    if (!blocks.length) return;
    if (messages.length && messages.at(-1).role === role) {
      messages.at(-1).content.push(...blocks);
    } else {
      messages.push({ role, content: blocks });
    }
  };

  for (const msg of body.messages || []) {
    if (msg.role === "system") {
      const txt = typeof msg.content === "string"
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content.filter((p) => p.type === "text").map((p) => p.text).join("\n")
          : "";
      if (txt) systemTexts.push(txt);
      continue;
    }
    if (msg.role === "user") {
      pushMsg("user", toAnthropicBlocks(msg.content));
      continue;
    }
    if (msg.role === "assistant") {
      const blocks = toAnthropicBlocks(msg.content);
      for (const tc of msg.tool_calls || []) {
        let parsedArgs = {};
        try {
          parsedArgs = JSON.parse(tc.function?.arguments || "{}");
        } catch {}
        blocks.push({
          type: "tool_use",
          id: tc.id || "toolu_" + Date.now(),
          name: tc.function?.name || "tool",
          input: parsedArgs,
        });
      }
      pushMsg("assistant", blocks);
      continue;
    }
    if (msg.role === "tool") {
      pushMsg("user", [
        {
          type: "tool_result",
          tool_use_id: msg.tool_call_id || "toolu_unknown",
          content: String(msg.content || ""),
        },
      ]);
    }
  }

  const payload = {
    model,
    max_tokens: Number(body.max_tokens || 4096),
    messages,
    ...(Number.isFinite(body.temperature) ? { temperature: body.temperature } : {}),
  };
  if (systemTexts.length) {
    payload.system = systemTexts.join("\n\n");
  }
  if (Array.isArray(body.tools) && body.tools.length && body.tool_choice !== "none") {
    payload.tools = body.tools.map((t) => ({
      name: t.function.name,
      description: t.function.description || "",
      input_schema: t.function.parameters || { type: "object", properties: {} },
    }));
    if (body.tool_choice === "required") {
      payload.tool_choice = { type: "any" };
    } else {
      payload.tool_choice = { type: "auto" };
    }
  }
  return payload;
}

export function parseAnthropicResponse(data) {
  const blocks = Array.isArray(data?.content) ? data.content : [];
  let text = "";
  const toolCalls = [];
  for (const block of blocks) {
    if (block.type === "text" && typeof block.text === "string") {
      text += block.text;
    } else if (block.type === "tool_use") {
      toolCalls.push({
        id: block.id || "claude_call_" + Date.now(),
        type: "function",
        function: {
          name: block.name,
          arguments: JSON.stringify(block.input ?? {}),
        },
      });
    }
  }
  const u = data?.usage || {};
  const cacheHit = u.cache_read_input_tokens ?? 0;
  const finish = data?.stop_reason === "max_tokens" ? "length" : "stop";
  return {
    choices: [
      {
        finish_reason: finish,
        message: {
          role: "assistant",
          content: text || null,
          ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
        },
      },
    ],
    usage: {
      prompt_tokens: (u.input_tokens ?? 0) + cacheHit + (u.cache_creation_input_tokens ?? 0),
      completion_tokens: u.output_tokens ?? 0,
      prompt_cache_hit_tokens: cacheHit,
    },
  };
}

export async function completeChat(
  body,
  {
    config,
    apiKey,
    signal,
    fetchImpl = fetch,
    timeoutMs = 120000,
    responseMimeType = null,
    role = "executor",
    retries = 2,
    retryDelayMs = [1500, 3500],
  } = {},
) {
  const cfg = normalizeRoleConfig(config, role);
  const token = String(apiKey || "").trim();
  if (!token) {
    throw new ServiceError(
      "NO_CREDENTIAL",
      role === "commander"
        ? "未配置指挥者 API Key。"
        : "未配置执行者 API Key，请在控制台填写或检查 DSH 凭据。",
    );
  }
  if (!cfg.baseUrl) {
    throw new ServiceError("INVALID_CONFIG", `${cfg.label} 缺少接口地址（Base URL）。`);
  }
  if (!cfg.model) {
    throw new ServiceError("INVALID_CONFIG", `${cfg.label} 缺少模型名称。`);
  }

  let endpoint;
  let headers;
  let payload;
  if (cfg.protocol === "gemini") {
    endpoint = `${cfg.baseUrl}/models/${encodeURIComponent(cfg.model)}:generateContent`;
    headers = {
      "Content-Type": "application/json",
      "x-goog-api-key": token,
    };
    payload = buildGeminiPayload(body, { responseMimeType });
  } else if (cfg.protocol === "anthropic") {
    endpoint = `${cfg.baseUrl}/messages`;
    headers = {
      "Content-Type": "application/json",
      "x-api-key": token,
      "anthropic-version": "2023-06-01",
    };
    payload = buildAnthropicPayload(body, cfg.model);
  } else {
    endpoint = cfg.baseUrl.endsWith("/chat/completions")
      ? cfg.baseUrl
      : `${cfg.baseUrl}/chat/completions`;
    headers = {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token,
    };
    const cloned = { ...body, model: cfg.model };
    if (Array.isArray(cloned.messages)) {
      cloned.messages = cloned.messages.map((m) =>
        m && (m.content === null || m.content === undefined) ? { ...m, content: "" } : m,
      );
    }
    if (!isOfficialDeepSeek(cfg)) {
      delete cloned.thinking;
    }
    if (responseMimeType === "application/json" && !cloned.tools?.length) {
      cloned.response_format = { type: "json_object" };
    }
    payload = cloned;
  }

  const RETRYABLE_HTTP = new Set([429, 500, 502, 503, 504]);
  const maxAttempts = Math.max(1, 1 + (Number.isInteger(retries) && retries >= 0 ? retries : 0));
  let response;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    signal?.throwIfAborted();
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        redirect: "error",
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
          : AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      if (e instanceof ServiceError) throw e;
      if (e.name === "AbortError" && signal?.aborted) throw e;
      const isTimeout = e.name === "TimeoutError";
      if (attempt + 1 < maxAttempts) {
        const waitMs = Array.isArray(retryDelayMs)
          ? (retryDelayMs[attempt] ?? retryDelayMs.at(-1) ?? 1500)
          : (Number(retryDelayMs) || 1500);
        if (waitMs > 0) await delay(waitMs, undefined, { signal });
        continue;
      }
      if (isTimeout) {
        throw new ServiceError("MODEL_TIMEOUT", `${cfg.label} 响应超时。`);
      }
      if (e.name === "AbortError") throw e;
      throw new ServiceError("MODEL_NETWORK", `${cfg.label} 请求中断，请检查网络或接口地址。`);
    }

    if (!response.ok) {
      const detail = (await response.text()).slice(0, 260);
      if (RETRYABLE_HTTP.has(response.status) && attempt + 1 < maxAttempts) {
        const waitMs = Array.isArray(retryDelayMs)
          ? (retryDelayMs[attempt] ?? retryDelayMs.at(-1) ?? 1500)
          : (Number(retryDelayMs) || 1500);
        if (waitMs > 0) await delay(waitMs, undefined, { signal });
        continue;
      }
      throw new ServiceError(
        "MODEL_HTTP_" + response.status,
        `${cfg.label} 返回 HTTP ${response.status}${detail ? "：" + detail : ""}`,
      );
    }
    break;
  }

  const raw = await response.json();
  if (cfg.protocol === "gemini") return parseGeminiResponse(raw);
  if (cfg.protocol === "anthropic") return parseAnthropicResponse(raw);
  return raw;
}
