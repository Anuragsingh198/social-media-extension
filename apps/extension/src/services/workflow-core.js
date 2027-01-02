// Shared workflow stages. The backend schedules them; the worker supplies browser actions.
// Legacy panel recovery tools use the same functions and file formats.
globalThis.StudioWorkflow = (() => {
function create({Companion,chrome,getState,getHealth,getControl,boundary,checkpoint,browserAutomation,
  studioLog=()=>{},$=()=>({}),clearVisualReview=()=>{},appendVisualReview=()=>{}}) {
  const {siteTab,browserTask,prepareFlowVisual}=browserAutomation;
  const projectRoot=id=>'projects/'+id+'/';
  const pathFor=rel=>projectRoot(getState().id)+rel;
  const delay=ms=>new Promise(r=>setTimeout(r,ms));
  const asJson=text=>parseModelJson(text);
  const fill=(template,vars)=>template.replace(/\{\{(\w+)\}\}/g,(m,k)=>vars[k] ?? m);
  const withImageInstructions=text=>text.includes(StudioVisuals.imageInstructions)?text:text+'\n\n'+StudioVisuals.imageInstructions;
  const withVideoInstructions=text=>text.includes(StudioVisuals.videoInstructions)?text:text+'\n\n'+StudioVisuals.videoInstructions;
async function paidPost(route,data) {
  const retries=getState().settings.retryChecks;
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
  if(getControl()!=='run') {
    if(['story','scenes'].includes(task)) getState().operations[task]='pending';
    await boundary();
  }
  if(getHealth().claudeApi && (getState().settings.writerPlatform || 'claude')==='claude') {
    try {
      const result=await paidPost('/v1/claude',{prompt,project:getState().id,task});
      if(!result.text) throw new Error('Claude returned no text.');
      return result.text;
    }catch(error){
      if([400,401,403,429].includes(error.status)){
        if(['story','scenes'].includes(task))getState().operations[task]='pending';
        else if(task.startsWith('visuals_') && getState().visualPlans)delete getState().visualPlans[task.slice(8)];
        await checkpoint('Writer request rejected before a response ('+error.status+'). Resume after resolving the provider condition.');
      }
      throw error;
    }
  }
  const tab=await siteTab(getState().settings.writerPlatform || 'claude');
  await chrome.scripting.executeScript({target:{tabId:tab.id},files:['assistant.js']});
  const result=await browserTask(tab.id,{type:'studioRunText',site:getState().settings.writerPlatform || 'claude',task,prompt,projectId:getState().id});
  if(!result?.ok && getControl()!=='run' && ['story','scenes'].includes(task)) getState().operations[task]='pending';
  if(!result?.ok){
    if(result?.submitted===false){
      if(['story','scenes'].includes(task))getState().operations[task]='pending';
      else if(task.startsWith('visuals_') && getState().visualPlans)delete getState().visualPlans[task.slice(8)];
      await checkpoint('Writer submission was not sent for '+task+'. Saved work is retained.');
    }
    throw new Error(result?.error || 'Writer did not respond.');
  }
  return result.resultText;
}
async function operation(name,fn) {
  const state=getState().operations[name];
  if(state==='done') return;
  if(state==='inflight') throw new Error(name+' may have been submitted already. Check the site and reset this item to retry.');
  await boundary();
  getState().operations[name]='inflight';await checkpoint('Starting '+name+'.');
  await fn();
  getState().operations[name]='done';await checkpoint('Completed '+name+'.');
}
const {validatePlan,sceneMarkdown,parseSceneMarkdown,normalizeStoryMarkdown}=StudioPlans;
async function generateStory() {
  await operation('story',async()=>{
    const template=await Companion.text(pathFor('prompts/story-generation.md'));
    const length=StudioPlans.videoLengthInstructions(getState().videoLength);
    const raw=await writer(fill(template,{title:getState().title,topic:getState().topic})+(length?'\n\n'+length:''),'story');
    const story=normalizeStoryMarkdown(raw,getState().title);
    await Companion.write(pathFor('story.md'),story,'text/markdown');
    if(await Companion.text(pathFor('story.md'))!==story) throw new Error('Story verification failed.');
    
  });
}
async function generatePlan() {
  await operation('scenes',async()=>{
    const story=await Companion.text(pathFor('story.md'));
    const template=await Companion.text(pathFor('prompts/scene-generation.md'));
    let prompt=fill(template,{title:getState().title,story});
    const length=StudioPlans.videoLengthInstructions(getState().videoLength);
    if(length) prompt+='\n\n'+length+'\nThis is the scene-planning stage: partition the supplied narration verbatim without rewriting it.';
    prompt=withImageInstructions(prompt);
    if(['video','mixed'].includes(getState().settings.visualMode)) prompt=withVideoInstructions(prompt);
    if(getState().settings.reuseCharacters) {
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
async function normalizeAudio(file) {
  return Companion.post('/v1/normalize-audio',{project:getState().id,file});
}
function assetBase(id) {
  const attempt=getState().attempts?.[id] || 1;
  return attempt===1?id:id+'_r'+attempt;
}
async function repairScenePrompt(id) {
  const state=getState();
  const started=await Companion.post('/v1/refinement/prepare',{project:state.id,item:id});
  let draft=started.ready;
  if(!draft){
    await checkpoint('Claude format repair reserved for '+id+'.');
    const task='refinement_'+started.operation;
    const raw=await writer(started.prompt,task);
    await Companion.write(pathFor('assets/'+task+'-response.txt'),raw);
    draft=await Companion.post('/v1/refinement/finish',{project:state.id,item:id,operation:started.operation,response:asJson(raw)});
  }
  if(!draft?.prompt)throw new Error(draft?.explanation || 'Claude requested manual review of this scene.');
  const applied=await Companion.post('/v1/refinement/apply',{project:state.id,item:id,version:draft.id});
  state.video[id]=applied.entry;state.attempts=state.attempts || {};state.attempts[id]=applied.attempt;state.render=null;
  await boundary();
  await checkpoint('Applied scene format repair '+draft.id.slice(0,8)+' for '+id+'.');
  return draft.prompt;
}
const {ensureAudio,ensureVisual}=StudioAssets.create({
  Companion,chrome,getState:()=>getState(),getHealth:()=>getHealth(),getControl:()=>getControl(),boundary,checkpoint,
  siteTab:(...args)=>siteTab(...args),browserTask:(...args)=>browserTask(...args),
  prepareFlowVisual:(...args)=>prepareFlowVisual(...args),generateVisual:(...args)=>browserAutomation.generateVisual(...args),assetBase,paidPost,refinePrompt:repairScenePrompt
});
async function timeline(plan) {
  const state=getState();
  const fitMatches=state.narrationFit?.chunks?.length===plan.chunks.length && state.narrationFit.chunks.every(chunk=>state.audio[chunk.id]?.file===chunk.file && state.audio[chunk.id]?.duration===chunk.duration);
  if(state.videoLength && !Object.keys(state.video || {}).length && !fitMatches && getHealth()?.narrationTiming){
    const fitted=await Companion.post('/v1/fit-narration',{project:state.id,sources:plan.chunks.map(chunk=>({id:chunk.id,file:state.audio[chunk.id]?.file}))});
    if(!fitted.unchanged){
      for(const chunk of fitted.chunks)state.audio[chunk.id]={...state.audio[chunk.id],file:chunk.file,base:chunk.base,duration:chunk.duration,
        sourceFile:chunk.sourceFile,sourceBase:chunk.sourceBase,sourceDuration:chunk.sourceDuration};
      state.narrationFit={...fitted};
      await checkpoint('Narration fitted to '+fitted.duration.toFixed(2)+' seconds; original audio retained.');
    }
  }
  let cursor=0;
  const scenes=[], audio=[],chunks=[];
  for(const chunk of plan.chunks) {
    const a=getState().audio[chunk.id];
    if(!a || a.status!=='done') throw new Error('Missing audio '+chunk.id);
    if(!Number.isFinite(a.duration)||a.duration<=0)throw new Error('Invalid saved audio duration for '+chunk.id);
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
    chunks.push({id:chunk.id,file:a.file,start:cursor,end:cursor+a.duration,duration:a.duration,alignment:alignment?'measured':'estimated'});
    cursor+=a.duration;
  }
  const rows=scenes.map(s=>({start:s.start,end:s.end,text:s.narration}));
  await Companion.write(pathFor('subtitles/narration.srt'),StudioTiming.srt(rows),'application/x-subrip');
  const timing=StudioPlans.timingReport({duration:cursor,scenes,chunks},null,getState().videoLength);
  await Companion.write(pathFor('assets/timeline.json'),JSON.stringify({duration:cursor,scenes,chunks},null,2),'application/json');
  await Companion.write(pathFor('assets/timing-report.json'),JSON.stringify(timing,null,2),'application/json');
  if(getState().videoLength){getState().timing=timing;await checkpoint('Narration measured: '+cursor.toFixed(2)+' seconds. '+(timing.targetStatus==='outside-target'?'This differs from the selected target; saved audio is retained.':'Timing target verified.'));}
  return {scenes,audio,duration:cursor};
}
async function recoverBrowserVisual(chunk,scenes,mode) {
  if(getHealth()?.claudeApi) return null;
  try {
    const tab=await siteTab(getState().settings.writerPlatform || 'claude');
    await chrome.scripting.executeScript({target:{tabId:tab.id},files:['assistant.js']});
    const response=await chrome.tabs.sendMessage(tab.id,{type:'studioReadClaudeResponse'});
    if(!response?.text) return null;
    const result=StudioVisuals.validate(asJson(response.text),chunk,mode,scenes,getState().settings.visualSeconds || 6);
    await Companion.write(pathFor('assets/visuals-'+chunk.id+'-response.txt'),response.text);
    await Companion.write(pathFor('assets/visual-plan_'+chunk.id+'.json'),JSON.stringify(result,null,2),'application/json');
    getState().visualPlans[chunk.id]='done';
    await checkpoint('Recovered matching Claude visual plan for '+chunk.id+'.');
    return result;
  } catch {return null;}
}
async function visualPlanFor(chunk,scenes,plan) {
  const file=pathFor('assets/visual-plan_'+chunk.id+'.json');
  const mode=getState().settings.visualMode || 'image';
  getState().visualPlans=getState().visualPlans || {};
  if(await Companion.exists(file)) {
    const saved=JSON.parse(await Companion.text(file));
    return StudioVisuals.validate(saved,chunk,mode,scenes,getState().settings.visualSeconds || 6);
  }
  if(getState().visualPlans[chunk.id]==='inflight') {
    const specific=pathFor('assets/visuals_'+chunk.id+'-response.txt');
    const response=await Companion.exists(specific)?specific:pathFor('assets/visuals-response.txt');
    if(await Companion.exists(response)) {
      const raw=await Companion.text(response);
      if(StudioVisuals.stoppedResponse(raw)) {
        delete getState().visualPlans[chunk.id];
        await checkpoint('Claude stopped the response. Re-requesting visuals for '+chunk.id+'.');
      } else {
      try {
        const recovered=StudioVisuals.validate(asJson(raw),chunk,mode,scenes,getState().settings.visualSeconds || 6);
        await Companion.write(file,JSON.stringify(recovered,null,2),'application/json');
        getState().visualPlans[chunk.id]='done';await checkpoint('Recovered visual plan for '+chunk.id+'.');
        return recovered;
      } catch {}
      }
    }
    if(getState().visualPlans[chunk.id]==='inflight') {
      const recovered=await recoverBrowserVisual(chunk,scenes,mode);
      if(recovered) return recovered;
    }
    if(getState().visualPlans[chunk.id]==='inflight')
      throw new Error('No matching complete Claude visual plan found for '+chunk.id+'. Open the matching Claude conversation and resume, or review it before resetting visuals_'+chunk.id+'.');
  }
  await boundary();
  const template=await Companion.text(pathFor('prompts/visual-generation.md'));
  const input=scenes.map(s=>({id:s.id,narration:s.narration,seconds:s.duration,visual_description:s.visual_description,
    flow_prompt:s.flow_prompt,characters:s.characters,environment:s.environment,camera:s.camera,emotion:s.emotion,
    sequence_id:s.sequence_id,continuity:s.continuity,transition:s.transition,
    clip_windows:StudioVisuals.visualWindows(s.start,s.end,mode==='image'?'image':'video',
      Math.min(10,getState().settings.visualSeconds || 10)).map(w=>({
      start_seconds:w.start-s.start,end_seconds:w.end-s.start,duration_seconds:w.duration,
      narration:StudioVisuals.narrationSlice(s.narration,(w.start-s.start)/s.duration,(w.end-s.start)/s.duration)
    }))}));
  const prompt=fill(template,{chunk:chunk.id,style:JSON.stringify({style:plan.style,characters:plan.characters}),
    mode,seconds:Math.min(10,getState().settings.visualSeconds || 10),scenes:JSON.stringify(input)});
  let finalPrompt=withImageInstructions(prompt);
  if(mode==='video' || mode==='mixed') finalPrompt=withVideoInstructions(finalPrompt);
  finalPrompt+='\nUse the supplied clip_windows as the timing guide. Split narration into separate shots at natural boundaries near these windows. Write a distinct Flow prompt and continuity states for each visual shot. Preserve the complete narration in order. In mixed mode adapt the windows to the chosen media type.';
  await Companion.write(pathFor('assets/visuals-response.txt'),'','text/plain');
  getState().visualPlans[chunk.id]='inflight';await checkpoint('Planning visuals for '+chunk.id+'.');
  let raw,result;
  try {raw=await writer(finalPrompt,'visuals_'+chunk.id);}
  catch(e) {
    if(getControl()!=='run') {
      delete getState().visualPlans[chunk.id];
      await checkpoint('Visual planning stopped. Request it again when resuming '+chunk.id+'.');
      throw e;
    }
    if(e.message.includes('response did not finish within the time limit')) {
      const recovered=await recoverBrowserVisual(chunk,scenes,mode);
      if(recovered) return recovered;
    }
    if(e.message==='Claude response was stopped. Resume to request it again.') {
      delete getState().visualPlans[chunk.id];
      await checkpoint('Claude stopped before completing visuals for '+chunk.id+'.');
    }
    throw e;
  }
  await Companion.write(pathFor('assets/visuals-response.txt'),raw);
  await Companion.write(pathFor('assets/visuals-'+chunk.id+'-response.txt'),raw);
  try {result=StudioVisuals.validate(asJson(raw),chunk,mode,scenes,getState().settings.visualSeconds || 6,true);}
  catch(e) {
    await boundary();
    raw=await writer(finalPrompt+'\n\nCorrect this validation error: '+e.message+'\nPrevious response:\n'+raw,'visuals_'+chunk.id);
    await Companion.write(pathFor('assets/visuals-response.txt'),raw);
    result=StudioVisuals.validate(asJson(raw),chunk,mode,scenes,getState().settings.visualSeconds || 6,true);
  }
  await Companion.write(file,JSON.stringify(result,null,2),'application/json');
  getState().visualPlans[chunk.id]='done';await checkpoint('Saved visual plan for '+chunk.id+'.');
  return result;
}
async function generateVisuals(plan,tl,onlyChunk=null) {
  const segments=[], shotsTimeline=[],missing=[];let chunkStart=0,previousVisual=null;const unresolvedSequences=new Set();
  clearVisualReview();
  for(const chunk of plan.chunks) {
    if(onlyChunk && chunk.id!==onlyChunk) {
      chunkStart+=getState().audio[chunk.id].duration;
      const saved=pathFor("assets/visual-result_"+chunk.id+".json");
      if(await Companion.exists(saved)){const old=JSON.parse(await Companion.text(saved));previousVisual=old.lastVisual;for(const key of old.unresolvedSequences || [])unresolvedSequences.add(key);}
      continue;
    }
    await boundary();
    const scenes=tl.scenes.filter(s=>s.chunkId===chunk.id);
    const visualPlan=await visualPlanFor(chunk,scenes,plan);
    const clipPlanFile=pathFor('assets/clip-plan_'+chunk.id+'.json');
    const oldClipPlan=await Companion.exists(clipPlanFile)?JSON.parse(await Companion.text(clipPlanFile)):null;
    const clipPlan=Array.isArray(oldClipPlan?.clips)?oldClipPlan.clips:[];
    const audio=getState().audio[chunk.id];
    const alignmentFile=pathFor('subtitles/'+(audio.base || chunk.id)+'-alignment.json');
    const alignment=await Companion.exists(alignmentFile)?JSON.parse(await Companion.text(alignmentFile)):null;
    const imageTarget=Math.min(10,getState().settings.visualSeconds || 10);
    const legacyImage=id=>!!getState().video[id] && !Number.isFinite(getState().video[id].displayDuration);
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
          let asset;
          const sequence=scene.sequence_id || scene.id;
          try {
            const prior=getState().video[assetId];
            if(unresolvedSequences.has(sequence) && prior?.status!=='done'){
              getState().video[assetId]={...prior,status:'manual-review',failureCategory:'dependency',error:'A previous clip in this sequence requires review.'};
              throw new Error('A previous clip in this sequence requires review.');
            }
            if(prior?.failureCategory==='dependency')delete getState().video[assetId];
            asset=await ensureVisual(assetId,shot.type,prompt,
              shot.type==='image' && !legacyImage(id)?window.duration:undefined);
            if(getState().visualReview)delete getState().visualReview[assetId];
          } catch(error){
            const failed=getState().video[assetId];
            const canContinue=getHealth()?.promptRefinement && getState().settings.promptRefinement?.continueIndependent!==false && (['blocked','manual-review','rejected'].includes(failed?.status) || failed?.recoveryRequired);
            if(!canContinue)throw error;
            unresolvedSequences.add(sequence);
            const issue={id:assetId,scene:scene.id,sequence,reason:error.message,status:failed.status};missing.push(issue);
            getState().visualReview=getState().visualReview || {};getState().visualReview[assetId]=issue;
            record.error=error.message;if(clip)clip.status=failed.status;
            await saveClipPlan();await checkpoint('Scene '+assetId+' needs review; continuing independent scenes.');
            break;
          }
          const duration=shot.type==='image'?window.duration:Math.min(window.duration,asset.duration);
          if(!Number.isFinite(duration) || duration<=0) throw new Error('Invalid visual duration for '+id);
          if(clip) {
            clip.end=clip.start+duration;clip.duration=duration;clip.end_frame=Math.round(clip.end*30);
            clip.narration=sliceNarration(clip.end);
            clip.file=asset.file;clip.status='done';clip.prompt=asset.promptOverride || asset.prompt || prompt;clip.prompt_version=asset.promptVersion || 'original';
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
    if(onlyChunk) {
      await Companion.write(pathFor('assets/visual-result_'+chunk.id+'.json'),JSON.stringify({segments,shotsTimeline,lastVisual:previousVisual,missing,unresolvedSequences:[...unresolvedSequences]}), 'application/json');
      const review=[];
      for(const previous of plan.chunks) {
        const resultFile=pathFor('assets/visual-result_'+previous.id+'.json');
        if(await Companion.exists(resultFile)) review.push(...JSON.parse(await Companion.text(resultFile)).shotsTimeline);
        if(previous.id===chunk.id) break;
      }
      await Companion.write(pathFor('assets/visual-timeline.json'),JSON.stringify(review,null,2),'application/json');
      return segments;
    }
    chunkStart+=audio.duration;
    await Companion.write(pathFor('assets/visual-timeline.json'),JSON.stringify(shotsTimeline,null,2),'application/json');
  }
  await Companion.write(pathFor('assets/visual-timeline.json'),JSON.stringify(shotsTimeline,null,2),'application/json');
  return segments;
}
async function assemble(tl,segments) {
  await boundary();
  const state=getState();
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

async function prepare() {
  for(const name of ['story-generation.md','scene-generation.md','visual-generation.md']) {
    const dest=pathFor('prompts/'+name);
    if(!await Companion.exists(dest)) await Companion.write(dest,await Companion.text('prompts/'+name),'text/markdown');
  }
}
async function recoverOperation(name) {
  if(getState().operations[name]!=='inflight') return;
  const destination=name==='story'?'story.md':'scenes.md';
  if(!await Companion.exists(pathFor(destination)) && await Companion.exists(pathFor('assets/'+name+'-response.txt'))) {
    const raw=await Companion.text(pathFor('assets/'+name+'-response.txt'));
    const result=name==='story'?normalizeStoryMarkdown(raw,getState().title):
      sceneMarkdown(validatePlan(asJson(raw),await Companion.text(pathFor('story.md'))));
    await Companion.write(pathFor(destination),result,'text/markdown');
  }
  if(await Companion.exists(pathFor(destination))) {
    if(name==='scenes') await readPlan();
    else if(!StudioTiming.spoken(await Companion.text(pathFor(destination)))) throw new Error('Saved story is empty.');
    getState().operations[name]='done';await checkpoint('Recovered saved '+name+'.');
  }
}
async function execute(stage) {
  await boundary();
  if(stage.kind==='story') {await prepare();await recoverOperation('story');await generateStory();return {};}
  if(stage.kind==='scenes') {
    await recoverOperation('scenes');await generatePlan();
    return {chunks:(await readPlan()).chunks.map(c=>c.id)};
  }
  const plan=await readPlan();
  if(stage.kind==='audio') {
    const chunk=plan.chunks.find(c=>c.id===stage.item);
    if(!chunk) throw new Error('Unknown narration chunk.');
    await ensureAudio(chunk);return {};
  }
  if(stage.kind==='timeline') {await timeline(plan);return {};}
  if(stage.kind==='visual-plan'){
    const chunk=plan.chunks.find(c=>c.id===stage.item);
    if(!chunk)throw new Error('Unknown visual planning chunk.');
    const tl=JSON.parse(await Companion.text(pathFor('assets/timeline.json')));
    await visualPlanFor(chunk,tl.scenes.filter(s=>s.chunkId===chunk.id),plan);return {};
  }
  if(stage.kind==='visuals') {
    if(!plan.chunks.some(c=>c.id===stage.item)) throw new Error('Unknown visual chunk.');
    const tl=JSON.parse(await Companion.text(pathFor('assets/timeline.json')));
    await generateVisuals(plan,tl,stage.item);return {};
  }
  if(stage.kind==='assembly') {
    const tl=JSON.parse(await Companion.text(pathFor('assets/timeline.json'))),segments=[],shots=[],missing=[];
    for(const chunk of plan.chunks) {
      const result=JSON.parse(await Companion.text(pathFor('assets/visual-result_'+chunk.id+'.json')));
      segments.push(...result.segments);shots.push(...result.shotsTimeline);missing.push(...(result.missing || []));
    }
    if(missing.length)throw new Error(missing.length+' scene(s) require review. Independent scene outputs are saved; assembly is paused until coverage is complete.');
    const timing=StudioPlans.timingReport(tl,segments,getState().videoLength);
    await Companion.write(pathFor('assets/timing-report.json'),JSON.stringify(timing,null,2),'application/json');
    if(getState().videoLength){getState().timing=timing;await checkpoint('Verified audio and visual coverage: '+timing.narrationSeconds.toFixed(2)+' seconds.');}
    await Companion.write(pathFor('assets/visual-timeline.json'),JSON.stringify(shots,null,2),'application/json');
    await Companion.write(pathFor('assets/assembly.json'),JSON.stringify({audio:plan.chunks.map(c=>getState().audio[c.id].file),segments},null,2),'application/json');
    await Companion.write(pathFor('assets/character-profile.json'),JSON.stringify({title:getState().title,characters:plan.characters || [],style:plan.style || ''},null,2),'application/json');
    return {};
  }
  throw new Error('Unknown workflow stage.');
}
return {execute,paidPost,writer,operation,generateStory,generatePlan,readPlan,normalizeAudio,assetBase,
  ensureAudio,ensureVisual,timeline,recoverBrowserVisual,visualPlanFor,generateVisuals,assemble,
  validatePlan,sceneMarkdown,parseSceneMarkdown,normalizeStoryMarkdown};
}
return {create};
})();
if(typeof module!=='undefined') module.exports=globalThis.StudioWorkflow;
