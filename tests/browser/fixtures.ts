import {expect,type Page,type Route} from '@playwright/test';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
export async function studio(page:Page,{locked=false,token=true,pendingAudio=false,pythonBackend=false,generateStory=false}={}) {
  const id='legacy-project',narration='यह पूरी कहानी है।';
  const state={version:1,id,title:'Existing story',topic:'A Hindi story',status:'complete',created:'2026-12-31',
    settings:{ratio:'16:9',clipSeconds:8,visualMode:'image',visualSeconds:6,voiceSettings:{stability:0.5},retryChecks:0,burnSubtitles:false,musicVolume:0.08},
    operations:{story:'done',scenes:'done'},logs:[],
    audio:{chunk_001:{status:'done',base:'chunk_001',file:'audio/chunk_001.wav',duration:2}},
    video:{scene_001_shot_001:{status:'done',base:'scene_001_shot_001',kind:'image',file:'images/scene_001_shot_001.png',displayDuration:2}},
    visualPlans:{chunk_001:'done'},render:{status:'complete',job:'saved-render'}};
  const scene={id:'scene_001',narration,estimated_seconds:2,visual_description:'A room',flow_prompt:'A room',characters:'A person',environment:'Daylight',camera:'Wide',emotion:'Calm',transition:'Cut'};
  const plan={characters:[],style:'Warm',chunks:[{id:'chunk_001',text:narration,scenes:[scene]}]};
  if(generateStory)state.operations.story='pending';
  if(pendingAudio) plan.chunks.push({id:'chunk_002',text:'दूसरा भाग।',scenes:[{...scene,id:'scene_002',narration:'दूसरा भाग।'}]});
  const prefix=`projects/${id}/`,files=new Map<string,Buffer>();
  const put=(file:string,value:unknown)=>files.set(file,Buffer.from(typeof value==='string'?value:JSON.stringify(value)));
  put(prefix+'project-state.json',state);put(prefix+'story.md','# Story\n\n'+plan.chunks.map(c=>c.text).join(' '));
  put(prefix+'scenes.md','# Scenes\n\n```flow-scenes-json\n'+JSON.stringify(plan)+'\n```\n');
  put(prefix+'assets/visual-plan_chunk_001.json',{chunkId:'chunk_001',scenes:[{id:'scene_001',shots:[{narration,type:'image',prompt:'A room'}]}]});
  put(prefix+'assets/visual-timeline.json',[{id:'scene_001_shot_001',chunkId:'chunk_001',start:0,end:2,assets:[{type:'image',file:'images/scene_001_shot_001.png',duration:2}]}]);
  // A tiny PNG is enough to exercise lazy preview loading without real project files.
  files.set(prefix+'images/scene_001_shot_001.png',Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5i0AAAAASUVORK5CYII=','base64'));
  put(prefix+'audio/chunk_001.wav','saved-audio');put(prefix+'output/final.mp4','saved-video');
  for(const name of ['story-generation.md','scene-generation.md','visual-generation.md']) {
    put('prompts/'+name,'Saved prompt {{story}} {{scenes}}');put(prefix+'prompts/'+name,'Saved project prompt');
  }
  let authorized=!locked;
  const writes:string[]=[],actions:string[]=[],errors:string[]=[];
  let backendURL='',backendRoot='',pairingToken='test-token',projectSession='';
  let cleanup=async()=>{};
  if(pythonBackend) {
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-ui-python-'));backendRoot=root;
    for(const [file,data] of files) {const target=path.join(root,file);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,data);}
    const port=await new Promise<number>(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const port=(server.address() as net.AddressInfo).port;server.close(()=>resolve(port));});});
    const repository=path.resolve(__dirname,'../..');
    const environment={...process.env,FLOW_STUDIO_HOME:root,FLOW_STUDIO_PORT:String(port),FLOW_STUDIO_ENV_FILE:os.devNull};
    for(const key of ['ANTHROPIC_API_KEY','ANTHROPIC_MODEL','ELEVENLABS_API_KEY','GOOGLE_DRIVE_CLIENT_ID','GOOGLE_DRIVE_CLIENT_SECRET','FLOW_STUDIO_VAULT_KEY']) delete environment[key];
    const child=spawn(path.join(repository,'.venv/bin/python'),['companion/server.py'],{cwd:repository,env:environment,stdio:'ignore'});
    cleanup=async()=>{if(child.exitCode===null){const exited=new Promise(resolve=>child.once('exit',resolve));child.kill();const forced=setTimeout(()=>child.kill('SIGKILL'),3000);await exited;clearTimeout(forced);}await fs.rm(root,{recursive:true,force:true});};
    try {
      backendURL='http://127.0.0.1:'+port;
      let ready=false;
      for(let i=0;i<200;i++) {
        try {pairingToken=(await fs.readFile(path.join(root,'config/companion-token'),'utf8')).trim();const response=await fetch(backendURL+'/v1/projects',{headers:{'X-Flow-Token':pairingToken}});if(response.ok){ready=true;break;}} catch {}
        await new Promise(resolve=>setTimeout(resolve,20));
      }
      if(!ready) throw new Error('Python backend did not become ready.');
      const response=await fetch(backendURL+'/v1/access/protect',{method:'POST',headers:{'X-Flow-Token':pairingToken,'Content-Type':'application/json'},body:JSON.stringify({id,password:'synthetic-project-password'})});
      if(!response.ok) throw new Error('Could not protect the synthetic Python project.');
      projectSession=(await response.json()).session;
    } catch(error) {await cleanup();throw error;}
  }
  page.on('pageerror',e=>errors.push(e.message));
  const initialize=({id,token,pairingToken,projectSession,storyText}:{id:string;token:boolean;pairingToken:string;projectSession:string;storyText:string})=>{
    const local:Record<string,unknown>=token?{companionToken:pairingToken,lastCompanionProject:id,workflowExecutor:'browser-fixture'}:{};
    const session:Record<string,unknown>=projectSession?{projectAccessSessions:{[id]:projectSession}}:{};
    const listeners:((msg:any,sender:any)=>void)[]=[];
    let pending:((result:unknown)=>void)|undefined;
    const store=(data:Record<string,unknown>)=>({get:async()=>({...data}),set:async(values:Record<string,unknown>)=>{Object.assign(data,values);}});
    Object.defineProperty(window,'chrome',{configurable:true,value:{storage:{local:store(local),session:store(session)},
      runtime:{id:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',getURL:(file:string)=>location.origin+'/'+file,
        onStartup:{addListener:()=>{}},onMessage:{addListener:(fn:any)=>listeners.push(fn)},connect:()=>({postMessage:()=>{},disconnect:()=>{},onDisconnect:{addListener:()=>{}}}),
        sendMessage:async(msg:{type:string})=>{if(msg.type==='profileHeartbeat'){const beat=(globalThis as any).profileHeartbeatTestWorker;return beat?await beat():{id:'browser-fixture'};}if(['workflowExecutor','workflowWake'].includes(msg.type)) {const wake=(globalThis as unknown as {wakeWorkflowTestWorker?:()=>Promise<{executor:string}>}).wakeWorkflowTestWorker;return wake?await wake():{executor:'browser-fixture'};}throw new Error('Unexpected browser generation request');}},
      alarms:{get:async()=>true,create:async()=>{},onAlarm:{addListener:()=>{}}},
      scripting:{executeScript:async()=>{}},
      tabs:{query:async()=>[...(storyText?[{id:8,url:'https://claude.ai/chat/test',status:'complete'}]:[]),{id:7,url:'https://elevenlabs.io/app/speech-synthesis',status:'complete'}],
        get:async(id:number)=>({id,url:id===8?'https://claude.ai/chat/test':'https://elevenlabs.io/app/speech-synthesis',status:'complete'}),update:async()=>{},
        create:async()=>{throw new Error('Unexpected site opened');},sendMessage:async(_id:number,msg:any)=>{
          if(msg.type==='studioRunText'&&storyText){setTimeout(()=>listeners.forEach(fn=>fn({type:'studioTaskResult',taskId:msg.taskId,result:{ok:true,resultText:'# Story\n\n'+storyText}},{tab:{id:8}})),20);return {accepted:true};}
          if(msg.type==='studioRunAudio') return new Promise(resolve=>{pending=resolve;});
          if(msg.type==='studioStop') {pending?.({ok:false,submitted:false,error:'Stopped'});return {ok:true};}
          throw new Error('Unexpected browser generation request');
        }}}});
  };
  await page.addInitScript(initialize,{id,token,pairingToken,projectSession,storyText:generateStory?narration:''});
  const routeBackend=async(route:Route)=>{
    const request=route.request(),url=new URL(request.url()),method=request.method();
    if(pythonBackend) {
      const response=await route.fetch({url:backendURL+url.pathname+url.search,headers:{...request.headers(),origin:'chrome-extension://'+'a'.repeat(32)}});
      await route.fulfill({response,headers:{...response.headers(),'access-control-allow-origin':'*'}});return;
    }
    const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET,HEAD,PUT,POST,OPTIONS','Access-Control-Expose-Headers':'X-Flow-Studio-Protocol','X-Flow-Studio-Protocol':'4'};
    const reply=(data:unknown,status=200)=>route.fulfill({status,headers,contentType:'application/json',body:JSON.stringify(data)});
    if(method==='OPTIONS') {await route.fulfill({status:204,headers});return;}
    if(url.pathname==='/v1/health') {await reply({ok:true,ffmpeg:true,claudeApi:false,elevenLabsApi:false,cloudSync:true});return;}
    if(url.pathname==='/v1/storage/inspect') {await reply({project:id,revision:null,location:'local',metadata:{id,title:state.title},metadataSource:'Local checkpoint',files:[...files].filter(([name])=>name.startsWith(prefix)).map(([name,data])=>({path:name.slice(prefix.length),name:name.split('/').pop(),project:id,type:name.endsWith('.md')?'text/markdown':'application/octet-stream',bytes:data.length,local:true,cloud:false,sync:'local-only',tasks:[],created:null,modified:null}))});return;}
    if(url.pathname==='/v1/cloud/status') {await reply({configured:false,mode:'direct',missing:['MONGODB_URI','CLOUDFLARE_R2_ACCOUNT_ID'],linked:false});return;}
    if(url.pathname==='/v1/projects') {await reply([id]);return;}
    if(url.pathname.startsWith('/v1/access/')) {
      const action=url.pathname.split('/').pop();actions.push(action!);
      if(action==='status') {await reply({protected:true,authorized});return;}
      if(action==='unlock') {authorized=true;await reply({session:'test-session'});return;}
      if(action==='lease') {await reply({lease:'test-lease'});return;}
      await reply({ok:true});return;
    }
    if(url.pathname.startsWith('/v1/file/')) {
      const file=decodeURIComponent(url.pathname.slice(9));
      if(method==='PUT') {
        const data=request.postDataBuffer()!;files.set(file,data);writes.push(file);
        await reply({size:data.length,sha256:createHash('sha256').update(data).digest('hex')});return;
      }
      const data=files.get(file);
      await route.fulfill({status:data?200:404,headers,body:method==='HEAD'?undefined:data || Buffer.from('{}')});return;
    }
    if(url.pathname.startsWith('/v1/drive/')) {actions.push(url.pathname);await reply({configured:false,connected:false});return;}
    actions.push(url.pathname);await reply({error:'Unexpected request in compatibility test'},400);
  };
  await page.route('http://127.0.0.1:8765/**',routeBackend);
  if(pythonBackend) {
    // A separate browser execution context hosts the actual worker module. Closing the
    // panel page leaves this context running, while every request hits real FastAPI.
    const worker=await page.context().newPage();
    worker.on('pageerror',e=>errors.push(e.message));
    await worker.addInitScript(initialize,{id,token,pairingToken,projectSession,storyText:generateStory?narration:''});
    await worker.route('**/workflow-host',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Worker test host</title>'}));
    await worker.route('http://127.0.0.1:8765/**',routeBackend);
    await worker.goto('/workflow-host');
    await worker.evaluate(()=>{Object.assign(globalThis,{handleStudioMessage:()=>{throw new Error('Unexpected generation callback');}});});
    for(const file of ['companion-client.js','studio-timing.js','visual-plan.js','json-repair.js','packages/domain/src/plans.js',
      'apps/extension/src/adapters/browser.js','apps/extension/src/services/assets.js',
      'apps/extension/src/services/workflow-core.js','apps/extension/src/services/workflow-worker.js']) await worker.addScriptTag({url:'/'+file});
    await page.exposeBinding('wakeWorkflowTestWorker',()=>worker.evaluate(()=>{return (globalThis as unknown as {StudioWorkflowWorker:{wake:()=>Promise<{executor:string}>}}).StudioWorkflowWorker.wake();}));
    await page.exposeBinding('profileHeartbeatTestWorker',()=>worker.evaluate(async()=>{const api=(globalThis as any).StudioWorkflowWorker;await api.profileHeartbeat(true);return {id:await api.executorId()};}));
    const previousCleanup=cleanup;
    cleanup=async()=>{
      // Stop panel polling before shutting down its disposable HTTP server.
      // Otherwise late status requests race server teardown and fail unrelated tests.
      await page.close();await worker.close();await previousCleanup();
    };
  }
  await page.goto('/panel.html');
  await expect(page.getByRole('button',{name:'Connect',exact:true})).toBeEnabled();
  if(token) await expect(page.locator('#projectSelect')).toHaveValue(id);
  const readState=async()=>pythonBackend?await (await fetch(backendURL+'/v1/file/'+prefix+'project-state.json',{
    headers:{'X-Flow-Token':pairingToken,'X-Project-Session':projectSession}})).json():JSON.parse(files.get(prefix+'project-state.json')!.toString());
  const debugState=async()=>backendRoot?JSON.parse(await fs.readFile(path.join(backendRoot,prefix+'project-state.json'),'utf8')):state;
  return {id,state,files,writes,actions,errors,prefix,cleanup,readState,debugState};
}

