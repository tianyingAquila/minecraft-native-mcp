# Changelog

## 1.0.1 (2026-12-04)

- Declare `"engines": { "dsh": ">=0.2.3" }` in `package.json` and `package-lock.json` so DSH hosts enforce HTTP route access checks (in response to `awesome-dsh-plugin#20888`; `dsh/index.mjs` already calls `connection?.requestRejection?.(req)`).
- Update the README, compatibility notes and run review to document the DSH >= 0.2.3 requirement.
- No gameplay, MCP tool, or Minecraft mod changes since 1.0.0; `dsh-minecraft-stream` remains at `1.0.0`.

## 1.0.0 (2026-12-03)

The first release that has been played all the way to the Ender Dragon. On 2026-12-01 DeepSeek V4.1 Flash, as the executor, killed the dragon in a random-seed 1.21.4 survival world with a stronger model as commander and the assist rules below; two steps of that run were done by hand while debugging. The full record is in `docs/通关复盘与独立验收.md`.

**Play to the end**
- Executor plus optional commander: a cheap model plays turn by turn; a stronger model, an outside agent (Claude Code, Codex, Antigravity) or a human can review the whole picture every three minutes and advise. The dashboard shows a live commander log and a box for human instructions.
- The dashboard takes keys for DeepSeek, Alibaba Cloud Bailian, any OpenAI-compatible endpoint, Gemini, Claude or a custom gateway. Keys stay in the git-ignored `data/credentials.json`.
- New routines for the long road: `locate_resource` (ores, lava, Nether fortress, blaze spawner, stronghold, End portal), `dig_to_position`, `return_to_surface`, `make_obsidian`, `farm_blaze_spawner`, `hunt_enderman`, gold-armour `barter_piglins`, `sleep_in_bed`, `activate_end_portal`, `cross_portal` (including the End exit portal), `bridge_gap`, `pillar`, `break_end_crystal` and `fight_dragon`.
- Getting into the End and clearing crystals were re-tested on 8 fresh seeds: the spawner is broken first, all 12 eyes go in from the frame ring, the jump into the portal takes about 2 seconds, and pillar walls scale to the blocks you carry.
- About 100k-token context compaction keeps long sessions coherent: the game freezes while it summarises, and history is kept if the summary fails.

**Reliability and honesty**
- Every world keeps an action log, `data/action-logs/<world>.jsonl`, recording each tool call, instruction, developer-hook call, automatic respawn, death and advancement, with who did it.
- On the death screen, the program presses Respawn and tells the model, instead of spending a decision on it.
- The `/api/dev` developer hooks are off unless `devApi` is enabled in local settings.
- Model requests retry on network errors and 429/5xx responses; the game client no longer drops to AFK frame rates while the AI plays.
- The standalone MCP server reports the package version and was checked from a third-party stdio client (59 tools).

**Assist rules (all in the code, all reversible)**
- Regeneration I, Resistance I and Night Vision; keep inventory.
- Crossbow piglins don't target the player.
- Piglin bartering gives ender pearls about 30% of the time (vanilla about 2%).
- Resources and structures can be located by exact coordinates.

**Also**
- The README is rewritten in both languages; streaming docs are platform-neutral, with the console button opening any streaming app set in `companionPath`.
- Zod updated to 4.6.7; equipping avoids Baritone's pickaxe slot and verifies the held item.

**Known limits**: Windows x64 only; the Nether and End routines have only been played through on 1.21.4; the complete run had a commander, and no fresh seed has yet been played from scratch to the dragon in one go.

## 0.3.6

- Display the model-maintained stage goal persistently at the upper left of the native streaming HUD and browser fallback, with wrapping and separation from per-action bubbles.
- Feed the current stage goal back into every autonomous decision; update it through the existing set_goal tool when the stage changes, preserving memory and the existing context policy.
- Add upward stair digging to dig_tunnel, clearing takeoff headroom before normal jumps and retaining support, hazard, damage, time and cancellation checks.
- Validate actual ascent/descent and native short/long goal rendering in a disposable1.21.4 world without model calls; other versions are build-checked separately.

## 0.3.5

- Add bounded continuous melee: the model chooses an observed target and an available weapon; the executor pursues and attacks using native cooldowns, with danger, missing-target, durability and cancellation checks. Manual attacks remain available.
- Distinguish melee range failures from obstructed sight lines and occupied blocks. Manual cancellation no longer generates a failure bubble.
- Limit passive waits to5seconds and two consecutive requests. Require meaningful actions after passive rounds; diagnose and attempt a verified local escape instead of ending the session solely for lack of progress.
- Preserve manual pause, duration, balance and connection stops. Validate real cow/skeleton combat, cancellation and local recovery in a disposable1.21.4 world; broader combat scenarios remain unverified.

## 0.3.4

- Bundle official Fabric launch profiles and library checksums for all12 supported game versions, removing metadata-network requests from normal preparation.
- Cache fallback metadata by game and loader version, validate its integrity and contents, and publish it atomically only after all checksums have been obtained.
- Bound fallback requests to15seconds and at most3attempts, with cancellable retries and specific failure details retained in controller events.
- Keep binary downloads hash-checked and reuse complete local files; missing files still require network access.

## 0.3.3

- Add named worlds with version selection and optional seeds; create, select and delete through the dashboard after stopping the game.
- Preserve legacy saves and isolate each world's game state, AI memory, client identity and navigation cache without copying the game or libraries.
- Confirm deletions by world name and move the selected save, AI memory and dedicated cache to the Windows Recycle Bin with recovery instructions; retain existing backups.
- Prefer purposeful surface exploration and structure-based resource gathering in the autonomous prompt.
- Allow screenshots for exploration as well as diagnosis; reduce the successful-capture cooldown from30to15seconds with no hourly cap.

## 0.3.2

- Make pathfinding turn the visible first-person camera toward the path, including turns, with native smoothing.
- Add current client biome and evidence-based environment candidates from ray-visible blocks, with repeated sightings deduplicated.
- Interrupt long mining/travel/collection when newly observed important surroundings need a fresh decision; preserve the actual partial result.
- Permit a natural, optional discovery reaction and require reassessing exploration opportunities without forcing exploration or claiming a possible structure is confirmed.
- Show biome and environment clues in the dashboard spatial details.

## 0.3.1

- Read the actual container screen, empty slots, cursor-held items, inventory/menu slot mapping, native placement/pickup rules and synchronized UI properties. Group repeated rules to keep observations compact.
- Describe known crafting, cooking, brewing, anvil, smithing, storage and merchant layouts; expose trade offers and mark unknown layouts explicitly.
- Use version-matched default cooking recipes to diagnose incompatible/full output slots. Return current structured container state after opening or transferring.
- Verify screen closure and reject repeated no-op close requests instead of reporting success.
- Clarify that preparation confirms and reuses existing files, downloading only missing or damaged files.

## 0.3.0

- Support matching Minecraft Java1.21 through1.21.11 environments and isolate worlds/memory by game version.
- Add a visible environment checklist, version/folder selection, real preparation progress, cancellation and actionable error recovery.
- Ship prebuilt helper mods and the fixed upstream JavaScript runtime; reuse DSH package dependencies. End users no longer compile or install Git/Python/JDK.
- Add checksummed downloads, portable Java21 preparation, port diagnostics and release package validation.
- Add a reproducible real-game smoke covering identity, spatial scan, actual mining, screenshot, effects, saved pause and shutdown, without model requests.
- Add a12-version build matrix and automated release packaging. Base gameplay and optional streaming remain separate.

## 0.2.0

- Place the Minecraft entry beside the DSH mode selector.
- Add automated first-time preparation and split optional livestream controls from default gameplay.

## 0.1.1

- Run dashboard children in Node mode under the DSH Electron host.
