const {test}=require('node:test'),assert=require('node:assert/strict');
require('../json-repair.js');
test('repairs typographic delimiters and unescaped dialogue',()=>{
  const text='{“chunks”:[{“text”:“He said, "Hello there." Then left.”,“scenes”:[]}]}';
  const plan=globalThis.parseModelJson(text);
  assert.equal(plan.chunks[0].text,'He said, "Hello there." Then left.');
  assert.equal(plan.chunks[0].scenes.length,0);
});
test('preserves valid JSON and rejects truncated data',()=>{
  assert.equal(globalThis.parseModelJson('{"text":"A \\"quote\\"."}').text,'A "quote".');
  assert.throws(()=>globalThis.parseModelJson('{"chunks":[{"text":"unfinished'));
});
