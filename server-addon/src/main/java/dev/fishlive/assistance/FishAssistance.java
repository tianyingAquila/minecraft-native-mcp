package dev.fishlive.assistance;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.registries.Registries;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.tags.TagKey;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.entity.monster.piglin.Piglin;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.EndPortalFrameBlock;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.block.entity.SpawnerBlockEntity;
import net.minecraft.world.level.material.Fluids;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Comparator;

/** Bounded, per-world file requests. No extra socket, arbitrary commands or game edits. */
public final class FishAssistance {
    private interface IncrementalSearch { boolean step() throws Exception; }
    private static IncrementalSearch search;
    private static long nextPoll;
    private static long stabilityUntil;
    private static final ResourceLocation STABILITY=ResourceLocation.fromNamespaceAndPath("fish","trade_footing");
    public static void tick(MinecraftServer server) {
        String directory=System.getProperty("fish.assistDirectory");
        if(directory==null)return;
        Path root=Path.of(directory);
        try {
            if(stabilityUntil>0&&System.currentTimeMillis()>=stabilityUntil){var p=server.getPlayerList().getPlayerByName("DeepSeekFish");if(p!=null){var attribute=p.getAttribute(net.minecraft.world.entity.ai.attributes.Attributes.KNOCKBACK_RESISTANCE);if(attribute!=null)attribute.removeModifier(STABILITY);}stabilityUntil=0;}
            Files.createDirectories(root);
            if(search!=null){if(search.step())search=null;return;}
            if(System.currentTimeMillis()<nextPoll)return;
            nextPoll=System.currentTimeMillis()+200;
            try(var paths=Files.list(root)) {
                for(Path file:paths.filter(p->p.getFileName().toString().matches("[a-f0-9-]{36}\\.request\\.json")).limit(1).toList()) {
                    JsonObject request=JsonParser.parseString(Files.readString(file)).getAsJsonObject();
                    Files.deleteIfExists(file);
                    String id=file.getFileName().toString().replace(".request.json","");
                    Path result=root.resolve(id+".result.json");
                    long deadline=request.get("deadline").getAsLong();
                    if(deadline<System.currentTimeMillis())continue;
                    JsonObject out=new JsonObject();
                    try {
                        ServerPlayer player=server.getPlayerList().getPlayerByName("DeepSeekFish");
                        if(player==null)throw new IllegalStateException("DeepSeekFish is not connected");
                        ServerLevel level=player.serverLevel();
                        String dimension=level.dimension().location().toString();
                        if(!dimension.equals(request.get("dimension").getAsString()))throw new IllegalStateException("Player dimension changed");
                        String target=request.get("target").getAsString();
                        int radius=Math.max(16,Math.min(256,request.get("radius").getAsInt()));
                        out.addProperty("source","server_assistance");out.addProperty("dimension",dimension);
                        if(target.equals("trade_stability")){
                            var attribute=player.getAttribute(net.minecraft.world.entity.ai.attributes.Attributes.KNOCKBACK_RESISTANCE);
                            if(attribute==null)throw new IllegalStateException("Player knockback attribute unavailable");
                            attribute.removeModifier(STABILITY);
                            attribute.addTransientModifier(new net.minecraft.world.entity.ai.attributes.AttributeModifier(STABILITY,1,net.minecraft.world.entity.ai.attributes.AttributeModifier.Operation.ADD_VALUE));
                            stabilityUntil=System.currentTimeMillis()+5000;out.addProperty("activeMs",5000);out.addProperty("damageProtection",false);write(result,out);continue;
                        }
                        if(target.equals("lava_lake")) {
                            search=new LavaSearch(root,id,result,level,player.blockPosition(),radius,deadline,out);return;
                        }
                        if(target.equals("iron_ore")||target.equals("diamond_ore")||target.equals("gold_ore")||target.equals("coal_ore")||target.equals("obsidian")||target.equals("ancient_debris")) {
                            if(target.equals("ancient_debris")&&!dimension.equals("minecraft:the_nether"))throw new IllegalStateException("Ancient debris search is only available in the nether");
                            if((target.equals("iron_ore")||target.equals("diamond_ore")||target.equals("coal_ore"))&&!dimension.equals("minecraft:overworld"))throw new IllegalStateException("This ore search is only available in the overworld");
                            if(target.equals("gold_ore")&&!dimension.equals("minecraft:overworld")&&!dimension.equals("minecraft:the_nether"))throw new IllegalStateException("Gold ore search is only available in the overworld or nether");
                            search=new OreSearch(root,id,result,level,player.blockPosition(),target,Math.min(96,radius),deadline,out);return;
                        }
                        if(target.equals("end_portal")) {
                            if(!dimension.equals("minecraft:overworld"))throw new IllegalStateException("End portal search is only available in the overworld");
                            search=new EndPortalSearch(root,id,result,level,player.blockPosition(),radius,deadline,out);return;
                        }
                        if(target.equals("blaze_spawner")) {
                            if(!dimension.equals("minecraft:the_nether"))throw new IllegalStateException("Blaze spawner search is only available in the nether");
                            out=blazeSpawners(level,player.blockPosition(),radius);
                        } else if(target.equals("entities"))out=entities(level,player,radius);
                        else {
                            String tag=switch(target){case "nether_fortress"->"fortress";case "village"->"village";case "ruined_portal"->"ruined_portal";case "stronghold"->"stronghold";default->throw new IllegalArgumentException("Unknown assistance target");};
                            boolean nether=dimension.equals("minecraft:the_nether");
                            if((target.equals("nether_fortress")&&!nether)||(!target.equals("nether_fortress")&&!dimension.equals("minecraft:overworld")))throw new IllegalStateException("Structure is not in this dimension");
                            BlockPos position=level.findNearestMapStructure(TagKey.create(Registries.STRUCTURE,ResourceLocation.fromNamespaceAndPath(target.equals("nether_fortress")||target.equals("stronghold")?"fish":"minecraft",tag)),player.blockPosition(),Math.min(64,Math.max(1,request.has("structureChunks")?request.get("structureChunks").getAsInt():32)),false);
                            out.addProperty("target",target);out.addProperty("found",position!=null);out.addProperty("searchRadiusChunks",Math.min(64,Math.max(1,request.has("structureChunks")?request.get("structureChunks").getAsInt():32)));
                            if(position!=null){out.add("position",position(position));out.addProperty("distance",Math.sqrt(position.distSqr(player.blockPosition())));}
                            out.addProperty("note","Server structure locator; this coordinate does not prove a safe route or exact entrance.");
                        }
                    }catch(Exception e){out.addProperty("error",e.getMessage());}
                    if(deadline>=System.currentTimeMillis())write(result,out);
                }
            }
        }catch(Exception e){System.err.println("Fish assistance: "+e.getMessage());search=null;}
    }
    private static JsonObject entities(ServerLevel level,ServerPlayer player,int radius) {
        var list=new ArrayList<Entity>();
        for(Entity entity:level.getAllEntities())if(entity!=player&&entity.distanceTo(player)<=radius&&(entity instanceof LivingEntity||entity instanceof ItemEntity||entity instanceof net.minecraft.world.entity.boss.enderdragon.EndCrystal))list.add(entity);
        list.sort(Comparator.comparingDouble(e->e.distanceTo(player)));
        JsonArray rows=new JsonArray();
        for(Entity entity:list.stream().limit(256).toList()) {
            JsonObject row=new JsonObject();row.addProperty("uuid",entity.getUUID().toString());row.addProperty("type",BuiltInRegistries.ENTITY_TYPE.getKey(entity.getType()).toString());
            row.addProperty("x",entity.getX());row.addProperty("y",entity.getY());row.addProperty("z",entity.getZ());row.addProperty("distance",entity.distanceTo(player));
            if(entity instanceof LivingEntity living){row.addProperty("health",living.getHealth());row.addProperty("mainhand",BuiltInRegistries.ITEM.getKey(living.getMainHandItem().getItem()).toString());row.addProperty("offhand",BuiltInRegistries.ITEM.getKey(living.getOffhandItem().getItem()).toString());}
            if(entity instanceof Piglin piglin){row.addProperty("baby",piglin.isBaby());row.addProperty("ignoresPlayer",piglin.getMainHandItem().is(net.minecraft.world.item.Items.CROSSBOW));row.addProperty("attackingPlayer",piglin.getBrain().getMemory(net.minecraft.world.entity.ai.memory.MemoryModuleType.ATTACK_TARGET).filter(t->t==player).isPresent());}
            if(entity instanceof ItemEntity item){row.addProperty("item",BuiltInRegistries.ITEM.getKey(item.getItem().getItem()).toString());row.addProperty("count",item.getItem().getCount());}
            rows.add(row);
        }
        JsonObject out=new JsonObject();out.addProperty("source","server_assistance_loaded_entities");out.addProperty("dimension",level.dimension().location().toString());out.addProperty("radius",radius);out.add("entities",rows);out.addProperty("omitted",Math.max(0,list.size()-256));return out;
    }
    private static JsonObject blazeSpawners(ServerLevel level,BlockPos origin,int radius) {
        int cx=origin.getX()>>4,cz=origin.getZ()>>4,r=(radius+15)/16;
        double limit=(double)radius*radius;
        var found=new ArrayList<BlockPos>();
        for(int dx=-r;dx<=r;dx++)for(int dz=-r;dz<=r;dz++) {
            var terrain=level.getChunkSource().getChunkNow(cx+dx,cz+dz);
            if(terrain==null)continue;
            for(BlockEntity be:terrain.getBlockEntities().values()) {
                if(!(be instanceof SpawnerBlockEntity spawner))continue;
                BlockPos pos=spawner.getBlockPos();
                if(pos.distSqr(origin)>limit)continue;
                String tag=spawner.getUpdateTag(level.registryAccess()).toString();
                if(!tag.contains("minecraft:blaze")&&!tag.contains("\"blaze\""))continue;
                found.add(pos);
            }
        }
        found.sort(Comparator.comparingDouble(p->p.distSqr(origin)));
        JsonArray list=new JsonArray();
        for(BlockPos pos:found.stream().limit(4).toList()) {
            JsonObject row=position(pos);
            row.addProperty("distance",Math.sqrt(pos.distSqr(origin)));
            list.add(row);
        }
        JsonObject out=new JsonObject();
        out.addProperty("source","server_assistance");out.addProperty("dimension",level.dimension().location().toString());
        out.addProperty("target","blaze_spawner");out.addProperty("radius",radius);
        out.addProperty("found",!found.isEmpty());out.add("spawners",list);
        if(!found.isEmpty()){BlockPos best=found.get(0);out.add("position",position(best));out.addProperty("distance",Math.sqrt(best.distSqr(origin)));}
        out.addProperty("loadedTerrainOnly",true);
        out.addProperty("note","Assisted search of loaded nether chunks for blaze spawners; does not generate chunks or guarantee a safe path.");
        return out;
    }
    private static JsonObject position(BlockPos p){JsonObject o=new JsonObject();o.addProperty("x",p.getX());o.addProperty("y",p.getY());o.addProperty("z",p.getZ());return o;}
    private static void write(Path file,JsonObject value)throws Exception {Path temp=file.resolveSibling(file.getFileName()+".tmp");Files.writeString(temp,value.toString());Files.move(temp,file,StandardCopyOption.REPLACE_EXISTING);}

    /** Scan chunk rings incrementally, with at most 2048 block probes per server tick. */
    private static final class LavaSearch implements IncrementalSearch {
        final Path root,result;final String id;final ServerLevel level;final BlockPos origin;final long deadline;final JsonObject out;
        final ArrayList<int[]> chunks=new ArrayList<>();int chunk=0,cell=0;int probes=0;BlockPos best;double distance=Double.POSITIVE_INFINITY;
        LavaSearch(Path root,String id,Path result,ServerLevel level,BlockPos origin,int radius,long deadline,JsonObject out){
            this.root=root;this.id=id;this.result=result;this.level=level;this.origin=origin;this.deadline=deadline;this.out=out;
            int cx=origin.getX()>>4,cz=origin.getZ()>>4,r=(radius+15)/16;
            for(int dx=-r;dx<=r;dx++)for(int dz=-r;dz<=r;dz++)chunks.add(new int[]{cx+dx,cz+dz});
            chunks.sort(Comparator.comparingDouble(this::lowerBound));
            out.addProperty("radius",radius);out.addProperty("target","lava_lake");
        }
        public boolean step()throws Exception {
            if(Files.exists(root.resolve(id+".cancel"))){Files.deleteIfExists(root.resolve(id+".cancel"));return true;}
            boolean timedOut=System.currentTimeMillis()>deadline;
            if(!timedOut&&chunk<chunks.size()) {
                int[] c=chunks.get(chunk);var terrain=level.getChunkSource().getChunkNow(c[0],c[1]);
                if(terrain==null){chunk++;cell=0;return false;}
                int top=level.dimension()==net.minecraft.world.level.Level.NETHER?120:Math.min(level.getMaxY()-1,Math.max(80,origin.getY()+32));
                int low=level.dimension()==net.minecraft.world.level.Level.NETHER?24:Math.max(level.getMinY()+4,-56);
                int height=top-low+1;
                for(int n=0;n<2048&&cell<256*height;n++,cell++) {
                    int column=cell/height,y=low+cell%height,x=c[0]*16+column%16,z=c[1]*16+column/16;
                    var p=new BlockPos(x,y,z);probes++;
                    double d=p.distSqr(origin);if(d>=distance)continue;
                    var fluid=terrain.getFluidState(p);
                    if(fluid.getType()!=Fluids.LAVA||!fluid.isSource()||!level.getBlockState(p.above()).isAir())continue;
                    int sources=0;
                    for(int dx=-1;dx<=1;dx++)for(int dz=-1;dz<=1;dz++) {var neighbor=p.offset(dx,0,dz);if(!level.hasChunkAt(neighbor))continue;var f=level.getFluidState(neighbor);if(f.getType()==Fluids.LAVA&&f.isSource())sources++;}
                    if(sources>=5){best=p;distance=d;}
                }
                if(cell>=256*height){chunk++;cell=0;if(best!=null&&(chunk>=chunks.size()||lowerBound(chunks.get(chunk))>=distance))return finish(false);}
                return false;
            }
            return finish(timedOut);
        }
        double lowerBound(int[] c){
            double x=Math.max(c[0]*16,Math.min(origin.getX(),c[0]*16+15)),z=Math.max(c[1]*16,Math.min(origin.getZ(),c[1]*16+15));
            return Math.pow(x-origin.getX(),2)+Math.pow(z-origin.getZ(),2);
        }
        boolean finish(boolean limited)throws Exception {
            out.addProperty("found",best!=null);out.addProperty("limited",limited||chunk<chunks.size());out.addProperty("blocksChecked",probes);
            if(best!=null){out.add("position",position(best));out.addProperty("distance",Math.sqrt(distance));}
            out.addProperty("loadedTerrainOnly",true);out.addProperty("note","Assisted search of loaded terrain for exposed clusters of at least five lava sources; does not generate chunks. A candidate, not proof of safe access, sufficient volume or the globally nearest lake.");
            write(result,out);return true;
        }
    }

    /** Scan loaded overworld chunks incrementally for end portal frames or an already lit end portal. */
    private static final class EndPortalSearch implements IncrementalSearch {
        final Path root,result;final String id;final ServerLevel level;final BlockPos origin;final long deadline;final JsonObject out;
        final ArrayList<int[]> chunks=new ArrayList<>();int chunk=0,cell=0;int probes=0;BlockPos hit;double distance=Double.POSITIVE_INFINITY;
        EndPortalSearch(Path root,String id,Path result,ServerLevel level,BlockPos origin,int radius,long deadline,JsonObject out){
            this.root=root;this.id=id;this.result=result;this.level=level;this.origin=origin;this.deadline=deadline;this.out=out;
            int cx=origin.getX()>>4,cz=origin.getZ()>>4,r=(radius+15)/16;
            for(int dx=-r;dx<=r;dx++)for(int dz=-r;dz<=r;dz++)chunks.add(new int[]{cx+dx,cz+dz});
            chunks.sort(Comparator.comparingDouble(this::lowerBound));
            out.addProperty("radius",radius);out.addProperty("target","end_portal");
        }
        public boolean step()throws Exception {
            if(Files.exists(root.resolve(id+".cancel"))){Files.deleteIfExists(root.resolve(id+".cancel"));return true;}
            boolean timedOut=System.currentTimeMillis()>deadline;
            if(!timedOut&&chunk<chunks.size()) {
                int minY=level.getMinY();
                int top=Math.min(level.getMaxY()-1,64);
                int low=Math.max(minY+4,-56);
                for(int batch=0;batch<24&&chunk<chunks.size();batch++,chunk++) {
                    int[] c=chunks.get(chunk);
                    var terrain=level.getChunkSource().getChunkNow(c[0],c[1]);
                    if(terrain==null)continue;
                    var sections=terrain.getSections();
                    for(int si=0;si<sections.length;si++) {
                        int secMinY=minY+si*16;
                        if(secMinY>top||secMinY+15<low)continue;
                        var section=sections[si];
                        if(section==null||section.hasOnlyAir())continue;
                        if(!section.maybeHas(s->s.is(Blocks.END_PORTAL_FRAME)||s.is(Blocks.END_PORTAL)))continue;
                        int yStart=Math.max(0,low-secMinY),yEnd=Math.min(15,top-secMinY);
                        for(int ly=yStart;ly<=yEnd;ly++)for(int lx=0;lx<16;lx++)for(int lz=0;lz<16;lz++) {
                            probes++;
                            var state=section.getBlockState(lx,ly,lz);
                            if(!state.is(Blocks.END_PORTAL_FRAME)&&!state.is(Blocks.END_PORTAL))continue;
                            hit=new BlockPos(c[0]*16+lx,secMinY+ly,c[1]*16+lz);
                            distance=hit.distSqr(origin);
                            return finish(false);
                        }
                    }
                }
                if(chunk>=chunks.size())return finish(false);
                return false;
            }
            return finish(timedOut);
        }
        double lowerBound(int[] c){
            double x=Math.max(c[0]*16,Math.min(origin.getX(),c[0]*16+15)),z=Math.max(c[1]*16,Math.min(origin.getZ(),c[1]*16+15));
            return Math.pow(x-origin.getX(),2)+Math.pow(z-origin.getZ(),2);
        }
        boolean finish(boolean limited)throws Exception {
            out.addProperty("found",hit!=null);out.addProperty("limited",limited||chunk<chunks.size());out.addProperty("blocksChecked",probes);
            if(hit!=null){
                int sumX=0,sumZ=0,frames=0,eyes=0;boolean lit=false;BlockPos frameSample=hit;
                for(int dx=-4;dx<=4;dx++)for(int dz=-4;dz<=4;dz++){
                    BlockPos p=hit.offset(dx,0,dz);
                    if(!level.hasChunkAt(p))continue;
                    var s=level.getBlockState(p);
                    if(s.is(Blocks.END_PORTAL))lit=true;
                    if(s.is(Blocks.END_PORTAL_FRAME)){
                        sumX+=p.getX();sumZ+=p.getZ();frames++;frameSample=p;
                        if(s.getValue(EndPortalFrameBlock.HAS_EYE))eyes++;
                    }
                }
                BlockPos center=frames>0?new BlockPos((int)Math.round((double)sumX/frames),hit.getY(),(int)Math.round((double)sumZ/frames)):hit;
                out.add("position",position(center));
                out.add("framePosition",position(frameSample));
                out.addProperty("framesFound",frames);
                out.addProperty("eyesPresent",eyes);
                out.addProperty("eyesMissing",Math.max(0,12-eyes));
                out.addProperty("lit",lit);
                out.addProperty("distance",Math.sqrt(center.distSqr(origin)));
            }
            out.addProperty("loadedTerrainOnly",true);
            out.addProperty("note","Assisted search of loaded overworld chunks for end portal frames; approach stronghold first if not loaded yet.");
            write(result,out);return true;
        }
    }

    /** Scan loaded chunks incrementally for nearest ore veins or obsidian with exact 3D coordinates. */
    private static final class OreSearch implements IncrementalSearch {
        private static final class Vein {
            BlockPos pos;String block;double distSqr;int size=1;
            Vein(BlockPos pos,String block,double distSqr){this.pos=pos;this.block=block;this.distSqr=distSqr;}
        }
        final Path root,result;final String id,target;final ServerLevel level;final BlockPos origin;final long deadline;final JsonObject out;
        final ArrayList<int[]> chunks=new ArrayList<>();final ArrayList<Vein> veins=new ArrayList<>();
        final int low,top,height;int chunk=0,cell=0,probes=0;
        final BlockPos.MutableBlockPos cursor=new BlockPos.MutableBlockPos();
        OreSearch(Path root,String id,Path result,ServerLevel level,BlockPos origin,String target,int radius,long deadline,JsonObject out){
            this.root=root;this.id=id;this.result=result;this.level=level;this.origin=origin;this.target=target;this.deadline=deadline;this.out=out;
            int minY=level.getMinY(),maxY=level.getMaxY();
            boolean nether=level.dimension()==net.minecraft.world.level.Level.NETHER;
            this.low=switch(target){
                case "diamond_ore"->Math.max(minY+1,-64);
                case "iron_ore"->Math.max(minY+1,-64);
                case "gold_ore"->nether?10:Math.max(minY+1,-64);
                case "coal_ore"->Math.max(minY+1,0);
                case "ancient_debris"->8;
                default->Math.max(minY+1,-64);
            };
            this.top=switch(target){
                case "diamond_ore"->Math.min(maxY-1,16);
                case "iron_ore"->Math.min(maxY-1,128);
                case "gold_ore"->nether?118:Math.min(maxY-1,32);
                case "coal_ore"->Math.min(maxY-1,160);
                case "ancient_debris"->30;
                default->Math.min(maxY-1,128);
            };
            this.height=Math.max(1,this.top-this.low+1);
            int cx=origin.getX()>>4,cz=origin.getZ()>>4,r=(radius+15)/16;
            for(int dx=-r;dx<=r;dx++)for(int dz=-r;dz<=r;dz++)chunks.add(new int[]{cx+dx,cz+dz});
            chunks.sort(Comparator.comparingDouble(this::lowerBound));
            out.addProperty("radius",radius);out.addProperty("target",target);
        }
        boolean matches(net.minecraft.world.level.block.state.BlockState s){
            return switch(target){
                case "iron_ore"->s.is(Blocks.IRON_ORE)||s.is(Blocks.DEEPSLATE_IRON_ORE);
                case "diamond_ore"->s.is(Blocks.DIAMOND_ORE)||s.is(Blocks.DEEPSLATE_DIAMOND_ORE);
                case "gold_ore"->s.is(Blocks.GOLD_ORE)||s.is(Blocks.DEEPSLATE_GOLD_ORE)||s.is(Blocks.NETHER_GOLD_ORE);
                case "coal_ore"->s.is(Blocks.COAL_ORE)||s.is(Blocks.DEEPSLATE_COAL_ORE);
                case "obsidian"->s.is(Blocks.OBSIDIAN);
                case "ancient_debris"->s.is(Blocks.ANCIENT_DEBRIS);
                default->false;
            };
        }
        void recordHit(BlockPos pos,String blockId,double distSqr){
            for(Vein v:veins){
                if(Math.abs(v.pos.getX()-pos.getX())+Math.abs(v.pos.getY()-pos.getY())+Math.abs(v.pos.getZ()-pos.getZ())<=4){
                    v.size++;
                    if(distSqr<v.distSqr){v.pos=pos;v.block=blockId;v.distSqr=distSqr;}
                    return;
                }
            }
            if(veins.size()<12){
                veins.add(new Vein(pos,blockId,distSqr));
                veins.sort(Comparator.comparingDouble(v->v.distSqr));
            } else if(distSqr<veins.get(veins.size()-1).distSqr){
                veins.set(veins.size()-1,new Vein(pos,blockId,distSqr));
                veins.sort(Comparator.comparingDouble(v->v.distSqr));
            }
        }
        public boolean step()throws Exception {
            if(Files.exists(root.resolve(id+".cancel"))){Files.deleteIfExists(root.resolve(id+".cancel"));return true;}
            boolean timedOut=System.currentTimeMillis()>deadline;
            if(!timedOut&&chunk<chunks.size()){
                int[] c=chunks.get(chunk);var terrain=level.getChunkSource().getChunkNow(c[0],c[1]);
                if(terrain==null){chunk++;cell=0;return false;}
                for(int n=0;n<4096&&cell<256*height;n++,cell++){
                    int column=cell/height,y=low+cell%height,x=c[0]*16+column%16,z=c[1]*16+column/16;
                    cursor.set(x,y,z);probes++;
                    var state=terrain.getBlockState(cursor);
                    if(!matches(state))continue;
                    double d=cursor.distSqr(origin);
                    String blockId=BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString();
                    recordHit(cursor.immutable(),blockId,d);
                }
                if(cell>=256*height){
                    chunk++;cell=0;
                    if(veins.size()>=6&&(chunk>=chunks.size()||lowerBound(chunks.get(chunk))>=veins.get(5).distSqr))return finish(false);
                }
                return false;
            }
            return finish(timedOut);
        }
        double lowerBound(int[] c){
            double x=Math.max(c[0]*16,Math.min(origin.getX(),c[0]*16+15)),z=Math.max(c[1]*16,Math.min(origin.getZ(),c[1]*16+15));
            double dy=origin.getY()<low?low-origin.getY():(origin.getY()>top?origin.getY()-top:0);
            return Math.pow(x-origin.getX(),2)+Math.pow(z-origin.getZ(),2)+dy*dy;
        }
        boolean hasAdjacentLava(BlockPos pos){
            BlockPos[] dirs={pos.above(),pos.below(),pos.north(),pos.south(),pos.east(),pos.west()};
            for(BlockPos nb:dirs){
                if(!level.hasChunkAt(nb))continue;
                if(level.getFluidState(nb).getType()==Fluids.LAVA)return true;
            }
            return false;
        }
        boolean finish(boolean limited)throws Exception {
            var ranked=new ArrayList<Vein>(veins);
            ranked.sort((a,b)->{
                boolean la=hasAdjacentLava(a.pos),lb=hasAdjacentLava(b.pos);
                if(la!=lb)return la?1:-1;
                return Double.compare(a.distSqr,b.distSqr);
            });
            JsonArray list=new JsonArray();
            for(Vein v:ranked.stream().limit(6).toList()){
                JsonObject row=position(v.pos);
                row.addProperty("block",v.block);
                row.addProperty("veinSize",v.size);
                row.addProperty("distance",Math.round(Math.sqrt(v.distSqr)*10.0)/10.0);
                row.addProperty("nearLava",hasAdjacentLava(v.pos));
                list.add(row);
            }
            out.addProperty("found",!ranked.isEmpty());
            out.addProperty("limited",limited||chunk<chunks.size());
            out.addProperty("blocksChecked",probes);
            out.add("candidates",list);
            if(!ranked.isEmpty()){
                Vein best=ranked.get(0);
                out.add("position",position(best.pos));
                out.addProperty("block",best.block);
                out.addProperty("veinSize",best.size);
                out.addProperty("nearLava",hasAdjacentLava(best.pos));
                out.addProperty("distance",Math.round(Math.sqrt(best.distSqr)*10.0)/10.0);
            }
            out.addProperty("loadedTerrainOnly",true);
            out.addProperty("note","Assisted x-ray search of loaded chunks for exact 3D ore coordinates; call dig_to_position(x,y,z,mineTarget:true) to tunnel safely and mine the vein.");
            write(result,out);return true;
        }
    }
}
