const {test}=require('node:test'),assert=require('node:assert/strict');
const {workflowHarness,project}=require('./helpers/workflow');

test('new story, scene planning, speech, visuals and assembly advance without duplicate generation on resume',async()=>{
 const state=project();state.topic='A complete story';state.operations={story:'pending',scenes:'pending'};state.settings={visualMode:'video',visualSeconds:10,clipSeconds:10,voiceId:'voice',retryChecks:0,ratio:'16:9'};
 const text='A complete connected narration.',continuity=Object.fromEntries(['camera','character_state','environment','action_start','action_end','transition'].map(k=>[k,'Consistent room and adult character']));
 const scene={id:'scene_001',narration:text,estimated_seconds:4,visual_description:'An adult enters a room',flow_prompt:'An adult enters a room',characters:'An adult',environment:'A room',camera:'Wide',emotion:'Calm',transition:'Cut',continuity};
 const plan={characters:[],style:'Warm',chunks:[{id:'chunk_001',text,scenes:[scene]}]},visual={chunkId:'chunk_001',scenes:[{id:'scene_001',shots:[{type:'video',prompt:'An adult enters a room',narration:text,continuity}]}]};
 const h=workflowHarness(state);h.evaluate('health.claudeApi=true;health.elevenLabsApi=true');
 const files=new Map(['story-generation.md','scene-generation.md','visual-generation.md'].map(name=>['prompts/'+name,'{{topic}} {{story}} {{chunk}} {{scenes}} {{mode}} {{seconds}}']));
 const counts={writer:0,audio:0,visual:0,render:0};
 h.context.Companion.exists=async path=>files.has(path);h.context.Companion.text=async path=>{if(!files.has(path))throw new Error('Missing '+path);return files.get(path);};h.context.Companion.write=async(path,value)=>files.set(path,value);
 h.context.Companion.list=async()=>[...files.keys()].map(path=>({path,size:20}));
 h.context.prepareFlowVisual=async()=>{};h.context.generateVisual=async item=>{counts.visual++;files.set('projects/project-1/'+item.outputPath+'.mp4','video');return {success:true};};
 h.context.Companion.post=async(route,data)=>{
  if(route==='/v1/claude'){counts.writer++;return {text:data.task==='story'?'# Story\n\n'+text:JSON.stringify(data.task==='scenes'?plan:visual)};}
  if(route==='/v1/tts'){counts.audio++;files.set('projects/project-1/audio/'+data.chunkId+'.mp3','audio');return {audio_saved:true};}
  if(route==='/v1/normalize-audio'){files.set('projects/project-1/audio/chunk_001.wav','normalized audio');return {file:'audio/chunk_001.wav',duration:4};}
  if(route==='/v1/probe')return {streams:['video'],duration:4};
  if(route==='/v1/render'){counts.render++;files.set('projects/project-1/output/final.mp4','assembled video');return {id:'render-1'};}
  throw new Error('Unexpected '+route);
 };
 h.context.Companion.json=async()=>({status:'complete',progress:100});
 h.evaluate('const reliable=StudioWorkflow.create({Companion,chrome,getState:()=>currentState,getHealth:()=>health,getControl:()=>control,boundary,checkpoint,browserAutomation});');
 for(const stage of [{kind:'story'},{kind:'scenes'},{kind:'audio',item:'chunk_001'},{kind:'timeline'},{kind:'visual-plan',item:'chunk_001'},{kind:'visuals',item:'chunk_001'},{kind:'assembly'}]){h.context.stage=stage;await h.evaluate('reliable.execute(stage)');}
 const spec=JSON.parse(files.get('projects/project-1/assets/assembly.json'));h.context.spec=spec;
 await h.evaluate('reliable.assemble({duration:4},spec.segments)');
 assert.deepEqual(counts,{writer:3,audio:1,visual:1,render:1});assert.equal(state.render.status,'complete');
 const before=JSON.stringify(counts);await h.evaluate("reliable.execute({kind:'story'})");await h.evaluate("reliable.execute({kind:'audio',item:'chunk_001'})");await h.evaluate("reliable.execute({kind:'visuals',item:'chunk_001'})");
 assert.equal(JSON.stringify(counts),before);assert.equal(state.operations.story,'done');assert.equal(state.operations.scenes,'done');
});

test('a confirmed Flow output retries only transfer recovery, never generation',async()=>{
 const state=project(),h=workflowHarness(state);let generated=0,recovered=0;
 h.context.prepareFlowVisual=async()=>{};h.context.generateVisual=async()=>{generated++;return {success:false,submitted:true,outputConfirmed:true,error:'Editor changed'};};
 h.context.chrome.runtime.sendMessage=async msg=>{assert.equal(msg.type,'recoverStagedAsset');recovered++;return {ok:true,localPath:'projects/project-1/videos/shot.mp4'};};
 h.context.Companion.list=async()=>[{path:'projects/project-1/videos/shot.mp4',size:20}];h.context.Companion.post=async()=>({duration:4,streams:['video']});
 await h.evaluate("ensureVisual('shot','video','Saved exact prompt')");assert.equal(generated,1);assert.equal(recovered,1);assert.equal(state.video.shot.status,'done');
});
