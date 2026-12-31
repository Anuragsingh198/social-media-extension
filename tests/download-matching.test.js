const {test}=require('node:test'),assert=require('node:assert/strict');
require('../download-matching.js');
const started=Date.now();
const audio=(extra={})=>({startTime:new Date(started+1000).toISOString(),filename:'/Users/test/Downloads/speech.mp3',mime:'audio/mpeg',state:'complete',...extra});
test('matches an unlabelled Chrome audio download after the click',()=>{
  const item=audio();
  assert.equal(globalThis.matchAudioDownload([item],started,true).item,item);
  assert.equal(globalThis.matchAudioDownload([item],started,false).item,null);
});
test('does not select old or ambiguous downloads',()=>{
  assert.equal(globalThis.matchAudioDownload([audio({startTime:new Date(started-5000).toISOString()})],started,true).item,null);
  assert.equal(globalThis.matchAudioDownload([audio(),audio()],started,true).ambiguous,true);
});
test('prefers an attributed ElevenLabs download',()=>{
  const item=audio({url:'blob:https://elevenlabs.io/abc'});
  assert.equal(globalThis.matchAudioDownload([audio(),item],started,true).item,item);
});
