import {setTimeout as delay} from 'node:timers/promises';
import {pillar, arrivalShelter} from './end-build.mjs';
import {mineBlock} from './mining.mjs';

const obsidian = 'minecraft:obsidian';
const portal = 'minecraft:nether_portal';
const frameFillers = ['minecraft:cobblestone','minecraft:cobbled_deepslate','minecraft:stone','minecraft:andesite','minecraft:dirt','minecraft:granite','minecraft:diorite','minecraft:netherrack'];
const stacks = inventory => [...inventory.hotbar,...inventory.main];
const posKey = p => `${p.x},${p.y},${p.z}`;
const isSoftPlant = b => Boolean(b?.loaded && !b.air && !b.fluid && b.collision === false);
const isOpenOrSoft = b => Boolean(b?.loaded && !b.fluid && (b.air || b.collision === false));

function evaluatePortalSpot(x, y, z, axis, side, getBlock) {
  const point = (column, height) => ({x: x + (axis === 'x' ? column : 0), y: y + height, z: z + (axis === 'z' ? column : 0)});
  const frame = [];
  const interior = [];
  for (let height = 0; height <= 4; height++) for (let column = 0; column <= 3; column++) {
    const pos = point(column, height);
    const edge = column === 0 || column === 3;
    if (edge || height === 0 || height === 4) frame.push({pos, corner: edge && (height === 0 || height === 4), height});
    else interior.push(pos);
  }
  const floor = [0, 1, 2, 3].map(c => getBlock(point(c, -1)));
  if (floor.some(b => !b?.loaded || !b.fullSupport || b.fluid || b.falling)) {
    return {ok: false, reason: '门框下方需连续四格稳固地面。'};
  }
  const frameBlocks = frame.map(cell => getBlock(cell.pos));
  const interiorBlocks = interior.map(pos => getBlock(pos));
  if (interiorBlocks.every(b => b?.id === portal)) {
    return {ok: true, alreadyLit: true, x, y, z, axis, side, point, frame, interior, pending: [], softToClear: [], work: null};
  }
  if (interiorBlocks.some(b => !isOpenOrSoft(b))) {
    return {ok: false, reason: '门框内部需要两格宽、三格高的空地。'};
  }
  const pending = [];
  for (let i = 0; i < frame.length; i++) {
    const cell = frame[i];
    const b = frameBlocks[i];
    if (b?.id === obsidian || (cell.corner && b?.fullSupport && !b.fluid && !b.falling)) continue;
    if (!isOpenOrSoft(b)) return {ok: false, reason: '门框目标有不匹配方块，请先清理或另选位置。'};
    pending.push(cell);
  }
  const needsLift = pending.some(cell => cell.height >= 2);
  const work = {...point(1, 0)};
  if (axis === 'x') work.z += side * 2;
  else work.x += side * 2;
  const workCells = [-1, 0, 1, 2, 3, 4].map(dy => getBlock({...work, y: y + dy}));
  if (!workCells[0]?.fullSupport || workCells[0].fluid || workCells[0].falling || workCells.slice(1, needsLift ? 6 : 3).some(b => !isOpenOrSoft(b))) {
    return {ok: false, reason: '门框侧面两格处需要可站立的平地和脚手空间。'};
  }
  const softToClear = [
    ...frameBlocks.filter(isSoftPlant),
    ...interiorBlocks.filter(isSoftPlant),
    ...workCells.slice(1, needsLift ? 6 : 3).filter(isSoftPlant),
  ];
  return {ok: true, alreadyLit: false, x, y, z, axis, side, point, frame, interior, pending, softToClear, work, needsLift};
}

export async function buildNetherPortal(args, {call, place, mine = mineBlock, signal}) {
  if (![args.x,args.y,args.z].every(Number.isFinite) || !['x','z'].includes(args.axis)) throw Error('需要门框左下角坐标和水平轴 x 或 z。');
  const reqX = Math.floor(args.x), reqY = Math.floor(args.y), reqZ = Math.floor(args.z);
  const probe = async positions => {
    const out = [];
    for (let i = 0; i < positions.length; i += 64) {
      const res = await call('fish.probeBlocks', {positions: positions.slice(i, i + 64)});
      out.push(...(res.blocks || []));
    }
    return out;
  };
  const state = await call('player.getState');
  if (!state.onGround || state.inLava || state.health<=10 || !['minecraft:overworld','minecraft:the_nether'].includes(state.dimension)) throw Error('先在主世界或地狱的稳定地面站稳。');

  const cache = new Map();
  const loadPositions = async positions => {
    const missing = [];
    const seen = new Set();
    for (const p of positions) {
      const k = posKey(p);
      if (!cache.has(k) && !seen.has(k)) { seen.add(k); missing.push(p); }
    }
    if (missing.length) {
      for (const b of await probe(missing)) cache.set(posKey(b), b);
    }
  };
  const getBlock = p => cache.get(posKey(p));

  const tryExact = async (cx, cy, cz, caxis) => {
    const prefSide = caxis === 'x' ? (state.z < cz + .5 ? -1 : 1) : (state.x < cx + .5 ? -1 : 1);
    const needed = [];
    for (let h = -1; h <= 4; h++) {
      for (let c = 0; c <= 3; c++) needed.push({x: cx + (caxis === 'x' ? c : 0), y: cy + h, z: cz + (caxis === 'z' ? c : 0)});
      for (const s of [prefSide, -prefSide]) {
        const wx = cx + (caxis === 'x' ? 1 : s * 2);
        const wz = cz + (caxis === 'z' ? 1 : s * 2);
        needed.push({x: wx, y: cy + h, z: wz});
      }
    }
    await loadPositions(needed);
    let firstErr = null;
    for (const s of [prefSide, -prefSide]) {
      const ev = evaluatePortalSpot(cx, cy, cz, caxis, s, getBlock);
      if (ev.ok) return ev;
      if (!firstErr) firstErr = ev;
    }
    return firstErr;
  };

  let chosen = await tryExact(reqX, reqY, reqZ, args.axis);
  if (!chosen?.ok) {
    // Auto-search nearby clean 4x5 spot within +-5 blocks horizontally, +-1..2 vertically
    const box = [];
    for (let dx = -5; dx <= 8; dx++) {
      for (let dz = -5; dz <= 8; dz++) {
        for (let dy = -2; dy <= 6; dy++) {
          box.push({x: reqX + dx, y: reqY + dy, z: reqZ + dz});
        }
      }
    }
    await loadPositions(box);
    const axes = args.axis === 'x' ? ['x', 'z'] : ['z', 'x'];
    const candidates = [];
    for (let dx = -4; dx <= 4; dx++) {
      for (let dz = -4; dz <= 4; dz++) {
        for (let dy = -1; dy <= 2; dy++) {
          const cx = reqX + dx, cy = reqY + dy, cz = reqZ + dz;
          const dist = Math.hypot(cx - reqX, (cy - reqY) * 1.5, cz - reqZ);
          for (const caxis of axes) candidates.push({cx, cy, cz, caxis, dist});
        }
      }
    }
    candidates.sort((a, b) => a.dist - b.dist);
    for (const {cx, cy, cz, caxis} of candidates) {
      const prefSide = caxis === 'x' ? (state.z < cz + .5 ? -1 : 1) : (state.x < cx + .5 ? -1 : 1);
      for (const s of [prefSide, -prefSide]) {
        const ev = evaluatePortalSpot(cx, cy, cz, caxis, s, getBlock);
        if (ev.ok) { chosen = ev; break; }
      }
      if (chosen?.ok) break;
    }
  }
  if (!chosen?.ok) throw Error(chosen?.reason || '附近未找到连续四格稳固地面与宽4高5的建门空间。');

  const {x, y, z, axis, point, interior, pending, softToClear, work, needsLift} = chosen;
  if (chosen.alreadyLit) return {status:'succeeded',placed:0,entry:point(1,1),origin:{x,y,z,axis},alreadyLit:true};

  const inventory = stacks(await call('player.getInventory'));
  const count = item => inventory.filter(stack=>stack.id===item).reduce((total,stack)=>total+stack.count,0);
  const corners = pending.filter(cell=>cell.corner).length;
  const filler = frameFillers.find(item=>count(item)>=corners+(needsLift?3:0));
  if (count(obsidian)<pending.length-corners || ((corners||needsLift)&&!filler) || !count('minecraft:flint_and_steel')) throw Error('材料不足，需要剩余门框的普通黑曜石、转角和三格脚手用方块、打火石。');

  let placed = 0;
  let lifted = false;
  const equip = async item => {
    const stack = stacks(await call('player.getInventory')).find(entry=>entry.id===item);
    if (!stack) throw Error(`物品已用完：${item}`);
    await call('fish.equip',{slot:stack.slot,hotbarSlot:7});
  };
  try {
    await call('fish.navigate',{x:work.x+.5,y,z:work.z+.5,reach:.3});
    const approachUntil=Date.now()+12000;
    while (true) {
      const current=await call('player.getState');
      if(current.onGround&&Math.hypot(current.x-work.x-.5,current.y-y,current.z-work.z-.5)<.45) break;
      if(Date.now()>=approachUntil) return {status:'interrupted',reason:'work_position_not_reached',placed,origin:{x,y,z,axis}};
      await delay(150,undefined,{signal});
    }
    await call('fish.cancel');
    // Clear any short_grass / flowers / snow inside frame, interior, or work column
    for (const soft of softToClear) {
      try { await mine(call, {x: soft.x, y: soft.y, z: soft.z}, {signal}); } catch {}
    }
    const tryClearPlaceBlocker = async err => {
      const msg = String(err?.message || '');
      const m = msg.match(/first hit\s+([a-z0-9_:]+)\s*@\s*(-?\d+),\s*(-?\d+),\s*(-?\d+)/i);
      if (!m) return false;
      if (/obsidian|nether_portal|lava|water|bedrock|spawner|chest|furnace/i.test(m[1])) return false;
      const blocker = {x: Number(m[2]), y: Number(m[3]), z: Number(m[4])};
      const cur = await call('player.getState');
      if (blocker.x === Math.floor(cur.x) && blocker.z === Math.floor(cur.z) && blocker.y < Math.floor(cur.y)) return false;
      try {
        await mine(call, blocker, {signal});
        return true;
      } catch {
        return false;
      }
    };
    // Upper corners support the two top obsidian blocks.
    pending.sort((a,b)=>a.height-b.height || Number(b.corner)-Number(a.corner));
    for (const cell of pending) {
      signal?.throwIfAborted();
      const current = await call('player.getState');
      if (current.health<=10||current.health<state.health-2||current.inLava||current.dimension!==state.dimension) {
        return {status:'interrupted',reason:'player_danger',placed,origin:{x,y,z,axis}};
      }
      if(cell.height>=2&&!lifted){
        const lift=await pillar({direction:'up',height:3},{call,signal});
        if(lift.advanced!==3) return {status:'interrupted',reason:'scaffold_not_completed',placed,scaffold:lift,origin:{x,y,z,axis}};
        lifted=true;
      }
      const material = cell.corner?filler:obsidian;
      let receipt = null;
      let placeErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        await equip(material);
        try {
          receipt = await place(cell.pos);
          placeErr = null;
          break;
        } catch (err) {
          signal?.throwIfAborted();
          placeErr = err;
          if (attempt < 2 && await tryClearPlaceBlocker(err)) continue;
          break;
        }
      }
      if (placeErr) throw placeErr;
      if (receipt.block!==material) throw Error('放置后的方块与门框材料不符。');
      placed++;
    }
    if(lifted){
      const down=await pillar({direction:'down',height:3},{call,signal});
      if(down.advanced!==3) return {status:'interrupted',reason:'scaffold_descent_failed',placed,scaffold:down,origin:{x,y,z,axis}};
      lifted=false;
    }
    await equip('minecraft:flint_and_steel');
    let error;
    for (const column of [1,2]) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try { await call('fish.useBlock',{...point(column,0),face:'up'}); error=null; break; }
        catch (e) {
          signal?.throwIfAborted();
          error=e;
          if (attempt === 0 && await tryClearPlaceBlocker(e)) { await equip('minecraft:flint_and_steel'); continue; }
          break;
        }
      }
      if (!error) break;
    }
    if (error) throw error;
    for (let attempt=0;attempt<8;attempt++) {
      if ((await probe(interior)).every(block=>block.id===portal)) return {status:'succeeded',placed,entry:point(1,1),origin:{x,y,z,axis}};
      await delay(150,undefined,{signal});
    }
    return {status:'interrupted',reason:'portal_not_lit',placed,origin:{x,y,z,axis}};
  } catch(error) {
    signal?.throwIfAborted();
    return {status:'interrupted',reason:'frame_action_failed',placed,scaffoldStillUp:lifted,origin:{x,y,z,axis},message:error.message};
  } finally {await call('fish.cancel').catch(()=>{});}
}

export async function crossPortal({x,y,z}, {call,signal}) {
  if (![x,y,z].every(Number.isFinite)) throw Error('需要已观察到的传送门方块坐标。');
  const pos = {x:Math.floor(x),y:Math.floor(y),z:Math.floor(z)};
  const initial = await call('player.getState');
  const blocks = await call('fish.probeBlocks',{positions:[pos]});
  const portalId=blocks.blocks[0]?.id;
  if (![portal,'minecraft:end_portal'].includes(portalId)) throw Error('目标格不是已激活的传送门。');
  await call('screen.close');
  if(portalId==='minecraft:end_portal'&&initial.dimension==='minecraft:overworld') {
    const result=await jumpIntoEndPortal(pos,initial,{call,signal});
    // Three deaths (R12/R13/R14) came seconds after arriving on the floating obsidian platform: the dragon
    // knocks the player into the void. Wall in the arrival spot at once, leaving only the island side open.
    if(result.status==='succeeded'&&result.to==='minecraft:the_end') result.shelter=await arrivalShelter({call,signal}).catch(error=>({error:error.message}));
    return result;
  }
  if(portalId==='minecraft:end_portal'&&initial.dimension==='minecraft:the_end') {
    return jumpIntoEndExitPortal(pos,initial,{call,signal});
  }
  await call('fish.navigate',{x:pos.x+.5,y:pos.y,z:pos.z+.5,reach:.45});
  const until = Date.now()+22000;
  try {
    while (Date.now()<until) {
      const state = await call('player.getState');
      if (state.health<=8 || state.inLava) return {status:'interrupted',reason:'player_danger'};
      if (state.dimension!==initial.dimension) return {status:'succeeded',from:initial.dimension,to:state.dimension,arrival:{x:state.x,y:state.y,z:state.z}};
      await delay(250,undefined,{signal});
    }
    return {status:'interrupted',reason:'dimension_unchanged',message:'核对是否真的走进门内，或刚穿门尚有冷却。'};
  } finally { await call('fish.cancel').catch(()=>{}); }
}

const endFrame = 'minecraft:end_portal_frame';
const normals = {east:[1,0],west:[-1,0],south:[0,1],north:[0,-1]};
const hazardFloor = /lava|fire|magma|cactus|campfire/;

async function probeBatched(call, positions) {
  const out = [];
  for (let i = 0; i < positions.length; i += 64) {
    const chunk = positions.slice(i, i + 64);
    const res = await call('fish.probeBlocks', { positions: chunk });
    out.push(...(res.blocks || []));
  }
  return out;
}

function standFloorTier(floor) {
  if (!floor?.loaded || floor.fluid || floor.falling || hazardFloor.test(String(floor.id || ''))) return null;
  if (floor.fullSupport) return 0;
  if (floor.collision && /(?:_stairs|_slab)$/.test(String(floor.id || ''))) return 1;
  if (floor.id === endFrame) return 2;
  return null;
}

function isPassableBody(cell) {
  return Boolean(cell?.loaded && !cell.collision && !cell.fluid && !/fire|portal|lava/.test(String(cell.id || '')));
}

async function jumpIntoEndPortal(pos,initial,{call,signal}) {
  const probe = positions => probeBatched(call, positions);
  const offsets=[-2,-1,0,1,2];
  const surface=(await probe(offsets.flatMap(dx=>offsets.map(dz=>({x:pos.x+dx,y:pos.y,z:pos.z+dz}))))).filter(block=>block.id==='minecraft:end_portal');
  if(surface.length!==9) return {status:'interrupted',reason:'end_portal_surface_not_confirmed'};
  const center={x:Math.min(...surface.map(block=>block.x))+1.5,y:pos.y,z:Math.min(...surface.map(block=>block.z))+1.5};
  const receipt=state=>({status:'succeeded',from:initial.dimension,to:state.dimension,arrival:{x:state.x,y:state.y,z:state.z}});

  const leapIntoCenter = async () => {
    const start=await call('player.getState');
    if(start.dimension!==initial.dimension)return receipt(start);
    await call('control.stop').catch(()=>{});
    await call('control.lookAt',{x:center.x,y:pos.y+.3,z:center.z});
    await call('control.setInput',{forward:true,jump:true,sprint:false,sneak:false});
    const jumpUntil=Date.now()+2800;
    while(Date.now()<jumpUntil) {
      const state=await call('player.getState');
      if(state.dimension!==initial.dimension)return receipt(state);
      if(state.health<=8||state.inLava)return {status:'interrupted',reason:'player_danger'};
      if(Math.abs(state.x-center.x)<.85&&Math.abs(state.z-center.z)<.85&&Math.abs(state.y-pos.y)<=1.2)break;
      await call('control.lookAt',{x:center.x,y:pos.y+.3,z:center.z}).catch(()=>{});
      await delay(60,undefined,{signal});
    }
    await call('control.stop').catch(()=>{});
    const transferUntil=Date.now()+4500;
    while(Date.now()<transferUntil) {
      const state=await call('player.getState');
      if(state.dimension!==initial.dimension)return receipt(state);
      await delay(150,undefined,{signal});
    }
    return null;
  };

  // Candidate approaches: include standing directly ON any of the 12 frames (best!) plus outer walkway spots at dy=0/-1 (never dy=-2, which is too low to jump over the frame!).
  const outerCandidates = Object.values(normals).flatMap(([dx,dz])=>[0,-1].map(dy=>({
    stand:{x:Math.floor(center.x)+3*dx,y:pos.y+dy,z:Math.floor(center.z)+3*dz},
    edge:{x:Math.floor(center.x)+2*dx,y:pos.y,z:Math.floor(center.z)+2*dz},
    dy,
    onFrame:false,
  })));
  const frameCandidates = [-1,0,1].flatMap(offset=>[
    {x:Math.floor(center.x)+offset,y:pos.y,z:Math.floor(center.z)-2},
    {x:Math.floor(center.x)+offset,y:pos.y,z:Math.floor(center.z)+2},
    {x:Math.floor(center.x)-2,y:pos.y,z:Math.floor(center.z)+offset},
    {x:Math.floor(center.x)+2,y:pos.y,z:Math.floor(center.z)+offset},
  ]).map(edge=>({stand:{x:edge.x,y:pos.y+1,z:edge.z},edge,dy:0,onFrame:true}));
  const allCandidates = [...frameCandidates, ...outerCandidates];
  const surroundings = await probe(allCandidates.flatMap(({stand,edge})=>[{...stand,y:stand.y-1},stand,{...stand,y:stand.y+1},edge,{...edge,y:pos.y+1},{...edge,y:pos.y+2}]));
  const safeList = allCandidates.flatMap(({stand,dy,onFrame},index)=>{
    const [floor,feet,head,edge,over,above]=surroundings.slice(index*6,index*6+6);
    if(edge?.id!==endFrame||![feet,head,over,above].every(isPassableBody)) return [];
    if(!onFrame){
      const tier = standFloorTier(floor);
      if(tier===null||tier>1) return [];
    }
    const dist = Math.hypot((stand.x+.5)-initial.x,(stand.y)-initial.y,(stand.z+.5)-initial.z);
    const sideKey = Math.abs(edge.x - Math.floor(center.x)) >= Math.abs(edge.z - Math.floor(center.z))
      ? (edge.x > center.x ? 'east' : 'west')
      : (edge.z > center.z ? 'south' : 'north');
    return [{x:stand.x+.5,y:stand.y,z:stand.z+.5,dy,onFrame,dist,sideKey}];
  }).sort((a,b)=>Math.abs(a.y-initial.y)-Math.abs(b.y-initial.y)||(a.onFrame===b.onFrame?0:a.onFrame?-1:1)||Math.abs(a.dy)-Math.abs(b.dy)||a.dist-b.dist);

  // Pick one best approach per cardinal side first so we never waste all 4 attempts on one blocked side.
  const orderedSafe = [];
  const seenSides = new Set();
  for (const s of safeList) {
    if (!seenSides.has(s.sideKey)) { seenSides.add(s.sideKey); orderedSafe.push(s); }
  }
  for (const s of safeList) {
    if (!orderedSafe.includes(s)) orderedSafe.push(s);
  }

  try {
    // Fast path: if the player is already standing on/above the frame rim or adjacent corner within 4.5 blocks horizontally, leap straight in!
    const hDistInit = Math.hypot(initial.x-center.x, initial.z-center.z);
    if (hDistInit <= 4.5 && initial.y >= pos.y - 0.1 && initial.y <= pos.y + 3.0) {
      const quick = await leapIntoCenter();
      if (quick) return quick;
    }
    if(!orderedSafe.length)return {status:'interrupted',reason:'no_safe_jump_approach'};
    let reachedAny = false;
    for (const safe of orderedSafe.slice(0, 4)) {
      await call('fish.navigate',{x:safe.x,y:safe.y,z:safe.z,reach:.45,allowBreak:false});
      const nearUntil=Date.now()+7000;
      let arrived=false;
      while(Date.now()<nearUntil) {
        const state=await call('player.getState');
        if(state.dimension!==initial.dimension)return receipt(state);
        if(state.health<=8||state.inLava)return {status:'interrupted',reason:'player_danger'};
        const yMatch = safe.onFrame
          ? (state.y >= pos.y + 0.5 && state.y <= pos.y + 1.45)
          : (Math.abs(state.y - safe.y) <= 0.65);
        if(state.onGround&&Math.hypot(state.x-safe.x,state.z-safe.z)<.65&&yMatch){arrived=true;break;}
        await delay(120,undefined,{signal});
      }
      await call('fish.cancel').catch(()=>{});
      if(!arrived) continue;
      reachedAny = true;
      const res = await leapIntoCenter();
      if (res) return res;
    }
    return {status:'interrupted',reason:reachedAny?'end_portal_dimension_unchanged':'jump_position_unreachable'};
  } finally {
    await call('control.stop').catch(()=>{});
    await call('fish.cancel').catch(()=>{});
  }
}

async function jumpIntoEndExitPortal(pos,initial,{call,signal}) {
  const target={x:pos.x+.5,y:pos.y,z:pos.z+.5};
  const receipt=state=>({status:'succeeded',from:initial.dimension,to:state.dimension,arrival:{x:state.x,y:state.y,z:state.z}});
  try {
    if(Math.hypot(initial.x-target.x,initial.z-target.z)>4.2) {
      await call('fish.navigate',{x:target.x,y:target.y+1,z:target.z,reach:3.5});
      const nearUntil=Date.now()+10000;
      while(Date.now()<nearUntil) {
        const state=await call('player.getState');
        if(state.dimension!==initial.dimension)return receipt(state);
        if(state.health<=8||state.inLava)return {status:'interrupted',reason:'player_danger'};
        if(Math.hypot(state.x-target.x,state.z-target.z)<=4.2)break;
        await delay(150,undefined,{signal});
      }
      await call('fish.cancel').catch(()=>{});
    }
    const start=await call('player.getState');
    if(start.dimension!==initial.dimension)return receipt(start);
    // Baritone refuses to pathfind onto minecraft:end_portal; hop the 1-block bedrock rim directly via keys,
    // and keep walking until the player's feet actually enter the portal cell (not stopping 0.7 blocks outside or 1 block above on the rim).
    await call('control.lookAt',{x:target.x,y:target.y+.2,z:target.z});
    const jumpUntil=Date.now()+4200;
    while(Date.now()<jumpUntil) {
      const state=await call('player.getState');
      if(state.dimension!==initial.dimension)return receipt(state);
      if(state.health<=8||state.inLava)return {status:'interrupted',reason:'player_danger'};
      const hDist = Math.hypot(state.x-target.x, state.z-target.z);
      const inPortalCell = Math.floor(state.x)===pos.x && Math.floor(state.z)===pos.z && Math.abs(state.y-pos.y)<=0.35 && hDist<0.32;
      if(inPortalCell)break;
      // Only hold jump while outside the bowl rim; once level/inside near the portal block, walk straight into it without hopping over.
      const needJump = hDist > 1.35 || state.y < pos.y - 0.1;
      await call('control.lookAt',{x:target.x,y:target.y+.2,z:target.z}).catch(()=>{});
      await call('control.setInput',{forward:true,jump:needJump,sprint:false,sneak:false});
      await delay(80,undefined,{signal});
    }
    await call('control.stop').catch(()=>{});
    const transferUntil=Date.now()+8000;
    while(Date.now()<transferUntil) {
      // Dismiss the End poem / credits screen if the first victory triggers WinScreen before respawning in Overworld.
      await call('screen.close').catch(()=>{});
      const state=await call('player.getState');
      if(state.dimension!==initial.dimension)return receipt(state);
      // If still slightly outside the portal block center, nudge straight into it.
      if(Math.hypot(state.x-target.x, state.z-target.z) > 0.35) {
        await call('control.lookAt',{x:target.x,y:target.y+.2,z:target.z}).catch(()=>{});
        await call('control.setInput',{forward:true,jump:false,sprint:false,sneak:false}).catch(()=>{});
        await delay(220,undefined,{signal});
        await call('control.stop').catch(()=>{});
      } else {
        await delay(250,undefined,{signal});
      }
    }
    return {status:'interrupted',reason:'end_portal_dimension_unchanged'};
  } finally {
    await call('control.stop').catch(()=>{});
    await call('fish.cancel').catch(()=>{});
  }
}

const ringCornerFillers = [
  'minecraft:cobblestone', 'minecraft:cobbled_deepslate', 'minecraft:stone',
  'minecraft:stone_bricks', 'minecraft:dirt', 'minecraft:andesite',
  'minecraft:diorite', 'minecraft:granite', 'minecraft:netherrack',
  'minecraft:oak_planks', 'minecraft:spruce_planks', 'minecraft:end_stone',
];

function isSolidStandable(b) {
  return Boolean(b?.loaded && !b.fluid && !b.falling && !hazardFloor.test(String(b.id || '')) && (b.fullSupport || b.collision));
}

async function clearSneak(call, signal) {
  await call('control.stop').catch(() => {});
  await call('control.setInput', { sneak: false }).catch(() => {});
  const until = Date.now() + 450;
  while (Date.now() < until) {
    const st = await call('player.getState');
    if (!st.sneaking) break;
    await delay(80, undefined, { signal });
  }
}

async function breakPortalRoomSpawners(spawners, roomMap, { call, signal }) {
  let broken = 0;
  const cellAt = (bx, by, bz) => roomMap.get(`${bx},${by},${bz}`);
  for (const sp of spawners) {
    const spPos = { x: sp.x, y: sp.y, z: sp.z };
    const stillThere = async () => {
      const [b] = await probeBatched(call, [spPos]);
      return b?.id === 'minecraft:spawner';
    };
    if (!(await stillThere())) continue;

    // Collect safe standing cells right next to the spawner (prefer clear LOS & staircase/floor).
    const cur = await call('player.getState');
    const standSpots = [];
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        for (let dy = -1; dy <= 1; dy++) {
          const sx = spPos.x + dx, sy = spPos.y + dy, sz = spPos.z + dz;
          if (sx === spPos.x && sz === spPos.z) continue;
          const floor = cellAt(sx, sy - 1, sz);
          if (standFloorTier(floor) === null) continue;
          if (!isPassableBody(cellAt(sx, sy, sz)) || !isPassableBody(cellAt(sx, sy + 1, sz))) continue;
          const eyeDist = Math.hypot((sx + 0.5) - (spPos.x + 0.5), (sy + 1.62) - (spPos.y + 0.5), (sz + 0.5) - (spPos.z + 0.5));
          if (eyeDist > 3.8) continue;
          const moveDist = Math.hypot((sx + 0.5) - cur.x, sy - cur.y, (sz + 0.5) - cur.z);
          standSpots.push({ x: sx, y: sy, z: sz, eyeDist, moveDist, dyPenalty: Math.abs(dy) });
        }
      }
    }
    standSpots.sort((a, b) => a.eyeDist - b.eyeDist || a.dyPenalty - b.dyPenalty || a.moveDist - b.moveDist);

    // Attempt 0: let Baritone pathfind directly within 2.8 blocks of the spawner itself;
    // subsequent attempts try explicit nearby staircase/floor spots.
    const navTargets = [
      { x: spPos.x + 0.5, y: spPos.y, z: spPos.z + 0.5, reach: 2.6, timeoutMs: 11000 },
      ...standSpots.slice(0, 2).map(s => ({ x: s.x + 0.5, y: s.y, z: s.z + 0.5, reach: 1.0, timeoutMs: 8000 })),
    ];

    for (let attempt = 0; attempt < navTargets.length; attempt++) {
      signal?.throwIfAborted();
      const st = await call('player.getState');
      if (st.inLava || st.health <= 10) break;
      const distNow = Math.hypot(st.x - (spPos.x + 0.5), (st.y + 1.62) - (spPos.y + 0.5), st.z - (spPos.z + 0.5));
      if (distNow > 3.9 || attempt > 0) {
        const nav = navTargets[attempt];
        await call('fish.navigate', { x: nav.x, y: nav.y, z: nav.z, reach: nav.reach, allowBreak: false }).catch(() => {});
        const navUntil = Date.now() + nav.timeoutMs;
        while (Date.now() < navUntil) {
          const s = await call('player.getState');
          if (s.inLava || s.health <= 10) break;
          const d = Math.hypot(s.x - (spPos.x + 0.5), (s.y + 1.62) - (spPos.y + 0.5), s.z - (spPos.z + 0.5));
          const toSpot = Math.hypot(s.x - nav.x, s.z - nav.z);
          if (attempt === 0 ? d <= 3.3 : (d <= 3.9 && toSpot <= 1.2)) break;
          await delay(120, undefined, { signal });
        }
        await call('fish.cancel').catch(() => {});
      }
      const st2 = await call('player.getState');
      if (st2.inLava || st2.health <= 10) break;
      if (Math.hypot(st2.x - (spPos.x + 0.5), (st2.y + 1.62) - (spPos.y + 0.5), st2.z - (spPos.z + 0.5)) <= 4.35) {
        try {
          await mineBlock(call, spPos, { signal });
        } catch (err) {
          signal?.throwIfAborted();
        }
      }
      if (!(await stillThere())) {
        broken++;
        roomMap.set(`${spPos.x},${spPos.y},${spPos.z}`, { ...sp, id: 'minecraft:air', air: true, collision: false, fullSupport: false });
        break;
      }
    }
  }
  return broken;
}

export async function activateEndPortal({x,y,z}, {call,signal,place}) {
  if (![x,y,z].every(Number.isFinite)) throw Error('需要实际门框或门框中心的坐标。');
  const anchor = {x:Math.floor(x),y:Math.floor(y),z:Math.floor(z)};
  const probe = positions => probeBatched(call, positions);
  const [sample] = await probe([anchor]);
  const normal = sample.id===endFrame?normals[sample.facing]:null;
  const centers = normal?[-1,0,1].map(offset=>({x:anchor.x+2*normal[0]+offset*normal[1],y:anchor.y,z:anchor.z+2*normal[1]-offset*normal[0]})):[anchor];
  let ring, center;
  for (const point of centers) {
    const candidates = [-1,0,1].flatMap(offset=>[
      {x:point.x+offset,y:point.y,z:point.z-2,facing:'south'},
      {x:point.x+offset,y:point.y,z:point.z+2,facing:'north'},
      {x:point.x-2,y:point.y,z:point.z+offset,facing:'east'},
      {x:point.x+2,y:point.y,z:point.z+offset,facing:'west'},
    ]);
    const state = await probe(candidates);
    if(state.every((block,index)=>block.id===endFrame&&block.facing===candidates[index].facing)) {ring=state;center=point;break;}
  }
  if (!ring) throw Error('附近没有确认到完整、朝内的12格末地门框。');
  const pending = ring.filter(frame=>!frame.hasEye);
  const eye = 'minecraft:ender_eye';
  if (pending.length === 0) {
    const cells = await probe([-1,0,1].flatMap(dx=>[-1,0,1].map(dz=>({x:center.x+dx,y:center.y,z:center.z+dz}))));
    if (cells.every(block=>block.id==='minecraft:end_portal')) return {status:'succeeded',inserted:0,entry:center};
  }
  if(stacks(await call('player.getInventory')).filter(stack=>stack.id===eye).reduce((total,stack)=>total+stack.count,0)<pending.length) throw Error(`门框仍缺${pending.length}颗末影之眼。`);

  // Scan the full portal room (radius 6 covers the staircase silverfish spawner at distance 4-5).
  const roomCoords = [];
  for (let ox = -6; ox <= 6; ox++) {
    for (let oz = -6; oz <= 6; oz++) {
      for (let dy = -3; dy <= 3; dy++) {
        roomCoords.push({ x: center.x + ox, y: center.y + dy, z: center.z + oz });
      }
    }
  }
  const roomMap = new Map();
  const spawners = [];
  for (const block of await probe(roomCoords)) {
    roomMap.set(`${block.x},${block.y},${block.z}`, block);
    if (block.id === 'minecraft:spawner') spawners.push(block);
  }
  const cellAt = (bx, by, bz) => roomMap.get(`${bx},${by},${bz}`);

  let spawnersBroken = 0;
  let inserted = 0;
  try {
    await call('screen.close');
    // 1. Always break the stronghold silverfish spawner first before touching frames.
    if (spawners.length) {
      spawnersBroken = await breakPortalRoomSpawners(spawners, roomMap, { call, signal });
    }
    // Best-effort: quickly swat lingering silverfish within melee reach so they cannot knock the player into lava.
    const swatUntil = Date.now() + 7500;
    const invNow = stacks(await call('player.getInventory'));
    const sword = ['minecraft:netherite_sword', 'minecraft:diamond_sword', 'minecraft:iron_sword', 'minecraft:stone_sword']
      .map(id => invNow.find(s => s.id === id))
      .find(Boolean);
    let swatEmptyTicks = 0;
    while (Date.now() < swatUntil) {
      signal?.throwIfAborted();
      const st = await call('player.getState');
      if (st.inLava || st.health <= 8) break;
      const nearby = ((await call('perception.entities', { radius: 6, kinds: [] }).catch(() => ({ entities: [] }))).entities || [])
        .filter(e => e.type === 'minecraft:silverfish' && Number.isFinite(e.distance))
        .sort((a, b) => a.distance - b.distance);
      const melee = nearby.find(e => e.distance <= 3.8);
      if (!melee) {
        if (!nearby.length || ++swatEmptyTicks >= 2) break;
        await delay(350, undefined, { signal });
        continue;
      }
      swatEmptyTicks = 0;
      if (sword) await call('fish.equip', { slot: sword.slot, hotbarSlot: 0 }).catch(() => {});
      await call('control.lookAt', { x: melee.x, y: (melee.y ?? st.y) + 0.25, z: melee.z }).catch(() => {});
      await call('interact.attackEntity', { uuid: melee.uuid }).catch(() => {});
      await delay(500, undefined, { signal });
    }

    const remaining = [...pending];
    let eyeEquipped = false;
    const ensureEyeEquipped = async () => {
      if (eyeEquipped) {
        const curInv = stacks(await call('player.getInventory'));
        if (curInv.some(item => item.id === eye && item.slot === 7)) return true;
      }
      const stack = stacks(await call('player.getInventory')).find(item => item.id === eye);
      if (!stack) return false;
      await call('fish.equip', { slot: stack.slot, hotbarSlot: 7 });
      eyeEquipped = true;
      return true;
    };

    // Sweep-insert every pending frame within interaction reach from the current standing spot,
    // clicking all reachable frames in a tight burst and batch-verifying once.
    // Note: vanilla allows inserting ender_eye into end_portal_frame while sneaking (ender_eye is not a BlockItem),
    // so when keepSneak is true we NEVER release sneak on top of the lava-rimmed frame ring!
    const sweepInsertReachable = async ({ maxReach = 3.9, keepSneak = false } = {}) => {
      for (let pass = 0; pass < 2 && remaining.length > 0; pass++) {
        const self = await call('player.getState');
        if (self.dimension !== 'minecraft:overworld' || self.health <= 10 || self.inLava) {
          return { danger: true };
        }
        const px = Math.floor(self.x), pz = Math.floor(self.z);
        const reachable = remaining
          .map(frame => {
            const eyeDist = Math.hypot(self.x - (frame.x + 0.5), (self.y + 1.62) - (frame.y + 0.5), self.z - (frame.z + 0.5));
            const underfoot = (frame.x === px && frame.z === pz) ? 1 : 0;
            return { frame, eyeDist, underfoot };
          })
          .filter(x => x.eyeDist <= maxReach)
          .sort((a, b) => a.underfoot - b.underfoot || a.eyeDist - b.eyeDist);
        if (!reachable.length) break;
        if (!keepSneak && self.sneaking) await clearSneak(call, signal);
        const attempted = [];
        for (const { frame } of reachable) {
          if (!(await ensureEyeEquipped())) return { exhausted: true };
          const target = { x: frame.x, y: frame.y, z: frame.z };
          try {
            await call('fish.useBlock', target);
            attempted.push(frame);
          } catch (useErr) {
            signal?.throwIfAborted();
          }
        }
        if (!attempted.length) break;
        let newlyConfirmed = 0;
        for (let check = 0; check < 4 && attempted.length > 0; check++) {
          if (check > 0) await delay(90, undefined, { signal });
          const states = await probe(attempted.map(f => ({ x: f.x, y: f.y, z: f.z })));
          for (let i = attempted.length - 1; i >= 0; i--) {
            if (states[i]?.hasEye) {
              const f = attempted[i];
              const rIdx = remaining.findIndex(r => r.x === f.x && r.z === f.z);
              if (rIdx >= 0) {
                remaining.splice(rIdx, 1);
                inserted++;
                newlyConfirmed++;
              }
              attempted.splice(i, 1);
            }
          }
        }
        if (newlyConfirmed === 0) break;
      }
      return { ok: true };
    };

    // 2. Build clockwise 16-node perimeter ring on top of the 5x5 portal frame (12 frames + 4 corners).
    const ringNodes = [
      { ox: -1, oz: -2, isCorner: false }, { ox: 0, oz: -2, isCorner: false }, { ox: 1, oz: -2, isCorner: false },
      { ox: 2, oz: -2, isCorner: true },
      { ox: 2, oz: -1, isCorner: false }, { ox: 2, oz: 0, isCorner: false }, { ox: 2, oz: 1, isCorner: false },
      { ox: 2, oz: 2, isCorner: true },
      { ox: 1, oz: 2, isCorner: false }, { ox: 0, oz: 2, isCorner: false }, { ox: -1, oz: 2, isCorner: false },
      { ox: -2, oz: 2, isCorner: true },
      { ox: -2, oz: 1, isCorner: false }, { ox: -2, oz: 0, isCorner: false }, { ox: -2, oz: -1, isCorner: false },
      { ox: -2, oz: -2, isCorner: true },
    ].map((n, idx) => ({ ...n, idx, x: center.x + n.ox, y: center.y, z: center.z + n.oz }));

    const nodeHeadroomClear = (node) =>
      isPassableBody(cellAt(node.x, center.y + 1, node.z)) &&
      isPassableBody(cellAt(node.x, center.y + 2, node.z));
    const onRingNode = (st, node) =>
      st.onGround &&
      Math.hypot(st.x - (node.x + 0.5), st.z - (node.z + 0.5)) < 0.65 &&
      st.y >= center.y + 0.5 && st.y <= center.y + 1.45;

    const findPlayerRingIdx = (st) => {
      if (st.y < center.y + 0.45 || st.y > center.y + 1.55) return -1;
      let best = -1, bestD = 0.85;
      for (const n of ringNodes) {
        const d = Math.hypot(st.x - (n.x + 0.5), st.z - (n.z + 0.5));
        if (d < bestD) { bestD = d; best = n.idx; }
      }
      return best;
    };

    const navigateToRingNode = async (node, timeoutMs = 7000) => {
      const target = { x: node.x + 0.5, y: center.y + 1, z: node.z + 0.5 };
      await call('fish.navigate', { ...target, reach: 0.45, allowBreak: false });
      const until = Date.now() + timeoutMs;
      while (Date.now() < until) {
        const st = await call('player.getState');
        if (st.inLava || st.health <= 10) { await call('fish.cancel').catch(() => {}); return { danger: true }; }
        if (onRingNode(st, node)) { await call('fish.cancel').catch(() => {}); return { arrived: true }; }
        await delay(110, undefined, { signal });
      }
      await call('fish.cancel').catch(() => {});
      return { arrived: false };
    };

    const ensureCornerBridge = async (cornerNode, standingNode) => {
      const curBlock = cellAt(cornerNode.x, center.y, cornerNode.z);
      if (isSolidStandable(curBlock)) return true;
      const inv = stacks(await call('player.getInventory'));
      const fillerStack = ringCornerFillers.map(id => inv.find(s => s.id === id && s.count > 0)).find(Boolean);
      if (!fillerStack) return false;
      // Preferred: aim directly at the clear side face of the adjacent portal frame on the OTHER side of the corner
      // while staying crouched on standingNode (no sneak release!).
      const adjFaces = [
        { dx: -1, dz: 0, face: 'east' },
        { dx: 1, dz: 0, face: 'west' },
        { dx: 0, dz: -1, face: 'south' },
        { dx: 0, dz: 1, face: 'north' },
      ];
      const supportCandidates = adjFaces
        .map(({ dx, dz, face }) => ({ x: cornerNode.x + dx, y: center.y, z: cornerNode.z + dz, face }))
        .filter(s => isSolidStandable(cellAt(s.x, s.y, s.z)))
        .sort((a, b) => {
          const aSelf = standingNode && a.x === standingNode.x && a.z === standingNode.z ? 1 : 0;
          const bSelf = standingNode && b.x === standingNode.x && b.z === standingNode.z ? 1 : 0;
          return aSelf - bSelf;
        });
      if (supportCandidates.length) {
        try {
          await call('fish.equip', { slot: fillerStack.slot, hotbarSlot: 6 });
          eyeEquipped = false;
          await call('control.setInput', { forward: false, back: false, left: false, right: false, jump: false, sneak: true, sprint: false });
          await delay(80, undefined, { signal });
          for (const sup of supportCandidates) {
            try {
              await call('interact.placeBlock', sup);
              await delay(160, undefined, { signal });
              const [placed] = await probe([{ x: cornerNode.x, y: center.y, z: cornerNode.z }]);
              if (isSolidStandable(placed)) {
                roomMap.set(`${cornerNode.x},${center.y},${cornerNode.z}`, placed);
                return true;
              }
            } catch (err) {
              signal?.throwIfAborted();
            }
          }
        } catch (err) {
          signal?.throwIfAborted();
        }
      }
      if (typeof place !== 'function') return false;
      try {
        await place({ x: cornerNode.x, y: center.y, z: cornerNode.z, item: fillerStack.id });
        eyeEquipped = false;
        await call('control.setInput', { forward: false, back: false, left: false, right: false, jump: false, sneak: true, sprint: false }).catch(() => {});
        const [placed] = await probe([{ x: cornerNode.x, y: center.y, z: cornerNode.z }]);
        if (isSolidStandable(placed)) {
          roomMap.set(`${cornerNode.x},${center.y},${cornerNode.z}`, placed);
          return true;
        }
      } catch (err) {
        signal?.throwIfAborted();
      }
      return false;
    };

    const sneakStepToAdjacentNode = async (nextNode) => {
      const before = await call('player.getState');
      const tx = nextNode.x + 0.5, tz = nextNode.z + 0.5;
      let moved = false;
      try {
        await call('control.lookAt', { x: tx, y: center.y + 1.35, z: tz });
        await call('control.setInput', { forward: true, back: false, left: false, right: false, jump: false, sneak: true, sprint: false });
        const started = Date.now();
        const until = started + 2600;
        while (Date.now() < until) {
          const st = await call('player.getState');
          if (st.inLava || st.health <= 10) return { danger: true };
          if (Math.hypot(st.x - before.x, st.z - before.z) > 0.08) moved = true;
          if (Math.hypot(st.x - tx, st.z - tz) < 0.48 && st.y >= center.y + 0.5) {
            return { arrived: true };
          }
          // In mocked/no-physics environments (player didn't move at all), fall back to navigate quickly.
          if (!moved && Date.now() - started >= 320) break;
          await call('control.lookAt', { x: tx, y: center.y + 1.35, z: tz }).catch(() => {});
          await delay(70, undefined, { signal });
        }
      } finally {
        // Hold crouch in place instead of releasing sneak on the lava-rimmed frame!
        await call('control.setInput', { forward: false, back: false, left: false, right: false, jump: false, sneak: true, sprint: false }).catch(() => {});
      }
      if (!moved) return navigateToRingNode(nextNode, 3200);
      const after = await call('player.getState');
      return { arrived: Math.hypot(after.x - tx, after.z - tz) < 0.65 && after.y >= center.y + 0.5 };
    };

    // Quick sweep from starting spot first
    const initSweep = await sweepInsertReachable();
    if (initSweep.danger) return { status: 'interrupted', reason: 'player_danger', inserted, spawnersBroken };
    if (initSweep.exhausted) return { status: 'interrupted', reason: 'eyes_exhausted', inserted, spawnersBroken };

    // Step onto the frame ring and walk around it until all 12 eyes are placed!
    if (remaining.length > 0) {
      let self = await call('player.getState');
      let curIdx = findPlayerRingIdx(self);
      if (curIdx < 0) {
        const entryCandidates = ringNodes
          .filter(n => !n.isCorner && nodeHeadroomClear(n))
          .map(n => {
            // Prefer frames adjacent to a solid walkway/stairs on the outside (the portal entrance edge).
            const adjSolid = [[1,0],[-1,0],[0,1],[0,-1]].some(([dx,dz]) => {
              if (Math.abs(n.ox + dx) <= 1 && Math.abs(n.oz + dz) <= 1) return false;
              return standFloorTier(cellAt(n.x + dx, center.y, n.z + dz)) !== null ||
                standFloorTier(cellAt(n.x + dx, center.y - 1, n.z + dz)) !== null;
            }) ? 0 : 1;
            const d = Math.hypot((n.x + 0.5) - self.x, (center.y + 1) - self.y, (n.z + 0.5) - self.z);
            return { n, adjSolid, d };
          })
          .sort((a, b) => a.adjSolid - b.adjSolid || a.d - b.d);

        for (const { n } of entryCandidates.slice(0, 4)) {
          const nav = await navigateToRingNode(n, 7000);
          if (nav.danger) return { status: 'interrupted', reason: 'player_danger', inserted, spawnersBroken };
          if (nav.arrived) { curIdx = n.idx; break; }
        }
      }

      if (curIdx >= 0) {
        // Lock sneak immediately upon stepping onto the lava-rimmed portal frame ring!
        await call('control.setInput', { forward: false, back: false, left: false, right: false, jump: false, sneak: true, sprint: false }).catch(() => {});
        const firstOnRing = await sweepInsertReachable({ keepSneak: true });
        if (firstOnRing.danger) return { status: 'interrupted', reason: 'player_danger', inserted, spawnersBroken };
        if (firstOnRing.exhausted) return { status: 'interrupted', reason: 'eyes_exhausted', inserted, spawnersBroken };

        let walkDir = 1;
        let dirFlipped = false;
        for (let step = 0; step < 18 && remaining.length > 0; step++) {
          const stNow = await call('player.getState');
          const actualIdx = findPlayerRingIdx(stNow);
          if (actualIdx >= 0) curIdx = actualIdx;

          // Choose shortest ring direction toward any node that can reach a remaining frame
          if (step === 0) {
            const targetIndices = ringNodes
              .filter(n => !n.isCorner && remaining.some(f =>
                Math.hypot((n.x + 0.5) - (f.x + 0.5), (center.y + 0.8125 + 1.62) - (f.y + 0.5), (n.z + 0.5) - (f.z + 0.5)) <= 3.85 &&
                !(n.x === f.x && n.z === f.z)
              ))
              .map(n => n.idx);
            if (targetIndices.length) {
              const bestCw = Math.min(...targetIndices.map(t => (t - curIdx + 16) % 16));
              const bestCcw = Math.min(...targetIndices.map(t => (curIdx - t + 16) % 16));
              walkDir = bestCw <= bestCcw ? 1 : -1;
            }
          }

          const nextIdx = (curIdx + walkDir + 16) % 16;
          const nextNode = ringNodes[nextIdx];
          if (!nodeHeadroomClear(nextNode)) {
            if (!dirFlipped) { walkDir = -walkDir; dirFlipped = true; continue; }
            break;
          }

          let movedOk = false;
          if (nextNode.isCorner) {
            const bridged = await ensureCornerBridge(nextNode, ringNodes[curIdx]);
            if (bridged) {
              const res = await sneakStepToAdjacentNode(nextNode);
              if (res.danger) return { status: 'interrupted', reason: 'player_danger', inserted, spawnersBroken };
              movedOk = res.arrived;
              if (movedOk) curIdx = nextIdx;
            } else if (typeof place !== 'function') {
              // Mock/no-place fallback only: navigate past the corner
              const afterCornerIdx = (nextIdx + walkDir + 16) % 16;
              const afterNode = ringNodes[afterCornerIdx];
              const res = await navigateToRingNode(afterNode, 5500);
              if (res.danger) return { status: 'interrupted', reason: 'player_danger', inserted, spawnersBroken };
              movedOk = res.arrived;
              if (movedOk) curIdx = afterCornerIdx;
            }
          } else {
            const res = await sneakStepToAdjacentNode(nextNode);
            if (res.danger) return { status: 'interrupted', reason: 'player_danger', inserted, spawnersBroken };
            movedOk = res.arrived;
            if (movedOk) curIdx = nextIdx;
          }

          if (!movedOk) {
            if (!dirFlipped) { walkDir = -walkDir; dirFlipped = true; continue; }
            break;
          }

          const sw = await sweepInsertReachable({ keepSneak: true });
          if (sw.danger) return { status: 'interrupted', reason: 'player_danger', inserted, spawnersBroken };
          if (sw.exhausted) return { status: 'interrupted', reason: 'eyes_exhausted', inserted, spawnersBroken };
        }
      }
    }

    // 3. Fallback: if any frame still remains (e.g. obstructed ceiling over frame), use safe perimeter spots.
    if (remaining.length > 0) {
      const safeSpots = [];
      for (let ox = -4; ox <= 4; ox++) {
        for (let oz = -4; oz <= 4; oz++) {
          if (Math.abs(ox) <= 1 && Math.abs(oz) <= 1) continue;
          const sx = center.x + ox;
          const sz = center.z + oz;
          for (let dy = -2; dy <= 1; dy++) {
            const sy = center.y + dy;
            const floor = cellAt(sx, sy - 1, sz);
            const tier = standFloorTier(floor);
            if (tier === null) continue;
            if (!isPassableBody(cellAt(sx, sy, sz)) || !isPassableBody(cellAt(sx, sy + 1, sz))) continue;
            const nearLava = [[1,0],[-1,0],[0,1],[0,-1]].some(([nx,nz]) => {
              const b1 = cellAt(sx + nx, sy - 1, sz + nz);
              const b2 = cellAt(sx + nx, sy - 2, sz + nz);
              return /lava/.test(String(b1?.id || '')) || /lava/.test(String(b2?.id || ''));
            }) ? 1 : 0;
            safeSpots.push({ x: sx, y: sy, z: sz, tier, nearLava });
          }
        }
      }
      while (remaining.length > 0) {
        const self = await call('player.getState');
        if (self.dimension !== 'minecraft:overworld' || self.health <= 10 || self.inLava) {
          return { status: 'interrupted', reason: 'player_danger', inserted, spawnersBroken };
        }
        remaining.sort((a, b) => Math.hypot(a.x + 0.5 - self.x, a.z + 0.5 - self.z) - Math.hypot(b.x + 0.5 - self.x, b.z + 0.5 - self.z));
        const frame = remaining.shift();
        const target = { x: frame.x, y: frame.y, z: frame.z };
        const spotCandidates = safeSpots
          .map(spot => {
            const eyeDist = Math.hypot((spot.x + 0.5) - (frame.x + 0.5), (spot.y + 1.62) - (frame.y + 0.5), (spot.z + 0.5) - (frame.z + 0.5));
            const sameColumn = (spot.x === frame.x && spot.z === frame.z) ? 1 : 0;
            const dy = spot.y - frame.y;
            const heightPenalty = dy === 0 ? 0 : dy === 1 ? 1 : dy === -1 ? 2 : 3;
            const closeEye = eyeDist <= 3.6 ? 0 : 1;
            const moveDist = Math.hypot((spot.x + 0.5) - self.x, spot.y - self.y, (spot.z + 0.5) - self.z);
            return { ...spot, eyeDist, sameColumn, heightPenalty, closeEye, moveDist };
          })
          .filter(spot => spot.eyeDist <= 4.25)
          .sort((a, b) =>
            a.sameColumn - b.sameColumn ||
            a.heightPenalty - b.heightPenalty ||
            a.tier - b.tier ||
            a.nearLava - b.nearLava ||
            a.closeEye - b.closeEye ||
            a.moveDist - b.moveDist ||
            a.eyeDist - b.eyeDist
          );
        if (!spotCandidates.length) return { status: 'interrupted', reason: 'no_safe_frame_position', inserted, spawnersBroken, frame: target };

        let confirmed = false;
        let lastReason = 'frame_unreachable';
        let lastMessage = '';
        for (const stand of spotCandidates.slice(0, 6)) {
          const curSelf = await call('player.getState');
          if (curSelf.dimension !== 'minecraft:overworld' || curSelf.health <= 10 || curSelf.inLava) {
            return { status: 'interrupted', reason: 'player_danger', inserted, spawnersBroken };
          }
          const at = { x: stand.x + 0.5, y: stand.y, z: stand.z + 0.5 };
          const reached = state => state.onGround && Math.hypot(state.x - at.x, state.z - at.z) < 0.75 && Math.abs(state.y - at.y) <= 0.65;
          if (!reached(curSelf)) {
            await call('fish.navigate', { ...at, reach: 0.65, allowBreak: false });
            const until = Date.now() + 6000;
            let arrived = false;
            while (Date.now() < until) {
              const current = await call('player.getState');
              if (current.inLava || current.health <= 10) return { status: 'interrupted', reason: 'player_danger', inserted, spawnersBroken };
              if (reached(current)) { arrived = true; break; }
              await delay(120, undefined, { signal });
            }
            await call('fish.cancel');
            if (!arrived) { lastReason = 'frame_unreachable'; continue; }
          }
          if (!(await ensureEyeEquipped())) return { status: 'interrupted', reason: 'eyes_exhausted', inserted, spawnersBroken };
          try {
            await call('fish.useBlock', target);
          } catch (useErr) {
            signal?.throwIfAborted();
            lastReason = 'frame_action_failed';
            lastMessage = useErr?.message || String(useErr);
            continue;
          }
          for (let i = 0; i < 7; i++) {
            if ((await probe([target]))[0]?.hasEye) { confirmed = true; break; }
            await delay(120, undefined, { signal });
          }
          if (confirmed) break;
          lastReason = 'eye_not_confirmed';
        }
        if (!confirmed) return { status: 'interrupted', reason: lastReason, inserted, spawnersBroken, frame: target, ...(lastMessage ? { message: lastMessage } : {}) };
        inserted++;
      }
    }

    const cells=await probe([-1,0,1].flatMap(dx=>[-1,0,1].map(dz=>({x:center.x+dx,y:center.y,z:center.z+dz}))));
    return cells.every(block=>block.id==='minecraft:end_portal')
      ? {status:'succeeded',inserted,spawnersBroken,entry:center}
      : {status:'interrupted',reason:'end_portal_not_confirmed',inserted,spawnersBroken};
  } catch(error) {
    signal?.throwIfAborted();
    return {status:'interrupted',reason:'frame_action_failed',inserted,spawnersBroken,message:error.message};
  } finally {
    await call('control.stop').catch(()=>{});
    await call('fish.cancel').catch(()=>{});
  }
}
