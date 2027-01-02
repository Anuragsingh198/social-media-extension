const {test}=require('node:test'),assert=require('node:assert/strict');
require('../studio-timing.js');
const {validatePlan,sceneMarkdown,parseSceneMarkdown,normalizeStoryMarkdown}=require('../packages/domain/src/plans.js');
const scene=(id,narration)=>({id,narration,estimated_seconds:3,visual_description:'A room',flow_prompt:'A room',
  characters:'A person',environment:'Daylight',camera:'Wide',emotion:'Calm',transition:'Cut'});
test('dynamic plans partition the complete story without a fixed count',()=>{
  const story='# Title\n\nFirst sentence. Second sentence. Third sentence.';
  const plan={chunks:[
    {id:'chunk_1',text:'First sentence. Second sentence.',scenes:[scene('scene_1','First sentence.'),scene('scene_2','Second sentence.')]},
    {id:'chunk_2',text:'Third sentence.',scenes:[scene('scene_3','Third sentence.')]}
  ]};
  assert.equal(validatePlan(plan,story),plan);
  assert.deepEqual(parseSceneMarkdown(sceneMarkdown(plan),story),plan);
  plan.chunks[0].scenes.pop();
  assert.throws(()=>validatePlan(plan,story),/partition chunk/);
});
test('normalizes Claude Markdown titles and preserves narration',()=>{
  assert.equal(normalizeStoryMarkdown('## कहानी का शीर्षक\n\nयह पूरी कहानी है।','Title'),'# कहानी का शीर्षक\n\nयह पूरी कहानी है।\n');
  assert.equal(normalizeStoryMarkdown('यह पूरी कहानी है।','Title'),'# Title\n\nयह पूरी कहानी है।\n');
});
test('scene Markdown round trip preserves continuity, Unicode and legacy unknown fields',()=>{
  const narration='वह मुस्कुराया। 🎬',story='# कहानी\n\n'+narration;
  const item={...scene('scene_001',narration),sequence_id:'sequence_1',continuity:{camera:'wide',environment:'daylight'},legacy_extra:{keep:true}};
  const plan={characters:[{name:'राम'}],style:'Warm',chunks:[{id:'chunk_001',text:narration,scenes:[item]}]};
  assert.deepEqual(parseSceneMarkdown(sceneMarkdown(plan),story),plan);
});
