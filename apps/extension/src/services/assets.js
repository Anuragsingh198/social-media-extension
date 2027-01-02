// Asset reuse and recovery, independent of the panel DOM and global workflow state.
globalThis.StudioAssets = (() => {
  function create({Companion,chrome,getState,getHealth,getControl,boundary,checkpoint,
    siteTab,browserTask,prepareFlowVisual,generateVisual,assetBase,paidPost,refinePrompt}) {
    const projectRoot=id=>'projects/'+id+'/';
    const pathFor=rel=>projectRoot(getState().id)+rel;
    const normalizeAudio=file=>Companion.post('/v1/normalize-audio',{project:getState().id,file});
    const probe=file=>Companion.post('/v1/probe',{project:getState().id,file});
async function ensureAudio(chunk) {
  const currentState=getState(),health=getHealth();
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
        Object.assign(entry,{status:'done',base,file:normalized.file,original:file,duration:normalized.duration});
        await checkpoint('Recovered verified ElevenLabs audio for '+chunk.id+'.');
        return entry;
      }
      throw new Error(recovered?.error || chunk.id+' needs review. Verify the ElevenLabs version before resetting.');
    }
    throw new Error(chunk.id+' may already have been submitted. Verify ElevenLabs, then reset the item to retry.');
  }
  await boundary();
  const base=assetBase(chunk.id);
  entry=currentState.audio[chunk.id]={status:'inflight',base,projectId:currentState.id,platform:'elevenlabs',retryCount:(currentState.attempts?.[chunk.id] || 1)-1,phase:'generating',created:new Date().toISOString(),profileId:currentState.activeProfile?.id};
  await checkpoint('Generating audio '+chunk.id+'.');
  if(getControl()!=='run') {
    delete currentState.audio[chunk.id];await boundary();
  }
  let file;
  if(health.elevenLabsApi) {
    if(!currentState.settings.voiceId) throw new Error('Set an ElevenLabs voice ID for API mode.');
    const result=await paidPost('/v1/tts',{text:chunk.text,voiceId:currentState.settings.voiceId,settings:currentState.settings.voiceSettings,project:currentState.id,chunkId:base});
    if(!result.audio_base64 && !result.audio_saved) throw new Error('ElevenLabs returned no audio.');
    file='audio/'+base+'.mp3';
    if(!result.audio_saved && !await Companion.exists(pathFor(file))) {
      const bytes=Uint8Array.from(atob(result.audio_base64),c=>c.charCodeAt(0));
      await Companion.put(pathFor(file),new Blob([bytes],{type:'audio/mpeg'}));
    }
    if(!await Companion.exists(pathFor(file))) throw new Error('Backend audio receipt is missing its file.');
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
  Object.assign(entry,{status:'done',phase:'completed',updated:new Date().toISOString(),file:info.file,original:file,duration:info.duration});
  await checkpoint('Saved '+chunk.id+' ('+info.duration.toFixed(2)+'s).');
  return entry;
}
async function ensureVisual(id,kind,prompt,displayDuration) {
  const currentState=getState();
  const folder=kind==='image'?'images':'videos';
  let entry=currentState.video[id];
  if(entry?.status==='done') {
    if(await Companion.exists(pathFor(entry.file))) return entry;
    throw new Error('Saved '+kind+' is missing for '+id+'. Reset it explicitly to regenerate.');
  }
  const journal=async()=>{if(getHealth()?.promptRefinement)await Companion.post('/v1/refinement/record',{project:currentState.id,item:id});};
  if(entry?.status==='blocked'){await journal();throw new Error(entry.error || 'Flow blocked this generation. Review it in Flow.');}
  if(['rejected','manual-review'].includes(entry?.status)){
    if(kind==='video' && entry.errorCode==='FLOW_INVALID_PROMPT' && getHealth()?.promptRefinement && (currentState.settings.promptRefinement?.autoEnabled || entry.repairRequested)){
      await boundary();
      try {await refinePrompt(id);} catch(error){
        Object.assign(entry,{status:'manual-review',repairError:error.message});await checkpoint('Format repair needs review for '+id+'.');await journal();throw error;
      }
      return ensureVisual(id,kind,prompt,displayDuration);
    }
    throw new Error(entry.repairError || entry.error || 'This scene requires review.');
  }
  prompt=entry?.promptOverride || prompt;
  if(entry?.status==='inflight') {
    const base=entry.base || assetBase(id);
    const findSaved=async()=> (await Companion.list('projects/'+currentState.id))
      .find(f=>f.path.startsWith(pathFor(folder+'/'+base+'.')) && f.size>0);
    let found=await findSaved();
    if(!found) {
      let recovered;
      try {recovered=await chrome.runtime.sendMessage({type:'recoverStagedAsset',projectId:currentState.id,
        outputPath:folder+'/'+base,kind,prompt});}catch(error){entry.recoveryRequired=true;entry.error=error.message;await checkpoint('Download recovery deferred for '+id+'.');throw error;}
      if(recovered?.errorCode==='FLOW_CONTENT_BLOCKED'){
        Object.assign(entry,{status:'blocked',errorCode:recovered.errorCode,error:recovered.error});
        await checkpoint('Flow blocked '+id+'. Review its provider notice before continuing.');await journal();
      }
      if(recovered?.ok===false && recovered.errorCode!=='FLOW_CONTENT_BLOCKED'){entry.recoveryRequired=true;entry.error=recovered.error;await checkpoint('Existing Flow output needs transfer recovery for '+id+'.');}
      if(recovered?.ok===false) throw new Error(recovered.error || 'Could not recover staged '+kind+' for '+id+'.');
      found=await findSaved();
    }
    if(found) {
      const file=found.path.slice(projectRoot(currentState.id).length);
      const info=kind==='video'?await probe(file):null;
      if(info && (!info.streams?.includes('video') || !(info.duration>0))) throw new Error('Recovered file is not a valid video: '+file);
      entry=currentState.video[id]={...entry,status:'done',base:entry.base || assetBase(id),file,kind,
        ...(info?{duration:info.duration}:{}),
        ...(Number.isFinite(entry.displayDuration)?{displayDuration:entry.displayDuration}:{})};
      delete entry.error;delete entry.errorCode;delete entry.failureCategory;delete entry.recoveryRequired;
      await checkpoint('Recovered '+id+'.');await journal();return entry;
    }
    throw new Error(id+' may already have been submitted. Check Flow and reset this item to retry.');
  }
  await boundary();
  await prepareFlowVisual(kind);
  const base=assetBase(id);
  const identity=id.match(/^(.*)_shot_(\d+)(?:_part_(\d+))?$/);
  entry=currentState.video[id]={...entry,status:'inflight',base,kind,projectId:currentState.id,platform:'flow',retryCount:(currentState.attempts?.[id] || 1)-1,
    ...(identity?{sceneId:identity[1],shotId:identity[1]+'_shot_'+identity[2],partId:Number(identity[3]||1)}:{}),phase:'generating',created:entry?.created || new Date().toISOString(),profileId:currentState.activeProfile?.id,prompt,originalPrompt:entry?.originalPrompt || prompt,
    error:undefined,errorCode:undefined,failureCategory:undefined,repairError:undefined,
    ...(kind==='image' && Number.isFinite(displayDuration)?{displayDuration}:{})};
  await checkpoint('Generating '+kind+' '+id+'.');
  if(getControl()==='stop') {delete currentState.video[id];await checkpoint('Stopped before submitting '+id+'.');await boundary();}
  let result=await generateVisual({type:kind,
    outputPath:folder+'/'+base,projectId:currentState.id,prompt},
    {stallTimeout:120,maxWait:600,settle:4,minSize:250});
  if(!result.success && result.outputConfirmed){
    for(let recovery=0;recovery<3 && getControl()==='run';recovery++){
      try{
        const recovered=await chrome.runtime.sendMessage({type:'recoverStagedAsset',projectId:currentState.id,outputPath:folder+'/'+base,kind,prompt});
        if(recovered?.ok && recovered.localPath){result={success:true};break;}
        if(recovered?.errorCode==='FLOW_CONTENT_BLOCKED'){result={...result,errorCode:recovered.errorCode,error:recovered.error};break;}
      }catch(error){entry.recoveryError=error.message;}
      await checkpoint('Retrying only the existing '+kind+' transfer for '+id+' ('+(recovery+1)+'/3).');
    }
  }
  if(!result.success) {
    const code=result.errorCode,reason=result.error || 'Flow did not complete '+id+'.';
    Object.assign(entry,{recoveryRequired:!!result.outputConfirmed || code==='FLOW_RECEIPT_TIMEOUT',error:reason,errorCode:code,failureCategory:result.failureCategory});
    if(code==='FLOW_CONTENT_BLOCKED' || code==='FLOW_INVALID_PROMPT' || code==='FLOW_PROMPT_REJECTED'){
      entry.status=code==='FLOW_CONTENT_BLOCKED'?'blocked':code==='FLOW_PROMPT_REJECTED'?'manual-review':'rejected';
      await checkpoint('Flow '+entry.status+' '+id+'.');await journal();
      return ensureVisual(id,kind,prompt,displayDuration);
    }
    if(result.submitted===false) {
      delete currentState.video[id];await checkpoint('Flow stopped before submitting '+id+'.');
    } else {await checkpoint('Flow needs recovery for '+id+'.');await journal();}
    const failure=new Error(reason);failure.code=code;throw failure;
  }
  const files=await Companion.list('projects/'+currentState.id);
  const found=files.find(f=>f.path.startsWith(pathFor(folder+'/'+(entry.base || assetBase(id))+'.')) && f.size>0);
  if(!found) throw new Error('Flow '+kind+' was not saved: '+id);
  const file=found.path.slice(projectRoot(currentState.id).length);
  if(kind==='video') {
    const info=await probe(file);
    if(!info.streams.includes('video')) throw new Error('Saved file is not a video: '+file);
    entry.duration=info.duration;
  }
  Object.assign(entry,{status:'done',phase:'completed',updated:new Date().toISOString(),file});
  delete entry.error;delete entry.errorCode;delete entry.failureCategory;delete entry.recoveryRequired;
  await checkpoint('Saved '+kind+' '+id+'.');await journal();
  return entry;
}
    return {ensureAudio,ensureVisual};
  }
  return {create};
})();
if(typeof module!=='undefined') module.exports=globalThis.StudioAssets;
