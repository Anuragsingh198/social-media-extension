// Resumable, disk-backed production workflow.
const projectRoot=id=>'projects/'+id+'/';
let currentState=null, control='run', busy=false, health=null, flowResolve=null;
let leaseLost=false;
let activeBrowserTask=null;
async function browserTask(tabId,message) {
  if(control!=='run' || leaseLost) return {ok:false,submitted:false,error:'Stopped before submission.'};
  const taskId=crypto.randomUUID();
  activeBrowserTask={tabId,taskId};
  try {return await chrome.tabs.sendMessage(tabId,{...message,taskId});}
  finally {if(activeBrowserTask?.taskId===taskId) activeBrowserTask=null;}
}
async function interruptCurrentWait() {
  const task=activeBrowserTask;
  if(task) await chrome.tabs.sendMessage(task.tabId,{type:'studioStop',taskId:task.taskId}).catch(()=>{});
  if(studioFlowRunId) await send({type:'stop',runId:studioFlowRunId});
}
function startLeaseChannel(id) {
  let port=null,closed=false,retry=null;
  function connect() {
    if(closed) return;
    try {
      port=chrome.runtime.connect({name:'story-studio-lease'});
      port.onDisconnect.addListener(()=>{if(!closed) retry=setTimeout(connect,1000);});
      port.postMessage({id});
    } catch {if(!closed) retry=setTimeout(connect,1000);}
  }
  connect();
  return ()=>{closed=true;clearTimeout(retry);try {port?.disconnect();} catch {}};
}
globalThis.flowCompletion=null;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const value=id=>$(id).value.trim();
const asJson=text=>parseModelJson(text);
const normalizeText=s=>String(s).replace(/[“”]/g,'"').replace(/[‘’]/g,"'").replace(/\s+/g,' ').trim();
const validName=s=>typeof s==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(s);
const fill=(template,vars)=>template.replace(/\{\{(\w+)\}\}/g,(m,k)=>vars[k] ?? m);
function setPasswordVisible(button,visible) {
  const input=$(button.dataset.for);
  input.type=visible?'text':'password';
  const label=button.dataset.for==='drivePassword'?'restore password':'project password';
  button.setAttribute('aria-pressed',String(visible));
  button.setAttribute('aria-label',(visible?'Hide ':'Show ')+label);
  button.title=visible?'Hide password':'Show password';
}
function hidePasswords() {
  document.querySelectorAll('.toggle-password').forEach(button=>setPasswordVisible(button,false));
}
if(typeof document!=='undefined') document.querySelectorAll('.toggle-password').forEach(button=>{
  button.addEventListener('click',()=>setPasswordVisible(button,$(button.dataset.for).type==='password'));
});
function showProjectActions(mode) {
  $('projectPassword').autocomplete=mode==='locked'?'current-password':'new-password';
  $('projectPasswordLabel').textContent={
    new:'New project password',
    legacy:'Set a password for the selected project',
    locked:'Enter the selected project password',
    unlocked:'Project password'
  }[mode] || 'Project password';
  $('projectPassword').placeholder=mode==='locked'?'Enter existing password':
    mode==='unlocked'?'Project unlocked':'At least 12 characters';
  $('projectPassword').disabled=false;
  $('btnLockProject').hidden=mode!=='unlocked';
  $('btnCreateProject').hidden=mode!=='new';
  $('btnUnlockProject').hidden=mode!=='locked';
  $('btnProtectProject').hidden=mode!=='legacy';
}
let visualObserver=null;
const visualUrls=new Set();
let previewUrl=null, previewProject=null, previewGeneration=0;
function clearFinalPreview() {
  previewGeneration++;
  const player=$('finalPlayer');
  player.pause();player.removeAttribute('src');player.load();player.hidden=true;
  $('finalDownload').hidden=true;$('finalDownload').removeAttribute('href');
  if(previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl=null;previewProject=null;
  $('finalPreview').hidden=true;$('previewStatus').textContent='';
  $('btnPreviewFinal').disabled=false;$('btnPreviewFinal').textContent='Watch video';
}
function offerFinalPreview(id) {
  if(value('projectSelect')!==id) return;
  if(previewProject===id && !$('finalPreview').hidden) return;
  clearFinalPreview();previewProject=id;$('finalPreview').hidden=false;
}
$('btnPreviewFinal').onclick=async()=>{
  const id=previewProject, generation=previewGeneration;
  if(!id || value('projectSelect')!==id) return;
  const button=$('btnPreviewFinal'),status=$('previewStatus'),player=$('finalPlayer');
  if(previewUrl) {player.hidden=false;player.play().catch(()=>{});return;}
  button.disabled=true;status.textContent='Loading finished video…';
  try {
    const blob=await Companion.get(projectRoot(id)+'output/final.mp4');
    if(generation!==previewGeneration || value('projectSelect')!==id) return;
    previewUrl=URL.createObjectURL(blob.slice(0,blob.size,'video/mp4'));
    player.src=previewUrl;player.hidden=false;
    $('finalDownload').href=previewUrl;$('finalDownload').hidden=false;
    button.textContent='Play video';status.textContent='Use the player controls to pause or seek.';
    player.play().catch(()=>{});
  } catch(e) {
    if(generation===previewGeneration) status.textContent='Could not load video: '+e.message;
  } finally {if(generation===previewGeneration) button.disabled=false;}
};
if(typeof window!=='undefined') window.addEventListener('pagehide',()=>{if(previewUrl) URL.revokeObjectURL(previewUrl);});
function clearVisualReview() {
  visualObserver?.disconnect();visualObserver=null;
  for(const url of visualUrls) URL.revokeObjectURL(url);
  visualUrls.clear();$('visualRows').replaceChildren();
}
function appendVisualReview(shot,project=currentState.id) {
  const row=document.createElement('div');row.style.cssText='padding:8px 0;border-bottom:1px solid #444';
  const label=document.createElement('div');
  label.textContent=shot.chunkId+' · '+shot.id+' · '+shot.start.toFixed(1)+'–'+shot.end.toFixed(1)+'s';row.append(label);
  const asset=shot.assets?.[0];
  if(asset) {
    const preview=document.createElement(asset.type==='image'?'img':'video');
    preview.style.cssText='display:block;max-width:100%;max-height:180px;margin-top:4px';
    if(asset.type==='video') {preview.controls=true;preview.preload='none';}
    const load=async()=>{
      try {
        const blob=await Companion.get(projectRoot(project)+asset.file);
        if(!preview.isConnected) return;
        const url=URL.createObjectURL(blob);visualUrls.add(url);preview.src=url;
      } catch(e) {label.textContent+=' · Preview unavailable';}
    };
    row.append(preview);
    if(asset.type==='image') {
      if(!visualObserver) visualObserver=new IntersectionObserver(entries=>{
        for(const e of entries) if(e.isIntersecting) {visualObserver.unobserve(e.target);e.target.loadPreview();}
      });
      row.loadPreview=load;visualObserver.observe(row);
    } else {
      const button=document.createElement('button');button.textContent='Load video preview';
      button.onclick=()=>{button.disabled=true;load();};row.append(button);
    }
  }
  $('visualRows').append(row);
}
const pathFor=(rel)=>projectRoot(currentState.id)+rel;
const withImageInstructions=text=>text.includes(StudioVisuals.imageInstructions)?text:text+'\n\n'+StudioVisuals.imageInstructions;
const withVideoInstructions=text=>text.includes(StudioVisuals.videoInstructions)?text:text+'\n\n'+StudioVisuals.videoInstructions;
async function checkpoint(message) {
  if(message) {
    const entry=new Date().toISOString()+' '+message;
    currentState.logs.push(entry);
    studioLog(message);
  }
  currentState.updated=new Date().toISOString();
  await Companion.write(pathFor('project-state.json'),JSON.stringify(currentState,null,2),'application/json');
  await Companion.write(pathFor('logs/workflow.log'),currentState.logs.join('\n')+'\n');
}
async function boundary() {
  if(leaseLost) throw new Error('Project lease expired. Check the current task before resuming.');
  if(control!=='run') {
    currentState.status=control==='pause' || control==='handoff'?'paused':'stopped';
    await checkpoint('Workflow '+currentState.status+'.');
    throw new Error('Workflow '+currentState.status+'.');
  }
}
async function loadPrompts() {
  $('storyPrompt').value=await Companion.text('prompts/story-generation.md');
  $('scenePrompt').value=withImageInstructions(withVideoInstructions(await Companion.text('prompts/scene-generation.md')));
  if(!await Companion.exists('prompts/visual-generation.md'))
    await Companion.write('prompts/visual-generation.md',StudioVisuals.defaultPrompt,'text/markdown');
  $('visualPrompt').value=withImageInstructions(withVideoInstructions(await Companion.text('prompts/visual-generation.md')));
}
async function ensureProjectPrompts() {
  for(const name of ['story-generation.md','scene-generation.md','visual-generation.md']) {
    const dest=pathFor('prompts/'+name);
    if(!await Companion.exists(dest))
      await Companion.write(dest,await Companion.text('prompts/'+name),'text/markdown');
  }
}
async function refreshProjects() {
  const ids=await Companion.json('/v1/projects');
  const select=$('projectSelect'), previous=select.value;
  select.replaceChildren(new Option('New project',''));
  for(const id of ids) select.add(new Option(id,id));
  if(ids.includes(previous)) select.value=previous;
}
async function connect() {
  const token=value('companionToken');
  if(token) await chrome.storage.local.set({companionToken:token});
  health=await Companion.json('/v1/health');
  $('connectionStatus').textContent=health.ffmpeg?'Connected · FFmpeg ready':'Connected · FFmpeg missing';
  await loadPrompts(); await refreshProjects();
  const prefs=await Companion.json('/v1/file/memory/preferences.json').catch(()=>null);
  if(prefs && Object.keys(prefs).length) applyPrefs(prefs);
  studioLog('Local companion connected.');
}
function preferences() {
  let settings;
  try {settings=JSON.parse(value('voiceSettings') || '{}');} catch {throw new Error('Voice settings must be valid JSON.');}
  if(!settings || Array.isArray(settings) || typeof settings!=='object') throw new Error('Invalid voice settings.');
  const clipSeconds=Number(value('clipSeconds'));
  if(!Number.isFinite(clipSeconds) || clipSeconds<1 || clipSeconds>10) throw new Error('Clip length must be 1–10 seconds.');
  const visualSeconds=Number(value('visualSeconds'));
  if(!Number.isFinite(visualSeconds) || visualSeconds<2 || visualSeconds>10) throw new Error('Visual target must be 2–10 seconds.');
  return {ratio:value('studioRatio'),clipSeconds,visualMode:value('visualMode'),visualSeconds,voiceId:value('voiceId'),voiceLabel:value('voiceLabel'),
    voiceSettings:settings,reuseCharacters:$('reuseCharacters').checked,burnSubtitles:$('burnSubtitles').checked,
    retryChecks:Math.max(0,Math.min(5,Number(value('retryCount'))||0)),
    musicVolume:Math.max(0,Math.min(0.3,Number(value('musicVolume'))||0))};
}
function applyPrefs(p) {
  $('visualMode').value=p.visualMode || 'image';
  $('visualSeconds').value=p.visualSeconds || 6;
  for(const [key,id] of Object.entries({ratio:'studioRatio',clipSeconds:'clipSeconds',visualMode:'visualMode',visualSeconds:'visualSeconds',voiceId:'voiceId',voiceLabel:'voiceLabel',retryChecks:'retryCount',musicVolume:'musicVolume'}))
    if(p[key]!==undefined) $(id).value=p[key];
  if(p.voiceSettings) $('voiceSettings').value=JSON.stringify(p.voiceSettings);
  if(p.reuseCharacters!==undefined) $('reuseCharacters').checked=p.reuseCharacters;
  if(p.burnSubtitles!==undefined) $('burnSubtitles').checked=p.burnSubtitles;
}
$('btnConnect').onclick=()=>connect().catch(e=>{$('connectionStatus').textContent='Connection failed';studioLog(e.message);});
$('btnSavePrompts').onclick=async()=>{
  try {
    if(busy) throw new Error('Pause the workflow before editing prompts.');
    if(!value('storyPrompt').includes('{{topic}}') || !value('scenePrompt').includes('{{story}}') ||
      !['{{chunk}}','{{scenes}}','{{mode}}','{{seconds}}'].every(s=>value('visualPrompt').includes(s)))
      throw new Error('Keep the required placeholders in each master prompt.');
    const id=value('projectSelect'),prefix=id?projectRoot(id)+'prompts/':'prompts/';
    if(id && !(await Companion.post('/v1/access/status',{id})).authorized) throw new Error('Unlock the project first.');
    await Companion.write(prefix+'story-generation.md',value('storyPrompt'),'text/markdown');
    await Companion.write(prefix+'scene-generation.md',value('scenePrompt'),'text/markdown');
    await Companion.write(prefix+'visual-generation.md',value('visualPrompt'),'text/markdown');
    studioLog('Master prompts saved '+(id?'to the project.':'as defaults.'));
  } catch(e){studioLog(e.message);}
};
async function selectState() {
  const id=$('projectSelect').value;
  if(id) {
    if(!validName(id)) throw new Error('Invalid project ID.');
    const access=await Companion.post('/v1/access/status',{id});
    if(!access.authorized) throw new Error('Unlock the selected project with its password first.');
    currentState=JSON.parse(await Companion.text(projectRoot(id)+'project-state.json'));
    if(currentState.id!==id) throw new Error('Project state does not match its directory.');
    $('studioTitle').value=currentState.title;
    $('studioIdea').value=currentState.topic;
    applyPrefs(currentState.settings);
  } else {
    const title=value('studioTitle'),topic=value('studioIdea');
    if(!title || !topic) throw new Error('Enter a title and story description.');
    const slug=title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,42) || 'project';
    const id=slug+'-'+crypto.randomUUID().slice(0,8);
    const password=$('projectPassword').value;
    if(password.length<12) throw new Error('Enter a new project password of at least 12 characters.');
    const created=await Companion.post('/v1/access/create',{id,password});
    await Companion.setSession(id,created.session);$('projectPassword').value='';
    currentState={version:1,id,title,topic,settings:preferences(),status:'new',logs:[],
      operations:{story:'pending',scenes:'pending'},audio:{},video:{},created:new Date().toISOString()};
    await checkpoint('Created project.');
    $('projectSelect').add(new Option(id,id));$('projectSelect').value=id;
    hidePasswords();showProjectActions('unlocked');
  }
  await chrome.storage.local.set({lastCompanionProject:currentState.id});
  await chrome.storage.local.set({activeCompanionProject:{id:currentState.id,title:currentState.title}});
}
$('btnCreateProject').onclick=async()=>{
  try {
    if(busy) throw new Error('Pause the workflow first.');
    if(value('projectSelect')) throw new Error('Select New project first.');
    await selectState();
    $('accessStatus').textContent='Project created and unlocked. Click Run / resume project to generate it.';
  } catch(e) {$('accessStatus').textContent=e.message;}
};
$('btnUnlockProject').onclick=async()=>{
  try {
    const id=value('projectSelect'),password=$('projectPassword').value;
    if(!id) throw new Error('Select a saved project first.');
    const result=await Companion.post('/v1/access/unlock',{id,password});
    await Companion.setSession(id,result.session);$('projectPassword').value='';hidePasswords();
    $('accessStatus').textContent='Project unlocked for this Chrome session.';
    await $('projectSelect').onchange();
  } catch(e) {$('accessStatus').textContent=e.message;}
};
$('btnProtectProject').onclick=async()=>{
  try {
    if(busy) throw new Error('Pause the workflow first.');
    const id=value('projectSelect'),password=$('projectPassword').value;
    if(!id) throw new Error('Select a legacy project first.');
    const result=await Companion.post('/v1/access/protect',{id,password});
    await Companion.setSession(id,result.session);$('projectPassword').value='';hidePasswords();showProjectActions('unlocked');
    $('accessStatus').textContent=result.warning || 'Password protection enabled.';
  } catch(e) {$('accessStatus').textContent=e.message;}
};
$('btnLockProject').onclick=async()=>{
  try {
    if(busy) throw new Error('Pause the workflow first.');
    const id=value('projectSelect');if(!id) throw new Error('Select a project first.');
    await Companion.post('/v1/access/lock',{id});
    await Companion.setSession(id,null);
    await $('projectSelect').onchange();
  } catch(e) {$('accessStatus').textContent=e.message;}
};
async function paidPost(route,data) {
  const retries=currentState.settings.retryChecks;
  for(let attempt=0;;attempt++) {
    try {return await Companion.post(route,data);}
    catch(e) {
      // Only retry an explicit rate-limit rejection. Other failures may have been billed.
      if(e.status!==429 || attempt>=retries) throw e;
      const numeric=Number(e.retryAfter);
      const date=Date.parse(e.retryAfter || '');
      const seconds=Number.isFinite(numeric) && numeric>0?numeric:
        Number.isFinite(date)?Math.max(1,(date-Date.now())/1000):Math.min(60,2**(attempt+1));
      await checkpoint('Rate limited. Waiting '+Math.ceil(seconds)+' seconds before retry.');
      const until=Date.now()+Math.min(300,seconds)*1000;
      while(Date.now()<until) {await delay(Math.min(1000,until-Date.now()));await boundary();}
      if(seconds>300) throw new Error('Rate limit exceeds five minutes. Retry later.');
    }
  }
}
async function writer(prompt,task) {
  if(control!=='run') {
    if(['story','scenes'].includes(task)) currentState.operations[task]='pending';
    await boundary();
  }
  if(health.claudeApi) {
    const result=await paidPost('/v1/claude',{prompt,project:currentState.id,task});
    if(!result.text) throw new Error('Claude returned no text.');
    return result.text;
  }
  const tab=await siteTab('claude');
  await chrome.scripting.executeScript({target:{tabId:tab.id},files:['assistant.js']});
  const result=await browserTask(tab.id,{type:'studioRunText',site:'claude',task,prompt,projectId:currentState.id});
  if(!result?.ok && control!=='run' && ['story','scenes'].includes(task)) currentState.operations[task]='pending';
  if(!result?.ok) throw new Error(result?.error || 'Claude did not respond.');
  return result.resultText;
}
async function operation(name,fn) {
  const state=currentState.operations[name];
  if(state==='done') return;
  if(state==='inflight') throw new Error(name+' may have been submitted already. Check the site and reset this item to retry.');
  await boundary();
  currentState.operations[name]='inflight';await checkpoint('Starting '+name+'.');
  await fn();
  currentState.operations[name]='done';await checkpoint('Completed '+name+'.');
}
function validatePlan(plan,story) {
  if(!plan || !Array.isArray(plan.chunks) || !plan.chunks.length) throw new Error('Scene plan has no chunks.');
  const ids=new Set(), check=id=>{if(!validName(id) || ids.has(id)) throw new Error('Invalid or duplicate ID: '+id);ids.add(id);};
  for(const chunk of plan.chunks) {
    check(chunk.id);
    if(typeof chunk.text!=='string' || !chunk.text.trim() || chunk.text.length>5000 || !Array.isArray(chunk.scenes) || !chunk.scenes.length)
      throw new Error('Invalid narration chunk '+chunk.id+'.');
    for(const scene of chunk.scenes) {
      check(scene.id);
      for(const key of ['narration','visual_description','flow_prompt','characters','environment','camera','emotion','transition'])
        if(typeof scene[key]!=='string' || !scene[key].trim()) throw new Error('Missing '+key+' in '+scene.id+'.');
      if(!Number.isFinite(scene.estimated_seconds) || scene.estimated_seconds<=0) throw new Error('Invalid duration in '+scene.id+'.');
    }
    if(normalizeText(chunk.scenes.map(s=>s.narration).join(' '))!==normalizeText(chunk.text))
      throw new Error('Scenes must partition chunk '+chunk.id+' verbatim.');
  }
  if(normalizeText(plan.chunks.map(c=>c.text).join(' '))!==normalizeText(StudioTiming.spoken(story)))
    throw new Error('Chunks must partition the complete story verbatim.');
  return plan;
}
function sceneMarkdown(plan) {
  const sections=plan.chunks.map(c=>'## '+c.id+'\n\n'+c.text+'\n\n'+c.scenes.map(s=>
    '### '+s.id+'\n\n'+['narration','estimated_seconds','visual_description','flow_prompt','characters','environment','camera','emotion','transition']
      .map(k=>'**'+k+'**\n\n'+s[k]).join('\n\n')+
      (s.sequence_id?'\n\n**sequence_id**\n\n'+s.sequence_id:'')+
      (s.continuity?'\n\n**continuity**\n\n'+JSON.stringify(s.continuity,null,2):'')
    ).join('\n\n')).join('\n\n');
  return '# Scene breakdown\n\n'+sections+'\n\n```flow-scenes-json\n'+JSON.stringify(plan,null,2)+'\n```\n';
}
function parseSceneMarkdown(md,story) {
  const match=md.match(/```flow-scenes-json\s*([\s\S]*?)```/);
  if(!match) throw new Error('Scene Markdown is missing its machine-readable block.');
  return validatePlan(JSON.parse(match[1]),story);
}
function normalizeStoryMarkdown(raw,title) {
  let story=String(raw || '').trim()
    .replace(/^```(?:markdown|md)?[ \t]*\n/i,'')
    .replace(/\n```\s*$/,'').trim();
  if(!story || !StudioTiming.spoken(story)) throw new Error('Claude returned an empty story.');
  const first=story.split('\n')[0];
  if(/^#{1,6}\s+/.test(first)) {
    story=story.replace(/^#{1,6}\s+/,'# ');
  } else {
    story='# '+String(title || 'Story').replace(/[\r\n]/g,' ')+'\n\n'+story;
  }
  return story+'\n';
}
async function generateStory() {
  await operation('story',async()=>{
    const template=await Companion.text(pathFor('prompts/story-generation.md'));
    const raw=await writer(fill(template,{title:currentState.title,topic:currentState.topic}),'story');
    const story=normalizeStoryMarkdown(raw,currentState.title);
    await Companion.write(pathFor('story.md'),story,'text/markdown');
    if(await Companion.text(pathFor('story.md'))!==story) throw new Error('Story verification failed.');
    
  });
}
async function generatePlan() {
  await operation('scenes',async()=>{
    const story=await Companion.text(pathFor('story.md'));
    const template=await Companion.text(pathFor('prompts/scene-generation.md'));
    let prompt=fill(template,{title:currentState.title,story});
    prompt=withImageInstructions(prompt);
    if(['video','mixed'].includes(currentState.settings.visualMode)) prompt=withVideoInstructions(prompt);
    if(currentState.settings.reuseCharacters) {
      const file=pathFor('assets/character-profile.json');
      if(await Companion.exists(file))
        prompt+='\n\nReusable character and style references, where relevant:\n'+await Companion.text(file);
    }
    const raw=await writer(prompt,'scenes');
    const plan=validatePlan(asJson(raw),story), md=sceneMarkdown(plan);
    await Companion.write(pathFor('scenes.md'),md,'text/markdown');
    parseSceneMarkdown(await Companion.text(pathFor('scenes.md')),story);
  });
}
async function readPlan() {
  const story=await Companion.text(pathFor('story.md'));
  return parseSceneMarkdown(await Companion.text(pathFor('scenes.md')),story);
}
async function probe(rel) {return Companion.post('/v1/probe',{project:currentState.id,file:rel});}
async function normalizeAudio(file) {
  return Companion.post('/v1/normalize-audio',{project:currentState.id,file});
}
function assetBase(id) {
  const attempt=currentState.attempts?.[id] || 1;
  return attempt===1?id:id+'_r'+attempt;
}
async function ensureAudio(chunk) {
  let entry=currentState.audio[chunk.id];
  if(entry?.status==='done') {
    if(await Companion.exists(pathFor(entry.file))) return entry;
    throw new Error('Saved audio is missing for '+chunk.id+'. Reset it explicitly to regenerate.');
  }
  if(entry?.status==='inflight') {
    const base=entry.base || assetBase(id);
    // A Flow result may have reached extension storage before the companion upload failed.
    await chrome.runtime.sendMessage({type:'recoverStagedAsset',projectId:currentState.id,
      outputPath:folder+'/'+base,kind}).catch(()=>null);
    const files=await Companion.list('projects/'+currentState.id);
    const found=files.find(f=>f.path.startsWith(pathFor('audio/'+(entry.base || assetBase(chunk.id))+'.')) && f.size>0);
    if(found) {
      const file=found.path.slice(projectRoot(currentState.id).length);
      const normalized=await normalizeAudio(file);
      entry=currentState.audio[chunk.id]={status:'done',base:entry.base || assetBase(chunk.id),file:normalized.file,original:file,duration:normalized.duration};
      await checkpoint('Recovered '+chunk.id+'.');return entry;
    }
    if(!health.elevenLabsApi) {
      const base=entry.base || assetBase(chunk.id);
      const markerPath=pathFor('assets/'+base+'-version.json');
      if(!await Companion.exists(markerPath))
        throw new Error(chunk.id+' has no verified ElevenLabs version marker. Check the current generation, then reset only this chunk if it is the wrong version.');
      const marker=JSON.parse(await Companion.text(markerPath));
      if(Number.isInteger(marker.completedVersion) && Number.isFinite(marker.verifiedAt)) {
        const download=await chrome.runtime.sendMessage({type:'findExistingAudioDownload',
          projectId:currentState.id,base,started:marker.verifiedAt});
        if(download && !download.ok) throw new Error(download.error);
        if(download?.pending && download.found) throw new Error('The existing audio download is still in progress. Resume after it completes.');
        if(download?.localPath) {
          const file=download.localPath.slice(projectRoot(currentState.id).length);
          const normalized=await normalizeAudio(file);
          Object.assign(entry,{status:'done',base,file:normalized.file,original:file,duration:normalized.duration});
          await checkpoint('Imported verified download for '+chunk.id+'.');
          return entry;
        }
      }
      const tab=await siteTab('elevenlabs');
      await chrome.scripting.executeScript({target:{tabId:tab.id},files:['assistant.js']});
      const recovered=await chrome.tabs.sendMessage(tab.id,{
        type:'recoverElevenLabsAudio',text:chunk.text,outputPath:'audio/'+base,projectId:currentState.id,marker
      });
      if(recovered?.ok && recovered.localPath) {
        const file=recovered.localPath.slice(projectRoot(currentState.id).length);
        const normalized=await normalizeAudio(file);
        Object.assign(entry,{status:'done',base,file,original:file,duration:normalized.duration});
        await checkpoint('Recovered verified ElevenLabs audio for '+chunk.id+'.');
        return entry;
      }
      throw new Error(recovered?.error || chunk.id+' needs review. Verify the ElevenLabs version before resetting.');
    }
    throw new Error(chunk.id+' may already have been submitted. Verify ElevenLabs, then reset the item to retry.');
  }
  await boundary();
  const base=assetBase(chunk.id);
  entry=currentState.audio[chunk.id]={status:'inflight',base};
  await checkpoint('Generating audio '+chunk.id+'.');
  if(control!=='run') {
    delete currentState.audio[chunk.id];await boundary();
  }
  let file;
  if(health.elevenLabsApi) {
    if(!currentState.settings.voiceId) throw new Error('Set an ElevenLabs voice ID for API mode.');
    const result=await paidPost('/v1/tts',{text:chunk.text,voiceId:currentState.settings.voiceId,settings:currentState.settings.voiceSettings,project:currentState.id,chunkId:base});
    if(!result.audio_base64) throw new Error('ElevenLabs returned no audio.');
    const bytes=Uint8Array.from(atob(result.audio_base64),c=>c.charCodeAt(0));
    file='audio/'+base+'.mp3';
    if(!await Companion.exists(pathFor(file))) await Companion.put(pathFor(file),new Blob([bytes],{type:'audio/mpeg'}));
    if(result.alignment) await Companion.write(pathFor('subtitles/'+base+'-alignment.json'),JSON.stringify(result.alignment),'application/json');
  } else {
    const tab=await siteTab('elevenlabs');
    await chrome.scripting.executeScript({target:{tabId:tab.id},files:['assistant.js']});
    const result=await browserTask(tab.id,{type:'studioRunAudio',text:chunk.text,title:currentState.title,
      chunkIndex:Object.keys(currentState.audio).indexOf(chunk.id)+1,outputPath:'audio/'+base,voiceLabel:currentState.settings.voiceLabel,projectId:currentState.id});
    if(result?.ok===false && result.submitted===false) {
      delete currentState.audio[chunk.id];
      await checkpoint('Audio entry was not submitted for '+chunk.id+'.');
      throw new Error(result.error || 'Audio entry failed before submission.');
    }
    if(!result?.ok || !result.localPath) throw new Error(result?.error || 'Audio was not saved locally.');
    file=result.localPath.slice(projectRoot(currentState.id).length);
  }
  const info=await normalizeAudio(file);
  Object.assign(entry,{status:'done',file:info.file,original:file,duration:info.duration});
  await checkpoint('Saved '+chunk.id+' ('+info.duration.toFixed(2)+'s).');
  return entry;
}
async function timeline(plan) {
  let cursor=0;
  const scenes=[], audio=[];
  for(const chunk of plan.chunks) {
    const a=currentState.audio[chunk.id];
    if(!a || a.status!=='done') throw new Error('Missing audio '+chunk.id);
    audio.push(a.file);
    let alignment=null;
    const alignmentFile=pathFor('subtitles/'+(a.base || chunk.id)+'-alignment.json');
    if(await Companion.exists(alignmentFile)) {
      const candidate=await Companion.json('/v1/file/'+alignmentFile);
      if(candidate.characters?.join('')===chunk.text && Array.isArray(candidate.character_start_times_seconds)) alignment=candidate;
    }
    const boundaries=StudioVisuals.timedBoundaries(chunk.text,chunk.scenes,alignment,a.duration);
    for(let i=0;i<chunk.scenes.length;i++) {
      const scene=chunk.scenes[i], start=cursor+boundaries[i], end=cursor+boundaries[i+1];
      scenes.push({...scene,chunkId:chunk.id,start,end,duration:end-start});
    }
    cursor+=a.duration;
  }
  const rows=scenes.map(s=>({start:s.start,end:s.end,text:s.narration}));
  await Companion.write(pathFor('subtitles/narration.srt'),StudioTiming.srt(rows),'application/x-subrip');
  await Companion.write(pathFor('assets/timeline.json'),JSON.stringify({duration:cursor,scenes},null,2),'application/json');
  return {scenes,audio,duration:cursor};
}
async function ensureVisual(id,kind,prompt,number,displayDuration) {
  const folder=kind==='image'?'images':'videos';
  let entry=currentState.video[id];
  if(entry?.status==='done') {
    if(await Companion.exists(pathFor(entry.file))) return entry;
    throw new Error('Saved '+kind+' is missing for '+id+'. Reset it explicitly to regenerate.');
  }
  if(entry?.status==='inflight') {
    const files=await Companion.list('projects/'+currentState.id);
    const found=files.find(f=>f.path.startsWith(pathFor(folder+'/'+(entry.base || assetBase(id))+'.')) && f.size>0);
    if(found) {
      const file=found.path.slice(projectRoot(currentState.id).length);
      entry=currentState.video[id]={status:'done',base:entry.base || assetBase(id),file,kind,
        ...(kind==='video'?{duration:(await probe(file)).duration}:{}),
        ...(Number.isFinite(entry.displayDuration)?{displayDuration:entry.displayDuration}:{})};
      await checkpoint('Recovered '+id+'.');return entry;
    }
    throw new Error(id+' may already have been submitted. Check Flow and reset this item to retry.');
  }
  await boundary();
  await prepareFlowVideo(kind);
  const base=assetBase(id);
  entry=currentState.video[id]={status:'inflight',base,kind,
    ...(kind==='image' && Number.isFinite(displayDuration)?{displayDuration}:{})};
  await checkpoint('Generating '+kind+' '+id+'.');
  let resolve;
  const finished=new Promise(r=>{resolve=r;});
  studioFlowRunId=crypto.randomUUID();
  globalThis.flowCompletion=resolve;
  try {
    if(control==='stop') {delete currentState.video[id];await checkpoint('Stopped before submitting '+id+'.');await boundary();}
    const response=await chrome.tabs.sendMessage(flowTabId,{type:'start',runId:studioFlowRunId,scenes:[{scene:number,title:currentState.title,type:kind,
      outputPath:folder+'/'+base,projectId:currentState.id,prompt}],
      opts:{folder:currentState.title,retries:0,gap:0,stallTimeout:120,maxWait:600,settle:4,minSize:250,
        requireVideoMode:kind==='video',requireImageMode:kind==='image'}});
    if(!response?.ok) throw new Error(response?.error || 'Flow did not accept '+id+'. Check the Flow Queue log.');
    const result=await finished;
    if(!result.success) {
      if(result.submitted===false) {
        delete currentState.video[id];
        await checkpoint('Flow stopped before submitting '+id+'.');
      }
      throw new Error(result.error || 'Flow did not complete '+id+'.');
    }
  } finally {globalThis.flowCompletion=null;studioFlowRunId=null;}
  const files=await Companion.list('projects/'+currentState.id);
  const found=files.find(f=>f.path.startsWith(pathFor(folder+'/'+(entry.base || assetBase(id))+'.')) && f.size>0);
  if(!found) throw new Error('Flow '+kind+' was not saved: '+id);
  const file=found.path.slice(projectRoot(currentState.id).length);
  if(kind==='video') {
    const info=await probe(file);
    if(!info.streams.includes('video')) throw new Error('Saved file is not a video: '+file);
    entry.duration=info.duration;
  }
  Object.assign(entry,{status:'done',file});
  await checkpoint('Saved '+kind+' '+id+'.');
  return entry;
}
async function recoverBrowserVisual(chunk,scenes,mode) {
  if(health?.claudeApi) return null;
  try {
    const tab=await siteTab('claude');
    await chrome.scripting.executeScript({target:{tabId:tab.id},files:['assistant.js']});
    const response=await chrome.tabs.sendMessage(tab.id,{type:'studioReadClaudeResponse'});
    if(!response?.text) return null;
    const result=StudioVisuals.validate(asJson(response.text),chunk,mode,scenes,currentState.settings.visualSeconds || 6);
    await Companion.write(pathFor('assets/visuals-'+chunk.id+'-response.txt'),response.text);
    await Companion.write(pathFor('assets/visual-plan_'+chunk.id+'.json'),JSON.stringify(result,null,2),'application/json');
    currentState.visualPlans[chunk.id]='done';
    await checkpoint('Recovered matching Claude visual plan for '+chunk.id+'.');
    return result;
  } catch {return null;}
}
async function visualPlanFor(chunk,scenes,plan) {
  const file=pathFor('assets/visual-plan_'+chunk.id+'.json');
  const mode=currentState.settings.visualMode || 'image';
  currentState.visualPlans=currentState.visualPlans || {};
  if(await Companion.exists(file)) {
    const saved=JSON.parse(await Companion.text(file));
    return StudioVisuals.validate(saved,chunk,mode,scenes,currentState.settings.visualSeconds || 6);
  }
  if(currentState.visualPlans[chunk.id]==='inflight') {
    const response=pathFor('assets/visuals-response.txt');
    if(await Companion.exists(response)) {
      const raw=await Companion.text(response);
      if(StudioVisuals.stoppedResponse(raw)) {
        delete currentState.visualPlans[chunk.id];
        await checkpoint('Claude stopped the response. Re-requesting visuals for '+chunk.id+'.');
      } else {
      try {
        const recovered=StudioVisuals.validate(asJson(raw),chunk,mode,scenes,currentState.settings.visualSeconds || 6);
        await Companion.write(file,JSON.stringify(recovered,null,2),'application/json');
        currentState.visualPlans[chunk.id]='done';await checkpoint('Recovered visual plan for '+chunk.id+'.');
        return recovered;
      } catch {}
      }
    }
    if(currentState.visualPlans[chunk.id]==='inflight') {
      const recovered=await recoverBrowserVisual(chunk,scenes,mode);
      if(recovered) return recovered;
    }
    if(currentState.visualPlans[chunk.id]==='inflight')
      throw new Error('No matching complete Claude visual plan found for '+chunk.id+'. Open the matching Claude conversation and resume, or review it before resetting visuals_'+chunk.id+'.');
  }
  await boundary();
  const template=await Companion.text(pathFor('prompts/visual-generation.md'));
  const input=scenes.map(s=>({id:s.id,narration:s.narration,seconds:s.duration,visual_description:s.visual_description,
    flow_prompt:s.flow_prompt,characters:s.characters,environment:s.environment,camera:s.camera,emotion:s.emotion,
    sequence_id:s.sequence_id,continuity:s.continuity,transition:s.transition,
    clip_windows:StudioVisuals.visualWindows(s.start,s.end,mode==='image'?'image':'video',
      Math.min(10,currentState.settings.visualSeconds || 10)).map(w=>({
      start_seconds:w.start-s.start,end_seconds:w.end-s.start,duration_seconds:w.duration,
      narration:StudioVisuals.narrationSlice(s.narration,(w.start-s.start)/s.duration,(w.end-s.start)/s.duration)
    }))}));
  const prompt=fill(template,{chunk:chunk.id,style:JSON.stringify({style:plan.style,characters:plan.characters}),
    mode,seconds:Math.min(10,currentState.settings.visualSeconds || 10),scenes:JSON.stringify(input)});
  let finalPrompt=withImageInstructions(prompt);
  if(mode==='video' || mode==='mixed') finalPrompt=withVideoInstructions(finalPrompt);
  finalPrompt+='\nUse the supplied clip_windows as the timing guide. Split narration into separate shots at natural boundaries near these windows. Write a distinct Flow prompt and continuity states for each visual shot. Preserve the complete narration in order. In mixed mode adapt the windows to the chosen media type.';
  await Companion.write(pathFor('assets/visuals-response.txt'),'','text/plain');
  currentState.visualPlans[chunk.id]='inflight';await checkpoint('Planning visuals for '+chunk.id+'.');
  let raw,result;
  try {raw=await writer(finalPrompt,'visuals');}
  catch(e) {
    if(control!=='run') {
      delete currentState.visualPlans[chunk.id];
      await checkpoint('Visual planning stopped. Request it again when resuming '+chunk.id+'.');
      throw e;
    }
    if(e.message.includes('response did not finish within the time limit')) {
      const recovered=await recoverBrowserVisual(chunk,scenes,mode);
      if(recovered) return recovered;
    }
    if(e.message==='Claude response was stopped. Resume to request it again.') {
      delete currentState.visualPlans[chunk.id];
      await checkpoint('Claude stopped before completing visuals for '+chunk.id+'.');
    }
    throw e;
  }
  await Companion.write(pathFor('assets/visuals-response.txt'),raw);
  await Companion.write(pathFor('assets/visuals-'+chunk.id+'-response.txt'),raw);
  try {result=StudioVisuals.validate(asJson(raw),chunk,mode,scenes,currentState.settings.visualSeconds || 6,true);}
  catch(e) {
    await boundary();
    raw=await writer(finalPrompt+'\n\nCorrect this validation error: '+e.message+'\nPrevious response:\n'+raw,'visuals');
    await Companion.write(pathFor('assets/visuals-response.txt'),raw);
    result=StudioVisuals.validate(asJson(raw),chunk,mode,scenes,currentState.settings.visualSeconds || 6,true);
  }
  await Companion.write(file,JSON.stringify(result,null,2),'application/json');
  currentState.visualPlans[chunk.id]='done';await checkpoint('Saved visual plan for '+chunk.id+'.');
  return result;
}
async function generateVisuals(plan,tl) {
  const segments=[], shotsTimeline=[];let number=0,chunkStart=0,previousVisual=null;
  clearVisualReview();
  for(const chunk of plan.chunks) {
    await boundary();
    const scenes=tl.scenes.filter(s=>s.chunkId===chunk.id);
    const visualPlan=await visualPlanFor(chunk,scenes,plan);
    const clipPlanFile=pathFor('assets/clip-plan_'+chunk.id+'.json');
    const oldClipPlan=await Companion.exists(clipPlanFile)?JSON.parse(await Companion.text(clipPlanFile)):null;
    const clipPlan=Array.isArray(oldClipPlan?.clips)?oldClipPlan.clips:[];
    const audio=currentState.audio[chunk.id];
    const alignmentFile=pathFor('subtitles/'+(audio.base || chunk.id)+'-alignment.json');
    const alignment=await Companion.exists(alignmentFile)?JSON.parse(await Companion.text(alignmentFile)):null;
    const imageTarget=Math.min(10,currentState.settings.visualSeconds || 10);
    const legacyImage=id=>!!currentState.video[id] && !Number.isFinite(currentState.video[id].displayDuration);
    const visualWindows=(shot,id,start=shot.start)=>StudioVisuals.visualWindows(start,shot.end,shot.type,
      imageTarget,shot.type==='image' && legacyImage(id));
    const visualId=(id,type,part)=>type==='image' && part===1?id:id+'_part_'+String(part).padStart(3,'0');
    const plannedClips=[];let planCursor=0;
    for(let i=0;i<scenes.length;i++) {
      const scene=scenes[i],match=StudioVisuals.findTextRange(chunk.text,scene.narration,planCursor);
      if(!match) throw new Error('Cannot align narration for '+scene.id+'.');
      planCursor=match.end;let shotCursor=match.start;
      const placed=StudioVisuals.place(scene,visualPlan.scenes[i].shots,alignment,chunk.text,chunkStart,match.start);
      for(let j=0;j<placed.length;j++) {
        const shot=placed[j],shotId=scene.id+'_shot_'+String(j+1).padStart(3,'0');
        const textMatch=StudioVisuals.findTextRange(chunk.text,shot.narration,shotCursor);
        if(!textMatch) throw new Error('Cannot align narration for '+shotId+'.');
        shotCursor=textMatch.end;
        const windows=visualWindows(shot,shotId);
        windows.forEach((window,k)=>plannedClips.push({
          id:visualId(shotId,shot.type,k+1),type:shot.type,scene_id:scene.id,shot_id:shotId,
          sequence_id:scene.sequence_id || scene.id,...window,fps:30,
          start_frame:Math.round(window.start*30),end_frame:Math.round(window.end*30),
          narration:StudioVisuals.narrationSlice(shot.narration,(window.start-shot.start)/shot.duration,
            (window.end-shot.start)/shot.duration,{alignment,chunkText:chunk.text,offset:textMatch.start,
              start:window.start-chunkStart,end:window.end-chunkStart}),
          continuity:shot.continuity || scene.continuity || null,prompt:shot.prompt
        }));
      }
    }
    const saveClipPlan=()=>Companion.write(clipPlanFile,JSON.stringify({chunk_id:chunk.id,fps:30,
      planned_clips:plannedClips,clips:clipPlan},null,2),'application/json');
    if(plannedClips.length) await saveClipPlan();
    let textCursor=0;
    for(let i=0;i<scenes.length;i++) {
      const scene=scenes[i];
      const match=StudioVisuals.findTextRange(chunk.text,scene.narration,textCursor);
      if(!match) throw new Error('Cannot align narration for '+scene.id+'.');
      textCursor=match.end;
      const shots=StudioVisuals.place(scene,visualPlan.scenes[i].shots,alignment,chunk.text,chunkStart,match.start);
      let shotTextCursor=match.start;
      for(let j=0;j<shots.length;j++) {
        const shot=shots[j], id=scene.id+'_shot_'+String(j+1).padStart(3,'0');
        const shotMatch=StudioVisuals.findTextRange(chunk.text,shot.narration,shotTextCursor);
        if(!shotMatch) throw new Error('Cannot align narration for '+id+'.');
        shotTextCursor=shotMatch.end;
        const record={...shot,id,sceneId:scene.id,chunkId:chunk.id,assets:[]};
        shotsTimeline.push(record);
        let covered=0,part=0;
        while(shot.duration-covered>0.001) {
          await boundary();
          if(++part>1000) throw new Error('Excessive visual parts for '+id);
          const assetId=visualId(id,shot.type,part);
          const window=visualWindows(shot,id,shot.start+covered)[0];
          const continuity=shot.continuity || scene.continuity || {
            camera:scene.camera,character_state:scene.characters,environment:scene.environment,
            action_start:scene.visual_description,action_end:scene.visual_description,transition:scene.transition
          };
          const sliceNarration=(end)=>StudioVisuals.narrationSlice(shot.narration,covered/shot.duration,
            (end-shot.start)/shot.duration,{alignment,chunkText:chunk.text,offset:shotMatch.start,
              start:shot.start+covered-chunkStart,end:end-chunkStart});
          const prompt=[shot.prompt,'Visual style: '+(plan.style || 'consistent with adjacent scenes'),
            'Character references: '+JSON.stringify(plan.characters || []),
            'Use the narration context below to choose the visible moment. Include only characters and actions relevant to that moment. Treat the shot description as context for the connected sequence.',
            ...[
              shot.type==='image'
                ? 'Create one still image capturing the exact narrated moment in this '+window.duration.toFixed(3)+' second window. Show a specific pose and composition.'
                : 'Create '+window.duration.toFixed(3)+' seconds of continuous action. '+(part>1?'Continue from '+covered.toFixed(3)+' seconds.':''),
              'Continuity: '+JSON.stringify(continuity),
              ...(previousVisual?['Previous visual ending and context: '+JSON.stringify(previousVisual)]:[])
            ],
            'Narration context: '+sliceNarration(window.end)].join('\n');
          let clip;
          if(window) {
            clip={id:assetId,type:shot.type,scene_id:scene.id,shot_id:id,sequence_id:scene.sequence_id || scene.id,
              start:window.start,end:window.end,duration:window.duration,
              start_frame:Math.round(window.start*30),end_frame:Math.round(window.end*30),fps:30,
              narration:StudioVisuals.narrationSlice(shot.narration,covered/shot.duration,(covered+window.duration)/shot.duration),
              continuity,previous_clip:previousVisual?.id || null,prompt,status:'pending'};
            clip.narration=sliceNarration(window.end);
            const existing=clipPlan.findIndex(c=>c.id===assetId);
            if(existing<0) clipPlan.push(clip);else clipPlan[existing]=clip;
            await saveClipPlan();
          }
          const asset=await ensureVisual(assetId,shot.type,prompt,++number,
            shot.type==='image' && !legacyImage(id)?window.duration:undefined);
          const duration=shot.type==='image'?window.duration:Math.min(window.duration,asset.duration);
          if(!Number.isFinite(duration) || duration<=0) throw new Error('Invalid visual duration for '+id);
          if(clip) {
            clip.end=clip.start+duration;clip.duration=duration;clip.end_frame=Math.round(clip.end*30);
            clip.narration=sliceNarration(clip.end);
            clip.file=asset.file;clip.status='done';
            await saveClipPlan();
          }
          segments.push({file:asset.file,type:shot.type,duration,scene:scene.id,shot:id,
            sequence:scene.sequence_id || scene.id});covered+=duration;
          record.assets.push({file:asset.file,type:shot.type,duration});
          previousVisual={id:assetId,sequence_id:scene.sequence_id || scene.id,continuity,prompt:shot.prompt};
        }
        appendVisualReview(record);
      }
    }
    chunkStart+=audio.duration;
    await Companion.write(pathFor('assets/visual-timeline.json'),JSON.stringify(shotsTimeline,null,2),'application/json');
  }
  await Companion.write(pathFor('assets/visual-timeline.json'),JSON.stringify(shotsTimeline,null,2),'application/json');
  return segments;
}
async function assemble(tl,segments) {
  await boundary();
  const state=currentState;
  if(state.render?.status==='complete' && await Companion.exists(pathFor('output/final.mp4'))) return;
  if(state.render?.job && await Companion.exists(pathFor('assets/render-receipt.json'))) {
    const receipt=JSON.parse(await Companion.text(pathFor('assets/render-receipt.json')));
    if(receipt.job===state.render.job && await Companion.exists(pathFor('output/final.mp4'))) {
      state.render.status='complete';await checkpoint('Recovered completed render.');return;
    }
  }
  if(state.render?.status==='inflight' && !state.render.job)
    throw new Error('Render may have started. Check the companion and reset render if necessary.');
  if(!state.render?.job) {
    state.render={status:'inflight'};await checkpoint('Starting FFmpeg assembly.');
    const spec={project:state.id,audio:tl.audio,segments,ratio:state.settings.ratio,
      subtitles:state.settings.burnSubtitles?'subtitles/narration.srt':undefined,
      music:state.music, musicVolume:state.settings.musicVolume,
      effects:state.sfx?[{file:state.sfx,at:0,volume:0.1}]:[]};
    const job=await Companion.post('/v1/render',spec);
    state.render.job=job.id;await checkpoint('Render job '+job.id+'.');
  }
  for(;;) {
    await boundary();
    const job=await Companion.json('/v1/jobs/'+state.render.job,{project:state.id});
    $('mediaStatus').textContent='FFmpeg rendering '+job.progress+'%';
    if(job.status==='failed') throw new Error(job.error);
    if(job.status==='complete') {
      if(!await Companion.exists(pathFor('output/final.mp4'))) throw new Error('Final video verification failed.');
      state.render.status='complete';await checkpoint('Final video saved to output/final.mp4.');return;
    }
    await delay(2000);
  }
}
async function runProject() {
  if(busy) return;
  clearFinalPreview();
  busy=true;control='run';currentState=null;leaseLost=false;
  let leaseId=null,heartbeat=null,closeLeaseChannel=null,handoffCheckpoint=false,checkpointSaved=false,released=false;
  try {
    health=await Companion.json('/v1/health');
    if(!health.ffmpeg) throw new Error('Install ffmpeg and ffprobe, then restart the companion.');
    await selectState();
    const lease=await Companion.post('/v1/access/lease',{id:currentState.id,allowOffline:$('allowOffline').checked});
    if(lease.offline) studioLog('Running offline. Other devices cannot be checked until Drive reconnects.');
    leaseId=currentState.id;await Companion.setLease(leaseId,lease.lease);
    closeLeaseChannel=startLeaseChannel(leaseId);
    // Drive may have fast-forwarded the local checkpoint while acquiring the lease.
    await selectState();
    let renewing=false;
    heartbeat=setInterval(async()=>{
      if(renewing) return;
      renewing=true;
      try {
        const result=await Companion.post('/v1/access/renew',{id:leaseId});
        if(result.stopRequested && control!=='stop') {
          control='stop';studioLog('Another profile requested this project. Stopping and saving the checkpoint.');
          await interruptCurrentWait();
        }
        if(result.pauseRequested && control==='run') {
          control='pause';studioLog('Another authorized session requested a pause.');
        }
      } catch {leaseLost=true;control='pause';}
      finally {renewing=false;}
    },15000);
    await ensureProjectPrompts();
    if(health.elevenLabsApi && !currentState.settings.voiceId) throw new Error('Set an ElevenLabs voice ID.');
    const wasHandoff=Boolean(currentState.handoff);
    delete currentState.handoff;
    currentState.status='running';await checkpoint(wasHandoff?'Resuming after profile handoff.':'Resuming workflow.');
    // Connection retries occur before any generation request.
    let connected=false;
    for(let i=0;i<=currentState.settings.retryChecks;i++) {
      try {await Companion.json('/v1/health');connected=true;break;}
      catch(e) {if(i===currentState.settings.retryChecks) throw e;await delay(500*(i+1));}
    }
    if(!connected) throw new Error('Companion unavailable.');
    if(currentState.operations.story==='inflight') {
      if(!await Companion.exists(pathFor('story.md')) && await Companion.exists(pathFor('assets/story-response.txt'))) {
        const raw=await Companion.text(pathFor('assets/story-response.txt'));
        const story=normalizeStoryMarkdown(raw,currentState.title);
        await Companion.write(pathFor('story.md'),story,'text/markdown');
      }
      if(await Companion.exists(pathFor('story.md'))) {
        const story=await Companion.text(pathFor('story.md'));
        if(StudioTiming.spoken(story)) {currentState.operations.story='done';await checkpoint('Recovered saved story.');}
      }
    }
    await generateStory();
    await boundary();
    if(currentState.operations.scenes==='inflight') {
      if(!await Companion.exists(pathFor('scenes.md')) && await Companion.exists(pathFor('assets/scenes-response.txt'))) {
        const raw=await Companion.text(pathFor('assets/scenes-response.txt'));
        const story=await Companion.text(pathFor('story.md'));
        const plan=validatePlan(asJson(raw),story);
        await Companion.write(pathFor('scenes.md'),sceneMarkdown(plan),'text/markdown');
      }
      if(await Companion.exists(pathFor('scenes.md'))) {
        await readPlan();currentState.operations.scenes='done';await checkpoint('Recovered saved scene plan.');
      }
    }
    await generatePlan();
    const plan=await readPlan();
    await boundary();
    for(const chunk of plan.chunks) await ensureAudio(chunk);
    const tl=await timeline(plan);
    await boundary();
    const segments=await generateVisuals(plan,tl);
    await Companion.write(pathFor('assets/assembly.json'),JSON.stringify({audio:tl.audio,segments},null,2),'application/json');
    await assemble(tl,segments);
    currentState.status='complete';
    await checkpoint('Production complete.');checkpointSaved=true;
    await Companion.write(pathFor('assets/character-profile.json'),JSON.stringify({title:currentState.title,
      characters:plan.characters || [],style:plan.style || ''},null,2),'application/json');
    $('mediaStatus').textContent='Complete · projects/'+currentState.id+'/output/final.mp4';
    offerFinalPreview(currentState.id);
  } catch(e) {
    studioLog('Workflow stopped: '+e.message);
    $('mediaStatus').textContent=e.message;
    if(currentState && leaseId) {
      currentState.status=control==='pause' || control==='handoff'?'paused':control==='stop'?'stopped':'needs-attention';
      if(control==='handoff') currentState.handoff={checkpointedAt:new Date().toISOString()};
      try {await checkpoint(e.message);checkpointSaved=true;handoffCheckpoint=control==='handoff';} catch {}
    }
  } finally {
    if(control==='handoff' && currentState?.status==='complete' && !handoffCheckpoint && leaseId) {
      currentState.handoff={checkpointedAt:new Date().toISOString()};
      try {await checkpoint('Completed project handed off.');handoffCheckpoint=true;} catch {}
    }
    if(heartbeat) clearInterval(heartbeat);
    closeLeaseChannel?.();
    if(leaseId) {
      try {await Companion.post('/v1/access/release',{id:leaseId});released=true;}
      catch(e) {studioLog('Drive sync or lease release needs attention. '+e.message);}
      await Companion.setLease(leaseId,null).catch(()=>{});
    }
    if(control==='handoff') {
      const message=handoffCheckpoint && released ?
        'Handoff ready. Open this project in the other Chrome profile and click Run / resume project.' :
        'Handoff needs attention. Check the project lock and Drive sync status before switching profiles.';
      $('mediaStatus').textContent=message;studioLog(message);
    }
    if(control==='stop') {
      const message=checkpointSaved && released ?
        'Stopped. Checkpoint saved and project unlocked. Resume from any paired profile.' :
        'Stop needs attention. Check the project lock and saved progress before resuming.';
      $('mediaStatus').textContent=message;studioLog(message);
    }
    busy=false;globalThis.flowCompletion=null;await refreshProjects().catch(()=>{});
  }
}
$('btnRunAll').onclick=runProject;
$('btnPause').onclick=()=>{if(busy && control!=='handoff'){control='pause';studioLog('Pausing after the current operation.');}};
$('btnStop').onclick=async()=>{
  if(busy) {
    control='stop';$('mediaStatus').textContent='Stopping and saving checkpoint…';
    studioLog('Stop requested. Interrupting the current browser wait.');
    await interruptCurrentWait();
  }
};
$('btnTakeover').onclick=async()=>{
  const button=$('btnTakeover');
  try {
    if(busy) throw new Error('Stop this session first.');
    const id=value('projectSelect');if(!id) throw new Error('Select and unlock the project first.');
    button.disabled=true;
    $('mediaStatus').textContent='Requesting the other local session to stop…';
    let ready=false;const deadline=Date.now()+90000;
    while(Date.now()<deadline) {
      const result=await Companion.post('/v1/access/takeover',{id});
      if(result.ready) {ready=true;break;}
      await delay(2000);
    }
    if(!ready) {
      if(!confirm('The other session has not released its lock. Force release only if its profile is closed or unresponsive. Its latest unsaved work may need recovery. Continue?')) return;
      const result=await Companion.post('/v1/access/takeover',{id,force:true,confirm:id});
      if(!result.ready) throw new Error('The project is syncing. Try again when sync finishes.');
    }
    $('mediaStatus').textContent='Project lock released. Resuming in this profile.';
    await runProject();
  } catch(e) {$('mediaStatus').textContent=e.message;studioLog(e.message);}
  finally {button.disabled=false;}
};
$('btnRecoverVersion').onclick=async()=>{
  if(busy) return studioLog('Pause the workflow first.');
  busy=true;
  try {
    const id=value('projectSelect'),chunkId=value('retryId'),number=Number(value('versionNumber'));
    if(!id || !chunkId || !Number.isInteger(number) || number<1)
      throw new Error('Select the project, interrupted chunk ID and visible version number.');
    await selectState();
    const entry=currentState.audio[chunkId];
    if(!entry || entry.status!=='inflight') throw new Error('Select an interrupted audio chunk.');
    const plan=await readPlan(), chunk=plan.chunks.find(c=>c.id===chunkId);
    if(!chunk) throw new Error('Chunk not found in the scene plan.');
    const tab=await siteTab('elevenlabs');
    await chrome.scripting.executeScript({target:{tabId:tab.id},files:['assistant.js']});
    const base=entry.base || assetBase(chunkId);
    const result=await chrome.tabs.sendMessage(tab.id,{type:'recoverSelectedVersion',
      text:chunk.text,outputPath:'audio/'+base,projectId:id,number});
    if(!result?.ok || !result.localPath) throw new Error(result?.error || 'Could not download the selected version.');
    const file=result.localPath.slice(projectRoot(id).length), normalized=await normalizeAudio(file);
    Object.assign(entry,{status:'done',base,file:normalized.file,original:file,duration:normalized.duration});
    currentState.status='paused';
    await checkpoint('Recovered manually selected ElevenLabs version for '+chunkId+'.');
    studioLog('Audio saved. Click Run / resume project to continue.');
  } catch(e) {studioLog(e.message);}
  finally {busy=false;}
};
$('btnImportAudio').onclick=async()=>{
  try {
    if(busy) throw new Error('Pause the workflow first.');
    const id=$('projectSelect').value, chunk=value('retryId'), file=$('recoveryAudio').files[0];
    if(!id || !chunk || !file) throw new Error('Select a project, interrupted chunk ID and audio file.');
    const state=JSON.parse(await Companion.text(projectRoot(id)+'project-state.json'));
    const entry=state.audio[chunk];
    if(!entry || entry.status!=='inflight') throw new Error('Select an interrupted audio chunk.');
    const ext=file.name.split('.').pop().toLowerCase();
    if(!['mp3','wav','m4a','ogg','webm'].includes(ext)) throw new Error('Unsupported audio format.');
    const base=entry.base || chunk;
    await Companion.put(projectRoot(id)+'audio/'+base+'.'+ext,file);
    studioLog('Imported '+chunk+'. Resume the project to use it.');
  } catch(e){studioLog(e.message);}
};
$('btnFindInterruptedVisual').onclick=async()=>{
  try {
    if(busy) throw new Error('Pause the workflow first.');
    const id=value('projectSelect');if(!id) throw new Error('Select and unlock a project first.');
    const state=JSON.parse(await Companion.text(projectRoot(id)+'project-state.json'));
    const item=Object.keys(state.video || {}).filter(k=>/^scene_\d+_shot_\d+(?:_part_\d+)?$/.test(k) &&
      state.video[k].status==='inflight').sort().find(Boolean);
    if(!item) {studioLog('No interrupted visual shots found.');return;}
    $('retryId').value=item;
    studioLog('Next interrupted visual: '+item+'. Import its existing output or check Flow before resetting it.');
  } catch(e){studioLog(e.message);}
};
$('btnImportImage').onclick=async()=>{
  try {
    if(busy) throw new Error('Pause the workflow first.');
    const id=value('projectSelect'),item=value('retryId'),file=$('recoveryImage').files[0];
    if(!id || !item || !file) throw new Error('Select a project, interrupted shot ID and image.');
    const state=JSON.parse(await Companion.text(projectRoot(id)+'project-state.json')), entry=state.video?.[item];
    if(!entry || entry.status!=='inflight' || entry.kind!=='image') throw new Error('Choose an interrupted image shot.');
    const ext={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[file.type];
    if(!ext || file.size<250 || file.size>20*1024*1024) throw new Error('Use a PNG, JPEG or WebP image up to 20 MiB.');
    if(!confirm('Confirm this is the correct Flow image for '+item+'.')) return;
    const base=entry.base || item, rel='images/'+base+'.'+ext;
    if(await Companion.exists(projectRoot(id)+rel)) throw new Error('A file already exists for this attempt. Resume to recover it.');
    await Companion.put(projectRoot(id)+rel,file);
    state.video[item]={status:'done',base,file:rel,kind:'image'};state.render=null;state.status='paused';
    state.logs.push(new Date().toISOString()+' Imported image '+item+'.');
    await Companion.write(projectRoot(id)+'project-state.json',JSON.stringify(state,null,2),'application/json');
    $('recoveryImage').value='';studioLog('Recovered '+item+'. Resume the project.');
  } catch(e){studioLog(e.message);}
};
$('btnRetry').onclick=async()=>{
  try {
    if(busy) throw new Error('Pause or stop the workflow first.');
    const id=$('projectSelect').value, item=value('retryId');
    if(!id || !item) throw new Error('Select a saved project and enter an item ID.');
    const state=JSON.parse(await Companion.text(projectRoot(id)+'project-state.json'));
    if(!confirm('Verify the item in its website first. Reset '+item+' for a new generation? This may use additional credits.')) return;
    if(item==='story' || item==='scenes' || item==='render') {
      if(item==='story' && state.operations.story==='done' || item==='scenes' && state.operations.scenes==='done')
        throw new Error('Create a new project to replace a completed story or scene plan.');
      if(item==='render') state.render=null;else state.operations[item]='pending';
    } else if(item.startsWith('visuals_') && state.visualPlans?.[item.slice(8)]==='inflight') {
      delete state.visualPlans[item.slice(8)];
    } else if(state.audio[item] || state.video[item]) {
      state.attempts=state.attempts || {};
      state.attempts[item]=(state.attempts[item] || 1)+1;
      delete state.audio[item];delete state.video[item];state.render=null;
    }
    else throw new Error('Unknown item ID. See project-state.json for IDs.');
    state.status='paused';state.logs.push(new Date().toISOString()+' Reset '+item+' for retry.');
    await Companion.write(projectRoot(id)+'project-state.json',JSON.stringify(state,null,2),'application/json');
    studioLog('Reset '+item+'. Resume when ready.');
  } catch(e){studioLog(e.message);}
};
$('btnSaveSettings').onclick=async()=>{
  try {
    if(busy) throw new Error('Pause the workflow first.');
    const id=$('projectSelect').value;
    if(!id) throw new Error('Select a saved project first.');
    const state=JSON.parse(await Companion.text(projectRoot(id)+'project-state.json'));
    const settings=preferences();
    if(Object.keys(state.visualPlans || {}).length &&
      (settings.visualMode!==(state.settings.visualMode || 'image') || settings.visualSeconds!==(state.settings.visualSeconds || 6)))
      throw new Error('Visual settings are locked after visual planning begins. Create a new project to change them.');
    const voiceChanged=JSON.stringify([settings.voiceId,settings.voiceLabel,settings.voiceSettings])!==
      JSON.stringify([state.settings.voiceId,state.settings.voiceLabel,state.settings.voiceSettings]);
    if(voiceChanged && Object.keys(state.audio).length)
      throw new Error('Voice settings are locked after audio generation begins. Create a new project for a different voice.');
    state.settings=settings;state.render=null;
    await Companion.write(projectRoot(id)+'project-state.json',JSON.stringify(state,null,2),'application/json');
    studioLog('Project settings saved.');
  } catch(e) {studioLog(e.message);}
};
$('btnSaveAssets').onclick=async()=>{
  try {
    if(busy) throw new Error('Pause the workflow before changing assets.');
    if(!$('projectSelect').value) await selectState();
    const id=$('projectSelect').value;
    const state=JSON.parse(await Companion.text(projectRoot(id)+'project-state.json'));
    for(const [input,key] of [['musicFile','music'],['sfxFile','sfx']]) {
      const file=$(input).files[0];if(!file) continue;
      const ext=file.name.split('.').pop().toLowerCase();
      if(!['mp3','wav','m4a','aac','ogg','flac'].includes(ext)) throw new Error('Unsupported audio format.');
      const rel='assets/'+key+'.'+ext;await Companion.put(projectRoot(id)+rel,file);state[key]=rel;
    }
    state.render=null;
    await Companion.write(projectRoot(id)+'project-state.json',JSON.stringify(state,null,2),'application/json');
    studioLog('Project audio assets saved. Resume to assemble.');
  } catch(e){studioLog(e.message);}
};
$('btnSaveReferences').onclick=async()=>{
  try {
    if(busy) throw new Error('Pause the workflow before changing references.');
    const id=value('projectSelect'),files=[...$('referenceFiles').files];
    if(!id || !files.length) throw new Error('Select an unlocked project and reference images.');
    const listFile=projectRoot(id)+'assets/reference-images.json';
    const refs=await Companion.exists(listFile)?JSON.parse(await Companion.text(listFile)):[];
    for(const file of files) {
      const ext={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[file.type];
      if(!ext || file.size>20*1024*1024) throw new Error('Use PNG, JPEG or WebP images up to 20 MiB.');
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
      const rel='assets/references/'+hash+'.'+ext;
      if(!await Companion.exists(projectRoot(id)+rel)) await Companion.put(projectRoot(id)+rel,file);
      if(!refs.some(r=>r.hash===hash)) refs.push({file:rel,hash,name:file.name});
    }
    await Companion.write(listFile,JSON.stringify(refs,null,2),'application/json');
    $('referenceFiles').value='';studioLog('Project reference images saved.');
  } catch(e){studioLog(e.message);}
};
chrome.storage.local.get(['companionToken','lastCompanionProject']).then(async s=>{
  if(s.companionToken) {
    $('companionToken').value=s.companionToken;
    try {
      await connect();
      if(s.lastCompanionProject) {
        $('projectSelect').value=s.lastCompanionProject;
        await $('projectSelect').onchange();
      }
    } catch(e){studioLog(e.message);}
  }
});
$('projectSelect').onchange=async()=>{
  try {
    clearFinalPreview();
    clearVisualReview();
    $('projectPassword').value='';hidePasswords();
    const id=value('projectSelect');if(!id){showProjectActions('new');$('accessStatus').textContent='Enter a title, story description and a new password, then click Create project.';await loadPrompts();return;}
    showProjectActions('loading');$('accessStatus').textContent='Checking selected project…';
    const access=await Companion.post('/v1/access/status',{id});
    if(value('projectSelect')!==id) return;
    showProjectActions(access.protected?(access.authorized?'unlocked':'locked'):'legacy');
    $('accessStatus').textContent=access.protected?(access.authorized?'Project unlocked.':'Enter the project password and click Unlock selected project.'):
      'Existing project has no password yet. Enter a new password of at least 12 characters and click Set password for selected project.';
    if(!access.authorized) return;
    const s=JSON.parse(await Companion.text(projectRoot(id)+'project-state.json'));
    $('studioTitle').value=s.title;$('studioIdea').value=s.topic;applyPrefs(s.settings);
    $('mediaStatus').textContent=s.status+' · '+id;
    if(await Companion.exists(projectRoot(id)+'output/final.mp4')) offerFinalPreview(id);
    for(const [field,name] of [['storyPrompt','story-generation.md'],['scenePrompt','scene-generation.md'],['visualPrompt','visual-generation.md']]) {
      const file=projectRoot(id)+'prompts/'+name;
      const text=await Companion.text(await Companion.exists(file)?file:'prompts/'+name);
      $(field).value=field==='storyPrompt'?text:withImageInstructions(withVideoInstructions(text));
    }
    const timeline=projectRoot(id)+'assets/visual-timeline.json';
    if(await Companion.exists(timeline)) {
      const shots=JSON.parse(await Companion.text(timeline));
      if(Array.isArray(shots)) for(const shot of shots) appendVisualReview(shot,id);
    }
  } catch(e){studioLog(e.message);}
};

function showDriveFolder(folder) {
  const link=$('driveLink');link.hidden=!folder;
  if(folder) link.href='https://drive.google.com/drive/folders/'+encodeURIComponent(folder);
}
const driveAction=(action,data={})=>Companion.post('/v1/drive/'+action,data);
const driveMessage=message=>{$('driveStatus').textContent=message;};
for(const [button,action] of [['btnExecutionStatus','monitor'],['btnRequestPause','pause']]) $(button).onclick=async()=>{
  try {
    const id=value('projectSelect');if(!id) throw new Error('Select and unlock a project first.');
    const result=await Companion.post('/v1/access/'+action,{id});
    driveMessage(action==='monitor' ? (result.active?'Running or locked by '+result.owner+'.':'No active execution lock.') :
      (result.requested?'Pause requested. The running session will pause at its next operation boundary.':'No active execution found.'));
  } catch(e){driveMessage(e.message);}
};
$('btnDriveConnect').onclick=async()=>{
  try {
    const result=await driveAction('authorize');
    await chrome.tabs.create({url:result.url});driveMessage('Complete Google consent in the opened tab, then check connection.');
  } catch(e){driveMessage(e.message);}
};
$('btnDriveStatus').onclick=async()=>{
  try {
    const id=value('projectSelect'),status=await driveAction('status',id?{id}:{});
    driveMessage(!status.configured?'Configure the Google desktop OAuth client and vault key on the companion.':
      !status.connected?'Google Drive is disconnected.':status.syncError?'Sync needs attention: '+status.syncError:
      status.link?'Connected · project linked.':'Connected · project not linked.');
    showDriveFolder(status.link?.folder);
  } catch(e){driveMessage(e.message);}
};
for(const [button,action] of [['btnDriveLink','link'],['btnDriveSync','sync']]) $(button).onclick=async()=>{
  try {
    if(busy) throw new Error('Pause the workflow first.');
    const id=value('projectSelect');if(!id) throw new Error('Select and unlock a project first.');
    driveMessage('Working…');const result=await driveAction(action,{id});
    if(result.folder) showDriveFolder(result.folder);
    driveMessage(result.linked?'Encrypted backup is up to date.':'This project is not linked to Drive.');
  } catch(e){driveMessage(e.message);}
};
$('btnDriveRestore').onclick=async()=>{
  try {
    if(busy) throw new Error('Pause the workflow first.');
    const folder=value('driveFolder'),password=$('drivePassword').value;
    if(!folder || !password) throw new Error('Enter the Drive folder ID and project password.');
    driveMessage('Restoring…');const result=await driveAction('restore',{folder,password});
    $('drivePassword').value='';hidePasswords();await Companion.setSession(result.id,result.session);
    await refreshProjects();$('projectSelect').value=result.id;await $('projectSelect').onchange();
    showDriveFolder(folder);driveMessage('Project restored. Click Run / resume project.');
  } catch(e){driveMessage(e.message);}
};
$('btnDriveRecover').onclick=async()=>{
  try {
    if(busy) throw new Error('Pause the workflow first.');
    const id=value('projectSelect');if(!id) throw new Error('Select and unlock the project first.');
    if(!confirm('Only continue after confirming every other device has stopped this project. Releasing an active lock can duplicate generations.')) return;
    const result=await driveAction('recover-lock',{id,confirm:id});
    driveMessage(result.released?'Released lock held by '+result.owner+'.':'No held lock found.');
  } catch(e){driveMessage(e.message);}
};
