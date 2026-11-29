import { setTimeout as delay } from 'node:timers/promises';

const STONE_TIER_OK = /(?:^|:)(?:stone|cobblestone|deepslate|cobbled_deepslate|granite|diorite|andesite|tuff|calcite|dripstone_block|sandstone|red_sandstone|netherrack|basalt|smooth_basalt|blackstone|end_stone|coal_ore|deepslate_coal_ore|copper_ore|deepslate_copper_ore|iron_ore|deepslate_iron_ore|lapis_ore|deepslate_lapis_ore|nether_quartz_ore|nether_gold_ore|spawner|infested_.*)$/;
const VALUABLE_PICKAXE = /(?:^|:)(?:iron_pickaxe|diamond_pickaxe|netherite_pickaxe)$/;
// Only block canHarvest===false for valuable ores/blocks that would be wasted if mined with a low-tier tool.
// Structural/hazard blocks like minecraft:spawner, infested_stone_bricks, cobweb, glass never drop themselves
// without Silk Touch (or ever) and MUST remain breakable!
const VALUABLE_DROP_BLOCK = /(?:^|:)(?:.*_ore|obsidian|crying_obsidian|ancient_debris|diamond_block|emerald_block|gold_block|iron_block|netherite_block|raw_.*_block|anvil|chipped_anvil|damaged_anvil|enchanting_table|brewing_stand|beacon|shulker_box|.*_shulker_box|ender_chest)$/;

async function chooseMiningSlot(call, before, cachedInventory = null) {
  if (!Number.isInteger(before.bestSlot)) return { slot: null, inv: cachedInventory };
  if (!STONE_TIER_OK.test(before.id || '')) return { slot: before.bestSlot, inv: cachedInventory };
  try {
    const inv = cachedInventory || await call('player.getInventory');
    const stacks = [...(inv?.hotbar || []), ...(inv?.main || [])];
    const bestItem = stacks.find(s => s.slot === before.bestSlot);
    if (!bestItem || !VALUABLE_PICKAXE.test(bestItem.id || '')) return { slot: before.bestSlot, inv };
    const stonePick = stacks.find(
      s => s.id === 'minecraft:stone_pickaxe' && (!s.maxDamage || s.maxDamage - (s.damage ?? 0) > 3),
    );
    return { slot: stonePick ? stonePick.slot : before.bestSlot, inv };
  } catch {
    return { slot: before.bestSlot, inv: cachedInventory };
  }
}

export async function mineBlock(
  call,
  args,
  {
    signal,
    check = async () => {},
    sleep = ms => delay(ms, undefined, {signal}),
    skipScreenClose = false,
    cachedInventory = null,
    pollMs = 90,
  } = {},
) {
  if (![args.x, args.y, args.z].every(Number.isFinite)) throw new Error('挖掘坐标无效');
  const pos = {x:Math.floor(args.x), y:Math.floor(args.y), z:Math.floor(args.z)};
  if (!skipScreenClose) await call('screen.close');
  const before = (await call('perception.blocks', {positions:[pos], tool:true})).blocks[0];
  if (!before?.loaded || before.air) throw new Error('指定位置没有已加载的可挖方块');
  if (before.canHarvest === false && VALUABLE_DROP_BLOCK.test(String(before.id || ''))) {
    throw new Error('现有工具无法得到该方块的掉落');
  }
  if (before.hardness < 0) throw new Error('指定方块无法正常挖开');
  await check();
  await call('fish.checkBlock', pos);
  const { slot: chosenSlot, inv } = await chooseMiningSlot(call, before, cachedInventory);
  if (Number.isInteger(chosenSlot) && inv?.selectedSlot !== chosenSlot) {
    await call('fish.equip', {slot:chosenSlot});
  }
  await call('control.lookAt', {x:pos.x+.5, y:pos.y+.5, z:pos.z+.5});
  await call('interact.breakBlock', {...pos, mode:'survival'});
  const until = Date.now()+30000;
  while (Date.now()<until) {
    signal?.throwIfAborted();
    await sleep(pollMs);
    await check();
    const after = (await call('perception.blocks', {positions:[pos]})).blocks[0];
    // Require actual air, not merely a different id (e.g. fluid or falling gravel).
    if (after?.loaded && after.air) return {broke:before.id, position:pos, after:after.id};
  }
  throw new Error('指定方块在30秒内没有挖开，请核对工具和位置');
}
