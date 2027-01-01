const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process');
test('local companion persists and verifies project files',async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'flow-test-'));
  const port=await new Promise(resolve=>{
    const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});
  });
  const python=process.env.FLOW_TEST_BACKEND==='python';
  const child=spawn(python?(process.env.FLOW_TEST_PYTHON || path.join(__dirname,'../.venv/bin/python')):process.execPath,
    [path.join(__dirname,python?'../companion/server.py':'../companion/server.js')],{
    env:{...process.env,FLOW_STUDIO_ENV_FILE:os.devNull,FLOW_STUDIO_HOME:root,FLOW_STUDIO_PORT:String(port)},stdio:'pipe'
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
    assert.equal((await fetch(base+'/v1/health',{headers})).headers.get('X-Flow-Studio-Protocol'),'4');
    assert.equal((await fetch(base+'/v1/projects')).status,401);
    const put=await fetch(base+'/v1/file/projects/test-1/story.md',{method:'PUT',headers,body:'# Story\n\nHello.'});
    assert.equal(put.status,200);assert.equal((await put.json()).size,15);
    const get=await fetch(base+'/v1/file/projects/test-1/story.md',{headers});
    assert.equal(await get.text(),'# Story\n\nHello.');
    const head=await fetch(base+'/v1/file/projects/test-1/story.md',{method:'HEAD',headers});
    assert.equal(head.status,200);assert.equal(head.headers.get('content-length'),'15');
    assert.equal(await head.text(),'');
    assert.equal((await fetch(base+'/v1/file/projects/test-1/missing.mp4',{method:'HEAD',headers})).status,404);
    const list=await fetch(base+'/v1/list?prefix=projects%2Ftest-1',{headers});
    assert.ok((await list.json()).some(f=>f.path==='projects/test-1/story.md'));
    assert.equal((await fetch(base+'/v1/file/config/companion-token',{headers})).status,400);
    assert.equal((await fetch(base+'/v1/projects',{headers:{...headers,Origin:'https://example.com'}})).status,403);
    const postAccess=async(action,data,extra={})=>fetch(base+'/v1/access/'+action,{method:'POST',
      headers:{...headers,'Content-Type':'application/json',...extra},body:JSON.stringify(data)});
    const created=await postAccess('create',{id:'private-1',password:'a sufficiently long password'});
    assert.equal(created.status,200);
    const {session}=await created.json(), authorized={...headers,'X-Project-Session':session};
    const privateFile=base+'/v1/file/projects/private-1/story.md';
    assert.equal((await fetch(privateFile,{method:'PUT',headers,body:'secret'})).status,403);
    assert.equal((await fetch(privateFile,{method:'PUT',headers:authorized,body:'secret'})).status,200);
    assert.equal((await fetch(privateFile,{headers})).status,403);
    assert.equal((await postAccess('unlock',{id:'private-1',password:'wrong password here'})).status,403);
    assert.equal((await postAccess('unlock',{id:'private-1',password:'a sufficiently long password'})).status,200);
    const lease=await (await postAccess('lease',{id:'private-1'}, {'X-Project-Session':session})).json();
    assert.ok(lease.lease);
    assert.equal((await postAccess('lease',{id:'private-1'},{'X-Project-Session':session})).status,409);
    assert.equal((await fetch(privateFile,{method:'PUT',headers:authorized,body:'blocked'})).status,409);
    const leased={...authorized,'X-Project-Lease':lease.lease};
    assert.equal((await postAccess('keepalive',{id:'private-1'},leased)).status,200);
    assert.equal((await (await postAccess('takeover',{id:'private-1'},authorized)).json()).waiting,true);
    assert.equal((await (await postAccess('renew',{id:'private-1'},leased)).json()).stopRequested,true);
    assert.equal((await (await postAccess('monitor',{id:'private-1'},authorized)).json()).active,true);
    assert.equal((await (await postAccess('pause',{id:'private-1'},authorized)).json()).requested,true);
    assert.equal((await (await postAccess('renew',{id:'private-1'},leased)).json()).pauseRequested,true);
    assert.equal((await fetch(privateFile,{method:'PUT',headers:leased,body:'updated'})).status,200);
    assert.equal((await postAccess('release',{id:'private-1'},leased)).status,200);
    const oldLease=await (await postAccess('lease',{id:'private-1'},authorized)).json();
    const oldOwner={...authorized,'X-Project-Lease':oldLease.lease};
    assert.equal((await (await postAccess('takeover',{id:'private-1',force:true,confirm:'private-1'},authorized)).json()).ready,true);
    assert.equal((await fetch(privateFile,{method:'PUT',headers:oldOwner,body:'stale'})).status,409);
    assert.equal((await postAccess('lock',{id:'private-1'},authorized)).status,200);
    assert.equal((await fetch(privateFile,{headers:authorized})).status,403);
    assert.equal((await postAccess('unlock',{id:'private-1',password:'a sufficiently long password'})).status,200);
    assert.equal((await fetch(base+'/v1/file/config/project-access/private-1.json',{headers})).status,400);
    const {spawnSync,execFileSync}=require('node:child_process');
    if(spawnSync('ffmpeg',['-version']).status===0 && spawnSync('ffprobe',['-version']).status===0) {
      const project=path.join(root,'projects','test-1');
      await fs.mkdir(path.join(project,'audio'),{recursive:true});
      await fs.mkdir(path.join(project,'videos'),{recursive:true});
      await fs.mkdir(path.join(project,'subtitles'),{recursive:true});
      const ff=args=>execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-y',...args],{stdio:'pipe'});
      ff(['-f','lavfi','-i','anullsrc=r=48000:cl=stereo','-t','1','-c:a','pcm_s16le',path.join(project,'audio','chunk.wav')]);
      ff(['-f','lavfi','-i','color=c=blue:s=320x180:r=30','-t','1.2','-c:v','libx264','-pix_fmt','yuv420p',path.join(project,'videos','scene.mp4')]);
      await fs.mkdir(path.join(project,'images'),{recursive:true});
      ff(['-f','lavfi','-i','color=c=red:s=320x180','-frames:v','1','-threads','1',path.join(project,'images','scene.png')]);
      await fs.writeFile(path.join(project,'subtitles','narration.srt'),'1\n00:00:00,000 --> 00:00:01,000\nTest subtitle.\n');
      const post=async(route,data)=>fetch(base+route,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(data)});
      const started=await post('/v1/render',{project:'test-1',audio:['audio/chunk.wav'],segments:[
        {file:'images/scene.png',type:'image',duration:0.5,scene:'scene_1'},
        {file:'videos/scene.mp4',type:'video',duration:0.5,scene:'scene_2'}],subtitles:'subtitles/narration.srt'});
      assert.equal(started.status,202);
      const job=await started.json();let result;
      for(let i=0;i<600;i++) {
        result=await (await fetch(base+'/v1/jobs/'+job.id,{headers})).json();
        if(result.status!=='running') break;
        await new Promise(r=>setTimeout(r,200));
      }
      assert.equal(result.status,'complete',result.error);
      assert.ok((await fs.stat(path.join(project,'output','final.mp4'))).size>0);
    }
  } finally {child.kill();await new Promise(r=>child.once('close',r));await fs.rm(root,{recursive:true,force:true});}
});
