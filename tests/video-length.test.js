const {test}=require('node:test'),assert=require('node:assert/strict');
const {videoLength,videoLengthInstructions}=require('../packages/domain/src/plans.js');
const {workflowHarness,project}=require('./helpers/workflow');

test('duration presets and custom minutes produce persistent second-based targets',()=>{
  assert.deepEqual(videoLength('short'),{version:1,preset:'short',minSeconds:60,maxSeconds:60,targetSeconds:60});
  assert.equal(videoLength('medium').targetSeconds,300);
  assert.deepEqual(videoLength('long'),{version:1,preset:'long',minSeconds:600,maxSeconds:900,targetSeconds:750});
  assert.equal(videoLength('custom','7.5').targetSeconds,450);
  for(const value of ['',0,-2,181,'NaN',Infinity]) assert.throws(()=>videoLength('custom',value),/Custom/);
  assert.throws(()=>videoLength('unknown'),/Choose/);
  assert.equal(videoLengthInstructions(undefined),'');
  assert.throws(()=>videoLengthInstructions({...videoLength('short'),targetSeconds:99}),/Invalid/);
});

test('actual story requests include new project targets and retain legacy requests unchanged',async()=>{
  for(const length of [undefined,videoLength('short'),videoLength('long'),videoLength('custom',7.5)]){
    const state=project();state.operations.story='pending';state.topic='A complete story';if(length)state.videoLength=length;
    const files=new Map([['projects/project-1/prompts/story-generation.md','Title {{title}}\n{{topic}}']]);
    let request;
    const harness=workflowHarness(state,{siteTab:async()=>({id:1}),browserTask:async(_id,message)=>{request=message;return {ok:true,resultText:'# Test\n\nA complete narration.'};}});
    harness.context.chrome.scripting.executeScript=async()=>{};
    harness.context.Companion.text=async path=>files.get(path);
    harness.context.Companion.write=async(path,content)=>files.set(path,content);
    await harness.evaluate('generateStory()');
    const original='Title Test\nA complete story';
    assert.equal(request.prompt,length?original+'\n\n'+videoLengthInstructions(length):original);
    assert.equal(state.operations.story,'done');
    assert.equal(files.get('projects/project-1/story.md'),'# Test\n\nA complete narration.\n');
  }
});

test('timing reports distinguish requested length from measured audio and reject gaps or mismatched visuals',()=>{
  const {timingReport}=require('../packages/domain/src/plans');
  const timeline={duration:50.73,scenes:[{id:'scene1',chunkId:'chunk1',start:0,end:20},{id:'scene2',chunkId:'chunk2',start:20,end:50.73}]};
  const report=timingReport(timeline,[{duration:20},{duration:30.73}],videoLength('short'));
  assert.equal(report.targetStatus,'outside-target');assert.equal(report.expectedFinalSeconds,50.73);
  assert.equal(report.scenes[1].startFrame,600);
  assert.throws(()=>timingReport({...timeline,scenes:[timeline.scenes[0],{...timeline.scenes[1],start:21}]},null),/gap/);
  assert.throws(()=>timingReport(timeline,[{duration:50}],videoLength('short')),/does not match/);
});

test('timed narration copies drive scene boundaries and resume metadata before visual generation',async()=>{
  const state=project();state.videoLength=videoLength('custom',0.5);state.audio={};
  const plan={chunks:[1,2,3].map(n=>({id:'c'+n,text:'Sentence '+n,scenes:[{id:'s'+n,narration:'Sentence '+n}]}))};
  for(const chunk of plan.chunks)state.audio[chunk.id]={status:'done',file:'audio/'+chunk.id+'.wav',duration:9};
  const h=workflowHarness(state);h.evaluate('health.narrationTiming=true');h.context.fixturePlan=plan;
  h.context.Companion.post=async(route,data)=>{
    assert.equal(route,'/v1/fit-narration');assert.equal(data.sources.length,3);
    return {version:1,target:state.videoLength,duration:30,sourceDuration:27,tempo:.9,chunks:plan.chunks.map(chunk=>({id:chunk.id,file:'audio/timed_'+chunk.id+'.wav',base:'timed_'+chunk.id,duration:10,sourceFile:'audio/'+chunk.id+'.wav',sourceBase:chunk.id,sourceDuration:9}))};
  };
  const timeline=await h.evaluate('timeline(fixturePlan)');
  assert.equal(timeline.duration,30);assert.deepEqual([...timeline.scenes].map(s=>[s.start,s.end]),[[0,10],[10,20],[20,30]]);
  assert.equal(state.audio.c1.sourceFile,'audio/c1.wav');assert.equal(state.audio.c1.file,'audio/timed_c1.wav');assert.equal(state.timing.targetStatus,'within-target');
  h.context.Companion.post=async()=>{throw new Error('Fitted narration should not be processed again');};
  assert.equal((await h.evaluate('timeline(fixturePlan)')).duration,30);
});
