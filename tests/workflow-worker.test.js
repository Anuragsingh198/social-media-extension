const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const scripts=['studio-timing.js','visual-plan.js','json-repair.js','packages/domain/src/plans.js',
  'apps/extension/src/adapters/browser.js','apps/extension/src/services/assets.js',
  'apps/extension/src/services/workflow-core.js','apps/extension/src/services/workflow-worker.js'];
function workerFixture({staged=false}={}) {
  const text='A complete story.',id='saved-project',prefix='projects/'+id+'/',files=new Map(),calls=[];
  const state={version:1,id,title:'Saved',settings:{visualMode:'image',visualSeconds:6,ratio:'16:9'},logs:[],
    operations:{story:'done',scenes:'done'},visualPlans:{chunk_001:'done'},
    audio:{chunk_001:{status:'done',file:'audio/chunk_001.wav',duration:4}},
    video:{scene_001_shot_001:staged?{status:'inflight',kind:'image',base:'scene_001_shot_001',displayDuration:4}:
      {status:'done',kind:'image',file:'images/saved.png',displayDuration:4}}};
  const plan={characters:[],style:'Warm',chunks:[{id:'chunk_001',text,scenes:[{id:'scene_001',narration:text,
    estimated_seconds:4,visual_description:'A room',flow_prompt:'A room',characters:'A person',environment:'Daylight',camera:'Wide',emotion:'Calm',transition:'Cut'}]}]};
  files.set(prefix+'project-state.json',JSON.stringify(state));files.set(prefix+'story.md','# Story\n\n'+text);
  files.set(prefix+'scenes.md','# Scenes\n```flow-scenes-json\n'+JSON.stringify(plan)+'\n```\n');
  files.set(prefix+'assets/visual-plan_chunk_001.json',JSON.stringify({chunkId:'chunk_001',scenes:[{id:'scene_001',shots:[{type:'image',narration:text,prompt:'A room'}]}]}));
  files.set(prefix+'audio/chunk_001.wav','original-audio');files.set(prefix+'images/saved.png','original-image');
  for(const name of ['story-generation.md','scene-generation.md','visual-generation.md']) files.set(prefix+'prompts/'+name,'Saved prompt');
  const queue=[{kind:'story'},{kind:'scenes'},{kind:'audio',item:'chunk_001'},{kind:'timeline'},{kind:'visuals',item:'chunk_001'},{kind:'assembly'}];
  let cursor=0,claimed=false;
  const local={workflowExecutor:'browser-test',activeCompanionProject:{id}},session={projectAccessSessions:{[id]:'session'}};
  const store=data=>({get:async()=>({...data}),set:async values=>Object.assign(data,values)});
  const chrome={storage:{local:store(local),session:store(session)},alarms:{get:async()=>true,create:async()=>{},onAlarm:{addListener:()=>{}}},
    runtime:{id:'a'.repeat(32),onMessage:{addListener:()=>{}},onStartup:{addListener:()=>{}},sendMessage:async()=>{throw new Error('Worker sent itself a Chrome message');}},
    tabs:{query:async()=>{throw new Error('Unexpected generation tab');}},scripting:{executeScript:async()=>{throw new Error('Unexpected injection');}}};
  const Companion={setLease:async()=>{},exists:async path=>files.has(path),text:async path=>{if(!files.has(path))throw new Error('Missing '+path);return files.get(path);},
    write:async(path,value)=>{files.set(path,value);calls.push(['write',path]);},
    list:async()=>[...files].map(([path,data])=>({path,size:data.length})),
    json:async route=>{if(route==='/v1/health')return {backendWorkflows:true};throw new Error('Unexpected JSON '+route);},
    post:async(route,data)=>{
      calls.push([route,data]);
      if(route==='/v1/workflow/status')return {active:cursor<queue.length,executor:'browser-test'};
      if(route==='/v1/workflow/claim') {if(claimed || cursor>=queue.length)return {command:null};claimed=true;return {command:{id:'command-'+cursor,stage:queue[cursor]},lease:'lease'};}
      if(route==='/v1/workflow/complete') {assert.equal(data.ok,true,data.error);cursor++;claimed=false;return {};}
      if(route==='/v1/workflow/heartbeat')return {status:'running'};
      throw new Error('Unexpected provider operation '+route);
    }};
  const context=vm.createContext({console,URL,Blob,Date,crypto:require('node:crypto').webcrypto,chrome,Companion,
    setInterval:()=>1,clearInterval:()=>{},setTimeout,
    handleStudioMessage:(message,sender,respond)=>{
      assert.equal(message.type,'recoverStagedAsset');calls.push(['staged',message]);
      files.set(prefix+'images/scene_001_shot_001.png','recovered-original');respond({ok:true,recovered:true});return true;
    }});
  for(const script of scripts)vm.runInContext(fs.readFileSync(script,'utf8'),context,{filename:script});
  return {context,files,state,calls,queue,get cursor(){return cursor;},async pump(){await context.StudioWorkflowWorker.pump();}};
}
test('worker executes the shared workflow without a panel and reuses existing audio and images',async()=>{
  const fixture=workerFixture();
  // The startup wake may be in flight; wait for it to settle, then process backend commands.
  await new Promise(resolve=>setImmediate(resolve));
  for(let i=0;i<fixture.queue.length+2;i++)await fixture.pump();
  assert.equal(fixture.cursor,6);
  const state=JSON.parse(fixture.files.get('projects/saved-project/project-state.json'));
  assert.deepEqual(state.audio,fixture.state.audio);assert.deepEqual(state.video,fixture.state.video);
  assert.equal(fixture.files.get('projects/saved-project/audio/chunk_001.wav'),'original-audio');
  assert.equal(fixture.files.get('projects/saved-project/images/saved.png'),'original-image');
  const assembly=JSON.parse(fixture.files.get('projects/saved-project/assets/assembly.json'));
  assert.equal(assembly.segments[0].duration,4);assert.equal(assembly.segments[0].file,'images/saved.png');
  assert.equal(fixture.context.document,undefined);
});
test('worker recovers staged visual bytes through the local download handler without submitting Flow',async()=>{
  const fixture=workerFixture({staged:true});
  await new Promise(resolve=>setImmediate(resolve));
  for(let i=0;i<8;i++)await fixture.pump();
  assert.equal(fixture.cursor,6);
  assert.equal(fixture.calls.filter(c=>c[0]==='staged').length,1);
  const state=JSON.parse(fixture.files.get('projects/saved-project/project-state.json'));
  assert.equal(state.video.scene_001_shot_001.status,'done');assert.equal(state.video.scene_001_shot_001.displayDuration,4);
});
