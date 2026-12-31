const {test}=require('node:test'),assert=require('node:assert/strict');
require('../visual-plan.js');
const visuals=globalThis.StudioVisuals;
test('recognizes a stopped Claude response without accepting actual content',()=>{
  assert.equal(visuals.stoppedResponse('You stopped Claude’s response'),true);
  assert.equal(visuals.stoppedResponse('{"text":"You stopped Claude’s response"}'),false);
});
test('validates multiple image shots per narration chunk',()=>{
  const chunk={id:'chunk_1',scenes:[{id:'scene_1',narration:'First action. Next action.'}]};
  const plan={chunkId:'chunk_1',scenes:[{id:'scene_1',shots:[
    {narration:'First action.',type:'image',prompt:'A shop opens'},
    {narration:'Next action.',type:'image',prompt:'A customer enters'}]}]};
  assert.equal(visuals.validate(plan,chunk,'image'),plan);
  assert.throws(()=>visuals.validate(plan,chunk,'video'),/Invalid visual shot/);
  plan.scenes[0].shots.pop();
  assert.throws(()=>visuals.validate(plan,chunk,'image'),/partition/);
});
test('uses audio alignment for shot boundaries and covers the entire scene',()=>{
  const shots=[{narration:'First.',type:'image'},{narration:'Second.',type:'video'}];
  const text='First. Second.', alignment={characters:[...text],character_start_times_seconds:[0,0,0,0,0,0,1,2]};
  const placed=visuals.place({start:10,end:15,duration:5},shots,alignment,text,10);
  assert.equal(placed[0].end,12);assert.equal(placed[1].start,12);assert.equal(placed[1].end,15);
});
