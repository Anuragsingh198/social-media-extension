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
