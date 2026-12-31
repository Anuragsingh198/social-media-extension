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
test('aligns repeated narration in order across whitespace and keeps boundaries monotonic',()=>{
  const text='पहला वाक्य।\n  फिर वही। फिर वही। अंत।';
  const parts=['पहला वाक्य।','फिर वही।','फिर वही।','अंत।'].map(narration=>({narration}));
  const times=Array.from({length:text.length},(_,i)=>i/10);
  const alignment={characters:[...text],character_start_times_seconds:times};
  const boundaries=visuals.timedBoundaries(text,parts,alignment,10);
  assert.equal(boundaries[0],0);assert.equal(boundaries.at(-1),10);
  assert.equal(boundaries[1],text.indexOf('फिर')/10);
  assert.equal(boundaries[2],text.lastIndexOf('फिर')/10);
  assert.ok(boundaries.every((t,i)=>!i || t>boundaries[i-1]));
});
test('interpolates missing alignment without gaps',()=>{
  const parts=['One.','Two.','Three.'].map(narration=>({narration}));
  const b=visuals.timedBoundaries('One. Two. Three.',parts,null,12);
  assert.equal(b[0],0);assert.equal(b.at(-1),12);
  assert.ok(b.every((t,i)=>!i || t>b[i-1]));
});
