import {setTimeout as delay} from 'node:timers/promises';
import {assistanceQuery} from './assistance.mjs';
import {mineBlock} from './mining.mjs';

// End stone first: the dragon smashes any block it flies through except a few immune ones (end stone,
// obsidian, bedrock...). Live test 2026-11-30: it wiped 10 cobblestone blocks out of a climbing column.
const BLOCK_PREFERENCE = ['minecraft:end_stone','minecraft:cobblestone','minecraft:cobbled_deepslate','minecraft:stone','minecraft:netherrack','minecraft:dirt'];
const blocks = new Set(BLOCK_PREFERENCE);
const material = async call => {
  const inventory = await call('player.getInventory');
  const stacks=[...inventory.hotbar,...inventory.main].filter(stack=>blocks.has(stack.id));
  stacks.sort((a,b)=>BLOCK_PREFERENCE.indexOf(a.id)-BLOCK_PREFERENCE.indexOf(b.id)||(b.count||0)-(a.count||0));
  return stacks[0];
};
const totalBuildingBlocks = async call => {
  const inventory = await call('player.getInventory');
  return [...(inventory.hotbar||[]),...(inventory.main||[])]
    .filter(stack=>blocks.has(stack.id))
    .reduce((sum,stack)=>sum+(stack.count||0),0);
};
const MAX_DROP = 8;
const supported = block=>block?.loaded&&block.fullSupport&&!block.fluid&&!block.falling;

// enclose: while climbing, wall in the column's open sides at feet and head level so the dragon's
// knockback cannot throw the player off a tall pillar (R12: three deaths at 16–20 blocks up).
// openToward {x,z}: leave the side facing this point open (crystal line of sight / rim step).
// wallSidesLimit: optional cap on how many open sides to wall (auto-reduced when blocks are low so the main pillar never runs dry).
export async function pillar({direction,height,enclose=false,openToward,wallSidesLimit=4}, {call,signal}) {
  if (!['up','down'].includes(direction)||!Number.isInteger(height)||height<1||height>48) throw Error('指定原地搭高或拆柱下降，限1–48格。');
  await call('fish.cancel');
  await call('screen.close');
  let start = await call('player.getState');
  let x = Math.floor(start.x), z = Math.floor(start.z), y = Math.round(start.y);
  // Going down is the escape from an exposed pillar top (dragon knock-off), so it only needs a small health floor.
  const minHealth = direction === 'down' ? 4 : 10;
  // Auto-center onto the current full block instead of rejecting when slightly off-center (e.g. after crystal blast).
  // Going down needs a tight centre: the 0.6-wide hitbox still rests on a neighbouring obsidian rim at 0.2 off-centre,
  // so the mined block below never lets the player drop (live test 2026-11-30).
  const tolerance = direction === 'down' ? .12 : .34;
  const offCentre = s => Math.hypot(s.x - x - .5, s.z - z - .5);
  const centred = cur => Math.floor(cur.x) === x && Math.floor(cur.z) === z && offCentre(cur) <= tolerance;
  const centre = async () => {
    let cur = await call('player.getState');
    // Coarse: pathfind onto the right block if we are off it or far from its middle.
    if (Math.floor(cur.x) !== x || Math.floor(cur.z) !== z || offCentre(cur) > .34) {
      await call('fish.navigate', { x: x + .5, y: Math.round(cur.y), z: z + .5, reach: .22 }).catch(() => {});
      const coarseUntil = Date.now() + 2600;
      while (Date.now() < coarseUntil) {
        cur = await call('player.getState');
        if (!cur.onGround || cur.health <= minHealth || cur.dimension !== start.dimension) break;
        if (Math.floor(cur.x) === x && Math.floor(cur.z) === z && offCentre(cur) <= .34) break;
        await delay(90, undefined, { signal });
      }
      await call('fish.cancel').catch(() => {});
    }
    // Fine: pathfinding cannot get within 0.12 of a block centre (R14c stalled 0.36 off, still on the obsidian rim),
    // so face the centre and tap forward while sneaking (sneak also keeps us from walking off a 1x1 column).
    for (let pulse = 0; pulse < 14; pulse++) {
      cur = await call('player.getState');
      if (!cur.onGround || cur.health <= minHealth || cur.dimension !== start.dimension || centred(cur)) break;
      await call('control.lookAt', { x: x + .5, y: cur.y + 1.62, z: z + .5 }).catch(() => {});
      await call('control.setInput', { forward: true, sneak: true }).catch(() => {});
      await delay(Math.min(180, 60 + offCentre(cur) * 260), undefined, { signal });
      await call('control.stop').catch(() => {});
      await delay(70, undefined, { signal });
    }
    return call('player.getState');
  };
  if (start.onGround && Math.abs(start.y - y) <= .12 && start.health > minHealth && offCentre(start) > tolerance) {
    start = await centre();
    x = Math.floor(start.x); z = Math.floor(start.z); y = Math.round(start.y);
  }
  if (!start.onGround||Math.abs(start.y-y)>.12||Math.hypot(start.x-x-.5,start.z-z-.5)>.39||start.health<=minHealth) throw Error('请先在柱子位置的完整方块中央站稳。');
  const at = dy=>({x,y:y+dy,z});
  const probe = async positions=>(await call('fish.probeBlocks',{positions})).blocks;
  const path = direction==='up'
    ? await probe(Array.from({length:height+3},(_,i)=>at(i-1)))
    : await probe(Array.from({length:height+1},(_,i)=>at(-i-1)));
  if (direction==='up') {
    if(!supported(path[0])) throw Error('柱脚下方没有完整支撑。');
    // Iron bars of a crystal cage can hang over the base column (R14d): they break instantly, so clear them on the way.
    const blocked=path.slice(1).findIndex(block=>!block.loaded||(!block.air&&block.id!=='minecraft:iron_bars')||block.fluid);
    if(blocked>=0) throw Error(`柱子上方 y=${y+blocked} 的${path[blocked+1].id||'未加载方块'}挡住净空；换站位或降低目标高度。`);
  }
  if (direction==='down') {
    // The dragon can punch holes into the column; short gaps are fine to drop through, long ones are not.
    if(!supported(path[height])) throw Error('下降目标的底部没有支撑。');
    let gap=0;
    for(const block of path.slice(0,-1)) {
      if(block?.loaded&&block.air&&!block.fluid) {gap++;if(gap>MAX_DROP) throw Error(`柱身被打断，下方有超过${MAX_DROP}格的空洞，直接下降会摔伤；先原地回血，再用 place_block_at 补洞或换路线。`);continue;}
      gap=0;
      if(!supported(block)||!blocks.has(block.id)) throw Error('下降只拆普通建筑块（末地石/圆石等），底部必须有支撑。');
    }
  }
  let advanced=0;
  let walls=0;
  const wallErrors=[];
  const fail = (reason,message) => ({status:'interrupted',reason,advanced,walls,...(wallErrors.length?{wallErrors}:{}),message});
  const wait = ms=>delay(ms,undefined,{signal});
  const walled = enclose&&direction==='up';
  const safe = async () => {
    signal?.throwIfAborted();
    const state = await call('player.getState');
    // While descending, chip damage must not strand the player on top; only abort when nearly dead.
    // Inside walls a dragon hit no longer means a fall, so keep climbing unless health is really low.
    const hurt = direction==='down' ? state.health<=3 : walled ? state.health<=8 : state.health<=10||state.health<start.health-2;
    if(state.dimension!==start.dimension||hurt||state.inLava||Math.floor(state.x)!==x||Math.floor(state.z)!==z) throw Error('角色受伤、偏离柱子或进入危险区域。');
    return state;
  };
  const openSide = openToward&&Number.isFinite(openToward.x)&&Number.isFinite(openToward.z)
    ? (()=>{const dx=Math.floor(openToward.x)-x,dz=Math.floor(openToward.z)-z;return Math.abs(dx)>=Math.abs(dz)?[Math.sign(dx),0]:[0,Math.sign(dz)];})()
    : null;
  // Wall open sides on the way up and open the crystal side for the final feet/head levels.
  // When wallSidesLimit < 4 (block-saving mode), keep the back side opposite the pillar first so knockback can't push the player off.
  const allSides=[[1,0],[-1,0],[0,1],[0,-1]];
  const prioritizedSides = openSide
    ? [...allSides].sort((a,b) => {
        const dotA = a[0]*openSide[0] + a[1]*openSide[1];
        const dotB = b[0]*openSide[0] + b[1]*openSide[1];
        // -1 (directly opposite crystal/pillar, outer drop-off) first, then 0 (flanks), then +1 (pillar side)
        return dotA - dotB;
      })
    : allSides;
  const activeSides = prioritizedSides.slice(0, Math.max(0, Math.min(4, wallSidesLimit)));
  const sidesFor=level=>activeSides.filter(([dx,dz])=>!(openSide&&openSide[0]===dx&&openSide[1]===dz&&level>=y+height));
  // Best effort: a cell that is already solid (the obsidian pillar) needs no wall; a failed placement is skipped.
  // Live test (2026-11-30): a partial cobblestone stack in hand ran out mid-climb ("Held item is not a block"),
  // and since every wall sits on the one below, one missing level broke that whole side above it.
  // So re-equip a full block stack for every level, retry once, and patch a missing level below first.
  const equipBlocks = async()=>{const held=await material(call);if(!held)return false;await call('fish.equip',{slot:held.slot,hotbarSlot:7});return true;};
  const placeOn = async (cell,level)=>{
    try {await call('fish.placeBlock',{...cell,y:level-1,face:'up'});return true;}
    catch(error) {
      signal?.throwIfAborted();
      const message=String(error?.message||error);
      if(/not a block/i.test(message)&&await equipBlocks()) {
        try {await call('fish.placeBlock',{...cell,y:level-1,face:'up'});return true;} catch(retry) {signal?.throwIfAborted();if(wallErrors.length<4)wallErrors.push(`y=${level}: ${String(retry?.message||retry).slice(0,160)}`);return false;}
      }
      if(/Support block is AIR/i.test(message)&&level-1>y) {
        const below=(await probe([{...cell,y:level-2}]))[0];
        if(supported(below)&&await placeOn(cell,level-1)) {walls++;return placeOn(cell,level);}
      }
      if(wallErrors.length<4)wallErrors.push(`y=${level}: ${message.slice(0,160)}`);
      return false;
    }
  };
  const wallLevel = async (level, stepsLeft = height)=>{
    if (!activeSides.length) return;
    // Always reserve enough blocks to finish climbing the main pillar!
    const reserveNeeded = Math.max(0, stepsLeft) + 4;
    if ((await totalBuildingBlocks(call)) <= reserveNeeded) return;
    const cells=sidesFor(level).map(([dx,dz])=>({x:x+dx,y:level,z:z+dz}));
    const found=await probe(cells);
    if(!await equipBlocks()) return;
    for(let i=0;i<cells.length;i++) {
      if ((await totalBuildingBlocks(call)) <= reserveNeeded) break;
      const cell=found[i];
      if(!cell?.loaded||!cell.air||cell.fluid) {
        if(wallErrors.length<4&&!/obsidian|bedrock|iron_bars|cobble|stone|end_stone|deepslate|dirt|netherrack/.test(String(cell?.id||''))) wallErrors.push(`skip y=${level}: ${cell?.loaded?cell.id:'unloaded'}`);
        continue;
      }
      if(await placeOn(cells[i],level)) walls++;
    }
  };
  // End stone mined with a stone pickaxe takes ~5 s a block, so a long descent needs a longer budget (R14: cut off at 27/42).
  const limit = Date.now()+(walled?240000:direction==='down'?Math.max(145000,height*7000+20000):145000);
  try {
    if(walled) {
      const held=await material(call);
      if(!held) return fail('no_building_blocks');
      await call('fish.equip',{slot:held.slot,hotbarSlot:7});
      await wallLevel(y);
      await wallLevel(y+1);
    }
    for(let step=0;step<height&&Date.now()<limit;step++) {
      await safe();
      if(direction==='up') {
        // Head room for this jump: break any cage bars in the two cells above our head first.
        const overhead=await probe([at(step+2),at(step+3)]);
        for(const cell of overhead) if(cell?.id==='minecraft:iron_bars') await mineBlock(call,{x:cell.x,y:cell.y,z:cell.z},{signal});
        const held=await material(call);
        if(!held) return fail('no_building_blocks');
        await call('fish.equip',{slot:held.slot,hotbarSlot:7});
        await call('control.setInput',{jump:true});
        const deadline=Date.now()+2300;
        let placed=false;
        try {
          while(Date.now()<deadline) {
            if((await safe()).y>=y+step+1.02) {
              await call('fish.placeBlock',{...at(step-1),face:'up'});
              placed=true;
              break;
            }
            await wait(35);
          }
        } finally {await call('control.stop');}
        if(!placed) return fail('jump_placement_not_confirmed');
        const proof=(await probe([at(step)]))[0];
        if(proof?.id!==held.id||!supported(proof)) return fail('pillar_block_not_confirmed');
      } else {
        const here=await call('player.getState');
        if(offCentre(here)>tolerance) await centre();
        const feet=Math.round(here.y);
        // A hole punched by the dragon needs no mining: we simply drop (gaps ≤ MAX_DROP were checked above).
        if(!(await probe([{x,y:feet-1,z}]))[0]?.air) await mineBlock(call,{x,y:feet-1,z},{signal,check:safe});
        // Accept landing anywhere lower: mining one block may open straight into a gap below it.
        let landedAt=null;
        for(let attempt=0;attempt<2&&landedAt===null;attempt++) {
          if(attempt===1) await centre();
          const landUntil=Date.now()+1600+MAX_DROP*200;
          while(Date.now()<landUntil) {
            const state=await safe();
            if(state.onGround&&state.y<=feet-.88) {landedAt=Math.round(state.y);break;}
            await wait(50);
          }
        }
        if(landedAt===null) return fail('pillar_height_not_confirmed');
        advanced=Math.min(height,y-landedAt);
        step=advanced-1;
        continue;
      }
      const wanted=y+step+1;
      let landed=false;
      const landUntil=Date.now()+1600;
      while(Date.now()<landUntil) {
        const state=await safe();
        if(state.onGround&&Math.abs(state.y-wanted)<.12) {landed=true;break;}
        await wait(50);
      }
      if(!landed) return fail('pillar_height_not_confirmed');
      advanced++;
      // Feet level of the new spot was the previous head-level wall; add the new head level.
      if(walled) await wallLevel(wanted+1, height - step - 1);
    }
    return {status:advanced===height?'succeeded':'interrupted',advanced,walls,...(wallErrors.length?{wallErrors}:{}),reason:advanced===height?'completed':'time_limit'};
  } catch(error) {
    signal?.throwIfAborted();
    return fail('pillar_action_failed',error.message);
  } finally {await call('fish.cancel').catch(()=>{});}
}

async function approachCrystalBase(target,start,call,signal) {
  const x=Math.floor(target.x),z=Math.floor(target.z),y0=Math.round(start.y);
  const distance=point=>Math.hypot(point.x-start.x,point.z-start.z);
  // Cardinal offsets at radius 1..7 cover 1x1 test pillars and real End pillars (radius 2..5),
  // with ±2 blocks of ground height because the island surface is not flat around the pillars.
  // R14: uneven ground beside a pillar defeated a 4-direction, ±2 search, so use 8 directions and ±4.
  for(const r of [1,2,3,4,5,6,7,8]) {
    const d=Math.round(r*.7071);
    const points=[[r,0],[-r,0],[0,r],[0,-r],[d,d],[d,-d],[-d,d],[-d,-d]].map(([dx,dz])=>({x:x+dx+.5,z:z+dz+.5}));
    points.sort((a,b)=>distance(a)-distance(b));
    const dys=[0,1,-1,2,-2,3,-3,4,-4];
    const cellsFor=point=>dys.flatMap(dy=>[-1,0,1].map(k=>({x:point.x,y:y0+dy+k,z:point.z})));
    const positions=points.flatMap(cellsFor);
    const cells=[];
    for(let i=0;i<positions.length;i+=63) cells.push(...((await call('fish.probeBlocks',{positions:positions.slice(i,i+63)})).blocks||[]));
    const options=[];
    for(let i=0;i<points.length;i++){
      for(let j=0;j<dys.length;j++){
        const [floor,feet,head]=cells.slice((i*dys.length+j)*3,(i*dys.length+j)*3+3);
        if(supported(floor)&&feet?.loaded&&feet.air&&head?.loaded&&head.air&&distance(points[i])<=16){options.push({...points[i],y:y0+dys[j]});break;}
      }
    }
    // Walls start from the ground beside the base, so prefer a base with solid floor on all four sides.
    let destination=options[0];
    for(const option of options){
      const around=[[1,0],[-1,0],[0,1],[0,-1]].map(([dx,dz])=>({x:Math.floor(option.x)+dx,y:option.y-1,z:Math.floor(option.z)+dz}));
      const floors=(await call('fish.probeBlocks',{positions:around})).blocks||[];
      if(floors.every(block=>block?.loaded&&!block.air)){destination=option;break;}
    }
    if(!destination) continue;
    await call('fish.navigate',{...destination,reach:.35});
    // Walking in from up to 16 blocks away (the model often aims travel_to inside the obsidian pillar).
    const deadline=Date.now()+Math.min(15000,6500+distance(destination)*600);
    try {
      while(Date.now()<deadline) {
        const player=await call('player.getState');
        if(player.health<15||player.inLava||player.dimension!==start.dimension||player.y<destination.y-3) return;
        if(player.onGround&&Math.abs(player.y-destination.y)<.15&&Math.hypot(player.x-destination.x,player.z-destination.z)<.4) return player;
        await delay(100,undefined,{signal});
      }
    } finally {await call('fish.cancel').catch(()=>{});}
    return;
  }
}

export function crystalBlastDamage(exposure, distance, resistance = 1) {
  const impact = Math.max(0, 1 - (Number(distance) || 0) / 12) * Math.max(0, Number(exposure) || 0);
  const raw = impact > 0 ? (impact * impact + impact) * 42 + 1 : 0;
  return raw * Math.max(0, 1 - 0.2 * resistance);
}

export async function breakCrystal({uuid,bar,cover}, {call,place,signal,query=()=>assistanceQuery(call,'entities',{radius:24,signal})}) {
  if (!/^[0-9a-f-]{36}$/i.test(uuid||'')) throw Error('需要已观察到的水晶 UUID。');
  let start=await call('player.getState');
  if(start.dimension!=='minecraft:the_end'||!start.onGround||start.health<15) throw Error('请先在末地水晶旁站稳并恢复生命。');
  const read=()=>call('fish.crystalExposure',{uuid});
  await call('fish.cancel');
  await call('screen.close');
  let target=await read();
  if(!target.found) throw Error('未观察到目标水晶。');
  if(bar&&(await call('fish.probeBlocks',{positions:[bar]})).blocks[0]?.id!=='minecraft:iron_bars') {
    throw Error('bar 指定的方块不是铁栏杆。省略 bar，程序会检查攻击位置正上方的栏杆。');
  }
  if(cover&&!(await call('fish.probeBlocks',{positions:[cover]})).blocks[0]?.air) {
    throw Error('cover 必须是已加载的空格。可省略 cover 并让柱顶黑曜石挡住爆炸。');
  }
  let lift=0;
  let climb;
  let horizontal=Math.hypot(start.x-target.x,start.z-target.z);
  const rawHeight=Math.floor(target.y)-2-Math.round(start.y);
  if(horizontal>=1.6&&horizontal<16&&rawHeight>0&&rawHeight<=48){
    const base=await approachCrystalBase(target,start,call,signal);
    if(base){
      start=base;
      horizontal=Math.hypot(start.x-target.x,start.z-target.z);
    } else if(horizontal>=5.5) {
      return {status:'interrupted',reason:'crystal_base_not_reached'};
    }
  }
  // Prefer standing 2 blocks below the crystal (target.y - 2) when horizontally close (< 3.5 blocks)
  // so the obsidian pillar top naturally shields the player's lower body from the blast while eyes remain in melee reach.
  const desiredY=horizontal>=3.5?Math.floor(target.y)-1:Math.floor(target.y)-2;
  const height=desiredY-Math.round(start.y);
  // Real End pillars reach radius 5, so the nearest outside base can be ~6–7 blocks from the crystal.
  if((!cover||target.distance>4)&&horizontal<7.5&&height!==0&&height>=-3&&height<=48){
    const up=height>0;
    let wallSidesLimit = 4;
    let useEnclose = true;
    if (up) {
      const availableBlocks = await totalBuildingBlocks(call);
      if (availableBlocks < height + 2) {
        return {
          status: 'interrupted',
          reason: 'insufficient_blocks',
          need: height + 4,
          have: availableBlocks,
          message: `柱顶还需搭高 ${height} 格，但背包仅剩 ${availableBlocks} 块建筑方块，至少需要 ${height + 4} 块；请先挖取末地石再拆这颗水晶。`,
        };
      }
      // Adaptive wall protection based on carried block stock so 4 stacks of end stone can clear all 10 pillars
      // instead of burning through 140 blocks per pillar and stalling mid-air!
      if (availableBlocks >= height * 3 + 14) {
        wallSidesLimit = 4;
      } else if (availableBlocks >= height * 2 + 10) {
        wallSidesLimit = 2;
      } else if (availableBlocks >= height + 10) {
        wallSidesLimit = 1;
      } else {
        useEnclose = false;
        wallSidesLimit = 0;
      }
    }
    const approach=await pillar(up?{direction:'up',height,enclose:useEnclose,openToward:target,wallSidesLimit}:{direction:'down',height:-height},{call,signal});
    climb={advanced:approach.advanced,walls:approach.walls,...(approach.wallErrors?{wallErrors:approach.wallErrors}:{})};
    if(approach.advanced!==Math.abs(height)){
      // Never leave the player half-way up a column: climb back down inside the walls before handing back.
      let retreat;
      if(up&&approach.advanced>0) {
        // A hit leaves the player airborne/off-centre for a moment; let them settle before descending.
        const settleUntil=Date.now()+2500;
        while(Date.now()<settleUntil){const s=await call('player.getState');if(s.onGround)break;await delay(100,undefined,{signal});}
      }
      if(up&&approach.advanced>0) retreat=await pillar({direction:'down',height:approach.advanced},{call,signal}).catch(error=>({status:'interrupted',reason:'pillar_action_failed',message:error.message}));
      return {status:'interrupted',reason:'crystal_height_not_reached',approach,retreat,
        ...(up&&approach.advanced>0&&retreat?.advanced!==approach.advanced?{warning:'仍停在半空柱子上：原地回血后用 pillar({direction:"down"}) 下柱，不要 travel_to 走开。'}:{})};
    }
    lift=Math.max(0,height);
    target=await read();
  }
  const column={x:Math.floor(start.x),z:Math.floor(start.z),baseY:Math.round(start.y)};
  // Get back onto our own walled column (the rim step may have moved us onto the obsidian top) and climb down.
  const comeDown=async()=>{
    if(!lift) return undefined;
    const settleUntil=Date.now()+2500;
    while(Date.now()<settleUntil){const s=await call('player.getState');if(s.onGround)break;await delay(100,undefined,{signal});}
    let cur=await call('player.getState');
    if(Math.floor(cur.x)!==column.x||Math.floor(cur.z)!==column.z){
      await call('fish.navigate',{x:column.x+.5,y:column.baseY+lift,z:column.z+.5,reach:.3}).catch(()=>{});
      const backUntil=Date.now()+3500;
      while(Date.now()<backUntil){cur=await call('player.getState');if(cur.onGround&&Math.floor(cur.x)===column.x&&Math.floor(cur.z)===column.z)break;await delay(100,undefined,{signal});}
      await call('fish.cancel').catch(()=>{});
    }
    const down=await pillar({direction:'down',height:lift},{call,signal}).catch(error=>({status:'interrupted',reason:'pillar_action_failed',advanced:0,message:error.message}));
    // Judge what is left by real height: the last step often slides off the column onto the ground.
    const landed=await call('player.getState');
    lift=landed.onGround?Math.max(0,Math.round(landed.y)-column.baseY):Math.max(0,lift-(down?.advanced||0));
    return down;
  };
  const bail=async result=>{
    const descent=await comeDown();
    return {...result,climb,...(descent?{descent}:{}),...(lift?{warning:`仍在柱顶高处（还差${lift}格没下）：先原地回血，再 pillar({direction:'down',height:${lift}}) 下柱，不要直接 travel_to 走开。`}:{})};
  };
  // On wide End obsidian pillars (radius 3..5), step 1-2 blocks inward onto the top obsidian rim if crystal is still out of melee reach.
  // Stay on the same level as the column top (the obsidian top surface): aiming one block higher made the
  // player hop onto its own wall block (live test 2026-11-30). Up to two steps for wide pillars.
  for(let rimStep=0;rimStep<3&&target.found&&target.distance>3.8&&horizontal>=2.0&&horizontal<8.0;rimStep++){
    const topNow=await call('player.getState');
    const stepX=Math.sign(Math.floor(target.x)-Math.floor(topNow.x));
    const stepZ=Math.sign(Math.floor(target.z)-Math.floor(topNow.z));
    const rim={x:Math.floor(topNow.x)+stepX+.5,y:Math.round(topNow.y),z:Math.floor(topNow.z)+stepZ+.5};
    const floor=(await call('fish.probeBlocks',{positions:[{...rim,y:rim.y-1},rim,{...rim,y:rim.y+1}]})).blocks||[];
    if(!supported(floor[0])||!floor[1]?.air||!floor[2]?.air) break;
    await call('fish.navigate',{...rim,reach:.4}).catch(()=>{});
    const rimUntil=Date.now()+3000;
    while(Date.now()<rimUntil){
      const cur=await call('player.getState');
      if(cur.health<15||cur.dimension!==start.dimension)break;
      target=await read();
      if(target.found&&target.distance<=3.6)break;
      if(cur.onGround&&Math.floor(cur.x)===Math.floor(rim.x)&&Math.floor(cur.z)===Math.floor(rim.z))break;
      await delay(140,undefined,{signal});
    }
    await call('fish.cancel').catch(()=>{});
    target=await read();
  }
  if(lift&&(!target.found||target.distance>4.2)) return await bail({status:'interrupted',reason:'crystal_out_of_reach',distance:target.distance,message:'爬到高度后仍够不到水晶，已退回地面；换到柱子另一侧再试。'});
  if(!target.found||target.distance>4.2) throw Error(horizontal>=16
    ? `离水晶水平还有${Math.round(horizontal)}格，太远了。先在末地地面上走到离水晶(${Math.floor(target.x)},${Math.floor(target.z)})水平约8–12格的空地，再直接调用本工具。`
    : '尚未到达水晶旁：柱脚附近没找到可站的完整方块。换到柱子另一侧的地面再试，或自行搭到水晶侧面下方再试。');
  if(!bar&&horizontal<8){
    const current=await call('player.getState');
    const stepX=Math.sign(Math.floor(target.x)-Math.floor(current.x));
    const stepZ=Math.sign(Math.floor(target.z)-Math.floor(current.z));
    const barCandidates=[
      {x:Math.floor(current.x),y:Math.floor(target.y),z:Math.floor(current.z)},
      {x:Math.floor(current.x)+stepX,y:Math.floor(target.y),z:Math.floor(current.z)+stepZ},
      {x:Math.floor(current.x)+stepX,y:Math.floor(target.y)+1,z:Math.floor(current.z)+stepZ},
    ];
    const barProbe=(await call('fish.probeBlocks',{positions:barCandidates})).blocks||[];
    const foundBar=barProbe.find(b=>b?.id==='minecraft:iron_bars');
    if(foundBar)bar={x:foundBar.x,y:foundBar.y,z:foundBar.z};
  }
  let openedBar;
  if(bar) {
    const cell=(await call('fish.probeBlocks',{positions:[bar]})).blocks[0];
    if(cell?.id!=='minecraft:iron_bars') throw Error('指定的开口位置不是铁栏杆。');
    openedBar=(await mineBlock(call,bar,{signal})).position;
  }
  let placedCover = false;
  if(cover) {
    const held=await material(call);
    if(!held) throw Error('缺少遮挡用建筑块。');
    await call('fish.equip',{slot:held.slot,hotbarSlot:7});
    await place(cover);
    placedCover = true;
  }
  target=await read();
  // If blast exposure is still high (> 0.22), try auto-placing a foot-level blast shield
  // between the player and the crystal, and/or stepping 1 block lower behind the obsidian rim.
  if (target.found && target.exposure > .22) {
    const cur = await call('player.getState');
    const px = Math.floor(cur.x), py = Math.floor(cur.y), pz = Math.floor(cur.z);
    const sx = Math.sign(Math.floor(target.x) - px);
    const sz = Math.sign(Math.floor(target.z) - pz);
    const shieldCandidates = [
      ...(sx && sz ? [{ x: px + sx, y: py, z: pz + sz }] : []),
      ...(sx ? [{ x: px + sx, y: py, z: pz }] : []),
      ...(sz ? [{ x: px, y: py, z: pz + sz }] : []),
    ];
    if (place && shieldCandidates.length) {
      const shieldProbe = (await call('fish.probeBlocks', { positions: shieldCandidates })).blocks || [];
      for (let i = 0; i < shieldCandidates.length; i++) {
        const cell = shieldProbe[i];
        if (cell?.loaded && cell.collision && !cell.fluid) { placedCover = true; break; }
        if (cell?.loaded && cell.air) {
          const held = await material(call);
          if (held) {
            try {
              await call('fish.equip', { slot: held.slot, hotbarSlot: 7 });
              await place(shieldCandidates[i]);
              placedCover = true;
              break;
            } catch {}
          }
        }
      }
      target = await read();
    }
    if (target.found && target.exposure > .22 && Math.round(cur.y) >= Math.floor(target.y) - 1 && lift >= 1) {
      const stepDown = await pillar({ direction: 'down', height: 1 }, { call, signal }).catch(() => null);
      if (stepDown?.advanced === 1) {
        lift = Math.max(0, lift - 1);
        target = await read();
      }
    }
  }
  const preStrikeState = await call('player.getState');
  // Judge by the predicted blast damage instead of a fixed exposure cut-off: vanilla crystal blast is
  // power 6, impact=(1-d/12)*exposure, damage=(impact²+impact)*42+1, cut 20% by Resistance I. Keep ≥6 HP.
  const strikeExposure = target.exposure;
  const predictedDamage = target.found ? crystalBlastDamage(target.exposure, target.distance) : Infinity;
  if(!target.found||predictedDamage>preStrikeState.health-6) return await bail({status:'interrupted',reason:'insufficient_blast_cover',exposure:target.exposure,predictedDamage:Math.round(predictedDamage*10)/10,health:preStrikeState.health,openedBar});
  const until=Date.now()+2200;
  let attacked=false;
  while(Date.now()<until) {
    const health=await call('player.getState');
    if(!health.onGround||health.health<15||health.dimension!==start.dimension) break;
    const hit=await call('fish.attack',{uuid});
    if(hit.attacked) {attacked=true;break;}
    await delay(160,undefined,{signal});
  }
  if(!attacked) return await bail({status:'interrupted',reason:'crystal_strike_not_confirmed',openedBar});
  await delay(450,undefined,{signal});
  let after=await call('player.getState');
  const scene=await query();
  const destroyed=after.dimension===start.dimension&&Math.hypot(after.x-target.x,after.y-target.y,after.z-target.z)<20&&!scene.entities.some(entity=>entity.uuid===uuid);
  const healthAfterBlast=after.health;
  // Always climb back down after the blast: a pillar top is where the dragon knocks the player into a lethal fall.
  const descent=after.health>0?await comeDown():undefined;
  after=await call('player.getState');
  return {status:destroyed&&after.health>0?'succeeded':'interrupted',reason:destroyed?'crystal_removed':'crystal_not_confirmed',destroyed,healthBefore:start.health,healthAfterBlast,healthAfter:after.health,predictedDamage:Math.round(predictedDamage*10)/10,position:{x:after.x,y:after.y,z:after.z},onGround:after.onGround,openedBar,climb,descent,exposure:strikeExposure,placedCover,
    ...(lift?{warning:`仍在柱顶高处（还差${lift}格没下）：先原地回血，再 pillar({direction:'down',height:${lift}}) 下柱，不要直接 travel_to 走开。`}:{})};
}

// Wall in the arrival spot on the End's floating obsidian platform (feet and head level, three sides), leaving
// the side toward the main island open. Uses end stone first, which the dragon cannot smash.
export async function arrivalShelter({call,signal}) {
  let state=await call('player.getState');
  const until=Date.now()+3000;
  while(Date.now()<until&&!state.onGround){await delay(100,undefined,{signal});state=await call('player.getState');}
  if(state.dimension!=='minecraft:the_end') return {placed:0,reason:'not_in_end'};
  const x=Math.floor(state.x), y=Math.round(state.y), z=Math.floor(state.z);
  const toward=Math.abs(x)>=Math.abs(z)?[-Math.sign(x)||-1,0]:[0,-Math.sign(z)||-1];
  const sides=[[1,0],[-1,0],[0,1],[0,-1]].filter(([dx,dz])=>!(dx===toward[0]&&dz===toward[1]));
  const equip=async()=>{const held=await material(call);if(!held)return false;await call('fish.equip',{slot:held.slot,hotbarSlot:7});return true;};
  if(!await equip()) return {placed:0,reason:'no_building_blocks'};
  let placed=0;
  for(const level of [y,y+1]) {
    const cells=sides.map(([dx,dz])=>({x:x+dx,y:level,z:z+dz}));
    const found=(await call('fish.probeBlocks',{positions:cells})).blocks||[];
    for(let i=0;i<cells.length;i++) {
      if(!found[i]?.loaded||!found[i].air) continue;
      for(let attempt=0;attempt<2;attempt++) {
        try {await call('fish.placeBlock',{...cells[i],y:level-1,face:'up'});placed++;break;}
        catch(error) {signal?.throwIfAborted();if(!/not a block/i.test(String(error?.message))||!await equip())break;}
      }
    }
  }
  return {placed,openSide:toward[0]?(toward[0]<0?'west':'east'):(toward[1]<0?'north':'south'),note:'出生平台已三面围墙，只留朝主岛的一面；龙在附近时先在里面等它飞远再沿桥走。'};
}
