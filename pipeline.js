// Resumable, disk-backed production workflow.
const projectRoot=id=>'projects/'+id+'/';
let currentState=null, control='run', busy=false, health=null, flowResolve=null;
globalThis.flowCompletion=null;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const value=id=>$(id).value.trim();
const asJson=text=>parseModelJson(text);
const normalizeText=s=>String(s).replace(/[“”]/g,'"').replace(/[‘’]/g,"'").replace(/\s+/g,' ').trim();
const validName=s=>typeof s==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(s);
const fill=(template,vars)=>template.replace(/\{\{(\w+)\}\}/g,(m,k)=>vars[k] ?? m);
let visualObserver=null;
const visualUrls=new Set();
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
  if(control!=='run') {
    currentState.status=control==='pause'?'paused':'stopped';
    await checkpoint('Workflow '+currentState.status+'.');
    throw new Error('Workflow '+currentState.status+'.');
  }
}
async function loadPrompts() {
  $('storyPrompt').value=await Companion.text('prompts/story-generation.md');
  $('scenePrompt').value=await Companion.text('prompts/scene-generation.md');
  if(!await Companion.exists('prompts/visual-generation.md'))
    await Companion.write('prompts/visual-generation.md',StudioVisuals.defaultPrompt,'text/markdown');
  $('visualPrompt').value=await Companion.text('prompts/visual-generation.md');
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
  if(prefs) applyPrefs(prefs);
  studioLog('Local companion connected.');
}
function preferences() {
  let settings;
  try {settings=JSON.parse(value('voiceSettings') || '{}');} catch {throw new Error('Voice settings must be valid JSON.');}
  if(!settings || Array.isArray(settings) || typeof settings!=='object') throw new Error('Invalid voice settings.');
  const clipSeconds=Number(value('clipSeconds'));
  if(!Number.isFinite(clipSeconds) || clipSeconds<1 || clipSeconds>60) throw new Error('Clip length must be 1–60 seconds.');
  const visualSeconds=Number(value('visualSeconds'));
  if(!Number.isFinite(visualSeconds) || visualSeconds<2 || visualSeconds>60) throw new Error('Visual target must be 2–60 seconds.');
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
    if(!value('storyPrompt').includes('{{topic}}') || !value('scenePrompt').includes('{{story}}') ||
      !['{{chunk}}','{{scenes}}','{{mode}}','{{seconds}}'].every(s=>value('visualPrompt').includes(s)))
      throw new Error('Keep the required placeholders in each master prompt.');
    await Companion.write('prompts/story-generation.md',value('storyPrompt'),'text/markdown');
    await Companion.write('prompts/scene-generation.md',value('scenePrompt'),'text/markdown');
    await Companion.write('prompts/visual-generation.md',value('visualPrompt'),'text/markdown');
    studioLog('Master prompts saved to the local companion.');
  } catch(e){studioLog(e.message);}
};
async function selectState() {
  const id=$('projectSelect').value;
  if(id) {
    if(!validName(id)) throw new Error('Invalid project ID.');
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
    currentState={version:1,id,title,topic,settings:preferences(),status:'new',logs:[],
      operations:{story:'pending',scenes:'pending'},audio:{},video:{},created:new Date().toISOString()};
    await checkpoint('Created project.');
    $('projectSelect').add(new Option(id,id));$('projectSelect').value=id;
  }
  await chrome.storage.local.set({lastCompanionProject:currentState.id});
  await chrome.storage.local.set({activeCompanionProject:{id:currentState.id,title:currentState.title}});
}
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
  if(health.claudeApi) {
    const result=await paidPost('/v1/claude',{prompt,project:currentState.id,task});
    if(!result.text) throw new Error('Claude returned no text.');
    return result.text;
  }
  const tab=await siteTab('claude');
  await chrome.scripting.executeScript({target:{tabId:tab.id},files:['assistant.js']});
  const result=await chrome.tabs.sendMessage(tab.id,{type:'studioRunText',site:'claude',task,prompt,projectId:currentState.id});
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
      .map(k=>'**'+k+'**\n\n'+s[k]).join('\n\n')).join('\n\n')).join('\n\n');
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
    const template=await Companion.text('prompts/story-generation.md');
    const raw=await writer(fill(template,{title:currentState.title,topic:currentState.topic}),'story');
    const story=normalizeStoryMarkdown(raw,currentState.title);
    await Companion.write(pathFor('story.md'),story,'text/markdown');
    if(await Companion.text(pathFor('story.md'))!==story) throw new Error('Story verification failed.');
    
  });
}
async function generatePlan() {
  await operation('scenes',async()=>{
    const story=await Companion.text(pathFor('story.md'));
    const template=await Companion.text('prompts/scene-generation.md');
    let prompt=fill(template,{title:currentState.title,story});
    if(currentState.settings.reuseCharacters) {
      const profiles=await Companion.json('/v1/file/memory/character-profiles.json');
      prompt+='\n\nReusable character and style references, where relevant:\n'+JSON.stringify(profiles);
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
    const result=await chrome.tabs.sendMessage(tab.id,{type:'studioRunAudio',text:chunk.text,title:currentState.title,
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
    const total=chunk.scenes.reduce((n,s)=>n+normalizeText(s.narration).length,0);
    let alignment=null;
    const alignmentFile=pathFor('subtitles/'+(a.base || chunk.id)+'-alignment.json');
    if(await Companion.exists(alignmentFile)) {
      const candidate=await Companion.json('/v1/file/'+alignmentFile);
      if(candidate.characters?.join('')===chunk.text && Array.isArray(candidate.character_start_times_seconds)) alignment=candidate;
    }
    let used=0, rawCursor=0;
    const boundaries=[0];
    for(let i=1;i<chunk.scenes.length;i++) {
      used+=normalizeText(chunk.scenes[i-1].narration).length;
      const next=chunk.scenes[i].narration;
      const index=chunk.text.indexOf(next,rawCursor);
      let t=a.duration*used/total;
      if(alignment && index>=0) {
        const measured=alignment.character_start_times_seconds[index];
        if(Number.isFinite(measured) && measured>boundaries[i-1] && measured<a.duration) t=measured;
        rawCursor=index+next.length;
      }
      boundaries.push(t);
    }
    boundaries.push(a.duration);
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
async function ensureVisual(id,kind,prompt,number) {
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
        ...(kind==='video'?{duration:(await probe(file)).duration}:{})};
      await checkpoint('Recovered '+id+'.');return entry;
    }
    throw new Error(id+' may already have been submitted. Check Flow and reset this item to retry.');
  }
  await boundary();
  await prepareFlowVideo(kind);
  const base=assetBase(id);
  entry=currentState.video[id]={status:'inflight',base,kind};
  await checkpoint('Generating '+kind+' '+id+'.');
  let resolve;
  const finished=new Promise(r=>{resolve=r;});
  studioFlowRunId=crypto.randomUUID();
  globalThis.flowCompletion=resolve;
  try {
    const accepted=await send({type:'start',runId:studioFlowRunId,scenes:[{scene:number,title:currentState.title,type:kind,
      outputPath:folder+'/'+base,projectId:currentState.id,prompt}],
      opts:{folder:currentState.title,retries:0,gap:0,stallTimeout:120,maxWait:600,settle:4,minSize:250,
        requireVideoMode:kind==='video',requireImageMode:kind==='image'}});
    if(!accepted) throw new Error('Flow did not accept '+id+'. Check the Flow Queue log.');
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
    if(currentState.visualPlans[chunk.id]==='inflight')
      throw new Error('Visual planning for '+chunk.id+' was interrupted. Review Claude, then reset visuals_'+chunk.id+' if needed.');
  }
  await boundary();
  const template=await Companion.text('prompts/visual-generation.md');
  const input=scenes.map(s=>({id:s.id,narration:s.narration,seconds:s.duration,visual_description:s.visual_description,
    flow_prompt:s.flow_prompt,characters:s.characters,environment:s.environment,camera:s.camera,emotion:s.emotion}));
  const prompt=fill(template,{chunk:chunk.id,style:JSON.stringify({style:plan.style,characters:plan.characters}),
    mode,seconds:currentState.settings.visualSeconds || 6,scenes:JSON.stringify(input)});
  await Companion.write(pathFor('assets/visuals-response.txt'),'','text/plain');
  currentState.visualPlans[chunk.id]='inflight';await checkpoint('Planning visuals for '+chunk.id+'.');
  let raw,result;
  try {raw=await writer(prompt,'visuals');}
  catch(e) {
    if(e.message==='Claude response was stopped. Resume to request it again.') {
      delete currentState.visualPlans[chunk.id];
      await checkpoint('Claude stopped before completing visuals for '+chunk.id+'.');
    }
    throw e;
  }
  await Companion.write(pathFor('assets/visuals-response.txt'),raw);
  try {result=StudioVisuals.validate(asJson(raw),chunk,mode,scenes,currentState.settings.visualSeconds || 6);}
  catch(e) {
    await boundary();
    raw=await writer(prompt+'\n\nCorrect this validation error: '+e.message+'\nPrevious response:\n'+raw,'visuals');
    await Companion.write(pathFor('assets/visuals-response.txt'),raw);
    result=StudioVisuals.validate(asJson(raw),chunk,mode,scenes,currentState.settings.visualSeconds || 6);
  }
  await Companion.write(file,JSON.stringify(result,null,2),'application/json');
  currentState.visualPlans[chunk.id]='done';await checkpoint('Saved visual plan for '+chunk.id+'.');
  return result;
}
async function generateVisuals(plan,tl) {
  const segments=[], shotsTimeline=[];let number=0,chunkStart=0;
  clearVisualReview();
  for(const chunk of plan.chunks) {
    await boundary();
    const scenes=tl.scenes.filter(s=>s.chunkId===chunk.id);
    const visualPlan=await visualPlanFor(chunk,scenes,plan);
    const audio=currentState.audio[chunk.id];
    const alignmentFile=pathFor('subtitles/'+(audio.base || chunk.id)+'-alignment.json');
    const alignment=await Companion.exists(alignmentFile)?JSON.parse(await Companion.text(alignmentFile)):null;
    for(let i=0;i<scenes.length;i++) {
      const scene=scenes[i];
      const shots=StudioVisuals.place(scene,visualPlan.scenes[i].shots,alignment,chunk.text,chunkStart);
      for(let j=0;j<shots.length;j++) {
        const shot=shots[j], id=scene.id+'_shot_'+String(j+1).padStart(3,'0');
        const record={...shot,id,sceneId:scene.id,chunkId:chunk.id,assets:[]};
        shotsTimeline.push(record);
        let covered=0,part=0;
        while(shot.duration-covered>0.001) {
          await boundary();
          if(++part>1000) throw new Error('Excessive video parts for '+id);
          const assetId=shot.type==='video'?id+'_part_'+String(part).padStart(3,'0'):id;
          const prompt=[shot.prompt,'Visual style: '+(plan.style || 'consistent with adjacent scenes'),
            'Character references: '+JSON.stringify(plan.characters || []),
            part>1?'Continue the same action from '+covered.toFixed(2)+' seconds.':'Narration context: '+shot.narration].join('\n');
          const asset=await ensureVisual(assetId,shot.type,prompt,++number);
          const duration=shot.type==='image'?shot.duration:Math.min(shot.duration-covered,asset.duration);
          if(!Number.isFinite(duration) || duration<=0) throw new Error('Invalid visual duration for '+id);
          segments.push({file:asset.file,type:shot.type,duration,scene:scene.id,shot:id});covered+=duration;
          record.assets.push({file:asset.file,type:shot.type,duration});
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
    const job=await Companion.json('/v1/jobs/'+state.render.job);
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
  busy=true;control='run';currentState=null;
  try {
    health=await Companion.json('/v1/health');
    if(!health.ffmpeg) throw new Error('Install ffmpeg and ffprobe, then restart the companion.');
    await selectState();
    if(health.elevenLabsApi && !currentState.settings.voiceId) throw new Error('Set an ElevenLabs voice ID.');
    currentState.status='running';await checkpoint('Resuming workflow.');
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
    await checkpoint('Production complete.');
    await Companion.write('memory/preferences.json',JSON.stringify(currentState.settings,null,2),'application/json');
    let profiles={};
    try {profiles=await Companion.json('/v1/file/memory/character-profiles.json');} catch {}
    profiles[currentState.id]={title:currentState.title,characters:plan.characters || [],style:plan.style || ''};
    await Companion.write('memory/character-profiles.json',JSON.stringify(profiles,null,2),'application/json');
    let history=[];
    try {history=await Companion.json('/v1/file/memory/generation-history.json');} catch {}
    if(!Array.isArray(history)) history=[];
    if(!history.some(h=>h.id===currentState.id)) history.push({id:currentState.id,title:currentState.title,completed:new Date().toISOString()});
    await Companion.write('memory/generation-history.json',JSON.stringify(history,null,2),'application/json');
    $('mediaStatus').textContent='Complete · projects/'+currentState.id+'/output/final.mp4';
  } catch(e) {
    studioLog('Workflow stopped: '+e.message);
    $('mediaStatus').textContent=e.message;
    if(currentState) {
      currentState.status=control==='pause'?'paused':control==='stop'?'stopped':'needs-attention';
      try {await checkpoint(e.message);} catch {}
    }
  } finally {busy=false;globalThis.flowCompletion=null;await refreshProjects().catch(()=>{});}
}
$('btnRunAll').onclick=runProject;
$('btnPause').onclick=()=>{if(busy){control='pause';studioLog('Pausing after the current operation.');}};
$('btnStop').onclick=()=>{
  if(busy) {control='stop';studioLog('Stopping after the current operation.');}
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
    await Companion.write('memory/preferences.json',JSON.stringify(settings,null,2),'application/json');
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
    clearVisualReview();
    const id=value('projectSelect');if(!id)return;
    const s=JSON.parse(await Companion.text(projectRoot(id)+'project-state.json'));
    $('studioTitle').value=s.title;$('studioIdea').value=s.topic;applyPrefs(s.settings);
    $('mediaStatus').textContent=s.status+' · '+id;
    const timeline=projectRoot(id)+'assets/visual-timeline.json';
    if(await Companion.exists(timeline)) {
      const shots=JSON.parse(await Companion.text(timeline));
      if(Array.isArray(shots)) for(const shot of shots) appendVisualReview(shot,id);
    }
  } catch(e){studioLog(e.message);}
};
