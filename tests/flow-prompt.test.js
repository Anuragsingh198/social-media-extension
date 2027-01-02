const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../content.js'),'utf8');
const prompts=source.slice(source.indexOf('  const promptComparable'),source.indexOf('  // ---------- watching'));
const warning=source.slice(source.indexOf('  function unusualActivityWarning'),source.indexOf('  // Dynamically waits'));
const buttons=source.slice(source.indexOf('  function autoFindGenerateButton'),source.indexOf('  // ---------- virtual cursor'));
test('selects Start generation instead of Create collection',()=>{
  const button=name=>({innerText:name,getAttribute:k=>k==='aria-label'?name:null});
  const collection=button('Create collection'),generate=button('Start generation');
  const find=vm.runInNewContext(buttons+'; autoFindGenerateButton',{
    document:{querySelectorAll:()=>[collection,generate],getElementById:()=>null},isVisible:()=>true});
  assert.equal(find(null),generate);
});
test('compares multiline rich text without relying on DOM block whitespace',()=>{
  const matches=vm.runInNewContext(prompts+'; promptMatches');
  assert.equal(matches({innerText:'First line\nSecond line',textContent:'First lineSecond line'},'First line\nSecond line'),true);
  assert.equal(matches({value:'Missing line'},'Missing another line'),false);
});
test('recognizes Flow’s unusual activity warning',()=>{
  const detected=vm.runInNewContext(warning+'; unusualActivityWarning',{
    document:{body:{innerText:'Failed\nWe noticed some unusual activity. Note that browser extensions may cause issues.'}}});
  assert.equal(detected(),true);
});

test('a newly blocked Flow result stops without mislabeling an older notice',async()=>{
  const code=source.slice(source.indexOf('  function flowBlockedCount'),source.indexOf('  // ---------- downloading'));
  const notice='Failed\nThis result was blocked because it may include a minor in an unsafe context.';
  const run=vm.runInNewContext(code+';waitForMedia',{
    document:{body:{innerText:notice}},Date,stopRequested:false,unusualActivityWarning:()=>false,
    allMedia:()=>[{kind:'video',url:'new-video'}],isReadyMedia:()=>true,isGenerating:()=>false,detectError:()=>null,report:()=>{},sleep:async()=>{}
  });
  const blocked=await run(new Set(),{blockedBefore:0,settle:0,minSize:1},'video');assert.equal(blocked.status,'blocked');assert.match(blocked.reason,/child-safety/);
  const ready=await run(new Set(),{blockedBefore:1,settle:0,minSize:1},'video');assert.equal(ready.status,'ok');
});

test('error notices classify explicit formatting failures and ignore stale provider messages',()=>{
 const code=source.slice(source.indexOf('  function flowErrorNotices'),source.indexOf('  function unusualActivityWarning'));
 const nodes=[{textContent:'Invalid prompt syntax'}];
 const ctx=vm.runInNewContext(code+';({detectError,flowFailure})',{document:{querySelectorAll:()=>nodes}});
 assert.equal(ctx.detectError(['Invalid prompt syntax']),null);
 nodes.push({textContent:'Invalid prompt syntax'});
 assert.equal(ctx.detectError(['Invalid prompt syntax']),'Invalid prompt syntax');
 for(const [reason,code] of [['Invalid prompt syntax','FLOW_INVALID_PROMPT'],['Prompt rejected','FLOW_PROMPT_REJECTED'],['Insufficient credits','FLOW_CREDITS'],['Failed to fetch','FLOW_SERVICE_ERROR'],['Unsafe minor context','FLOW_CONTENT_BLOCKED'],['Invalid prompt syntax: policy blocked','FLOW_CONTENT_BLOCKED']])assert.equal(ctx.flowFailure(reason).errorCode,code);
});
