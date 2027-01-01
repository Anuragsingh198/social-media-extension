const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../content.js'),'utf8');
const fn=source.slice(source.indexOf('  async function selectMediaMode('),source.indexOf('  // ---------- Generate one Story Studio visual'));
function element(tag,text,attrs={},parent=null) {
  return {tag,innerText:text,textContent:text,isConnected:true,labels:[],control:null,checked:false,
    getAttribute:k=>attrs[k] || null,
    matches:s=>s.split(',').some(x=>x.trim()===tag || x.trim()===`[role="${attrs.role}"]`),
    closest(s){return this.matches(s)?this:parent?.closest(s) || null;},
    querySelector:()=>null,click(){this.clicked=(this.clicked || 0)+1;this.action?.();}};
}
function context(items) {
  const doc={querySelectorAll:()=>items.filter(e=>!e.hidden),getElementById:()=>null};
  return vm.runInNewContext(fn+'; selectMediaMode',{document:doc,isVisible:e=>!e.hidden,sleep:async()=>{}});
}
test('accepts the visible Image label when the radio input is hidden',async()=>{
  const radio=element('div','',{role:'radio','data-state':'checked'});
  const label=element('span','Image',{},radio);
  const agent=element('button','',{role:'switch','aria-label':'Flow Agent','aria-checked':'false'});
  await context([label,agent])('image');
  assert.equal(radio.clicked,undefined);
});
test('opens the compact model menu to select a requested mode',async()=>{
  const trigger=element('button','Nano Banana 3');
  const radio=element('button','Video',{role:'radio','data-state':'unchecked'});radio.hidden=true;
  trigger.action=()=>{radio.hidden=!radio.hidden;};
  await context([trigger,radio])('video');
  assert.equal(radio.clicked,1);
});
