const {test}=require('node:test'),assert=require('node:assert/strict');
const {allowed,create}=require('../flow-download');
const item={projectId:'project-1',outputPath:'videos/shot_r2',kind:'video',url:'https://storage.googleapis.com/generated/clip.mp4'};
const video=()=>new Blob([new Uint8Array([0,0,0,24]),'ftypisom00000000'],{type:'application/octet-stream'});
function fixture(put){const rows=new Map();return {rows,client:create({store:{list:async()=>[...rows.values()],put:async v=>rows.set(v.index,v),remove:async(_p,_k,id)=>rows.delete(id)},companion:{put:put||(async()=>{})},fetchMedia:async()=>({ok:true,status:200,url:item.url,blob:async()=>video()})})};}
test('generated videos use the extension downloader and retain bytes until upload confirms',async()=>{
  let unavailable=true,uploads=0;
  const f=fixture(async(_path,blob)=>{uploads++;assert.equal(blob.type,'video/mp4');if(unavailable)throw new Error('Failed to fetch');});
  await f.client.remember(item);
  await assert.rejects(f.client.download(item),/saved in this profile/);
  assert.ok(f.rows.get(item.outputPath).blob);
  // A repeated notification must not replace staged bytes with only a URL.
  await f.client.remember(item);assert.ok(f.rows.get(item.outputPath).blob);
  unavailable=false;
  assert.equal(await f.client.recover(item),'projects/project-1/videos/shot_r2.mp4');
  assert.equal(uploads,2);assert.equal(f.rows.size,0);
});
test('a failed remote download retains its output reference for resume without regeneration',async()=>{
  const rows=[];let broken=true;
  const client=create({store:{list:async()=>rows,put:async v=>{rows[0]=v;},remove:async()=>{rows.length=0;}},companion:{put:async()=>{}},fetchMedia:async()=>{if(broken)throw new Error('network');return {ok:true,status:200,url:item.url,blob:async()=>video()};}});
  await client.remember(item);await assert.rejects(client.download(item),/could not be fetched/);assert.equal(rows[0].remoteUrl,item.url);
  broken=false;assert.equal(await client.recover(item),'projects/project-1/videos/shot_r2.mp4');
});
test('download target validation rejects arbitrary hosts, path escapes and HTML responses',async()=>{
  assert.equal(allowed('https://storage.googleapis.com/generated/clip'),true);
  for(const url of ['http://storage.googleapis.com/a','https://storage.googleapis.com.evil.test/a','https://evil.test/a','file:///etc/passwd'])assert.equal(allowed(url),false);
  const f=fixture();await assert.rejects(f.client.remember({...item,url:'https://evil.test/a'}),/Unsupported/);
  await assert.rejects(f.client.remember({...item,outputPath:'videos/../../x'}),/Invalid/);
  await assert.rejects(f.client.stage(item,new Blob(['<html>Login</html>'],{type:'text/html'})),/page instead/);
});

test('a saved clip prompt can resume through the Flow icon after its preview URL changes',async()=>{
  const rows=[];let requests=0;
  const client=create({store:{list:async()=>rows,put:async value=>{rows[0]=value;},remove:async()=>{}},companion:{put:async()=>{}},pageRecover:async(item,asset)=>{requests++;assert.equal(item.outputPath,'videos/shot_r2');assert.equal(asset.prompt,'The exact submitted scene prompt');return 'projects/project-1/videos/shot_r2.mp4';}});
  await client.remember({...item,prompt:'The exact submitted scene prompt',tabId:7,editPath:'/project/p/edit/clip'});
  rows[0].nativeCapture={started:1,baseline:[]};
  await client.remember({...item,url:'https://storage.googleapis.com/fresh.mp4'});
  assert.ok(rows[0].nativeCapture);assert.equal(rows[0].prompt,'The exact submitted scene prompt');
  delete rows[0].nativeCapture;
  assert.equal(await client.recover(item),'projects/project-1/videos/shot_r2.mp4');assert.equal(requests,1);
});

test('an older unstaged task can match the already-open editor using its saved prompt',async()=>{
  let requested;
  const client=create({store:{list:async()=>[]},companion:{},pageRecover:async(target,identity)=>{requested=identity.prompt;return 'projects/project-1/videos/shot_r2.mp4';}});
  assert.equal(await client.recover({...item,prompt:'Saved original scene prompt'}),'projects/project-1/videos/shot_r2.mp4');assert.equal(requested,'Saved original scene prompt');
});
