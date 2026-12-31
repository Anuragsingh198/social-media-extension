// Resumable, disk-backed production workflow.
const projectRoot=id=>'projects/'+id+'/';
let currentState=null, control='run', busy=false, health=null, flowResolve=null;
globalThis.flowCompletion=null;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const value=id=>$(id).value.trim();
const asJson=text=>JSON.parse(text.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'').trim());
const normalizeText=s=>String(s).replace(/\s+/g,' ').trim();
const validName=s=>typeof s==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(s);
const fill=(template,vars)=>template.replace(/\{\{(\w+)\}\}/g,(m,k)=>vars[k] ?? m);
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
  return {ratio:value('studioRatio'),clipSeconds,voiceId:value('voiceId'),voiceLabel:value('voiceLabel'),
    voiceSettings:settings,reuseCharacters:$('reuseCharacters').checked,burnSubtitles:$('burnSubtitles').checked,
    retryChecks:Math.max(0,Math.min(5,Number(value('retryCount'))||0)),
    musicVolume:Math.max(0,Math.min(0.3,Number(value('musicVolume'))||0))};
}
function applyPrefs(p) {
  for(const [key,id] of Object.entries({ratio:'studioRatio',clipSeconds:'clipSeconds',voiceId:'voiceId',voiceLabel:'voiceLabel',retryChecks:'retryCount',musicVolume:'musicVolume'}))
    if(p[key]!==undefined) $(id).value=p[key];
  if(p.voiceSettings) $('voiceSettings').value=JSON.stringify(p.voiceSettings);
  if(p.reuseCharacters!==undefined) $('reuseCharacters').checked=p.reuseCharacters;
  if(p.burnSubtitles!==undefined) $('burnSubtitles').checked=p.burnSubtitles;
}
$('btnConnect').onclick=()=>connect().catch(e=>{$('connectionStatus').textContent='Connection failed';studioLog(e.message);});
$('btnSavePrompts').onclick=async()=>{
  try {
    if(!value('storyPrompt').includes('{{topic}}') || !value('scenePrompt').includes('{{story}}'))
      throw new Error('Keep {{topic}} in the story prompt and {{story}} in the scene prompt.');
    await Companion.write('prompts/story-generation.md',value('storyPrompt'),'text/markdown');
    await Companion.write('prompts/scene-generation.md',value('scenePrompt'),'text/markdown');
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
async function generateStory() {
  await operation('story',async()=>{
    const template=await Companion.text('prompts/story-generation.md');
    const story=(await writer(fill(template,{title:currentState.title,topic:currentState.topic}),'story'))
      .replace(/^```(?:markdown|md)?\s*/i,'').replace(/\s*```$/,'').trim();
    if(!StudioTiming.spoken(story) || !/^#\s+/m.test(story)) throw new Error('Claude returned invalid story Markdown.');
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
async function ensureVideo(scene,part,needed,prompt,number) {
  const id=scene.id+'_part_'+String(part).padStart(3,'0');
  let entry=currentState.video[id];
  if(entry?.status==='done') {
    if(await Companion.exists(pathFor(entry.file))) return entry;
    throw new Error('Saved video is missing for '+id+'. Reset it explicitly to regenerate.');
  }
  if(entry?.status==='inflight') {
    const files=await Companion.list('projects/'+currentState.id);
    const found=files.find(f=>f.path.startsWith(pathFor('videos/'+(entry.base || assetBase(id))+'.')) && f.size>0);
    if(found) {
      const file=found.path.slice(projectRoot(currentState.id).length);
      entry=currentState.video[id]={status:'done',base:entry.base || assetBase(id),file,duration:(await probe(file)).duration};
      await checkpoint('Recovered '+id+'.');return entry;
    }
    throw new Error(id+' may already have been submitted. Check Flow and reset this item to retry.');
  }
  await boundary();
  const base=assetBase(id);
  entry=currentState.video[id]={status:'inflight',base};
  await checkpoint('Generating video '+id+'.');
  let resolve;
  const finished=new Promise(r=>{resolve=r;});
  globalThis.flowCompletion=resolve;
  try {
    const accepted=await send({type:'start',scenes:[{scene:number,title:currentState.title,type:'video',
      outputPath:'videos/'+base,projectId:currentState.id,prompt}],
      opts:{folder:currentState.title,retries:0,gap:0,stallTimeout:120,maxWait:600,settle:4,minSize:250,requireVideoMode:true}});
    if(!accepted || !await finished) throw new Error('Flow did not complete '+id+'.');
  } finally {globalThis.flowCompletion=null;}
  const files=await Companion.list('projects/'+currentState.id);
  const found=files.find(f=>f.path.startsWith(pathFor('videos/'+(entry.base || assetBase(id))+'.')) && f.size>0);
  if(!found) throw new Error('Flow video was not saved: '+id);
  const file=found.path.slice(projectRoot(currentState.id).length), info=await probe(file);
  if(!info.streams.includes('video')) throw new Error('Saved file is not a video: '+file);
  Object.assign(entry,{status:'done',file,duration:info.duration});
  await checkpoint('Saved '+id+' ('+info.duration.toFixed(2)+'s).');
  return entry;
}
async function generateVideos(plan,tl) {
  const segments=[];let number=0;
  for(const scene of tl.scenes) {
    let covered=0,part=0;
    while(scene.duration-covered>0.02) {
      await boundary();
      if(++part>1000) throw new Error('Excessive video parts for '+scene.id);
      const needed=scene.duration-covered;
      const prompt=[
        scene.flow_prompt,
        'Visual description: '+scene.visual_description,
        'Characters: '+scene.characters,
        'Environment and lighting: '+scene.environment,
        'Camera: '+scene.camera+'. Emotional tone: '+scene.emotion+'.',
        'Transition: '+scene.transition+'.',
        'Overall visual style: '+(plan.style || 'consistent with adjacent scenes')+'.',
        'This part needs approximately '+Math.min(needed,currentState.settings.clipSeconds).toFixed(1)+' seconds of visual coverage.',
        part===1?'Begin this scene at its opening action.':
          'Continuation part '+part+'. Continue the same action and framing from approximately '+covered.toFixed(2)+' seconds into the scene. Avoid restarting the action.',
        'Narration context: '+scene.narration
      ].join('\n');
      const clip=await ensureVideo(scene,part,needed,prompt,++number);
      if(!Number.isFinite(clip.duration) || clip.duration<=0.02) throw new Error('Invalid clip duration.');
      const duration=Math.min(needed,clip.duration);
      segments.push({file:clip.file,duration,scene:scene.id});covered+=duration;
    }
  }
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
    if(!health.elevenLabsApi && !currentState.settings.voiceLabel)
      throw new Error('Set the selected ElevenLabs browser voice label, or configure the API key.');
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
        const story=await Companion.text(pathFor('assets/story-response.txt'));
        if(/^#\s+/m.test(story) && StudioTiming.spoken(story)) await Companion.write(pathFor('story.md'),story,'text/markdown');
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
    const segments=await generateVideos(plan,tl);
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
    try {await connect();if(s.lastCompanionProject) $('projectSelect').value=s.lastCompanionProject;} catch(e){studioLog(e.message);}
  }
});
$('projectSelect').onchange=async()=>{
  try {
    const id=value('projectSelect');if(!id)return;
    const s=JSON.parse(await Companion.text(projectRoot(id)+'project-state.json'));
    $('studioTitle').value=s.title;$('studioIdea').value=s.topic;applyPrefs(s.settings);
    $('mediaStatus').textContent=s.status+' · '+id;
  } catch(e){studioLog(e.message);}
};
