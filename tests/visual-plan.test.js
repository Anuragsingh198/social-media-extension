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
test('splits 35 seconds into connected ten-second windows and a five-second tail',()=>{
  const clips=visuals.clipWindows(12,47);
  assert.deepEqual(clips.map(c=>c.duration),[10,10,10,5]);
  assert.deepEqual(clips.map(c=>c.start),[12,22,32,42]);
  assert.equal(clips.at(-1).end,47);
  assert.ok(visuals.clipWindows(0,25,60).every(c=>c.duration<=10));
});
test('partitions clip narration without repeating words',()=>{
  const text='One two three four five six seven';
  const parts=[[0,10],[10,20],[20,30],[30,35]].map(([a,b])=>visuals.narrationSlice(text,a/35,b/35));
  assert.equal(parts.join(' '),text);
});
test('new video plans require continuity details while legacy plans remain readable',()=>{
  const chunk={id:'c',scenes:[{id:'s',narration:'Hello.'}]};
  const shot={narration:'Hello.',type:'video',prompt:'A person opens a door'};
  const plan={chunkId:'c',scenes:[{id:'s',shots:[shot]}]};
  assert.doesNotThrow(()=>visuals.validate(plan,chunk,'video'));
  assert.throws(()=>visuals.validate(plan,chunk,'video',null,10,true),/continuity/);
  shot.continuity=Object.fromEntries(['camera','character_state','environment','action_start','action_end','transition'].map(k=>[k,'detail']));
  assert.doesNotThrow(()=>visuals.validate(plan,chunk,'video',null,10,true));
});
test('image windows follow the pacing target and videos retain the ten-second limit',()=>{
  assert.deepEqual(visuals.visualWindows(12,35,'image',6).map(w=>w.duration),[6,6,6,5]);
  assert.deepEqual(visuals.visualWindows(12,35,'video',6).map(w=>w.duration),[10,10,3]);
  assert.deepEqual(visuals.visualWindows(12,35,'image',20).map(w=>w.duration),[10,10,3]);
  assert.deepEqual(visuals.visualWindows(12,35,'image',6,true).map(w=>w.duration),[23]);
  assert.throws(()=>visuals.visualWindows(0,5,'unknown'),/visual type/);
});
test('new image and mixed plans require continuity and enough shots',()=>{
  const chunk={id:'c',scenes:[{id:'s',narration:'First. Second.'}]};
  const shots=[{narration:'First.',type:'image',prompt:'A door'},
    {narration:'Second.',type:'video',prompt:'A person enters'}];
  const plan={chunkId:'c',scenes:[{id:'s',shots}]};
  const scenes=[{duration:12}];
  assert.throws(()=>visuals.validate(plan,chunk,'mixed',scenes,6,true),/continuity/);
  const continuity=Object.fromEntries(['camera','character_state','environment','action_start','action_end','transition'].map(k=>[k,'detail']));
  shots.forEach(s=>s.continuity=continuity);
  assert.doesNotThrow(()=>visuals.validate(plan,chunk,'mixed',scenes,6,true));
  shots[1].type='image';
  assert.doesNotThrow(()=>visuals.validate(plan,chunk,'image',scenes,6,true));
  assert.throws(()=>visuals.validate(plan,chunk,'image',[{duration:20}],6,true),/Split long|distinct visual/);
});
