// Resumable, disk-backed production workflow.
const projectRoot=id=>'projects/'+id+'/';
let currentState=null, control='run', busy=false, health=null;
let leaseLost=false;
function publishWorkflow(state=currentState) {
  if(typeof window==='undefined' || typeof window.dispatchEvent!=='function') return;
  const tasks=[];
  for(const [kind,entries] of [['audio',state?.audio],['visual',state?.video]])
    for(const [id,entry] of Object.entries(entries || {})) tasks.push({id,kind,status:entry.status});
  window.dispatchEvent(new CustomEvent('story-studio:workflow',{detail:{projectId:state?.id || null,
    status:state?.status || 'ready',busy,tasks}}));
}
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const value=id=>$(id).value.trim();
const asJson=text=>parseModelJson(text);
const validName=s=>typeof s==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(s);
const fill=(template,vars)=>template.replace(/\{\{(\w+)\}\}/g,(m,k)=>vars[k] ?? m);
function setPasswordVisible(button,visible) {
  const input=$(button.dataset.for);
  input.type=visible?'text':'password';
  const label=button.dataset.for==='cloudPassword'?'cloud project password':'project password';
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
  $('newProjectLength').hidden=mode!=='new';
  $('savedVideoLength').textContent='';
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
$('videoLengthPreset').onchange=()=>{
  $('customVideoLength').hidden=value('videoLengthPreset')!=='custom';
  if(value('videoLengthPreset')==='short') $('studioRatio').value='9:16';
};
function showVideoLength(state) {
  const length=state.videoLength;
  $('savedVideoLength').textContent=length?'Saved video target: '+(length.minSeconds===length.maxSeconds?length.targetSeconds/60+' minutes':length.minSeconds/60+'–'+length.maxSeconds/60+' minutes')+' · '+length.preset+'.'+(state.timing?' Narration: '+state.timing.narrationSeconds.toFixed(2)+' seconds'+(state.timing.targetStatus==='outside-target'?' (outside selected target; established visual timing retained).':'.'):''):'';
}
const {clearFinalPreview,offerFinalPreview,clearVisualReview,appendVisualReview}=
  StudioMediaReview.create({$,Companion,getProject:()=>currentState?.id});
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
  publishWorkflow();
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
    if(health?.contextAuthority) await Companion.post('/v1/context/load',{project:id});
    currentState=JSON.parse(await Companion.text(projectRoot(id)+'project-state.json'));
    if(currentState.id!==id) throw new Error('Project state does not match its directory.');
    $('studioTitle').value=currentState.title;
    $('studioIdea').value=currentState.topic;
    applyPrefs(currentState.settings);
    showVideoLength(currentState);
  } else {
    const title=value('studioTitle'),topic=value('studioIdea');
    if(!title || !topic) throw new Error('Enter a title and story description.');
    const videoLength=StudioPlans.videoLength(value('videoLengthPreset'),value('videoLengthMinutes'));
    const slug=title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,42) || 'project';
    const id=slug+'-'+crypto.randomUUID().slice(0,8);
    const password=$('projectPassword').value;
    if(password.length<12) throw new Error('Enter a new project password of at least 12 characters.');
    const created=await Companion.post('/v1/access/create',{id,password});
    await Companion.setSession(id,created.session);$('projectPassword').value='';
    currentState={version:1,id,title,topic,videoLength,settings:preferences(),status:'new',logs:[],
      operations:{story:'pending',scenes:'pending'},audio:{},video:{},created:new Date().toISOString()};
    await checkpoint('Created project.');
    $('projectSelect').add(new Option(id,id));$('projectSelect').value=id;
    hidePasswords();showProjectActions('unlocked');
    showVideoLength(currentState);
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
const {paidPost,writer,operation,generateStory,generatePlan,readPlan,normalizeAudio,assetBase,
  ensureAudio,ensureVisual,timeline,recoverBrowserVisual,visualPlanFor,generateVisuals,assemble,
  validatePlan,sceneMarkdown,parseSceneMarkdown,normalizeStoryMarkdown}=StudioWorkflow.create({
  Companion,chrome,getState:()=>currentState,getHealth:()=>health,getControl:()=>control,boundary,checkpoint,
  browserAutomation,studioLog,$,clearVisualReview,appendVisualReview
});
async function runProjectLegacy() {
  if(busy) return;
  clearFinalPreview();
  busy=true;control='run';currentState=null;leaseLost=false;
  let leaseId=null,heartbeat=null,closeLeaseChannel=null,handoffCheckpoint=false,checkpointSaved=false,released=false;
  try {
    health=await Companion.json('/v1/health');
    if(!health.ffmpeg) throw new Error(health.mediaHealthError || 'Install ffmpeg and ffprobe, then restart the companion.');
    await selectState();
    if(currentState.cloudManaged) throw new Error('Use the updated Python companion to resume cloud-managed projects.');
    const lease=await Companion.post('/v1/access/lease',{id:currentState.id});
    leaseId=currentState.id;await Companion.setLease(leaseId,lease.lease);
    closeLeaseChannel=startLeaseChannel(leaseId);
    // Re-read the checkpoint after acquiring execution ownership.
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
      catch(e) {studioLog('Project sync or lease release needs attention. '+e.message);}
      await Companion.setLease(leaseId,null).catch(()=>{});
    }
    if(control==='handoff') {
      const message=handoffCheckpoint && released ?
        'Handoff ready. Open this project in the other Chrome profile and click Run / resume project.' :
        'Handoff needs attention. Check the project lock and Project sync status before switching profiles.';
      $('mediaStatus').textContent=message;studioLog(message);
    }
    if(control==='stop') {
      const message=checkpointSaved && released ?
        'Stopped. Checkpoint saved and project unlocked. Resume from any paired profile.' :
        'Stop needs attention. Check the project lock and saved progress before resuming.';
      $('mediaStatus').textContent=message;studioLog(message);
    }
    busy=false;publishWorkflow();await refreshProjects().catch(()=>{});
  }
}
// FastAPI owns runs. This panel only starts, controls and observes them.
let backendRun=false,watchTimer=null,watching=false,observedLogCount=0,lastReviewAt=0,reviewContent='';
async function watchBackend() {
  if(watching || !health?.backendWorkflows) return;
  const id=value('projectSelect');if(!id) return;
  watching=true;
  try {
    const result=await Companion.post('/v1/workflow/status',{project:id});
    if(value('projectSelect')!==id) return;
    backendRun=result.active;busy=result.active;
    const state=JSON.parse(await Companion.text(projectRoot(id)+'project-state.json'));
    if(value('projectSelect')!==id) return;
    currentState=state;
    for(const entry of state.logs.slice(observedLogCount)) studioLog(entry.replace(/^\S+ /,''));
    observedLogCount=state.logs.length;
    if(result.active) $('mediaStatus').textContent=result.status+' · '+(result.stage?.kind || 'waiting')+
      (result.stage?.item?' · '+result.stage.item:'')+' · '+(result.message || 'Execution continues when this panel closes');
    else if(result.error) {
      $('mediaStatus').textContent=state.status==='paused'?'Recovery checkpoint saved. Ready to resume. Previous run: '+result.error:result.error;
      if(state.status==='complete') offerFinalPreview(id);
    } else if(state.status==='complete') {
      $('mediaStatus').textContent='Complete · projects/'+id+'/output/final.mp4';
      offerFinalPreview(id);
    } else if(result.status!=='idle') $('mediaStatus').textContent=result.error ||
      (state.status==='stopped'?'Stopped. Checkpoint saved and project unlocked. Resume from any paired profile.':state.status+' · Checkpoint saved. Ready to resume.');
    if(Date.now()-lastReviewAt>10000 || !result.active) {
      lastReviewAt=Date.now();
      const file=projectRoot(id)+'assets/visual-timeline.json';
      if(await Companion.exists(file)) {
        const text=await Companion.text(file);
        if(text!==reviewContent && value('projectSelect')===id) {
          reviewContent=text;clearVisualReview();
          for(const shot of JSON.parse(text)) appendVisualReview(shot,id);
        }
      }
    }
    publishWorkflow();
  } catch(e) {studioLog('Workflow status: '+e.message);}
  finally {watching=false;}
}
function observeBackend() {
  if(!health?.backendWorkflows || typeof setInterval==='undefined') return;
  clearInterval(watchTimer);watchBackend();
  watchTimer=setInterval(()=>watchBackend(),2000);
}
async function runProject() {
  try {
    health=await Companion.json('/v1/health');
    if(!health.backendWorkflows) return runProjectLegacy();
    if(busy) {await watchBackend();return;}
    if(!health.ffmpeg) throw new Error(health.mediaHealthError || 'Install ffmpeg and ffprobe, then restart the companion.');
    await selectState();
    const worker=await chrome.runtime.sendMessage({type:'workflowExecutor'});
    if(!worker?.executor) throw new Error(worker?.error || 'Reload the extension to start its workflow worker.');
    await Companion.post('/v1/workflow/start',{project:currentState.id,executor:worker.executor});
    backendRun=busy=true;observedLogCount=currentState.logs.length;
    await chrome.runtime.sendMessage({type:'workflowWake'});
    studioLog('Backend workflow started. You can close this panel.');
    observeBackend();
  } catch(e) {studioLog('Workflow stopped: '+e.message);$('mediaStatus').textContent=e.message;}
}
async function controlBackend(action) {
  try {
    const id=value('projectSelect');if(!id) throw new Error('Select and unlock a project first.');
    await Companion.post('/v1/workflow/'+action,{project:id});
    await chrome.runtime.sendMessage({type:'workflowWake'});
    await watchBackend();
  } catch(e) {studioLog(e.message);$('mediaStatus').textContent=e.message;}
}
$('btnRunAll').onclick=runProject;
$('btnPause').onclick=()=>{if(health?.backendWorkflows) return controlBackend('pause');if(busy && control!=='handoff'){control='pause';studioLog('Pausing after the current operation.');}};
$('btnStop').onclick=async()=>{
  if(health?.backendWorkflows) return controlBackend('stop');
  if(busy) {
    control='stop';$('mediaStatus').textContent='Stopping and saving checkpoint…';
    studioLog('Stop requested. Interrupting the current browser wait.');
    await interruptCurrentWait();
  }
};
$('btnTakeover').onclick=async()=>{
  const button=$('btnTakeover');
  try {
    if(busy && !health?.backendWorkflows) throw new Error('Stop this session first.');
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
    if(health?.backendWorkflows) {busy=false;backendRun=false;}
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
      ['inflight','blocked'].includes(state.video[k].status)).sort().find(Boolean);
    if(!item) {studioLog('No interrupted visual shots found.');return;}
    $('retryId').value=item;
    studioLog(state.video[item].status==='blocked'?'Flow blocked '+item+'. Review its provider notice and feedback options.':'Next interrupted visual: '+item+'. Import its existing output or check Flow before resetting it.');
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
    state.video[item]={...entry,status:'done',base,file:rel,kind:'image'};state.render=null;state.status='paused';
    state.logs.push(new Date().toISOString()+' Imported image '+item+'.');
    await Companion.write(projectRoot(id)+'project-state.json',JSON.stringify(state,null,2),'application/json');
    $('recoveryImage').value='';studioLog('Recovered '+item+'. Resume the project.');
  } catch(e){studioLog(e.message);}
};
$('btnImportVideo').onclick=async()=>{
  try {
    if(busy) throw new Error('Pause the workflow first.');
    const id=value('projectSelect'),item=value('retryId'),file=$('recoveryVideo').files[0];
    if(!id || !item || !file) throw new Error('Select a project, interrupted shot ID and video.');
    const state=JSON.parse(await Companion.text(projectRoot(id)+'project-state.json')), entry=state.video?.[item];
    if(!entry || entry.status!=='inflight' || entry.kind!=='video') throw new Error('Choose an interrupted video shot.');
    const ext={'video/mp4':'mp4','video/webm':'webm','video/quicktime':'mov'}[file.type] || /\.(mp4|webm|mov)$/i.exec(file.name)?.[1]?.toLowerCase();
    if(!ext || file.size<250 || file.size>256*1024*1024) throw new Error('Use an MP4, WebM or MOV video up to 256 MiB.');
    if(!confirm('Confirm this is the correct Flow video for '+item+'.')) return;
    const base=entry.base || item, rel='videos/'+base+'_import_'+Date.now()+'.'+ext;
    if(await Companion.exists(projectRoot(id)+rel)) throw new Error('A file already exists for this attempt. Resume to recover it.');
    await Companion.put(projectRoot(id)+rel,file);
    const info=await Companion.post('/v1/probe',{project:id,file:rel});
    if(!info.streams.includes('video') || !(info.duration>0)) throw new Error('The imported file is not a valid video.');
    state.video[item]={...entry,status:'done',base,file:rel,kind:'video',duration:info.duration};state.render=null;state.status='paused';
    state.logs.push(new Date().toISOString()+' Imported video '+item+'.');
    await Companion.write(projectRoot(id)+'project-state.json',JSON.stringify(state,null,2),'application/json');
    $('recoveryVideo').value='';studioLog('Recovered '+item+'. Resume the project.');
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
      if(item!=='render') {state.attempts=state.attempts || {};state.attempts[item]=(state.attempts[item] || 1)+1;}
    } else if(item.startsWith('visuals_') && state.visualPlans?.[item.slice(8)]==='inflight') {
      delete state.visualPlans[item.slice(8)];
      state.attempts=state.attempts || {};state.attempts[item]=(state.attempts[item] || 1)+1;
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
    state.settings={...state.settings,...settings};state.render=null;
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
  observedLogCount=0;lastReviewAt=0;reviewContent='';
  if(health?.backendWorkflows) {busy=false;backendRun=false;}
  try {
    publishWorkflow(null);
    clearFinalPreview();
    clearVisualReview();
    $('projectPassword').value='';hidePasswords();
    const id=value('projectSelect');if(!id){showProjectActions('new');$('videoLengthPreset').onchange();$('accessStatus').textContent='Enter a title, story description and a new password, then click Create project.';await loadPrompts();return;}
    showProjectActions('loading');$('accessStatus').textContent='Checking selected project…';
    const access=await Companion.post('/v1/access/status',{id});
    if(value('projectSelect')!==id) return;
    showProjectActions(access.protected?(access.authorized?'unlocked':'locked'):'legacy');
    $('accessStatus').textContent=access.protected?(access.authorized?'Project unlocked.':'Enter the project password and click Unlock selected project.'):
      'Existing project has no password yet. Enter a new password of at least 12 characters and click Set password for selected project.';
    if(!access.authorized) return;
    if(health?.contextAuthority) await Companion.post('/v1/context/load',{project:id});
    if(value('projectSelect')!==id) return;
    const s=JSON.parse(await Companion.text(projectRoot(id)+'project-state.json'));
    $('studioTitle').value=s.title;$('studioIdea').value=s.topic;applyPrefs(s.settings);
    showVideoLength(s);
    $('mediaStatus').textContent=s.status+' · '+id;
    publishWorkflow(s);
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
    observeBackend();
  } catch(e){studioLog(e.message);}
};

for(const [button,action] of [['btnExecutionStatus','monitor'],['btnRequestPause','pause']]) $(button).onclick=async()=>{
  try {
    const id=value('projectSelect');if(!id) throw new Error('Select and unlock a project first.');
    const result=await Companion.post('/v1/access/'+action,{id});
    $('executionStatus').textContent=action==='monitor'?(result.active?'Running or locked by '+result.owner+'.':'No active execution lock.'):
      (result.requested?'Pause requested.':'No active execution found.');
  } catch(e){$('executionStatus').textContent=e.message;}
};
