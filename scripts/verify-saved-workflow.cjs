// Exercise shared backend-dispatched stages against saved completed projects.
// Reads originals; every prospective checkpoint/artifact is kept in memory.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const root=path.resolve(process.env.FLOW_STUDIO_HOME || 'youtube-automation');
const scripts=['studio-timing.js','visual-plan.js','json-repair.js','packages/domain/src/plans.js',
  'apps/extension/src/services/assets.js','apps/extension/src/services/workflow-core.js'];
(async()=>{
  const reports=[];
  for(const id of fs.readdirSync(path.join(root,'projects'))) {
    const filename=path.join(root,'projects',id,'project-state.json');if(!fs.existsSync(filename))continue;
    const raw=fs.readFileSync(filename),state=JSON.parse(raw);
    const originals=new Map(),overlay=new Map();let writes=0;
    const read=file=>{if(overlay.has(file))return overlay.get(file);const value=fs.readFileSync(path.join(root,file),'utf8');return value;};
    for(const entry of [...Object.values(state.audio),...Object.values(state.video)].filter(e=>e.status==='done')) {
      const file='projects/'+id+'/'+entry.file;
      originals.set(file,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex'));
    }
    const forbidden=async()=>{throw new Error('Saved-workflow verification attempted external generation or media conversion.');};
    const Companion={text:async file=>read(file),exists:async file=>overlay.has(file)||fs.existsSync(path.join(root,file)),
      write:async(file,value)=>{overlay.set(file,value);writes++;},post:forbidden,put:forbidden,
      json:async route=>{if(route.startsWith('/v1/file/'))return JSON.parse(read(route.slice(9)));throw new Error('Unexpected request');}};
    const context=vm.createContext({console,Blob,URL,Date,setTimeout,clearTimeout,Companion,chrome:{runtime:{sendMessage:forbidden},tabs:{sendMessage:forbidden},scripting:{executeScript:forbidden}}});
    for(const file of scripts)vm.runInContext(fs.readFileSync(file,'utf8'),context,{filename:file});
    const checkpoint=async()=>{writes++;};
    const engine=context.StudioWorkflow.create({Companion,chrome:context.chrome,getState:()=>state,getHealth:()=>({}),getControl:()=> 'run',
      boundary:async()=>{},checkpoint,browserAutomation:{siteTab:forbidden,browserTask:forbidden,prepareFlowVisual:forbidden,generateVisual:forbidden}});
    if(state.status!=='complete') {
      for(const [chunk,entry] of Object.entries(state.audio).filter(([,entry])=>entry.status==='done')) await engine.ensureAudio({id:chunk});
      if(!fs.readFileSync(filename).equals(raw))throw new Error('Original checkpoint changed');
      reports.push({project:id,reused_assets:originals.size,original_bytes_unchanged:true,external_generation_calls:0,prospective_writes_in_memory:writes});
      continue;
    }
    await engine.execute({kind:'story'});const {chunks}=await engine.execute({kind:'scenes'});
    for(const item of chunks)await engine.execute({kind:'audio',item});
    await engine.execute({kind:'timeline'});
    for(const item of chunks)await engine.execute({kind:'visuals',item});
    await engine.execute({kind:'assembly'});
    if(!fs.readFileSync(filename).equals(raw))throw new Error('Original checkpoint changed');
    for(const [file,hash] of originals)if(crypto.createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex')!==hash)throw new Error('Original media changed');
    const assembly=JSON.parse(overlay.get('projects/'+id+'/assets/assembly.json'));
    const audioSeconds=Object.values(state.audio).filter(e=>e.status==='done').reduce((a,b)=>a+b.duration,0);
    const visualSeconds=assembly.segments.reduce((a,b)=>a+b.duration,0);
    if(Math.abs(audioSeconds-visualSeconds)>.1)throw new Error('Assembly timing does not cover narration');
    reports.push({project:id,reused_assets:originals.size,chunks:chunks.length,segments:assembly.segments.length,
      original_bytes_unchanged:true,external_generation_calls:0,prospective_writes_in_memory:writes});
  }
  console.log(JSON.stringify(reports,null,2));
})().catch(error=>{console.error(error.message);process.exitCode=1;});
