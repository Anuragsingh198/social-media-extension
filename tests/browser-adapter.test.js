const {test}=require('node:test'),assert=require('node:assert/strict');
const {create,matchesSite}=require('../apps/extension/src/adapters/browser.js');
function browser() {
  const listeners=[],messages=[],tab={id:9,url:'https://labs.google/fx/tools/flow/project/1',active:true,status:'complete'};
  const chrome={runtime:{onMessage:{addListener:fn=>listeners.push(fn)}},
    tabs:{query:async()=>[tab],get:async()=>tab,update:async()=>tab,create:async()=>{throw new Error('Unexpected tab creation.');},
      sendMessage:async(id,msg)=>{messages.push({id,...msg});return {ok:true};}},
    scripting:{executeScript:async()=>{}}};
  let next=0;
  const adapter=create({chrome,log:()=>{},uuid:()=>String(++next)});
  return {adapter,messages,chrome,emit:(msg,tabId=9)=>listeners.forEach(fn=>fn(msg,{tab:{id:tabId}}))};
}
test('tab matching limits automation to the expected service origins',()=>{
  assert.equal(matchesSite('https://labs.google/fx/tools/flow/project/1','flow'),true);
  assert.equal(matchesSite('https://labs.google/unrelated','flow'),false);
  assert.equal(matchesSite('https://claude.ai.example.com','claude'),false);
  assert.equal(matchesSite('http://claude.ai','claude'),false);
});
test('matching Flow completion resolves only its own tab and run',async()=>{
  const h=browser();await h.adapter.prepareFlowVisual('image');
  const result=h.adapter.generateVisual({type:'image',prompt:'A room'},{});
  const run=h.messages.at(-1).runId;
  h.emit({type:'status',runId:'other',finished:true,success:true});
  h.emit({type:'status',runId:run,finished:true,success:true},77);
  await assert.rejects(h.adapter.generateVisual({},{}),/already generating/);
  h.emit({type:'status',runId:run,finished:true,success:true,submitted:true});
  assert.deepEqual(await result,{success:true,submitted:true,error:undefined});
});
test('stop targets the active Flow run without starting another generation',async()=>{
  const h=browser();await h.adapter.prepareFlowVisual('video');
  const result=h.adapter.generateVisual({type:'video',prompt:'A room'},{}),run=h.messages.at(-1).runId;
  await h.adapter.interruptCurrentWait();
  assert.deepEqual(h.messages.at(-1),{id:9,type:'studioStopVisual',runId:run});
  h.emit({type:'status',runId:run,finished:true,success:false,submitted:true,error:'Stopped'});
  assert.equal((await result).submitted,true);
  assert.equal(h.messages.filter(m=>m.type==='studioGenerateVisual').length,1);
});
test('stopped workflows never dispatch browser tasks',async()=>{
  const h=browser(),adapter=create({chrome:h.chrome,log:()=>{},canRun:()=>false});
  assert.equal((await adapter.browserTask(9,{type:'studioRunAudio'})).submitted,false);
  assert.equal((await adapter.generateVisual({},{})).submitted,false);
  assert.equal(h.messages.length,0);
});
test('backend browser tasks return an immediate acceptance and complete through a fenced receipt',async()=>{
  const h=browser();let message;
  h.chrome.tabs.sendMessage=async(id,msg)=>{message=msg;return {accepted:true};};
  const adapter=create({chrome:h.chrome,log:()=>{},uuid:()=> 'task-1',getCommand:()=> 'backend-command'});
  const result=adapter.browserTask(9,{type:'studioRunText'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(message.asyncReceipt,true);assert.equal(message.workflowCommand,'backend-command');
  h.emit({type:'studioTaskResult',taskId:'wrong',result:{ok:true}},9);
  h.emit({type:'studioTaskResult',taskId:'task-1',result:{ok:true}},77);
  h.emit({type:'studioTaskResult',taskId:'task-1',result:{ok:true,resultText:'saved'}},9);
  assert.deepEqual(await result,{ok:true,resultText:'saved'});
});

test('an outdated Flow page must refresh before a second content listener is injected',async()=>{
  const h=browser();let injections=0;
  h.chrome.scripting.executeScript=async spec=>{if(spec.func)return [{result:3}];injections++;};
  await assert.rejects(h.adapter.prepareFlowVisual('video'),/Refresh the Flow tab/);assert.equal(injections,0);
});
