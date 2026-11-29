import { setTimeout as delay } from 'node:timers/promises';
import { mineBlock } from './mining.mjs';

// Vanilla: beds can be used from 12542 to 23459 in clear weather.
export const SLEEP_START = 12542;
export const SLEEP_END = 23459;
export const isSleepTime = (ticks) => Number.isFinite(ticks) && ticks >= SLEEP_START && ticks <= SLEEP_END;

export function describeDayTime(ticks) {
  if (!Number.isFinite(ticks)) return null;
  const t = ((ticks % 24000) + 24000) % 24000;
  const phase = t < 12000 ? 'day' : t < SLEEP_START ? 'dusk' : t <= SLEEP_END ? 'night' : 'dawn';
  return { ticks: t, phase, canSleep: isSleepTime(t) };
}

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const isBed = (id) => /_bed$/.test(String(id || ''));
const bedCount = (inv) => [...(inv.hotbar || []), ...(inv.main || [])].filter((s) => isBed(s.id)).reduce((n, s) => n + (s.count || 0), 0);
const freeCell = (b) => Boolean(b?.loaded && !b.collision && !b.fluid && !/fire|portal|lava/.test(String(b.id || '')));
const solidFloor = (b) => Boolean(b?.loaded && b.fullSupport && !b.fluid && !b.falling && !/lava|magma|fire|campfire/.test(String(b.id || '')));

/**
 * Place a carried bed beside the player, sleep through the night, and (unless
 * keep:true) break the bed again so it travels with the player. Only for the
 * overworld; nether/end beds explode. Monsters within ~8 blocks block sleep.
 */
export async function sleepInBed(args = {}, { call, signal, dayTime, place, now = Date.now, sleep = (ms) => delay(ms, undefined, { signal }) }) {
  const keep = Boolean(args.keep);
  const self = await call('player.getState');
  if (self.dimension !== 'minecraft:overworld') throw new Error('只能在主世界睡觉；下界和末地放床会爆炸，绝对不要在那里用床。');
  const before = await dayTime();
  const daytimeOnlyRespawn = keep && Number.isFinite(before) && !isSleepTime(before);
  if (!keep && Number.isFinite(before) && !isSleepTime(before)) {
    return { status: 'interrupted', reason: 'not_night', dayTime: before, message: `现在是游戏时间 ${before}，只有 ${SLEEP_START}–${SLEEP_END}（夜晚）才能睡，白天继续推进主线。` };
  }
  const inv = await call('player.getInventory');
  const bedStack = [...(inv.hotbar || []), ...(inv.main || [])].find((s) => isBed(s.id));
  if (!bedStack) throw new Error('背包里没有床（任意颜色 *_bed）。');
  if (!daytimeOnlyRespawn) {
    const hostiles = ((await call('perception.entities', { radius: 10, kinds: [] })).entities || [])
      .filter((e) => e.kind === 'hostile' && e.distance <= 9 && Math.abs((e.y ?? self.y) - self.y) <= 5);
    if (hostiles.length) {
      return { status: 'interrupted', reason: 'monsters_nearby', hostiles: hostiles.slice(0, 4).map((e) => ({ name: e.type, uuid: e.uuid, distance: e.distance })), message: '附近有怪物时原版不允许睡觉；先 fight_entity 清掉或用方块把自己围起来再睡。' };
    }
  }

  const px = Math.floor(self.x), py = Math.floor(self.y), pz = Math.floor(self.z);
  const layouts = DIRS.map(([dx, dz]) => ({ dx, dz, foot: { x: px + dx, y: py, z: pz + dz }, head: { x: px + 2 * dx, y: py, z: pz + 2 * dz } }));
  const probes = layouts.flatMap(({ foot, head }) => [foot, { ...foot, y: py - 1 }, head, { ...head, y: py - 1 }]);
  const blocks = (await call('fish.probeBlocks', { positions: probes })).blocks || [];
  const layout = layouts.find((_, i) => {
    const [foot, footFloor, head, headFloor] = blocks.slice(i * 4, i * 4 + 4);
    return freeCell(foot) && solidFloor(footFloor) && freeCell(head) && solidFloor(headFloor);
  });
  if (!layout) return { status: 'interrupted', reason: 'no_bed_space', message: '身边四个方向都没有连续两格实心平地放床；挪到平地再试。' };

  await call('control.lookAt', { x: layout.foot.x + 0.5, y: py, z: layout.foot.z + 0.5 });
  await place({ x: layout.foot.x, y: layout.foot.y, z: layout.foot.z, item: bedStack.id });
  const around = [layout.foot, ...DIRS.map(([dx, dz]) => ({ x: layout.foot.x + dx, y: py, z: layout.foot.z + dz }))];
  const placed = (await call('fish.probeBlocks', { positions: around })).blocks || [];
  if (!isBed(placed[0]?.id)) return { status: 'interrupted', reason: 'bed_not_placed', message: '床没有放成功，核对脚下地面后再试。' };
  const bed = layout.foot;
  // Vanilla bed loot only drops from the head half; break that half to recover it.
  const headIndex = placed.slice(1).findIndex((b) => isBed(b?.id));
  const head = headIndex >= 0 ? around[headIndex + 1] : layout.head;

  const result = { bed, kept: keep, bedId: bedStack.id };
  // Ensure sneak from place_block_at is fully cleared on the server BEFORE right-clicking
  // the bed — otherwise holding a shield in offhand causes vanilla to skip BedBlock.useWithoutItem!
  await call('control.stop').catch(() => {});
  await call('control.setInput', { sneak: false }).catch(() => {});
  const clearUntil = now() + 700;
  while (now() < clearUntil) {
    await sleep(120);
    const st = await call('player.getState');
    if (!st.sneaking) break;
  }
  await sleep(120);

  const clickBed = async () => {
    let last = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      last = await call('fish.useBlock', { ...bed, face: 'up' });
      const r = String(last?.result || '');
      if (/SUCCESS|CONSUME|swingSource/i.test(r)) return { ok: true, result: r };
      await sleep(200);
    }
    return { ok: false, result: String(last?.result || 'unknown') };
  };

  if (daytimeOnlyRespawn) {
    const clicked = await clickBed();
    await sleep(250);
    if (!clicked.ok) {
      return {
        status: 'interrupted',
        reason: 'respawn_not_confirmed',
        ...result,
        dayTime: before,
        useResult: clicked.result,
        message: `床已放到 (${bed.x}, ${bed.y}, ${bed.z})，但右键交互返回 ${clicked.result}，未确认绑定重生点；请取消潜行后对床调 use_block 重试。`,
      };
    }
    return {
      status: 'succeeded',
      ...result,
      dayTime: before,
      useResult: clicked.result,
      respawnSetOnly: true,
      respawnNote: '当前为白天，已放床并确认右键设定重生点（未跳过时间），床保留在原地。',
    };
  }
  let slept = false;
  try {
    const clicked = await clickBed();
    if (!clicked.ok) {
      result.reason = 'bed_interact_failed';
      result.useResult = clicked.result;
      result.message = `右键床返回 ${clicked.result}，未能进入睡眠。`;
    } else {
      const startAt = now();
      const limit = Math.max(8, Math.min(30, Number(args.seconds) || 20)) * 1000;
      while (now() - startAt < limit) {
        signal?.throwIfAborted();
        await sleep(700);
        const state = await call('player.getState');
        if (state.health <= 8) { result.reason = 'player_danger'; break; }
        const t = await dayTime({ maxAgeMs: 0 });
        if (Number.isFinite(t) && !isSleepTime(t)) { slept = true; result.dayTime = t; break; }
        // Vanilla needs ~5s of lying in bed; if night never ends the sleep was refused.
        if (now() - startAt > 10000 && Number.isFinite(t)) {
          result.reason = 'sleep_refused';
          result.message = '右键床后夜晚没有被跳过（可能附近有怪、床被挡住或离床太远）。';
          break;
        }
      }
      if (!slept && !result.reason) result.reason = 'sleep_timeout';
    }
  } finally {
    await call('fish.cancel').catch(() => {});
  }

  if (!keep) {
    const beforeCount = bedCount(await call('player.getInventory'));
    try {
      await sleep(400);
      try {
        await mineBlock(call, head, { signal, sleep });
      } catch (headErr) {
        signal?.throwIfAborted();
        await mineBlock(call, bed, { signal, sleep });
      }
      let after = beforeCount;
      for (let i = 0; i < 6 && after <= beforeCount; i++) {
        await sleep(300);
        after = bedCount(await call('player.getInventory'));
        if (i === 2 && after <= beforeCount) await call('fish.navigate', { x: head.x + 0.5, y: head.y, z: head.z + 0.5, reach: 0.4 });
      }
      await call('fish.cancel').catch(() => {});
      result.bedRecovered = after > beforeCount;
      if (!result.bedRecovered) result.recoverHint = `床已拆下但没捡回，掉落物在 (${head.x}, ${head.y}, ${head.z}) 附近，走过去捡。`;
    } catch (error) {
      signal?.throwIfAborted();
      result.bedRecovered = false;
      result.recoverHint = `睡完后拆床失败：${error.message}；床还在 (${bed.x}, ${bed.y}, ${bed.z})，可用 mine_block 拆回。`;
    }
    result.respawnNote = '床已收回，重生点不再保留在这里。';
  } else {
    result.respawnNote = '床保留在原地，重生点已设在这张床。';
  }
  if (slept) return { status: 'succeeded', ...result };
  return { status: 'interrupted', ...result };
}
