const {test}=require('node:test'),assert=require('node:assert/strict');
const {workflowHarness,project}=require('./helpers/workflow');

test('explicit video format rejection uses Claude once, pins a draft and saves a new attempt',async()=>{
 const state=project();state.settings.promptRefinement={autoEnabled:true};
 const h=workflowHarness(state);h.evaluate('health.promptRefinement=true;health.claudeApi=true');
 let submits=0,repairs=0,applied=false;const routes=[];
 h.context.prepareFlowVisual=async()=>{};
 h.context.generateVisual=async item=>{submits++;if(submits===1)return {success:false,submitted:true,error:'Invalid prompt syntax',errorCode:'FLOW_INVALID_PROMPT'};assert.equal(item.prompt,'Clean format');assert.equal(item.outputPath,'videos/shot_r2');return {success:true};};
 h.context.Companion.post=async(route,data)=>{routes.push(route);
   if(route==='/v1/refinement/record')return {};
   if(route==='/v1/refinement/prepare'){repairs++;return {operation:'a'.repeat(32),prompt:'Repair formatting only'};}
   if(route==='/v1/claude')return {text:JSON.stringify({prompt:'Clean format'})};
   if(route==='/v1/refinement/finish')return {id:'version1',prompt:data.response.prompt};
   if(route==='/v1/refinement/apply'){applied=true;return {attempt:2,entry:{...state.video.shot,status:'pending',promptOverride:'Clean format',promptVersion:'version1'}};}
   if(route==='/v1/probe')return {duration:8,streams:['video']};
   throw new Error(route);
 };
 h.context.Companion.list=async()=>applied?[{path:'projects/project-1/videos/shot_r2.mp4',size:20}]:[];
 const result=await h.evaluate("ensureVisual('shot','video','Original format')");
 assert.equal(result.status,'done');assert.equal(result.originalPrompt,'Original format');assert.equal(result.promptVersion,'version1');assert.equal(result.file,'videos/shot_r2.mp4');
 assert.equal(repairs,1);assert.equal(submits,2);assert.equal(result.error,undefined);
 h.context.Companion.exists=async()=>true;
 await h.evaluate("ensureVisual('shot','video','Original format')");assert.equal(submits,2);
 assert.equal(routes.filter(r=>r==='/v1/claude').length,1);
});

test('repair limit stops only the rejected task and does not submit another clip',async()=>{
 const state=project();state.settings.promptRefinement={autoEnabled:true};state.video.shot={status:'rejected',kind:'video',errorCode:'FLOW_INVALID_PROMPT',error:'Invalid prompt syntax'};
 const h=workflowHarness(state);h.evaluate('health.promptRefinement=true');
 h.context.Companion.post=async route=>{if(route==='/v1/refinement/prepare')throw new Error('Scene repair limit reached');return {};};
 await assert.rejects(h.evaluate("ensureVisual('shot','video','Original')"),/limit reached/);
 assert.equal(state.video.shot.status,'manual-review');assert.match(state.video.shot.repairError,/limit/);
});

for(const [code,reason] of [['FLOW_CONTENT_BLOCKED','Flow blocked this result'],['FLOW_CREDITS','Insufficient credits'],['FLOW_SERVICE_ERROR','Failed to fetch'],['FLOW_PROMPT_REJECTED','Prompt rejected'],['FLOW_UNKNOWN_FAILURE','Unknown failure']]){
 test(code+' never invokes Claude repair or silently resubmits',async()=>{
 const state=project();state.settings.promptRefinement={autoEnabled:true};const h=workflowHarness(state);h.evaluate('health.promptRefinement=true');let submits=0;
 h.context.prepareFlowVisual=async()=>{};h.context.generateVisual=async()=>{submits++;return {success:false,submitted:true,errorCode:code,error:reason};};
 h.context.chrome.runtime.sendMessage=async()=>({ok:false,error:reason});
 h.context.Companion.post=async route=>{assert.equal(route,'/v1/refinement/record');return {};};
 await assert.rejects(h.evaluate("ensureVisual('shot','video','Original')"),new RegExp(reason));
 await assert.rejects(h.evaluate("ensureVisual('shot','video','Original')"));assert.equal(submits,1);
 });
}

test('independent scenes continue, dependent clips defer, and assembly refuses missing coverage',async()=>{
 const state=project();state.settings={visualMode:'video',visualSeconds:10,promptRefinement:{continueIndependent:true}};
 state.audio.c={status:'done',base:'c',duration:12,file:'audio/c.wav'};state.visualPlans={c:'done'};
 const h=workflowHarness(state);h.evaluate('health.promptRefinement=true');
 const narration=['First.','Second.','Third.'];
 const scenes=narration.map((text,i)=>({visual_description:'A room',flow_prompt:'A room',characters:'An adult',environment:'Day',camera:'Wide',emotion:'Calm',transition:'Cut',estimated_seconds:4,id:'s'+i,sequence_id:i<2?'connected':'independent',chunkId:'c',narration:text,start:i*4,end:i*4+4,duration:4}));
 const plan={style:'Warm',characters:[],chunks:[{id:'c',text:narration.join(' '),scenes}]};
 const visual={chunkId:'c',scenes:scenes.map(s=>({id:s.id,shots:[{narration:s.narration,type:'video',prompt:'A room'}]}))};
 const files=new Map([['projects/project-1/assets/visual-plan_c.json',JSON.stringify(visual)],['projects/project-1/assets/timeline.json',JSON.stringify({duration:12,scenes})],['projects/project-1/story.md','# Story\n\n'+plan.chunks[0].text],['projects/project-1/scenes.md','```flow-scenes-json\n'+JSON.stringify(plan)+'\n```']]);
 h.context.Companion.exists=async path=>files.has(path);h.context.Companion.text=async path=>files.get(path);h.context.Companion.write=async(path,value)=>files.set(path,value);
 const generated=[];h.context.prepareFlowVisual=async()=>{};
 h.context.generateVisual=async item=>{generated.push(item.outputPath);if(item.outputPath.includes('s0_'))return {success:false,submitted:true,errorCode:'FLOW_CONTENT_BLOCKED',error:'Safety block'};files.set('projects/project-1/'+item.outputPath+'.mp4','video bytes');return {success:true};};
 h.context.Companion.list=async()=>[...files.keys()].filter(p=>p.endsWith('.mp4')).map(path=>({path,size:20}));
 h.context.Companion.post=async route=>route==='/v1/probe'?{duration:4,streams:['video']}:{};
 h.context.plan=plan;h.context.tl={duration:12,scenes};h.evaluate('const testCore=StudioWorkflow.create({Companion,chrome,getState:()=>currentState,getHealth:()=>health,getControl:()=>control,boundary,checkpoint,browserAutomation});');
 await h.evaluate("testCore.generateVisuals(plan,tl,'c')");
 assert.equal(generated.length,2);assert.ok(generated[1].includes('s2_'));
 assert.equal(state.video.s1_shot_001_part_001.failureCategory,'dependency');assert.equal(state.video.s2_shot_001_part_001.status,'done');
 const result=JSON.parse(files.get('projects/project-1/assets/visual-result_c.json'));
 assert.equal(result.missing.length,2);assert.equal(result.segments.length,1);
 await assert.rejects(h.evaluate("testCore.execute({kind:'assembly'})"),/require review/);
 assert.equal(files.has('projects/project-1/assets/assembly.json'),false);
});
