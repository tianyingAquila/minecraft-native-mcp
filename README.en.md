<div align="center">

# Minecraft Native MCP

**Let an AI actually play Minecraft: from punching the first tree to killing the Ender Dragon.**

[中文](README.md) · [Run review (Chinese)](docs/通关复盘与独立验收.md) · [Architecture](docs/architecture.md) · [Streaming](docs/streaming.md) · [Changelog](CHANGELOG.md)

[![Build](https://github.com/tianyingAquila/minecraft-native-mcp/actions/workflows/build.yml/badge.svg)](https://github.com/tianyingAquila/minecraft-native-mcp/actions/workflows/build.yml)
[![Release](https://img.shields.io/github/v/release/tianyingAquila/minecraft-native-mcp)](https://github.com/tianyingAquila/minecraft-native-mcp/releases/latest)
[![License](https://img.shields.io/github/license/tianyingAquila/minecraft-native-mcp)](LICENSE)
![Minecraft Java](https://img.shields.io/badge/Minecraft_Java-1.21_~_1.21.11-62B47A)
![Platform](https://img.shields.io/badge/platform-Windows_x64-0078D6)

![The player standing at the exit portal right after killing the Ender Dragon](.github/assets/end-victory.jpg)

<sub>2026-12-01, 20:18, moments after the dragon died. The egg is on the pillar, the way home is underfoot, no armour, and an iron sword in hand.</sub>

</div>

This is a set of MCP tools plus a small local dashboard. It takes over a **real Minecraft Java client** (the one you play yourself, with the first-person view, health bar and inventory) and hands it to a language model.

On 1 December 2026, DeepSeek V4.1 Flash started empty-handed in a random-seed survival world, worked its way up to the Ender Dragon, killed it, and jumped through the exit portal home. The `[Free the End]` advancement is in the save.

> [!NOTE]
> To be upfront: DeepSeek did not do this alone. The world runs a few assist rules (permanent regeneration, keep inventory and so on). For the second half a stronger model acted as a coach, looking at the whole map every three minutes and giving advice. The hardest moves, such as destroying End crystals and the dragon fight, are pre-built routines. Almost every in-game action was a tool call made by DeepSeek itself; two steps were done by hand during development. The [run review](docs/通关复盘与独立验收.md) (Chinese) says who did what.

## How the run went

| Time | What happened |
|---|---|
| 11-27 14:12 | New world, first crafting table |
| 11-27 15:46 | First diamond |
| 11-28 03:47 | Made obsidian with a water bucket, built a portal, entered the Nether |
| 11-29 00:14 | Found a Nether fortress and the first blaze rod |
| 11-29 05:11 | Ran over a thousand blocks back in the Overworld and found the stronghold |
| 11-30 04:17 | Filled the portal with 12 eyes of ender and entered the End |
| 12-01 20:18 | Destroyed all 10 End crystals and killed the dragon with an iron sword, no armour |

About 14 hours of in-game time, 73 deaths (keep inventory was on), 13 blazes killed, 12 eyes of ender crafted. It spanned four days of play-and-fix: whenever something got stuck, the tool got repaired and the run carried on. Afterwards the two slowest stages, getting into the End and clearing the crystals, were re-tested on 8 fresh random seeds and both got clearly smoother (report in Chinese: [scenario tests](docs/场景验收-2026-12.md)).

## How it differs from a typical Minecraft bot

- **A real player, not a headless bot.** Many AI-plays-Minecraft projects drive a protocol bot such as Mineflayer, with nothing to look at. This drives the actual game client: what you see on screen is the world the AI is playing in, ready to stream.
- **The model makes the calls.** Wood or iron first, when to go to the Nether, where to look for the stronghold: all decided by the model. The code just makes the "how" reliable, covering pathfinding, tunnelling, crafting and sustained melee.
- **Routines for the hard parts.** Destroying a crystal means pillaring up while the dragon tries to knock you off; the fight means knowing where to stand and when to rush in. Things a model can't hand-craft step by step are wrapped into single calls. The dragon-fight positioning was recorded from a human playing it.
- **Cheap hands, smart brain.** A cheap model plays turn by turn. Optionally, a stronger model acts as commander, reviewing the whole picture every three minutes and staying quiet when things are going fine. The commander can be Gemini or Claude with an API key, or simply the Claude Code, Codex or Antigravity you already have open. You can also chime in at any time.
- **Watchable and reviewable.** The dashboard scrolls the commander's notes live, and every world keeps an action log that tells you which step came from the AI, the commander or a human.

<div align="center">
<img src=".github/assets/console.png" width="760" alt="The dashboard with the current goal, commander log and a box for human input">
<br><sub>The dashboard (Chinese UI). The commander's notes are in the middle; the box underneath is where you can butt in.</sub>
</div>

## Quick start

You need a Windows x64 PC, a licensed Minecraft Java Edition (any of 1.21 to 1.21.11) and an API key for one model: DeepSeek, Alibaba Cloud Bailian, any OpenAI-compatible endpoint, Gemini or Claude. You don't need to install Java, Git or Python.

### Option 1: through DSH (recommended)

1. Install the plugin:

   ```powershell
   dsh plugin --profile desktop add https://github.com/tianyingAquila/minecraft-native-mcp/releases/latest/download/minecraft-native-mcp.tgz
   ```

2. Reopen DSH and click **Minecraft**, to the right of "Standard mode" above the input box. The dashboard opens in your browser.
3. Enter the executor's API key (leave it blank to reuse DSH's official DeepSeek key), pick a world, and click **准备游戏** (prepare game). The first run downloads the game libraries and takes a few minutes.
4. Click **开始冒险** (start) and watch. The commander is switched on under "AI 模型与指挥者配置" (model and commander settings).

### Option 2: plug it into your own AI client

If you'd rather have Claude, Cursor or another MCP client drive the game directly, without the built-in loop, install via Option 1 and prepare the game once in the dashboard. Then add this to your client's MCP config (adjust the path; the plugin lives under `.dsh\minecraft-native-mcp` in your user folder by default):

```json
{
  "mcpServers": {
    "minecraft": {
      "command": "node",
      "args": ["C:/Users/<you>/.dsh/minecraft-native-mcp/src/mcp-server.mjs", "--launch"]
    }
  }
}
```

`--launch` starts the game and waits for your AI's instructions. No DeepSeek key is needed; Node 22.16 or newer is. Don't let two AIs control the same player at once.

<details>
<summary>Claude Code one-liner</summary>

```powershell
claude mcp add minecraft -- node C:/Users/<you>/.dsh/minecraft-native-mcp/src/mcp-server.mjs --launch
```

</details>

## How it fits together

```mermaid
flowchart LR
    subgraph PC["Your PC"]
        C["Dashboard<br/>127.0.0.1:21940"] --> E["Executor model<br/>DeepSeek etc."]
        E -- "tool calls" --> T["MCP tools"]
        T --> M["Client mod<br/>+ Baritone pathing"]
        M --> G["Real Minecraft client"]
        S["Local server<br/>+ assist mod"] --- G
    end
    X["Commander<br/>strong model / external agent / you"] -. "every 3 minutes" .-> C
    O["Other MCP clients<br/>Claude, Cursor..."] -. "stdio" .-> T
    G -. "window capture" .-> L["OBS / Douyin Live Companion"]
```

For the details, such as how context is compacted and what each tool does, see [Architecture](docs/architecture.md) (mostly Chinese).

## Streaming

<div align="center">
<img src=".github/assets/stream-hud.jpg" width="640" alt="Stream overlay: the AI comments on what just happened">
<br><sub>The bubble is the AI talking: "Finally got that skeleton. Lost almost half a heart to that hit. Catching my breath, then back to finding ore."</sub>
</div>

Add the optional streaming extension and a host character appears in the bottom-left corner, saying in speech bubbles what the AI is doing and what just happened, with a goal board in the top-left. All of it is drawn inside the game itself, so OBS, Douyin Live Companion or any other software only needs to capture the game window.

```powershell
dsh plugin --profile desktop add https://github.com/tianyingAquila/minecraft-native-mcp/releases/latest/download/dsh-minecraft-stream.tgz
```

You start and stop the broadcast in your streaming software. There is no chat interaction yet. Setup details: [Streaming](docs/streaming.md) (Chinese).

## What differs from vanilla survival

To make a run finishable in reasonable time, the world has these tweaks, and the AI is told about them:

- Permanent Regeneration I, Resistance I and Night Vision; keep inventory on death.
- Piglins holding crossbows don't attack you.
- Piglin bartering gives ender pearls about 30% of the time (about 2% in vanilla).
- Ores, Nether fortresses, strongholds and End portals can be located by exact coordinates, so no eye-of-ender throwing.

All of this is spelled out in the code and can be switched back: see [assist rules](docs/architecture.md#辅助通关).

## What it can't do yet

- Windows x64 only.
- The Nether and End routines have only been battle-tested on 1.21.4. Other 1.21.x versions build and pass basic actions but haven't been played through.
- The full run above is the only complete one, and it had a commander. The fresh-seed tests were stage by stage; nobody has gone from scratch to the dragon in one go on a new seed yet.
- Don't minimise the game window while it plays. Covering it with other windows is fine.

## Roadmap

- One uninterrupted from-scratch run on a new seed, with full recording
- A full run with no commander, just one cheap model
- Steadier blaze farming in the Nether (it still takes heavy damage without fire resistance)
- End-game testing on the other 1.21.x versions

## Credits and licence

Built on [mcpfabric](https://github.com/denfry/mcpfabric) and [Baritone](https://github.com/cabaletta/baritone). The host character art comes from [DeepSeek Balance Whale Widget](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget), and the README layout borrows from [minecraft-mcp-server](https://github.com/yuniko-software/minecraft-mcp-server). The project's own code is MIT-licensed; see [third-party notices](THIRD_PARTY.md) for dependencies.

Bugs and ideas are welcome as [issues](https://github.com/tianyingAquila/minecraft-native-mcp/issues).
