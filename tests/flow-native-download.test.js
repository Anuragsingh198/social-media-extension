const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
require('../flow-download');
const {create,match}=require('../flow-native-download');
const item={projectId:'project-1',outputPath:'videos/shot_r2',kind:'video'};
const at=Date.parse('2027-01-02T04:10:00Z');
const candidate={id:2,startTime:new Date(at+500).toISOString(),state:'complete',exists:true,mime:'video/mp4',url:'blob:https://flow.google.com/clip',filename:'/Downloads/clip.mp4'};
function fixture(){const rows=[{project:'recovery:project-1',index:item.outputPath,kind:'video',remoteUrl:'https://storage.googleapis.com/clip.mp4'}];let items=[{id:1}],imports=0;
 const store={list:async()=>rows,put:async v=>{rows[0]=v;},remove:async()=>{rows.length=0;}};
 const client=create({store,now:()=>at,downloads:{search:async()=>items},companion:{post:async(route,data)=>{assert.equal(route,'/v1/import-visual-download');assert.equal(data.base,'shot_r2');imports++;return {file:'videos/shot_r2.mp4'};}}});
 return {client,rows,set:value=>{items=value;},imports:()=>imports};}
test('native downloads capture one generated clip and keep pending downloads recoverable',async()=>{
 const f=fixture();assert.equal((await f.client.begin(item)).alreadyStarted,false);
 f.set([{...candidate,state:'in_progress'}]);assert.equal((await f.client.collect(item)).pending,true);assert.equal(f.imports(),0);
 assert.equal((await f.client.begin(item)).alreadyStarted,true);
 f.set([candidate]);assert.equal((await f.client.collect(item)).localPath,'projects/project-1/videos/shot_r2.mp4');assert.equal(f.imports(),1);assert.equal(f.rows.length,0);
});
test('native matching excludes older or unrelated clips and refuses ambiguous downloads',async()=>{
 const capture={started:at,baseline:[1]};
 assert.equal(match([{...candidate,id:1}],capture).item,null);
 assert.equal(match([{...candidate,url:'https://evil.test/a'}],capture).item,null);
 assert.equal(match([{...candidate,startTime:new Date(at-10000).toISOString()}],capture).item,null);
 const f=fixture();await f.client.begin(item);f.set([candidate,{...candidate,id:3}]);await assert.rejects(f.client.collect(item),/Multiple Flow videos/);assert.equal(f.imports(),0);assert.ok(f.rows.length);
});
test('Flow native fallback clicks only the matched media control and original-size option',async()=>{
 const source=fs.readFileSync(require.resolve('../content.js'),'utf8');
 const code=source.slice(source.indexOf('  async function nativeFlowDownload'),source.indexOf('  async function saveVisual'));
 const clicks=[],body={},download={getAttribute:k=>k==='aria-label'?'Download media':null,innerText:''};
 const original={innerText:'Original size',closest:()=>original};
 const upscaled={innerText:'720p Upscaled',closest:()=>upscaled};
 const media={currentSrc:'https://storage.googleapis.com/clip.mp4'};
 media.parentElement={parentElement:body,dispatchEvent:()=>{},querySelectorAll:s=>s==='video'?[media]:[download]};
 const run=vm.runInNewContext(code+';nativeFlowDownload',{openMatchingFlow:async item=>item,flowEditorMatches:()=>false,flowDownloadButton:root=>root.querySelectorAll('button')[0],document:{body,querySelectorAll:()=>[upscaled,original]},MouseEvent:function(){},isVisible:()=>true,srcOf:el=>el.currentSrc,stopRequested:false,report:()=>{},sleep:async()=>{},Date,moveAndClick:async el=>clicks.push(el),sendWorker:async msg=>msg.type==='beginFlowDownload'?{ok:true,alreadyStarted:false}:{ok:true,localPath:'projects/project-1/videos/shot_r2.mp4'}});
 assert.equal(await run({...item,url:media.currentSrc},media),'projects/project-1/videos/shot_r2.mp4');assert.deepEqual(clicks,[download,original]);
});
