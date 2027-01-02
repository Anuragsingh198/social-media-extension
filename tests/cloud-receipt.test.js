const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function fixture(fail=false) {
  let polls=0;const calls=[];
  const chrome={storage:{local:{get:async()=>({companionToken:'local-test-token'})},session:{get:async()=>({}),set:async()=>{}}}};
  const content='checkpoint';
  const hash=require('node:crypto').createHash('sha256').update(content).digest('hex');
  const context=vm.createContext({chrome,URL,Blob,crypto:require('node:crypto').webcrypto,setTimeout:fn=>{fn();},
    fetch:async(url,options)=>{
      calls.push(url);
      const data=url.includes('/cloud/jobs/')?(++polls<2?{status:'running'}:fail?{status:'failed',error:'Cloud unavailable',errorStatus:503}:{status:'complete'}):
        {size:content.length,sha256:hash,cloudJob:'job-1',cloudProject:'project-1'};
      return new Response(JSON.stringify(data),{headers:{'X-Flow-Studio-Protocol':'4'}});
    }});
  vm.runInContext(fs.readFileSync('companion-client.js','utf8'),context);
  return {context,calls,content,get polls(){return polls;}};
}
test('checkpoint receipt waits for verified cloud completion',async()=>{
  const h=fixture();let finished=false;
  const result=h.context.Companion.write('projects/project-1/project-state.json',h.content).then(()=>{finished=true;});
  assert.equal(finished,false);await result;
  assert.equal(h.polls,2);assert.equal(finished,true);
});
test('a failed cloud checkpoint rejects before the workflow can advance',async()=>{
  const h=fixture(true);
  await assert.rejects(h.context.Companion.write('projects/project-1/project-state.json',h.content),e=>e.status===503 && /Cloud unavailable/.test(e.message));
  assert.equal(h.polls,2);
});
test('cloud controls carry the selected project unlock session',async()=>{
  let authorization;
  const context=vm.createContext({URL,Blob,chrome:{storage:{local:{get:async()=>({companionToken:'local-token'})},
    session:{get:async()=>({projectAccessSessions:{'project-1':'unlocked-project-session'}})}}},
    fetch:async(url,options)=>{authorization=options.headers['X-Project-Session'];return new Response('{"ok":true}',{headers:{'X-Flow-Studio-Protocol':'4'}});}});
  vm.runInContext(fs.readFileSync('companion-client.js','utf8'),context);
  await context.Companion.post('/v1/cloud/link',{id:'project-1'});
  assert.equal(authorization,'unlocked-project-session');
});

test('an interrupted companion response is identified without resubmitting the request',async()=>{
  let calls=0;
  const context=vm.createContext({URL,Blob,chrome:{storage:{local:{get:async()=>({companionToken:'local-token'})},session:{get:async()=>({})}}},fetch:async()=>{calls++;return {ok:true,headers:{get:()=> '4'},json:async()=>{throw new TypeError('Failed to fetch');}};}});
  vm.runInContext(fs.readFileSync('companion-client.js','utf8'),context);
  await assert.rejects(context.Companion.post('/v1/workflow/status',{project:'project-1'}),/companion response ended/);assert.equal(calls,1);
});

test('a timed-out companion call reports an uncertain receipt and never resubmits',async()=>{
 let calls=0,timeout;
 const context=vm.createContext({URL,Blob,AbortSignal:{timeout:ms=>{timeout=ms;return {};}},chrome:{storage:{local:{get:async()=>({companionToken:'local-token'})},session:{get:async()=>({})}}},fetch:async()=>{calls++;const error=new Error('Timed out');error.name='TimeoutError';throw error;}});
 vm.runInContext(fs.readFileSync('companion-client.js','utf8'),context);
 await assert.rejects(context.Companion.post('/v1/workflow/complete',{project:'p'}),/verify its saved receipt/);
 assert.equal(calls,1);assert.equal(timeout,45000);
});
