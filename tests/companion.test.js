const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process');
test('local companion persists and verifies project files',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'flow-test-'));
  const port=await new Promise(resolve=>{
    const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});
  });
  const child=spawn(process.execPath,[path.join(__dirname,'../companion/server.js')],{
    env:{...process.env,FLOW_STUDIO_HOME:root,FLOW_STUDIO_PORT:String(port)},stdio:'pipe'
  });
  try {
    let token;
    for(let i=0;i<100;i++) {
      try {token=await fs.readFile(path.join(root,'config/companion-token'),'utf8');break;}
      catch {await new Promise(r=>setTimeout(r,30));}
    }
    assert.ok(token);
    const base='http://127.0.0.1:'+port;
    for(let i=0;i<100;i++) {
      try {await fetch(base+'/v1/projects',{headers:{'X-Flow-Token':token}});break;}
      catch {await new Promise(r=>setTimeout(r,30));}
    }
    const headers={'X-Flow-Token':token};
    assert.equal((await fetch(base+'/v1/projects')).status,401);
    const put=await fetch(base+'/v1/file/projects/test-1/story.md',{method:'PUT',headers,body:'# Story\n\nHello.'});
    assert.equal(put.status,200);assert.equal((await put.json()).size,15);
    const get=await fetch(base+'/v1/file/projects/test-1/story.md',{headers});
    assert.equal(await get.text(),'# Story\n\nHello.');
    const list=await fetch(base+'/v1/list?prefix=projects%2Ftest-1',{headers});
    assert.ok((await list.json()).some(f=>f.path==='projects/test-1/story.md'));
    assert.equal((await fetch(base+'/v1/file/config/companion-token',{headers})).status,400);
    assert.equal((await fetch(base+'/v1/projects',{headers:{...headers,Origin:'https://example.com'}})).status,403);
  } finally {child.kill();await new Promise(r=>child.once('close',r));await fs.rm(root,{recursive:true,force:true});}
});
