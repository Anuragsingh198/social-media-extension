const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
test('dynamic plans partition the complete story without a fixed count',()=>{
  const el={value:'',checked:false};
  const context=vm.createContext({console,StudioTiming:require('../studio-timing.js') || globalThis.StudioTiming,
    $:()=>el,chrome:{storage:{local:{get:async()=>({})}}},studioLog:()=>{}});
  context.StudioTiming=globalThis.StudioTiming;
  vm.runInContext(fs.readFileSync(require.resolve('../pipeline.js'),'utf8'),context);
  const story='# Title\n\nFirst sentence. Second sentence. Third sentence.';
  const scene=(id,narration)=>({id,narration,estimated_seconds:3,visual_description:'A room',flow_prompt:'A room',
    characters:'A person',environment:'Daylight',camera:'Wide',emotion:'Calm',transition:'Cut'});
  context.story=story;
  context.plan={chunks:[
    {id:'chunk_1',text:'First sentence. Second sentence.',scenes:[scene('scene_1','First sentence.'),scene('scene_2','Second sentence.')]},
    {id:'chunk_2',text:'Third sentence.',scenes:[scene('scene_3','Third sentence.')]}
  ]};
  assert.ok(vm.runInContext('validatePlan(plan,story)',context));
  context.plan.chunks[0].scenes.pop();
  assert.throws(()=>vm.runInContext('validatePlan(plan,story)',context),/partition chunk/);
});
test('normalizes Claude Markdown titles and preserves narration',()=>{
  const el={value:'',checked:false};
  const context=vm.createContext({console,StudioTiming:globalThis.StudioTiming,
    $:()=>el,chrome:{storage:{local:{get:async()=>({})}}},studioLog:()=>{}});
  vm.runInContext(fs.readFileSync(require.resolve('../pipeline.js'),'utf8'),context);
  context.raw='## कहानी का शीर्षक\n\nयह पूरी कहानी है।';
  const md=vm.runInContext("normalizeStoryMarkdown(raw,'Title')",context);
  assert.equal(md,'# कहानी का शीर्षक\n\nयह पूरी कहानी है।\n');
  context.raw='यह पूरी कहानी है।';
  assert.equal(vm.runInContext("normalizeStoryMarkdown(raw,'Title')",context),'# Title\n\nयह पूरी कहानी है।\n');
});
