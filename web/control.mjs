const $ = (id) => document.getElementById(id);
let pending = false,
  settingsLoaded = false;
let latestState=null,lastErrorShown='',checkBusy=false,directoryBusy=false;
let setupCollapsed=true,modelsCollapsed=true,worldsCollapsed=true,modelsAutoInit=false,setupUserToggled=false,modelsLoaded=false,previousStatus='',worldRows=[],worldKey='',worldBusy=false,worldToDelete=null;
let lastCommanderLogKey='',providerPresets={};
let executorClearKeyFlag=false,commanderClearKeyFlag=false;
const escape=(text)=>String(text??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
function currentSettings(){return {durationMinutes:Number($('duration').value),minecraftHome:$('minecraft-home').value,minecraftVersion:$('minecraft-version').value,nativeHudEnabled:$('native-hud').checked};}
const names = {
  idle: "尚未开始",
  preparing: "正在准备",
  ready: "准备完成",
  running: "自主游玩中",
  pausing: "正在保存暂停",
  paused: "已暂停",
  stopped: "已保存停止",
  error: "需要检查",
};
function clock(ms) {
  let n = Math.ceil(ms / 1000);
  return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60]
    .map((x) => String(x).padStart(2, "0"))
    .join(":");
}
async function command(action, extra = {}) {
  if (pending) return;
  pending = true;
  $("notice").textContent = "正在处理…";
  try {
    if(action==='prepare'){
      const settings=currentSettings();
      const saved=await fetch('/api/control',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'settings',settings})});
      if(!saved.ok)throw new Error((await saved.json()).error);
    }
    const r = await fetch("/api/control", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...extra }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error);
    $("notice").textContent = "操作已完成。";
    await refresh();
  } catch (e) {
    $("notice").textContent = e.message;
  } finally {
    pending = false;
  }
}
function render(s) {
  if(s.status==='ready'&&previousStatus!=='ready')setupCollapsed=true;
  if(s.status==='preparing'||s.status==='error')setupCollapsed=false;
  previousStatus=s.status;
  latestState=s;renderPreparation(s);
  const streaming=s.settings.streamingEnabled===true;
  document.body.dataset.streaming=String(streaming);
  for(const el of document.querySelectorAll('.stream-only'))el.hidden=!streaming;
  const frame=$('stream-preview');if(streaming&&!frame.hasAttribute('src'))frame.src=frame.dataset.src;if(!streaming&&frame.hasAttribute('src'))frame.removeAttribute('src');
  $('display-mode').textContent=streaming?'直播扩展已启用':'普通游玩模式';
  $("action-plan").textContent=s.actionPlan?'当前打算：'+s.actionPlan:'';
  const adv=s.advisor;
  if(adv?.text){
    const when=adv.updatedAt?new Date(adv.updatedAt).toLocaleTimeString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'}):'';
    $('advisor-active').textContent=`生效中（${adv.source||'指挥者'} ${when}）：${adv.text}`;
    $('advisor-active').classList.add('advisor-live');
  }else{
    $('advisor-active').textContent='当前无生效指令，执行者自主推进中。';
    $('advisor-active').classList.remove('advisor-live');
  }
  $('advisor-clear').disabled=!adv?.text;
  renderModelsPanel(s);
  renderCommanderPanel(s);
  $("status").textContent = names[s.status] || s.status;
  $("status").className = "status " + s.status;
  $("goal").textContent = s.goal;
  $("reason").textContent = s.reason || "大肥鱼正在自己决定下一步。";
  renderWorldControls(s);
  $("remaining").textContent = clock(s.remainingMs);
  renderBalances(s);
  const diag = s.diagnostics;
  $("vision-state").textContent = diag?.last
    ? `截图诊断：${diag.captured} 次，已送达 ${diag.delivered} 次 · ${diag.last.status} · ${diag.last.reason}`
    : "截图诊断：本次启动尚未调用";
  const timing=s.performance||{};
  $("performance-state").textContent=timing.modelMs===undefined?'':`最近一轮：模型 ${(timing.modelMs/1000).toFixed(1)}秒 · 余额检查 ${((timing.balanceMs||0)/1000).toFixed(1)}秒 · 游戏动作 ${((timing.actionMs||0)/1000).toFixed(1)}秒`;
  const request=s.lastRequest;
  const context=s.contextPressure;
  $("request-usage").textContent=(request?`最近一次${request.kind==='context_compaction'?'上下文整理':'模型请求'}：输入 ${request.promptTokens??'未返回'} token（其中缓存 ${request.cacheHitTokens??'未返回'}）· 输出 ${request.completionTokens??'未返回'} token`:'本次启动尚无模型请求。')+(context?`；下次输入${context.basis==='utf8_upper_bound'?'保守上界':'估计'} ${context.estimatedTokens.toLocaleString()} / ${context.thresholdTokens.toLocaleString()} token，达到后自动整理。`:'');
  const space=s.spatial;
  $("spatial-summary").textContent=space?.available?[
    `范围：周围${space.range.horizontal}格，上下${space.range.vertical}格；朝向${space.heading}°。${space.local.ceiling}。`,
    ...(space.environment?.biome?[`当前位置群系：${space.environment.biome.name}（客户端实测）。`]:[]),
    ...(space.environment?.candidates||[]).map(c=>`环境线索：${c.label}。${c.note}`),
    ...(space.environment?.updates||[]).map(e=>`本次出现：${e.label}；请结合危险和目标评估。`),
    ...space.directions.map(d=>`${d.relative}（${d.compass}）：${d.view}；2/6/12格处宽度 ${d.widthAt2_6_12.map(n=>n??'?').join('/')}。${d.shape??''}${d.entry?d.entry.distance+'格外'+d.entry.ground+(d.entry.drop!==undefined?'，落差约'+d.entry.drop+'格':'')+'。':''}${d.visible.map(v=>v.type+(v.density?' '+v.density:'')+' 约'+v.distance+'格').join('；')}`),
    '候选通路来自地形计算，尚未验证实际能走；?代表未确认。数据仅对应本轮朝向和位置。',
  ].join('\n'):space?.reason??'准备游戏后显示。';
  $("vitals").textContent = (s.health ?? "—") + " / " + (s.hunger ?? "—");
  $("tools").textContent = s.connected
    ? s.tools + " 个游戏工具 · " + s.calls + " 次模型请求"
    : "游戏工具尚未连接";
  $("prepare").disabled = ["running", "preparing", "pausing"].includes(
    s.status,
  );
  const pq = $("prepare-quick");
  if (pq) {
    pq.disabled = $("prepare").disabled;
    const readyToStart = ['ready','paused','running'].includes(s.status) && s.connected;
    pq.hidden = readyToStart;
    pq.className = readyToStart ? 'secondary' : 'primary';
  }
  $("start").disabled = !['ready','paused'].includes(s.status)||!(s.connected||s.setup?.steps?.every(row=>row.state==='done'));
  $("start").className = $("start").disabled ? 'secondary' : 'primary';
  $("pause").disabled = !["running", "ready", "preparing"].includes(s.status);
  $('pause').textContent=s.status==='preparing'?'取消准备':'暂停整局';
  $("stop").disabled = ["idle", "stopped", "preparing"].includes(s.status);
  $("start").textContent = s.status === "paused" ? "继续冒险" : "开始冒险";
  if (!settingsLoaded) {
    $("duration").value = s.settings.durationMinutes;
    $("native-hud").checked = s.settings.nativeHudEnabled !== false;
    $('minecraft-home').value=s.settings.minecraftHome||'';
    const option=document.createElement('option');option.value=s.settings.minecraftVersion||'auto';option.textContent=option.value;
    if(![...$('minecraft-version').options].some(x=>x.value===option.value))$('minecraft-version').append(option);
    $('minecraft-version').value=option.value;
    settingsLoaded = true;
  }
  for (const el of $("settings").elements)
    el.disabled = ["running", "preparing", "pausing"].includes(s.status);
  if(s.settings.world.startsWith('world-'))$('minecraft-version').disabled=true;
  $('cancel-prepare').disabled=s.status!=='preparing';
  $("events").replaceChildren(
    ...s.events
      .slice(-10)
      .reverse()
      .map((e) => {
        const li = document.createElement("li"),
          time = document.createElement("time");
        time.textContent = new Date(e.at).toLocaleTimeString("zh-CN", {
          hour12: false,
          timeZone: "Asia/Shanghai",
        });
        li.append(time, document.createTextNode(e.text));
        return li;
      }),
  );
}
async function refresh() {
  try {
    const r = await fetch("/api/state", { cache: "no-store" });
    render(await r.json());
  } catch {
    $("reason").textContent = "控制进程连接中断，请从桌面入口重新打开。";
  }
}
document
  .querySelectorAll("[data-action]")
  .forEach((b) => b.addEventListener("click", () => command(b.dataset.action)));
$("settings").addEventListener("submit", (e) => {
  e.preventDefault();
  void command("settings", {
    settings: currentSettings(),
  });
});
$('disable-streaming').onclick=()=>command('settings',{settings:{streamingEnabled:false,nativeHudEnabled:false}});
$('advisor-form').addEventListener('submit',async e=>{
  e.preventDefault();
  const text=$('advisor-input').value.trim();
  if(!text)return;
  await command('commander_send',{text,source:'人类指挥',kind:'human'});
  $('advisor-input').value='';
});
$('advisor-clear').onclick=async()=>{
  $('advisor-input').value='';
  await command('commander_clear',{source:'人类指挥',kind:'human'});
};
$('commander-inspect').onclick=async()=>{
  if(pending)return;
  pending=true;
  $('commander-inspect').disabled=true;
  $('notice').textContent='正在请指挥者纵观全局…';
  try{
    const r=await fetch('/api/control',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'commander_inspect'})});
    const d=await r.json();
    if(!r.ok)throw new Error(d.error);
    const dec=d.result?.decision?.decision;
    $('notice').textContent=dec==='advise'?'指挥者已下发新指令。':'指挥者巡检完成，本次选择保持沉默。';
    await refresh();
  }catch(e){
    $('notice').textContent='巡检失败：'+e.message;
  }finally{
    pending=false;
    if(latestState)renderCommanderPanel(latestState);
  }
};
$('toggle-models').onclick=()=>{
  modelsCollapsed=!modelsCollapsed;
  $('model-manager').classList.toggle('collapsed',modelsCollapsed);
  $('toggle-models').textContent=modelsCollapsed?'展开配置':'收起配置';
};
$('toggle-worlds').onclick=()=>{
  worldsCollapsed=!worldsCollapsed;
  $('world-manager').classList.toggle('collapsed',worldsCollapsed);
  $('toggle-worlds').textContent=worldsCollapsed?'展开存档管理':'收起存档管理';
};
$('header-model-chip').onclick=()=>{
  modelsCollapsed=false;
  $('model-manager').classList.remove('collapsed');
  $('toggle-models').textContent='收起配置';
  $('model-manager').scrollIntoView({behavior:'smooth',block:'center'});
};
function syncProviderFields(role){
  const provider=$(role+'-provider').value;
  const preset=providerPresets[provider];
  if(!preset)return;
  $(role+'-baseurl').value=preset.baseUrl||'';
  $(role+'-model').value=role==='commander'?preset.defaultCommanderModel:preset.defaultExecutorModel;
}
$('executor-provider').onchange=()=>syncProviderFields('executor');
$('commander-provider').onchange=()=>syncProviderFields('commander');
$('commander-mode').onchange=()=>updateCommanderModeVisibility();
$('executor-clear-key').onclick=()=>{
  executorClearKeyFlag=true;
  $('executor-key').value='';
  $('executor-key').placeholder='已标记清除本机 Key，点“保存模型配置”生效';
};
$('commander-clear-key').onclick=()=>{
  commanderClearKeyFlag=true;
  $('commander-key').value='';
  $('commander-key').placeholder='已标记清除本机 Key，点“保存模型配置”生效';
};
$('copy-external-prompt').onclick=async()=>{
  const promptText=[
    '请你接管我本机 Minecraft 自主游玩控制台的「上帝视角指挥者」角色（不消耗额外 API 额度）：',
    '1. 每隔 3 分钟调用 GET http://127.0.0.1:21940/api/commander/brief 获取完整上帝视角简报（含36格背包、近期动作、周围128格生物和结构坐标）。',
    '2. 如果执行者正在高效推进，调用 POST http://127.0.0.1:21940/api/commander/log 上报 {"decision":"silent","source":"外部 Agent","observation":"一句判断"}，不要打扰它。',
    '3. 如果发现浪费时间、缺物资、满包拉锯或有明显捷径，调用 POST http://127.0.0.1:21940/api/commander/log 上报 {"decision":"advise","source":"外部 Agent","observation":"一句判断","text":"给执行者的直接中文战略指令"}。',
  ].join('\n');
  try{
    await navigator.clipboard.writeText(promptText);
    $('models-notice').textContent='已复制外部 Agent 接管说明，可直接粘贴给 Antigravity / Codex / Claude Code！';
  }catch{
    $('models-notice').textContent='复制失败，请手动复制上方接口地址。';
  }
};
$('models-form').addEventListener('submit',async e=>{
  e.preventDefault();
  if(pending)return;
  const intervalMin=Number($('commander-interval').value);
  if(!Number.isFinite(intervalMin)||intervalMin<0.5||intervalMin>30){
    $('models-notice').textContent='巡检间隔限 0.5–30 分钟。';
    return;
  }
  const exDisabled=['running','preparing','pausing'].includes(latestState?.status);
  const payload={
    commander:{
      mode:$('commander-mode').value,
      intervalSeconds:Math.round(intervalMin*60),
      godView:$('commander-godview').checked,
      provider:$('commander-provider').value,
      baseUrl:$('commander-baseurl').value.trim(),
      model:$('commander-model').value.trim(),
      ...(commanderClearKeyFlag?{clearKey:true}:$('commander-key').value.trim()?{apiKey:$('commander-key').value.trim()}:{}),
    },
  };
  if(!exDisabled){
    payload.executor={
      provider:$('executor-provider').value,
      baseUrl:$('executor-baseurl').value.trim(),
      model:$('executor-model').value.trim(),
      ...(executorClearKeyFlag?{clearKey:true}:$('executor-key').value.trim()?{apiKey:$('executor-key').value.trim()}:{}),
    };
  }
  $('models-notice').textContent='正在保存…';
  await command('save_models',payload);
  $('executor-key').value='';
  $('commander-key').value='';
  executorClearKeyFlag=false;
  commanderClearKeyFlag=false;
  modelsLoaded=false;
  $('models-notice').textContent='配置已保存。';
  modelsCollapsed=true;
  $('model-manager').classList.add('collapsed');
  $('toggle-models').textContent='展开配置';
});
function fmtTokens(n){
  if(!Number.isFinite(n)||n<=0)return '0';
  if(n>=1e6)return (n/1e6).toFixed(2)+'M';
  if(n>=1e3)return (n/1e3).toFixed(1)+'k';
  return String(n);
}
function updateCommanderModeVisibility(){
  const mode=$('commander-mode').value;
  $('commander-builtin-fields').hidden=mode!=='builtin';
  $('commander-external-guide').hidden=mode!=='external';
  if(latestState?.models?.commander && mode!==latestState.models.commander.mode){
    const cmBadge=$('commander-key-badge');
    cmBadge.textContent='模式已切换（待保存）';
    cmBadge.className='key-badge warn';
  }
}
function renderBalances(s){
  const ex=s.models?.executor;
  const cm=s.models?.commander;
  const u=s.usage||{};
  const totalEx=(u.prompt||0)+(u.completion||0);
  if(ex?.supportsBalance&&s.modelProvider!=='bailian'){
    $('balance').textContent=s.balance?'¥'+Number(s.balance.total).toFixed(2):'—';
    $('refresh').hidden=false;
  }else{
    $('balance').textContent=s.modelProvider==='bailian'?'百炼计费':(ex?.label||'按厂商计费');
    $('refresh').hidden=true;
  }
  $('executor-usage-sub').textContent=ex
    ? `${ex.model} · 输入 ${fmtTokens(u.prompt)} / 缓存 ${fmtTokens(u.cached)} / 输出 ${fmtTokens(u.completion)}`
    : (totalEx?`已用 ${fmtTokens(totalEx)} token`:'');

  const cu=s.commanderUsage||{};
  if(!cm||cm.noCost){
    $('commander-balance').textContent='无消耗';
    $('commander-usage-sub').textContent=cm?.mode==='external'
      ? '外部 Agent / 人类接管'
      : cm?.mode==='builtin'
        ? '未填 Key，未启用自动调用'
        : '单 AI 模式（未启用指挥者）';
  }else if(cm.supportsBalance&&s.commanderBalance?.supported){
    $('commander-balance').textContent='¥'+Number(s.commanderBalance.total).toFixed(2);
    $('commander-usage-sub').textContent=`${cm.model} · 巡检 ${cu.calls||0} 次（指令 ${cu.adviseCount||0} / 沉默 ${cu.silentCount||0}）`;
  }else{
    $('commander-balance').textContent=cm.label?.replace(/（.*）/,'')||'按厂商计费';
    $('commander-usage-sub').textContent=`${cm.model} · 巡检 ${cu.calls||0} 次 · 输入 ${fmtTokens(cu.prompt)} / 输出 ${fmtTokens(cu.completion)}`;
  }
  const errParts=[s.balanceError,s.commanderBalanceError].filter(Boolean);
  $('balance-error').textContent=errParts.join(' · ');
}
function renderModelsPanel(s){
  const m=s.models;
  if(!m)return;
  providerPresets=m.presets||{};
  const ex=m.executor,cm=m.commander;
  const cmModeLabel=cm.mode==='builtin'?`内置 ${cm.label} (${cm.model}) / 每 ${(cm.intervalSeconds/60).toFixed(1).replace(/\.0$/,'')} 分钟`:cm.mode==='external'?'外部 Agent 接管（无消耗）':'已关闭（单 AI · 无消耗）';
  $('models-summary').textContent=`执行者：${ex.label} (${ex.model}) · 指挥者：${cmModeLabel}`;
  const chip=$('header-model-chip');
  if(chip)chip.textContent=`执行者：${ex.model} · 指挥者：${cm.mode==='builtin'?cm.model:cm.mode==='external'?'外部 Agent':'单 AI'}`;

  if(!modelsAutoInit){
    // Auto-collapse when executor key is ready (and builtin commander isn't missing key)
    modelsCollapsed=Boolean(ex.hasKey && (cm.mode!=='builtin' || cm.hasKey));
    modelsAutoInit=true;
  }
  $('model-manager').classList.toggle('collapsed',modelsCollapsed);
  $('toggle-models').textContent=modelsCollapsed?'展开配置':'收起配置';

  const exBadge=$('executor-key-badge');
  if(ex.hasKey){
    const srcLabel=ex.keySource==='local'?'本机已保存':ex.keySource==='dsh'?'复用 DSH 凭据':'环境变量';
    exBadge.textContent=`${srcLabel} (${ex.keyMask})`;
    exBadge.className='key-badge';
  }else{
    exBadge.textContent='未配置 Key';
    exBadge.className='key-badge warn';
  }
  const cmBadge=$('commander-key-badge');
  if(cm.mode==='off'){
    cmBadge.textContent='未启用 · 无消耗';
    cmBadge.className='key-badge nocost';
  }else if(cm.mode==='external'){
    cmBadge.textContent='外部接管 · 无消耗';
    cmBadge.className='key-badge nocost';
  }else if(cm.hasKey){
    cmBadge.textContent=`已配置 (${cm.keyMask})`;
    cmBadge.className='key-badge';
  }else{
    cmBadge.textContent='未填 Key · 无消耗';
    cmBadge.className='key-badge warn';
  }

  if(!modelsLoaded){
    $('executor-provider').value=ex.provider;
    $('executor-baseurl').value=ex.baseUrl||'';
    $('executor-model').value=ex.model||'';
    $('commander-mode').value=cm.mode;
    $('commander-interval').value=Number((cm.intervalSeconds/60).toFixed(1));
    $('commander-godview').checked=cm.godView!==false;
    $('commander-provider').value=cm.provider;
    $('commander-baseurl').value=cm.baseUrl||'';
    $('commander-model').value=cm.model||'';
    updateCommanderModeVisibility();
    modelsLoaded=true;
  }
  const exLocked=['running','preparing','pausing'].includes(s.status);
  for(const id of ['executor-provider','executor-baseurl','executor-model','executor-key','executor-clear-key']){
    $(id).disabled=exLocked;
  }
  if(!executorClearKeyFlag){
    $('executor-key').placeholder=ex.hasKey?`当前已有 Key (${ex.keyMask})，留空保持不变`:'请填入执行者 API Key';
  }
  if(!commanderClearKeyFlag){
    $('commander-key').placeholder=cm.hasKey?`当前已有 Key (${cm.keyMask})，留空保持不变`:'选填；留空不自动扣费';
  }
}
function renderCommanderPanel(s){
  const cm=s.models?.commander;
  const pill=$('commander-status-pill');
  if(s.commanderStatus==='inspecting'){
    pill.textContent='正在纵观全局…';
    pill.className='cmd-pill inspecting';
  }else if(cm?.mode==='builtin'){
    pill.textContent=s.status==='running'?`自动监控中（每 ${(cm.intervalSeconds/60).toFixed(1).replace(/\.0$/,'')} 分钟）`:'内置指挥者已就绪';
    pill.className='cmd-pill watching';
  }else if(cm?.mode==='external'){
    pill.textContent='外部 Agent 接管（无消耗）';
    pill.className='cmd-pill external';
  }else{
    pill.textContent='手动指挥 / 未启用自动';
    pill.className='cmd-pill';
  }
  $('commander-inspect').disabled=pending||cm?.mode!=='builtin'||!cm?.hasKey||s.commanderStatus==='inspecting';

  const logs=Array.isArray(s.commanderLogs)?s.commanderLogs:[];
  const key=logs.length?`${logs.length}:${logs.at(-1).seq}`:'0';
  if(key===lastCommanderLogKey)return;
  lastCommanderLogKey=key;
  const list=$('commander-logs');
  const nearBottom=list.scrollHeight-list.scrollTop-list.clientHeight<40;
  if(!logs.length){
    list.innerHTML='<li class="cmd-empty">暂无指挥记录。开启指挥者、外部 Agent 接管，或在下方打字后将在此持续滚动显示。</li>';
    return;
  }
  const decisionLabels={advise:'下发指令',silent:'保持沉默',clear:'清空指令',error:'巡检异常'};
  list.replaceChildren(...logs.map(item=>{
    const li=document.createElement('li');
    li.className='cmd-'+(item.decision||'silent');
    const time=new Date(item.at).toLocaleTimeString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'});
    const tagClass=item.kind==='human'?'human':(item.decision||'silent');
    const dur=Number.isFinite(item.elapsedMs)?` · ${(item.elapsedMs/1000).toFixed(1)}秒`:'';
    li.innerHTML=`<div class="cmd-meta"><time>${escape(time)}</time><span class="cmd-tag ${escape(tagClass)}">${escape(decisionLabels[item.decision]||item.decision)}</span><span>${escape(item.source)}${escape(dur)}</span></div>`+
      (item.observation?`<div class="cmd-obs">${escape(item.observation)}</div>`:'')+
      (item.text?`<div class="cmd-text">→ ${escape(item.text)}</div>`:'');
    return li;
  }));
  if(nearBottom||logs.length<=3){
    list.scrollTop=list.scrollHeight;
  }
}
$("overlay-url").textContent = location.origin + "/overlay?key=green";
await refresh();
await refreshWorlds();
void checkEnvironment(false);
setInterval(refresh, 1000);

function renderWorldControls(s){
 const key=s.settings.world+'@'+(s.settings.resolvedVersion||'1.21.4');
 if(worldKey&&worldKey!==key){settingsLoaded=false;$('world-select').value=key;void refreshWorlds();}
 worldKey=key;
 const current=worldRows.find(w=>w.id+'@'+w.version===key);
 $('world').textContent=current?.name||({rehearsal:'排练世界',live:'正式世界'})[s.settings.world]||'当前世界';
 $('world-current').textContent='当前：'+$('world').textContent+' · Java '+(s.settings.resolvedVersion||'1.21.4');
 const locked=!['idle','stopped','error'].includes(s.status)||s.setup?.running||worldBusy;
 $('new-world').disabled=locked;$('world-select').disabled=locked;$('switch-world').disabled=locked||$('world-select').value===key;
 $('delete-world').disabled=locked||!worldRows.find(w=>w.id+'@'+w.version===$('world-select').value)?.deletable;
 $('world-help').textContent=locked?'请先点“保存并停止”，再新建或切换。现有存档会保留。':'选中存档后点“切换世界”，再准备游戏；各世界的背包、地形和AI记忆分别保存。';
}
async function refreshWorlds(){
 try{const r=await fetch('/api/worlds',{cache:'no-store'}),d=await r.json();if(!r.ok)throw Error(d.error);
  const selected=$('world-select').value;worldRows=d.worlds;
  $('world-select').replaceChildren(...worldRows.map(w=>{const o=document.createElement('option');o.value=w.id+'@'+w.version;o.textContent=w.name+' · Java '+w.version+(w.generated?'':' · 待首次准备');return o;}));
  $('world-select').value=worldRows.some(w=>w.id+'@'+w.version===selected)?selected:worldKey;
  if(latestState)renderWorldControls(latestState);
 }catch(e){$('world-help').textContent='存档列表读取失败：'+e.message;}
}
$('world-select').onchange=()=>{if(latestState)renderWorldControls(latestState);};
$('switch-world').onclick=async()=>{
 const row=worldRows.find(w=>w.id+'@'+w.version===$('world-select').value);if(!row)return;
 await worldCommand('select_world',{world:row.id,version:row.version});
};
$('new-world').onclick=()=>{
 const versions=latestState?.environment?.versions||[];
 $('world-version').replaceChildren(...(versions.length?versions:[{id:latestState.settings.resolvedVersion||'1.21.4'}]).map(v=>{const o=document.createElement('option');o.value=v.id;o.textContent='Java '+v.id;return o;}));
 $('world-version').value=latestState.settings.resolvedVersion||'1.21.4';
 $('new-world-form').reset();$('world-version').value=latestState.settings.resolvedVersion||'1.21.4';$('world-error').textContent='';$('world-dialog').showModal();$('world-name').focus();
};
$('cancel-world').onclick=()=>$('world-dialog').close();
$('delete-world').onclick=()=>{worldToDelete=worldRows.find(w=>w.id+'@'+w.version===$('world-select').value);if(!worldToDelete)return;$('delete-world-name').textContent='“'+worldToDelete.name+'” · Java '+worldToDelete.version;$('delete-world-dialog').showModal();};
$('cancel-delete-world').onclick=()=>$('delete-world-dialog').close();
$('confirm-delete-world').onclick=async()=>{if(worldToDelete)await worldCommand('delete_world',{world:worldToDelete.id,version:worldToDelete.version});};
$('new-world-form').onsubmit=async e=>{e.preventDefault();await worldCommand('create_world',{name:$('world-name').value,version:$('world-version').value,seed:$('world-seed').value});};
async function worldCommand(action,payload){
 if(worldBusy||pending)return;worldBusy=true;$('create-world').disabled=true;$('confirm-delete-world').disabled=true;
 try{const r=await fetch('/api/control',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...payload})}),d=await r.json();if(!r.ok)throw Error(d.error);
  settingsLoaded=false;$('world-dialog').close();$('delete-world-dialog').close();$('notice').textContent=d.state.reason;await refresh();await refreshWorlds();await checkEnvironment(false);
 }catch(e){$('world-error').textContent=e.message;$('notice').textContent=e.message;}
 finally{worldBusy=false;$('create-world').disabled=false;$('confirm-delete-world').disabled=false;if(latestState)renderWorldControls(latestState);}
}

function renderPreparation(s){
 const setup=s.setup,env=s.environment,busy=['preparing','running','pausing'].includes(s.status);
 if(!setupUserToggled && env && env.checks?.some(c=>c.state==='missing'||c.state==='failed'))setupCollapsed=false;
 document.querySelector('.preparation').classList.toggle('collapsed',setupCollapsed);
 $('toggle-setup').hidden=false;$('toggle-setup').textContent=setupCollapsed?'展开准备详情':'收起准备详情';
 $('setup-title').textContent=setupCollapsed?(s.status==='ready'||s.status==='running'||s.status==='paused'?'游戏环境已就绪':'游戏环境与准备'):'先准备好这一局';
 $('setup-description').textContent=setupCollapsed?'Minecraft Java '+(s.settings.resolvedVersion||env?.preparedVersion||s.settings.minecraftVersion||'auto')+' · '+(s.connected?'已连接游戏，点击开始或继续冒险。':'环境已就绪，点上方“准备游戏”即可启动。'):'先确认已有环境，仅缺失时下载；同一版本复用原目录和缓存。';
 $('check-environment').disabled=busy||checkBusy;$('choose-directory').disabled=busy||directoryBusy;$('cancel-prepare').hidden=s.status!=='preparing';
 if(env){
  const selected=$('minecraft-version').value;
  for(const v of env.versions){if(![...$('minecraft-version').options].some(x=>x.value===v.id)){const opt=document.createElement('option');opt.value=v.id;opt.textContent='Java '+v.id+(v.compiled?'':' · 当前包尚未包含');$('minecraft-version').append(opt);}}
  if([...$('minecraft-version').options].some(x=>x.value===selected))$('minecraft-version').value=selected;
  $('environment-checks').innerHTML=env.checks.map(c=>`<li class="check ${escape(c.state)}"><span class="check-symbol" aria-hidden="true">${c.state==='ready'?'✓':c.state==='installable'?'↓':'!'}</span><div><strong>${escape(c.title)}</strong><p>${escape(c.detail)}</p>${c.state==='missing'||c.state==='failed'?'<small>'+escape(c.hint)+'</small>':''}</div><span class="check-label">${({ready:'已就绪',installable:'自动准备',missing:'需要处理',failed:'不兼容'})[c.state]||c.state}</span></li>`).join('');
  $('setup-summary').textContent=env.selectedVersion?'将使用 Minecraft Java '+env.selectedVersion+'；其他版本使用独立世界。':'先安装游戏或选择已有文件夹，然后点准备游戏。';
  const unique=[...new Set(env.games.map(g=>g.version))];$('detected-games').replaceChildren(...unique.map(v=>{const b=document.createElement('button');b.type='button';b.className='game-chip';b.textContent='已找到 '+v;b.disabled=busy||s.settings.world.startsWith('world-')&&v!==s.settings.resolvedVersion;b.onclick=()=>{$('minecraft-version').value=v;};return b;}));
 }else{
  $('environment-checks').innerHTML='<li>请重新检查当前世界对应的游戏环境。</li>';$('detected-games').replaceChildren();$('setup-summary').textContent='将核对当前世界对应的游戏版本。';
 }
 if(!setup)return;
 const hasProgress=setup.steps.some(row=>row.state!=='pending');$('setup-progress').hidden=!hasProgress;
 const active=setup.steps.find(row=>row.id===setup.active);$('progress-title').textContent=active?.title||(s.status==='ready'?'游戏准备完成':setup.error?.code==='CANCELLED'?'准备已取消':'本次准备记录');
 const idle=Math.floor((Date.now()-setup.updatedAt)/1000);$('progress-time').textContent=setup.running?(idle>=15?'已有 '+idle+' 秒没有新进度':'正在处理'):'已结束';
 const p=setup.progress,bar=$('download-progress');if(p?.total>0)bar.value=Math.min(100,p.received/p.total*100);else if(p?.filesTotal>0)bar.value=p.filesDone/p.filesTotal*100;else if(setup.running)bar.removeAttribute('value');else bar.value=s.status==='ready'?100:0;
 const mb=n=>(n/1048576).toFixed(1)+' MB';$('download-detail').textContent=p?[p.file,p.total?mb(p.received||0)+' / '+mb(p.total):'',p.filesTotal?'文件 '+p.filesDone+' / '+p.filesTotal:'',p.retrying?'正在重试下载':''].filter(Boolean).join(' · '):active?.detail||'';
 if(setup.running&&idle>=45)$('download-detail').textContent+=' · 这一步耗时较长；仍可取消，重试会复用完整下载。';
 $('setup-steps').innerHTML=setup.steps.map((row,i)=>`<li class="${escape(row.state)}"><span>${row.state==='done'?'✓':row.state==='failed'?'!':i+1}</span><div><strong>${escape(row.title)}</strong>${row.state!=='pending'?'<p>'+escape(row.detail||'')+'</p>':''}</div><small>${({pending:'等待',running:'进行中',done:'完成',failed:'未完成',cancelled:'已取消'})[row.state]}</small></li>`).join('');
 const error=setup.error,blocking=error&&error.code!=='CANCELLED';$('setup-problem').hidden=!blocking;
 if(blocking){
  $('problem-title').textContent=error.title;$('problem-hint').textContent=error.hint;$('problem-detail').textContent=error.detail+'\n错误编号：'+error.code;
  $('retry-setup').hidden=!error.retryable;$('fix-directory').hidden=error.code!=='GAME_MISSING';
  const key=setup.startedAt+'|'+error.code;if(lastErrorShown!==key){lastErrorShown=key;$('dialog-title').textContent=error.title;$('dialog-hint').textContent=error.hint;$('dialog-step').textContent='发生在：'+(setup.steps.find(x=>x.id===error.step)?.title||error.step);$('dialog-retry').hidden=!error.retryable||error.code==='GAME_MISSING';$('dialog-directory').hidden=error.code!=='GAME_MISSING';if(!$('error-dialog').open)$('error-dialog').showModal();}
 }
}
async function checkEnvironment(save=true){
 if(checkBusy)return;checkBusy=true;$('check-environment').disabled=true;
 try{if(save){await command('settings',{settings:currentSettings()});}const r=await fetch('/api/environment',{cache:'no-store'});if(!r.ok)throw Error((await r.json()).error);const report=await r.json();if(latestState){latestState.environment=report;renderPreparation(latestState);}}
 catch(e){$('setup-summary').textContent='检查未完成：'+e.message;}finally{checkBusy=false;$('check-environment').disabled=false;}
}
$('check-environment').onclick=()=>checkEnvironment();
$('toggle-setup').onclick=()=>{setupUserToggled=true;setupCollapsed=!setupCollapsed;if(latestState)renderPreparation(latestState);};
$('choose-directory').onclick=async()=>{if(directoryBusy)return;directoryBusy=true;const b=$('choose-directory');b.disabled=true;b.textContent='等待选择…';try{const r=await fetch('/api/control',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'choose_directory'})});const d=await r.json();if(!r.ok)throw Error(d.error);if(d.folder){$('minecraft-home').value=d.folder;await checkEnvironment();}}catch(e){$('setup-summary').textContent=e.message;}finally{directoryBusy=false;b.disabled=false;b.textContent='选择文件夹';}};
function focusDirectory(){$('error-dialog').close();$('settings').scrollIntoView({behavior:'smooth',block:'center'});$('minecraft-home').focus();}
$('fix-directory').onclick=focusDirectory;$('dialog-directory').onclick=focusDirectory;
$('retry-setup').onclick=()=>command('prepare');$('dialog-retry').onclick=()=>{$('error-dialog').close();void command('prepare');};$('dialog-dismiss').onclick=()=>$('error-dialog').close();
$('copy-diagnostics').onclick=async()=>{const s=latestState;const text=JSON.stringify({version:'0.3.6',status:s.status,game:s.settings.resolvedVersion||s.settings.minecraftVersion,environment:s.environment,setup:s.setup,events:s.events.slice(-8)},null,2);try{await navigator.clipboard.writeText(text);$('notice').textContent='诊断信息已复制，可发给维护者排查。';}catch{$('problem-detail').textContent=text;$('problem-detail').parentElement.open=true;}};
