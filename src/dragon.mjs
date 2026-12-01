import {setTimeout as delay} from 'node:timers/promises';
import {chooseMeleeWeapon} from './combat.mjs';

// Dragon fight, verified live 2026-12-01 in a test world (200 -> 0 HP, no deaths, after all crystals were gone).
// Recipe from Tianying's recorded hand-played fight:
//  - while it flies: run a 22-block ring round the exit-portal fountain, sprint straight out of breath clouds,
//    eat when hungry and the dragon is far;
//  - only once it has fully perched (landing wings still fling): sprint straight into the bedrock bowl, swinging
//    round first if we are lined up with its neck (it turns its head toward a slow approacher); hop the rim
//    where it is a one-block wall;
//  - inside the bowl keep facing the head and hold forward against the outer edge (never jump there), swinging
//    on cooldown: the head is usually out of reach, so most hits land on the body/neck (vanilla: damage/4+1,
//    2.5 per iron-sword hit); after ~50 damage it takes off and we go back to the ring;
//  - at 10 HP or less, leave for the ring until regenerated to 16.

const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
const flat = (a,b) => Math.hypot(a.x-b.x,a.z-b.z);
const validCell = cell => cell?.loaded && !cell.fluid && !/portal|fire|cactus|magma/.test(cell.id);
const clearOfClouds = (point,clouds) => clouds.every(cloud=>Math.abs(point.y-cloud.y)>2||Math.hypot(point.x-cloud.x,point.z-cloud.z)>cloud.radius+.9);

const RING_RADIUS = 22; // Tianying's recorded fight waited 20-27 blocks out while the dragon flew
const RING_POINTS = 16;

// Highest standable feet level in a column (solid floor, two free cells above), scanning a ±6 window.
async function standY(call, x, z, aroundY) {
  const ys = Array.from({length:13},(_,i)=>aroundY+6-i);
  const {blocks} = await call('fish.probeBlocks',{positions:ys.flatMap(y=>[{x,y:y-1,z},{x,y,z},{x,y:y+1,z}])});
  for (let i=0;i<ys.length;i++) {
    const [floor,feet,head] = blocks.slice(i*3,i*3+3);
    if (floor?.loaded&&floor.fullSupport&&!floor.fluid&&validCell(feet)&&!feet.collision&&validCell(head)&&!head.collision) return ys[i];
  }
  return null;
}

export async function fightDragon({seconds=180,weapon='auto'}, {call,signal,eat}) {
  if (!Number.isInteger(seconds)||seconds<10||seconds>240) throw Error('一次打龙的时限为10–240秒。');
  const anchor = await call('player.getState');
  if (anchor.dimension!=='minecraft:the_end'||Math.hypot(anchor.x,anchor.z)>40) throw Error('请先到末地中央基岩台座附近（40格内）再调用。');
  await call('screen.close');
  const inventory = await call('player.getInventory');
  const selected = chooseMeleeWeapon(inventory,weapon);
  const equipWeapon = async()=>{const inv=await call('player.getInventory');const pick=chooseMeleeWeapon(inv,weapon);if(!pick.held)await call('fish.equip',{slot:pick.slot,hotbarSlot:7});};
  if (!selected.held) await call('fish.equip',{slot:selected.slot,hotbarSlot:7});
  const hasShield = /shield/.test(String(inventory?.offhand?.id||''));
  const sleep = ms=>delay(ms,undefined,{signal});
  const deadline = Date.now()+seconds*1000;
  const receipt = {attacks:0,perches:0,dragonDamage:0,meals:0,lowHealthExits:0,breathDodges:0,laps:0};

  // Fountain centre (the central bedrock pillar) and the ring waypoints, with real ground heights.
  const pillar = {x:0,z:0};
  const pillarC = {x:pillar.x+.5,z:pillar.z+.5}; // centre of the central bedrock column
  const bowlY = (await standY(call,1,0,62)) ?? 59; // bedrock bowl floor, used as a height reference
  const ring = [];
  for (let i=0;i<RING_POINTS;i++) {
    const a = i/RING_POINTS*Math.PI*2;
    const x = Math.round(Math.cos(a)*RING_RADIUS), z = Math.round(Math.sin(a)*RING_RADIUS);
    const y = await standY(call,x,z,bowlY+2);
    if (y!==null) ring.push({x:x+.5,y,z:z+.5});
  }
  if (ring.length<6) throw Error('基岩台座周围找不到足够的可跑地面，换到台座附近的平地再试。');

  let shieldUp=false, lastSwing=0, mode='', goal=null, goalAt=0, ringIndex=0, pressing=false, wasInBowl=false, inBowlPressing=false;
  let ringTarget=null, ringTargetAt=0, ringFallbackUntil=0, lastRingProgressAt=0, lastRingPos=null;
  const release = async()=>{inBowlPressing=false;if(pressing){await call('control.setInput',{forward:false}).catch(()=>{});await call('control.stop').catch(()=>{});pressing=false;}};
  // Keep camera pitched down (~30 deg below eye level) while running the ring or charging the fountain so we
  // do not accidentally lock eyes with Endermen on the island (3/3 ring deaths in R15 were Endermen).
  const lookDown = async (tx, tz, self) => {
    const dx = tx - self.x, dz = tz - self.z, d = Math.max(0.5, Math.hypot(dx, dz));
    const dist = Math.min(d, 5);
    await call('control.lookAt', {x: self.x + dx / d * dist, y: self.y - 2.2, z: self.z + dz / d * dist}).catch(() => {});
  };
  const raiseShield = async()=>{if(hasShield&&!shieldUp){await call('control.startUsing').catch(()=>{});shieldUp=true;}};
  const lowerShield = async()=>{if(shieldUp){await call('fish.stopUsing').catch(()=>{});shieldUp=false;}};
  const go = async (point,reach) => {
    if (goal&&distance(goal,point)<.3&&Date.now()-goalAt<3000) return;
    goal=point; goalAt=Date.now();
    await call('fish.navigate',{x:point.x,y:point.y,z:point.z,reach}).catch(()=>{});
  };
  const nextRingPoint = (self,clouds) => {
    // Keep running the same direction around the ring; skip waypoints under dragon breath.
    const nearest = ring.reduce((best,p,i)=>flat(p,self)<flat(ring[best],self)?i:best,0);
    for (let step=2;step<ring.length+2;step++) {
      const p = ring[(nearest+step)%ring.length];
      if (clearOfClouds(p,clouds)) {ringIndex=(nearest+step)%ring.length;return p;}
    }
    return ring[(nearest+2)%ring.length];
  };
  // Standable cells inside the bedrock bowl (floor one block below the island), probed once.
  const bowlCells=[];
  {
    const cand=[];
    for (let dx=-2;dx<=2;dx++) for (let dz=-2;dz<=2;dz++) if (dx||dz) cand.push({x:pillar.x+dx,z:pillar.z+dz});
    const positions=cand.flatMap(c=>[{x:c.x,y:bowlY-1,z:c.z},{x:c.x,y:bowlY,z:c.z},{x:c.x,y:bowlY+1,z:c.z}]);
    const blocks=[];
    for (let i=0;i<positions.length;i+=60) blocks.push(...(await call('fish.probeBlocks',{positions:positions.slice(i,i+60)})).blocks);
    cand.forEach((c,i)=>{
      const [floor,feet,head]=blocks.slice(i*3,i*3+3);
      if (floor?.loaded&&floor.fullSupport&&validCell(feet)&&!feet.collision&&validCell(head)&&!head.collision) bowlCells.push({x:c.x+.5,y:bowlY,z:c.z+.5});
    });
  }
  // Head side, one block out from the pillar neighbour: the bowl cell closest to the head.
  const strikeSpots = head => bowlCells.slice().sort((a,b)=>flat(a,head)-flat(b,head));

  let initialHealth, lowestDragon=Infinity, reason='time_limit', wasSitting=false, lowHealth=false, lastHealth=anchor.health;
  const hits=[]; // where we stood when we lost health: lets us see which positions get punished
  const r1=v=>Math.round(v*10)/10;
  try {
    while (Date.now()<deadline) {
      signal?.throwIfAborted();
      const self = await call('player.getState');
      if (self.health<=0||self.dimension!==anchor.dimension) {reason='player_died';break;}
      if (self.inLava||self.y<anchor.y-20) {reason='player_danger';break;}
      const dragon = await call('fish.dragonState');
      const clouds = dragon.clouds||[];
      if (self.health<lastHealth-1&&hits.length<6) hits.push({mode,hp:r1(self.health),me:[r1(self.x),r1(self.y),r1(self.z)],head:dragon.head?[r1(dragon.head.x),r1(dragon.head.y),r1(dragon.head.z)]:null,headDist:dragon.head?r1(distance({...self,y:self.y+1.62},dragon.head)):null,sitting:dragon.sitting,inCloud:!clearOfClouds(self,clouds)});
      const lastHealthSeen=lastHealth;
      lastHealth=self.health;
      if (!dragon.found) {reason='dragon_not_observed';break;}
      initialHealth ??= dragon.health;
      lowestDragon = Math.min(lowestDragon,dragon.health);
      receipt.dragonDamage = Math.max(0,Math.round(initialHealth-lowestDragon));
      if (dragon.dying||dragon.health<=0) {reason='dragon_death_observed';break;}
      // Only go in once it has actually perched: while landing its wings still hit and fling (live test: thrown ~30 blocks).
      const perched = dragon.sitting;
      if (dragon.sitting&&!wasSitting) receipt.perches++;
      wasSitting = dragon.sitting;
      if (lowHealth&&self.health>=16) lowHealth=false;
      // One head hit is ~8 HP: leave at ≤10 so a second hit cannot kill, come back once regenerated to 16.
      if (perched&&!lowHealth&&self.health<=10) {lowHealth=true;receipt.lowHealthExits++;}

      if (perched&&!lowHealth) {
        // Into the bowl, against the pillar on the head side.
        if (mode!=='bowl') {await lowerShield();mode='bowl';goal=null;}
        if (self.health<lastHealthSeen-1) receipt.hitsTaken=(receipt.hitsTaken||0)+1;
        if (!dragon.sitting&&dragon.head.y>bowlY+12) {await release();await go(nextRingPoint(self,clouds),1.5);await sleep(200);continue;}
        const inBowl = flat(self,pillarC)<=2.9&&Math.abs(self.y-bowlY)<.4;
        if (!inBowl) {
          if (flat(self,pillarC)>4.5) {
            // Recorded fight: sprint straight in as soon as it perches (in 5-8 s), never along the neck - the
            // perched dragon turns its head toward a slow approacher. If we are on the head's side, run the ring
            // round to the far side first.
            const hx=dragon.head.x-pillarC.x, hz=dragon.head.z-pillarC.z, hl=Math.max(.1,Math.hypot(hx,hz));
            const px=self.x-pillarC.x, pz=self.z-pillarC.z, pl=Math.max(.1,Math.hypot(px,pz));
            const cos=(hx*px+hz*pz)/(hl*pl);
            // Recorded entries came in up to ~60 deg off the head direction unharmed; only avoid lining up with the neck.
            if (cos>.7) {
              // Same side as the head: swing round the ring (away from the head) before going in.
              if (pressing) await release();
              const turn=(hx*pz-hz*px)>0?1:-1;
              const a=Math.atan2(pz,px)+turn*.9;
              const point={x:pillarC.x+Math.cos(a)*Math.max(12,pl),z:pillarC.z+Math.sin(a)*Math.max(12,pl)};
              const y=await standY(call,Math.floor(point.x),Math.floor(point.z),bowlY+2);
              await go({x:Math.floor(point.x)+.5,y:y??bowlY+1,z:Math.floor(point.z)+.5},2);
              await sleep(150);
              continue;
            }
            if (goal) {await call('fish.cancel').catch(()=>{});goal=null;}
            await lookDown(pillarC.x,pillarC.z,self);
            await call('control.setInput',{forward:true,sprint:true,jump:false,sneak:false}).catch(()=>{});
            pressing=true;
            await sleep(100);
            continue;
          }
          // Like a player: face the central pillar and hold forward to drop into the bowl.
          if (goal) {await call('fish.cancel').catch(()=>{});goal=null;}
          await call('control.lookAt',{x:pillar.x+.5,y:bowlY+.5,z:pillar.z+.5}).catch(()=>{});
          // Where the island is level with the bowl floor, the bedrock rim is a one-block wall: hop over it
          // (only while still outside the rim; inside we never jump, so we cannot climb back out).
          await call('control.setInput',{forward:true,jump:flat(self,pillarC)>2.9,sneak:false,sprint:false}).catch(()=>{});
          pressing=true;
          receipt.bowlEntries=(receipt.bowlEntries||0)+(wasInBowl?1:0);
          wasInBowl=false;
          await sleep(90);
          continue;
        }
        if (!wasInBowl) {wasInBowl=true;receipt.bowlArrivals=(receipt.bowlArrivals||0)+1;}
        receipt.bowlTicks=(receipt.bowlTicks||0)+1;
        // Get round the central pillar first: pressing straight at a head behind the pillar just stalls.
        const best = strikeSpots(dragon.head)[0];
        if (best&&flat(self,best)>1.1&&flat(self,dragon.head)>flat(best,dragon.head)+.6) {
          if (pressing) await release();
          await go(best,.35);
          await sleep(120);
          continue;
        }
        // Inside: face the head and hold forward so we hug the outer edge on the head side.
        if (goal) {await call('fish.cancel').catch(()=>{});goal=null;}
        await call('control.lookAt',{x:dragon.head.x,y:dragon.head.y,z:dragon.head.z}).catch(()=>{});
        if (!pressing||!inBowlPressing) {await call('control.setInput',{forward:true,jump:false,sneak:false,sprint:false}).catch(()=>{});pressing=true;inBowlPressing=true;}
        if (!dragon.sitting||Date.now()-lastSwing<620) {await sleep(70);continue;}
        try {
          const hit = await call('fish.attack',{uuid:dragon.uuid});
          if (hit.attacked) {receipt.attacks++;receipt.headHits=(receipt.headHits||0)+1;lastSwing=Date.now();}
          if (hit.deathObserved) {reason='dragon_death_observed';break;}
        } catch(error) {
          signal?.throwIfAborted();
          if (!/melee reach|obstructed/.test(error.message)) throw error;
          // The head hangs ~6 blocks out; from the bowl it is often just out of reach. Hit the dragon's body/neck
          // instead (vanilla: non-head parts take damage/4+1) - weaker, but it lands from the safe bowl.
          const body = await call('interact.attackEntity',{uuid:dragon.uuid}).catch(()=>null);
          if (body&&body.ok!==false) {receipt.attacks++;receipt.bodyHits=(receipt.bodyHits||0)+1;lastSwing=Date.now();}
          else {receipt.reachMisses=(receipt.reachMisses||0)+1;lastSwing=Date.now()-450;}
          await call('control.lookAt',{x:dragon.head.x,y:dragon.head.y,z:dragon.head.z}).catch(()=>{});
        }
        await sleep(70);
        continue;
      }

      // Dragon in the air (or we are recovering): run the ring with a downward gaze to avoid aggroing Endermen.
      if (mode!=='ring') {
        await release();await lowerShield();mode='ring';goal=null;ringTarget=null;
        ringFallbackUntil=0;lastRingPos={x:self.x,z:self.z};lastRingProgressAt=Date.now();
        const firstWp = nextRingPoint(self,clouds);
        ringTarget=firstWp;ringTargetAt=Date.now();
        await lookDown(firstWp.x,firstWp.z,self);
      }
      const dragonFar = flat(dragon.head,self)>35;
      if (eat&&self.food<=16&&dragonFar&&clearOfClouds(self,clouds)) {
        if (pressing) await release();
        if (goal) {await call('fish.cancel').catch(()=>{});goal=null;}
        try {await eat();receipt.meals++;} catch {}
        await equipWeapon().catch(()=>{});
        ringTarget=null;
        continue;
      }
      if (!clearOfClouds(self,clouds)) {
        // Standing in breath: run straight away from the nearest cloud before anything else.
        receipt.breathDodges++;
        const cloud = clouds.reduce((a,b)=>flat(a,self)<flat(b,self)?a:b);
        const d = Math.max(.1,flat(cloud,self));
        // Pathfinding stood still inside the cloud (live test); sprint straight out with the keys instead.
        if (goal) {await call('fish.cancel').catch(()=>{});goal=null;}
        ringTarget=null;
        await lookDown(self.x+(self.x-cloud.x)/d*8,self.z+(self.z-cloud.z)/d*8,self);
        await call('control.setInput',{forward:true,sprint:true,jump:false,sneak:false}).catch(()=>{});
        pressing=true;
        await sleep(150);
        continue;
      }
      const now = Date.now();
      if (!lastRingPos||flat(self,lastRingPos)>=.45) {lastRingPos={x:self.x,z:self.z};lastRingProgressAt=now;}
      else if (now-lastRingProgressAt>900&&now>=ringFallbackUntil) {
        // Blocked by a 2-block ledge, pit, or pillar edge: briefly fall back to Baritone pathing to get round it.
        ringFallbackUntil = now + 2500;
        lastRingProgressAt = now;
        if (pressing) await release();
      }
      if (!ringTarget||flat(self,ringTarget)<2.2||now-ringTargetAt>4000||!clearOfClouds(ringTarget,clouds)) {
        const before = ringIndex;
        ringTarget = nextRingPoint(self,clouds);
        ringTargetAt = now;
        if (ringIndex<before) receipt.laps++;
      }
      if (now<ringFallbackUntil) {
        if (pressing) await release();
        await go(ringTarget,1.5);
        await sleep(200);
      } else {
        if (goal) {await call('fish.cancel').catch(()=>{});goal=null;}
        await lookDown(ringTarget.x,ringTarget.z,self);
        const needHop = ringTarget.y > self.y + .25 || now - lastRingProgressAt > 400;
        await call('control.setInput',{forward:true,sprint:self.food>6,jump:needHop,sneak:false}).catch(()=>{});
        pressing=true;
        await sleep(120);
      }
    }
  } finally {
    await release().catch(()=>{});
    await lowerShield().catch(()=>{});
    await call('fish.cancel').catch(()=>{});
  }
  const end = await call('player.getState');
  return {
    status: reason==='dragon_death_observed'?'succeeded':receipt.attacks>0&&end.health>0?'succeeded':'interrupted',
    reason, ...receipt, healthAfter:end.health, onGround:end.onGround, ...(hits.length?{hits}:{}),
    message: reason==='time_limit'?'本轮时间到，角色在外圈跑动；龙还活着就再调用一次继续。':undefined,
  };
}
