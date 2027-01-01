const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
test('retained compatibility panel initializes without generation or project writes',async()=>{
  const elements=new Map(),calls=[];
  const document={querySelectorAll:()=>[],getElementById:id=>{
    if(!elements.has(id)) elements.set(id,{value:'',checked:false,files:[]});return elements.get(id);
  }};
  const context=vm.createContext({document,window:{addEventListener:()=>{}},console,URL,Blob,
    chrome:{storage:{local:{get:async()=>({})}},runtime:{onMessage:{addListener:()=>{}}},
      tabs:{sendMessage:()=>calls.push('generation')}},fetch:()=>calls.push('HTTP')});
  const root=path.join(__dirname,'..'),html=fs.readFileSync(path.join(root,'panel-legacy.html'),'utf8');
  for(const [,file] of html.matchAll(/<script src="([^"]+)"/g))
    vm.runInContext(fs.readFileSync(path.join(root,file),'utf8'),context,{filename:file});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(typeof elements.get('btnRunAll').onclick,'function');
  assert.equal(typeof elements.get('btnPreviewFinal').onclick,'function');
  assert.equal(typeof elements.get('btnRetry').onclick,'function');
  assert.equal(vm.runInContext('typeof ensureAudio',context),'function');
  assert.equal(vm.runInContext('typeof validatePlan',context),'function');
  assert.deepEqual(calls,[]);
});
