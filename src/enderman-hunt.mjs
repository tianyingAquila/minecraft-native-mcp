import { setTimeout as delay } from 'node:timers/promises';
import { chooseMeleeWeapon } from './combat.mjs';

const ENDER_PEARL = 'minecraft:ender_pearl';
const ENDERMAN = 'minecraft:enderman';
const BUILDING_BLOCKS = [
  'minecraft:cobblestone',
  'minecraft:cobbled_deepslate',
  'minecraft:netherrack',
  'minecraft:nether_bricks',
  'minecraft:stone',
  'minecraft:blackstone',
  'minecraft:basalt',
  'minecraft:dirt',
  'minecraft:oak_planks',
  'minecraft:spruce_planks',
  'minecraft:birch_planks',
  'minecraft:warped_planks',
  'minecraft:crimson_planks',
  'minecraft:andesite',
  'minecraft:diorite',
  'minecraft:granite',
];

const stacks = inv => [...(inv.hotbar || []), ...(inv.main || [])];
const countItem = (inv, id) => stacks(inv).filter(s => s.id === id).reduce((n, s) => n + s.count, 0);
const pickBuildingBlock = inv => stacks(inv).find(s => BUILDING_BLOCKS.includes(s.id)) || null;

export function buildCanopyPlan(anchor) {
  const { x: cx, y: cy, z: cz } = anchor;
  // Support post on the east outer edge (cx+2) so the 3x3 interior at cy..cy+1 stays completely open.
  const support = [
    { x: cx + 2, y: cy, z: cz, role: 'support' },
    { x: cx + 2, y: cy + 1, z: cz, role: 'support' },
    { x: cx + 2, y: cy + 2, z: cz, role: 'support_top' },
  ];
  // 3x3 roof at cy+2 ordered from east to west so each block attaches cleanly to the previous one.
  const roof = [];
  for (const dx of [1, 0, -1]) {
    for (const dz of [0, -1, 1]) {
      roof.push({ x: cx + dx, y: cy + 2, z: cz + dz, role: 'roof' });
    }
  }
  return [...support, ...roof];
}

async function moveNear(call, target, reach, deadline, signal, sleep, now = Date.now) {
  const s0 = await call('player.getState');
  if (Math.hypot(s0.x - (target.x + 0.5), s0.y - target.y, s0.z - (target.z + 0.5)) <= reach) return true;
  await call('fish.navigate', { x: target.x + 0.5, y: target.y, z: target.z + 0.5, reach });
  const limit = Math.min(deadline, now() + 7000);
  try {
    while (now() < limit) {
      signal?.throwIfAborted();
      const s = await call('player.getState');
      if (s.health <= 8 || s.inLava) return false;
      if (Math.hypot(s.x - (target.x + 0.5), s.y - target.y, s.z - (target.z + 0.5)) <= reach + 0.5) return true;
      await sleep(160);
    }
    return false;
  } finally {
    await call('fish.cancel').catch(() => {});
  }
}

export async function huntEnderman(
  args = {},
  {
    call,
    place,
    signal,
    locate,
    eat,
    now = Date.now,
    sleep = ms => delay(ms, undefined, { signal }),
  } = {},
) {
  const targetPearls = args.targetPearls ?? 6;
  const seconds = args.seconds ?? 120;
  const radius = args.radius ?? 48;
  const buildCanopy = args.buildCanopy !== false;
  if (!Number.isInteger(targetPearls) || targetPearls < 1 || targetPearls > 16) {
    throw Error('targetPearls 须为 1–16 整数。');
  }
  if (!Number.isInteger(seconds) || seconds < 20 || seconds > 180) {
    throw Error('seconds 须为 20–180 秒整数。');
  }
  if (!Number.isInteger(radius) || radius < 16 || radius > 64) {
    throw Error('radius 须为 16–64 整数。');
  }

  await call('fish.cancel');
  await call('screen.close');

  const initial = await call('player.getState');
  if (initial.health <= 10 || initial.inLava) {
    throw Error('当前生命偏低或在岩浆中，请先恢复状态后再刷末影人。');
  }

  const startInv = await call('player.getInventory');
  const weapon = chooseMeleeWeapon(startInv, args.weapon ?? 'auto');
  const startPearls = countItem(startInv, ENDER_PEARL);
  const deadline = now() + seconds * 1000;

  // Step 1: Check for nearby loaded Enderman on a reachable elevation.
  const findEndermen = async (r = radius, refY = initial.y) => {
    const res = await call('perception.entities', { radius: Math.min(64, r), kinds: [] });
    return (res.entities || [])
      .filter(e => e.type === ENDERMAN && Math.abs((e.y ?? refY) - refY) <= 8)
      .sort((a, b) => (a.distance ?? 999) - (b.distance ?? 999));
  };

  let endermen = await findEndermen(radius);
  if (!endermen.length && locate) {
    try {
      const found = await locate({ target: 'enderman', radius: Math.max(radius, 96) });
      if (found?.found && found.position) {
        await moveNear(
          call,
          { x: Math.floor(found.position.x), y: Math.floor(found.position.y), z: Math.floor(found.position.z) },
          14,
          Math.min(deadline, now() + 18000),
          signal,
          sleep,
          now,
        );
        endermen = await findEndermen(radius);
      }
    } catch {}
  }
  if (!endermen.length) {
    return {
      status: 'interrupted',
      reason: 'no_enderman_nearby',
      canopyBuilt: false,
      canopyBlocks: 0,
      killedEndermen: 0,
      pearlsGained: 0,
      totalPearls: startPearls,
      targetPearls,
      message: '附近未发现已加载的末影人；下界建议前往诡异森林（Warped Forest），主世界建议在夜晚开阔地带使用。',
    };
  }

  // Approach closer if nearest Enderman is far (> 22 blocks).
  if ((endermen[0].distance ?? 0) > 22) {
    await moveNear(
      call,
      { x: Math.floor(endermen[0].x), y: Math.floor(endermen[0].y), z: Math.floor(endermen[0].z) },
      14,
      Math.min(deadline, now() + 12000),
      signal,
      sleep,
      now,
    );
  }

  // Step 2: Build 2-block-high 3x3 safety canopy right above standing spot.
  const afterApproach = await call('player.getState');
  const anchor = {
    x: Math.floor(afterApproach.x),
    y: Math.floor(afterApproach.y),
    z: Math.floor(afterApproach.z),
  };
  let canopyBlocks = 0;
  let canopyBuilt = false;
  let canopyNote = '';

  if (buildCanopy && place) {
    const plan = buildCanopyPlan(anchor);
    const probe = (await call('fish.probeBlocks', { positions: plan })).blocks || [];
    const roofCells = plan.filter(c => c.role === 'roof');
    const existingRoofSolid = roofCells.filter((cell) => {
      const idx = plan.indexOf(cell);
      return probe[idx]?.loaded && !probe[idx]?.air;
    }).length;

    if (existingRoofSolid >= 7) {
      canopyBuilt = true;
      canopyNote = '头顶已有现成两格高掩体，直接复用。';
    } else {
      for (let i = 0; i < plan.length; i++) {
        signal?.throwIfAborted();
        if (now() >= deadline - 18000) break;
        const cell = plan[i];
        if (probe[i]?.loaded && !probe[i]?.air) continue;
        const blockStack = pickBuildingBlock(await call('player.getInventory'));
        if (!blockStack) {
          canopyNote = '背包普通建筑块不足，仅搭起部分伞盖。';
          break;
        }
        try {
          await place({ x: cell.x, y: cell.y, z: cell.z, item: blockStack.id });
          canopyBlocks++;
        } catch (err) {
          signal?.throwIfAborted();
        }
      }
      const verifyProbe = (await call('fish.probeBlocks', { positions: roofCells })).blocks || [];
      const solidAfter = verifyProbe.filter(b => b?.loaded && !b?.air).length;
      canopyBuilt = solidAfter >= 5;
      if (!canopyBuilt && !canopyNote) canopyNote = `伞盖仅覆盖 ${solidAfter}/9 格，请留心侧方安全。`;
    }
  } else if (!buildCanopy) {
    canopyNote = '已跳过搭建伞盖。';
  }

  // Equip melee weapon cleanly.
  if (!weapon.held) {
    await call('fish.equip', { slot: weapon.slot, hotbarSlot: 7 }).catch(() => {});
  }

  let killedEndermen = 0;
  let attacks = 0;
  let lastAggroUuid = null;
  let lastAggroAt = 0;
  let lastCombatAt = now();

  // Step 3: Stay centered under the 2-high canopy, pull Endermen by eye contact, melee safely, and collect pearls.
  while (now() < deadline) {
    signal?.throwIfAborted();
    const state = await call('player.getState');
    const inv = await call('player.getInventory');
    const totalPearls = countItem(inv, ENDER_PEARL);
    const pearlsGained = Math.max(0, totalPearls - startPearls);

    if (pearlsGained >= targetPearls) {
      return {
        status: 'succeeded',
        reason: 'target_pearls_reached',
        anchor,
        canopyBuilt,
        canopyBlocks,
        killedEndermen,
        attacks,
        pearlsGained,
        totalPearls,
        targetPearls,
        ...(canopyNote ? { note: canopyNote } : {}),
      };
    }

    if (now() - lastCombatAt >= 28000) {
      return {
        status: 'interrupted',
        reason: 'unreachable_enderman',
        anchor,
        canopyBuilt,
        canopyBlocks,
        killedEndermen,
        attacks,
        pearlsGained,
        totalPearls,
        targetPearls,
        message: '28秒内未能拉到末影人近身交战（可能隔墙/洞穴/地形高低差），提前结束以便换点或改用猪灵交易。',
      };
    }

    if (state.dimension !== initial.dimension || state.inLava) {
      return {
        status: 'interrupted',
        reason: 'player_danger',
        anchor,
        canopyBuilt,
        canopyBlocks,
        killedEndermen,
        attacks,
        pearlsGained,
        totalPearls,
        targetPearls,
      };
    }

    // If low HP while safe under canopy, eat & wait for Regen I instead of dying.
    if (state.health <= 10) {
      if (canopyBuilt) {
        if (Math.hypot(state.x - (anchor.x + 0.5), state.z - (anchor.z + 0.5)) > 0.9) {
          await moveNear(call, anchor, 0.5, Math.min(deadline, now() + 2500), signal, sleep, now);
        }
        if (eat && (state.food ?? 20) <= 16) {
          try { await eat(); } catch {}
        }
        const healUntil = Math.min(deadline - 2000, now() + 8000);
        let recovered = false;
        while (now() < healUntil) {
          signal?.throwIfAborted();
          const cur = await call('player.getState');
          if (cur.health >= 15) { recovered = true; break; }
          if (cur.health <= 5 || cur.inLava) break;
          await sleep(500);
        }
        if (recovered) continue;
      }
      return {
        status: 'interrupted',
        reason: 'player_danger',
        anchor,
        canopyBuilt,
        canopyBlocks,
        killedEndermen,
        attacks,
        pearlsGained,
        totalPearls,
        targetPearls,
      };
    }

    if (eat && (state.food ?? 20) <= 14) {
      try { await eat(); } catch {}
    }

    // Re-center under the 2-high canopy if drifted outside.
    if (canopyBuilt && Math.hypot(state.x - (anchor.x + 0.5), state.z - (anchor.z + 0.5)) > 0.95) {
      await moveNear(call, anchor, 0.5, Math.min(deadline, now() + 2500), signal, sleep, now);
    }

    const { entities = [] } = await call('perception.entities', { radius: Math.min(48, radius), kinds: [] });
    const nearbyEndermen = entities
      .filter(e => e.type === ENDERMAN && Math.abs((e.y ?? state.y) - state.y) <= 8)
      .sort((a, b) => (a.distance ?? 999) - (b.distance ?? 999));

    // Collect nearby Ender Pearl drops if no Enderman is right next to us (<= 5 blocks).
    const closeThreat = nearbyEndermen.find(e => (e.distance ?? 99) <= 5);
    if (closeThreat) lastCombatAt = now();
    const pearlDrop = entities
      .filter(e => e.item?.id === ENDER_PEARL && Math.abs(e.y - state.y) <= 2.5 && (e.distance ?? 99) <= 10)
      .sort((a, b) => (a.distance ?? 99) - (b.distance ?? 99))[0];

    if (pearlDrop && !closeThreat) {
      await moveNear(
        call,
        { x: Math.floor(pearlDrop.x), y: Math.floor(pearlDrop.y), z: Math.floor(pearlDrop.z) },
        0.7,
        Math.min(deadline, now() + 3000),
        signal,
        sleep,
        now,
      );
      await sleep(220);
      if (canopyBuilt) {
        await moveNear(call, anchor, 0.5, Math.min(deadline, now() + 3000), signal, sleep, now);
      }
      continue;
    }

    if (!nearbyEndermen.length) {
      await sleep(900);
      continue;
    }

    const target = nearbyEndermen[0];
    const dist = Math.hypot(state.x - target.x, state.y - target.y, state.z - target.z);

    if (dist <= 4.3) {
      lastCombatAt = now();
      // Ensure weapon is held before swinging.
      const held = stacks(inv).find(i => i.slot === inv.selectedSlot);
      if (!weapon.held && held?.id !== weapon.id) {
        const foundW = stacks(inv).find(i => i.id === weapon.id);
        if (foundW) await call('fish.equip', { slot: foundW.slot, hotbarSlot: 7 }).catch(() => {});
      }
      try {
        const hit = await call('fish.attack', { uuid: target.uuid });
        if (hit?.attacked) {
          attacks++;
          lastCombatAt = now();
        }
        if (hit?.deathObserved) {
          killedEndermen++;
          lastCombatAt = now();
          await sleep(300);
          continue;
        }
      } catch (err) {
        signal?.throwIfAborted();
      }
      await sleep(420);
      continue;
    }

    // Target is outside melee reach (4.3..48 blocks):
    // Under a built canopy, stare at its eyes to pull aggro safely.
    // Without a canopy (complex terrain or buildCanopy:false) and healthy HP, aggressively chase into melee range.
    if (!canopyBuilt && state.health >= 14 && dist <= 18) {
      await moveNear(
        call,
        { x: Math.floor(target.x), y: Math.floor(target.y), z: Math.floor(target.z) },
        2.4,
        Math.min(deadline, now() + 3000),
        signal,
        sleep,
        now,
      );
      continue;
    }
    if (lastAggroUuid !== target.uuid || now() - lastAggroAt >= 2200) {
      await call('fish.lookAt', { x: target.x, y: target.y + 2.55, z: target.z }).catch(() => {});
      lastAggroUuid = target.uuid;
      lastAggroAt = now();
      await sleep(650);
    } else {
      await sleep(450);
    }
  }

  const finalInv = await call('player.getInventory');
  const totalPearls = countItem(finalInv, ENDER_PEARL);
  const pearlsGained = Math.max(0, totalPearls - startPearls);
  return {
    status: pearlsGained >= targetPearls ? 'succeeded' : 'interrupted',
    reason: pearlsGained >= targetPearls ? 'target_pearls_reached' : 'time_budget',
    anchor,
    canopyBuilt,
    canopyBlocks,
    killedEndermen,
    attacks,
    pearlsGained,
    totalPearls,
    targetPearls,
    ...(canopyNote ? { note: canopyNote } : {}),
  };
}
