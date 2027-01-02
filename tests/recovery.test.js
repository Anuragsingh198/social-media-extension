const {test}=require('node:test'),assert=require('node:assert/strict');
const {workflowHarness,project}=require('./helpers/workflow');
test('completed audio, images and video are reused without submission or writes',async()=>{
  const state=project();
  state.audio.chunk_001={status:'done',file:'audio/chunk_001.wav',duration:12};
  state.video.image_001={status:'done',kind:'image',file:'images/image_001.png',displayDuration:6};
  state.video.video_001={status:'done',kind:'video',file:'videos/video_001.mp4',duration:10};
  const h=workflowHarness(state);h.context.Companion.exists=async()=>true;
  assert.equal(await h.evaluate("ensureAudio({id:'chunk_001'})"),state.audio.chunk_001);
  assert.equal(await h.evaluate("ensureVisual('image_001','image','prompt',6)"),state.video.image_001);
  assert.equal(await h.evaluate("ensureVisual('video_001','video','prompt')"),state.video.video_001);
  assert.equal(h.calls.length,0);
});
test('interrupted audio imports its saved file without a new ElevenLabs request',async()=>{
  const state=project();state.audio.chunk_001={status:'inflight',base:'chunk_001'};
  const h=workflowHarness(state);
  h.context.Companion.list=async()=>[{path:'projects/project-1/audio/chunk_001.mp3',size:20}];
  h.context.Companion.post=async(route,data)=>{
    assert.equal(route,'/v1/normalize-audio');assert.equal(data.file,'audio/chunk_001.mp3');
    return {file:'audio/chunk_001.wav',duration:7};
  };
  await h.evaluate("ensureAudio({id:'chunk_001'})");
  assert.equal(state.audio.chunk_001.status,'done');assert.equal(state.audio.chunk_001.duration,7);
});
test('interrupted visuals recover staged bytes and keep their image hold duration',async()=>{
  const state=project();state.video.scene_001_shot_001={status:'inflight',base:'scene_001_shot_001',kind:'image',displayDuration:4};
  const h=workflowHarness(state);let staged=false;
  h.context.chrome.runtime.sendMessage=async msg=>{
    assert.equal(msg.type,'recoverStagedAsset');assert.equal(msg.outputPath,'images/scene_001_shot_001');
    staged=true;return {ok:true,recovered:true};
  };
  h.context.Companion.list=async()=>staged?[{path:'projects/project-1/images/scene_001_shot_001.png',size:20}]:[];
  const result=await h.evaluate("ensureVisual('scene_001_shot_001','image','prompt',4)");
  assert.equal(result.status,'done');assert.equal(result.displayDuration,4);
});
test('uncertain audio and visuals are never automatically regenerated',async()=>{
  const state=project();state.audio.chunk_001={status:'inflight',base:'chunk_001'};
  state.video.scene_001={status:'inflight',base:'scene_001',kind:'image'};
  const h=workflowHarness(state);h.context.chrome.runtime.sendMessage=async msg=>{
    assert.equal(msg.type,'recoverStagedAsset');return {ok:true,recovered:false};
  };
  await assert.rejects(h.evaluate("ensureAudio({id:'chunk_001'})"),/verified ElevenLabs version marker/);
  await assert.rejects(h.evaluate("ensureVisual('scene_001','image','prompt')"),/already have been submitted/);
  assert.equal(state.audio.chunk_001.status,'inflight');assert.equal(state.video.scene_001.status,'inflight');
});
test('missing completed assets stop for recovery and preserve completion records',async()=>{
  const state=project();state.audio.c={status:'done',file:'audio/c.wav'};
  state.video.s={status:'done',kind:'image',file:'images/s.png'};
  const h=workflowHarness(state);
  await assert.rejects(h.evaluate("ensureAudio({id:'c'})"),/Saved audio is missing/);
  await assert.rejects(h.evaluate("ensureVisual('s','image','prompt')"),/Saved image is missing/);
  assert.equal(state.audio.c.status,'done');assert.equal(state.video.s.status,'done');assert.equal(h.calls.length,0);
});
test('saved visual recovery works without access to staging and retains attempt identity',async()=>{
  const state=project();state.video.shot={status:'inflight',base:'shot_r3',kind:'video'};
  const h=workflowHarness(state);
  h.context.Companion.list=async()=>[{path:'projects/project-1/videos/shot_r3.mp4',size:20}];
  h.context.Companion.post=async route=>{assert.equal(route,'/v1/probe');return {duration:8,streams:['video']};};
  const result=await h.evaluate("ensureVisual('shot','video','prompt')");
  assert.equal(result.base,'shot_r3');assert.equal(result.duration,8);
});
test('a staging upload error preserves the inflight task and reports the error',async()=>{
  const state=project();state.video.shot={status:'inflight',base:'shot',kind:'image'};
  const h=workflowHarness(state);
  h.context.chrome.runtime.sendMessage=async()=>({ok:false,error:'Companion upload unavailable'});
  await assert.rejects(h.evaluate("ensureVisual('shot','image','prompt')"),/upload unavailable/);
  assert.equal(state.video.shot.status,'inflight');assert.equal(state.video.shot.recoveryRequired,true);assert.ok(h.calls.every(call=>call[0]==='write'||call[0]==='log'));
});
test('uncertain official API audio is not submitted a second time',async()=>{
  const state=project();state.audio.chunk_001={status:'inflight'};state.attempts.chunk_001=2;
  const h=workflowHarness(state);h.evaluate('health.elevenLabsApi=true');
  await assert.rejects(h.evaluate("ensureAudio({id:'chunk_001'})"),/may already have been submitted/);
  assert.equal(h.calls.length,0);
});
test('verified browser audio recovery records the normalized WAV path',async()=>{
  const state=project();state.audio.chunk_001={status:'inflight',base:'chunk_001'};
  const h=workflowHarness(state);
  h.context.Companion.exists=async()=>true;
  h.context.Companion.text=async()=>JSON.stringify({completedVersion:1,verifiedAt:1000});
  h.context.chrome.runtime.sendMessage=async()=>({ok:true,found:false});
  h.context.siteTab=async()=>({id:5});
  h.context.chrome.scripting.executeScript=async()=>{};
  h.context.chrome.tabs.sendMessage=async()=>({ok:true,localPath:'projects/project-1/audio/chunk_001.mp3'});
  h.context.Companion.post=async()=>({file:'audio/chunk_001.wav',duration:5});
  const result=await h.evaluate("ensureAudio({id:'chunk_001',text:'Hello.'})");
  assert.equal(result.file,'audio/chunk_001.wav');assert.equal(result.original,'audio/chunk_001.mp3');
});
test('manual image import retains timing metadata and other completed assets',async()=>{
  const state=project();state.video.shot={status:'inflight',kind:'image',base:'shot',displayDuration:4};
  state.video.previous={status:'done',kind:'image',file:'images/previous.png'};
  const h=workflowHarness(state);h.element('projectSelect').value='project-1';h.element('retryId').value='shot';
  h.element('recoveryImage').files=[new Blob(['a'.repeat(300)],{type:'image/png'})];
  let saved;
  h.context.Companion.text=async()=>JSON.stringify(state);
  h.context.Companion.put=async()=>{};
  h.context.Companion.write=async(file,text)=>{saved=JSON.parse(text);};
  await h.element('btnImportImage').onclick();
  assert.equal(saved.video.shot.displayDuration,4);assert.equal(saved.video.shot.status,'done');
  assert.deepEqual(saved.video.previous,state.video.previous);
});
test('completed render returns without submitting or rewriting output',async()=>{
  const state=project();state.render={status:'complete',job:'old-job'};
  const h=workflowHarness(state);h.context.Companion.exists=async()=>true;
  await h.evaluate('assemble({},[])');assert.equal(h.calls.length,0);
});

test('manual video import verifies the clip and preserves prior audio and images',async()=>{
  const state=project();state.video.shot={status:'inflight',kind:'video',base:'shot_r2'};
  state.video.previous={status:'done',kind:'image',file:'images/previous.webp'};
  state.audio.c={status:'done',file:'audio/c.wav',duration:9};
  const h=workflowHarness(state);h.element('projectSelect').value=state.id;h.element('retryId').value='shot';
  h.element('recoveryVideo').files=[new Blob(['a'.repeat(300)],{type:'video/mp4'})];
  let saved;h.context.Companion.text=async()=>JSON.stringify(state);h.context.Companion.put=async()=>{};
  h.context.Companion.post=async()=>({duration:8,streams:['video']});
  h.context.Companion.write=async(_file,text)=>{saved=JSON.parse(text);};
  await h.element('btnImportVideo').onclick();
  assert.equal(saved.video.shot.status,'done');assert.equal(saved.video.shot.duration,8);
  assert.equal(saved.video.shot.base,'shot_r2');assert.deepEqual(saved.audio,state.audio);assert.deepEqual(saved.video.previous,state.video.previous);
});
test('recovery never marks a non-video file as a completed clip',async()=>{
  const state=project();state.video.shot={status:'inflight',kind:'video',base:'shot'};
  const h=workflowHarness(state);h.context.Companion.list=async()=>[{path:'projects/project-1/videos/shot.mp4',size:20}];
  h.context.Companion.post=async()=>({duration:8,streams:['audio']});
  await assert.rejects(h.evaluate("ensureVisual('shot','video','prompt')"),/not a valid video/);assert.equal(state.video.shot.status,'inflight');
});

test('Flow safety blocks persist as blocked tasks and cannot silently resubmit on resume',async()=>{
  const state=project(),h=workflowHarness(state);let generated=0;
  h.context.prepareFlowVisual=async()=>{};
  h.context.generateVisual=async()=>{generated++;return {success:false,submitted:true,errorCode:'FLOW_CONTENT_BLOCKED',error:'Flow blocked this generation under its child-safety rules.'};};
  await assert.rejects(h.evaluate("ensureVisual('shot','video','Original scene prompt')"),/child-safety/);
  assert.equal(state.video.shot.status,'blocked');assert.equal(state.video.shot.errorCode,'FLOW_CONTENT_BLOCKED');
  await assert.rejects(h.evaluate("ensureVisual('shot','video','Original scene prompt')"),/child-safety/);assert.equal(generated,1);
});

test('recovering a blocked provider result records the block without trying its download',async()=>{
  const state=project();state.video.shot={status:'inflight',kind:'video',base:'shot'};
  const h=workflowHarness(state);h.context.chrome.runtime.sendMessage=async()=>({ok:false,errorCode:'FLOW_CONTENT_BLOCKED',error:'Flow blocked this result. Review its provider notice.'});
  await assert.rejects(h.evaluate("ensureVisual('shot','video','Saved full scene prompt')"),/Flow blocked/);assert.equal(state.video.shot.status,'blocked');
});
