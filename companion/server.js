// Local-only project file and FFmpeg companion. Node.js 20+.
const http=require('node:http'), fs=require('node:fs/promises'), path=require('node:path'), os=require('node:os');
const crypto=require('node:crypto'), {spawn}=require('node:child_process');
const {createAccess}=require('./project-access');
const {createDrive}=require('./drive-store');
const root=path.resolve(process.env.FLOW_STUDIO_HOME || path.join(__dirname,'..','youtube-automation'));
const port=Number(process.env.FLOW_STUDIO_PORT || 8765);
const COMPANION_PROTOCOL='4';
const defaults=path.join(__dirname,'defaults');
const jobs=new Map(), jobTasks=new Map();
const projectWrites=new Map();
async function writeProject(id,lease,file,data) {
  access.checkWrite(id,lease);
  const task=atomic(file,data);
  if(!projectWrites.has(id)) projectWrites.set(id,new Set());
  const pending=projectWrites.get(id);pending.add(task);
  try {await task;} finally {pending.delete(task);if(!pending.size) projectWrites.delete(id);}
}
const access=createAccess(root);
const drive=createDrive(root,access), remoteLeases=new Map(), autoKeys=new Map(), dirty=new Set(), syncErrors=new Map();
let autoRunning=false;
const syncTimer=setInterval(async()=>{
  if(autoRunning) return;autoRunning=true;
  try {
    for(const id of [...dirty]) {
      const auth=autoKeys.get(id);
      if(!auth || auth.until<Date.now()) {dirty.delete(id);autoKeys.delete(id);continue;}
      if(access.active(id) || access.reservations.has(id)) continue;
      let link;
      try {link=await drive.linked(id);} catch(e) {syncErrors.set(id,e.message);continue;}
      if(!link) {dirty.delete(id);continue;}
      if(access.active(id) || access.reservations.has(id)) continue;
      access.reservations.add(id);
      try {
        const slot=remoteLeases.get(id);
        await drive.sync(id,auth.key,Boolean(slot));
        if(slot) {await drive.release(slot);remoteLeases.delete(id);}
        dirty.delete(id);syncErrors.delete(id);
      } catch(e) {syncErrors.set(id,e.message);}
      finally {access.reservations.delete(id);}
    }
  } finally {autoRunning=false;}
},30000);syncTimer.unref();
let token, deviceId;
const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
const validId=s=>typeof s==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(s);
function safeFile(relative) {
  if(typeof relative!=='string' || !relative || relative.includes('\\') || relative.split('/').some(p=>!p || p==='.' || p==='..' || !/^[a-zA-Z0-9_. -]+$/.test(p)))
    throw new Error('Invalid relative path.');
  const parts=relative.split('/');
  if(!['prompts','memory','projects','config'].includes(parts[0])) throw new Error('Invalid directory.');
  if(parts[0]==='projects' && (!validId(parts[1]) || parts.length<3)) throw new Error('Invalid project ID.');
  if(parts[0]!=='projects' && parts.length!==2) throw new Error('Invalid file path.');
  return path.join(root,...parts);
}
async function atomic(file,data) {
  await fs.mkdir(path.dirname(file),{recursive:true});
  const tmp=file+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';
  await fs.writeFile(tmp,data,{mode:0o600}); await fs.rename(tmp,file);
}
async function body(req,limit=256*1024*1024) {
  let n=0;const parts=[];
  for await(const part of req) {n+=part.length;if(n>limit) throw new Error('Request too large.');parts.push(part);}
  return Buffer.concat(parts);
}
async function readJson(req) {return JSON.parse((await body(req,4*1024*1024)).toString());}
async function isolateLegacyMemory(id) {
  const memory=path.join(root,'memory'), assets=path.join(root,'projects',id,'assets');
  for(const [name,isHistory] of [['character-profiles.json',false],['generation-history.json',true]]) {
    const file=path.join(memory,name);
    const data=JSON.parse(await fs.readFile(file,'utf8'));
    const entries=isHistory?(Array.isArray(data)?data.filter(item=>item.id===id):[]):data[id]?[data[id]]:[];
    if(!entries.length) continue;
    await atomic(path.join(assets,isHistory?'legacy-history.json':'legacy-character-profile.json'),JSON.stringify(entries,null,2));
    if(isHistory) await atomic(file,JSON.stringify(data.filter(item=>item.id!==id),null,2));
    else {delete data[id];await atomic(file,JSON.stringify(data,null,2));}
  }
}
function run(cmd,args,cwd) {
  return new Promise((resolve,reject)=>{
    const child=spawn(cmd,args,{cwd,stdio:['ignore','pipe','pipe']});let out='',err='';
    child.stdout.on('data',b=>{out=(out+b).slice(-1000000);});
    child.stderr.on('data',b=>{err=(err+b).slice(-16000);});
    child.on('error',reject);
    child.on('close',code=>code===0?resolve(out):reject(new Error(cmd+' failed ('+code+'): '+err)));
  });
}
async function probe(file) {
  const data=JSON.parse(await run('ffprobe',['-v','error','-show_format','-show_streams','-of','json',file],root));
  const duration=Number(data.format?.duration);
  if(!Number.isFinite(duration) || duration<=0) throw new Error('Invalid media duration.');
  return {duration,streams:data.streams?.map(s=>s.codec_type) || []};
}
async function listDir(dir,prefix,out) {
  let entries;try {entries=await fs.readdir(dir,{withFileTypes:true});} catch(e){if(e.code==='ENOENT')return;throw e;}
  for(const e of entries) {
    if(e.isSymbolicLink() || e.name.endsWith('.tmp')) continue;
    const rel=prefix+'/'+e.name;
    if(e.isDirectory()) await listDir(path.join(dir,e.name),rel,out);
    else if(e.isFile()) {const stat=await fs.stat(path.join(dir,e.name));out.push({path:rel,size:stat.size});}
  }
}
function seconds(n) {return Number.isFinite(n) && n>0 && n<86400;}
async function renderProject(id,spec,job) {
  if(!validId(id) || !Array.isArray(spec.segments) || !spec.segments.length || !Array.isArray(spec.audio) || !spec.audio.length)
    throw new Error('Invalid render plan.');
  const dir=path.join(root,'projects',id);
  const local=rel=>safeFile('projects/'+id+'/'+rel);
  const work=path.join(dir,'output','work-'+job.id);
  await fs.mkdir(work,{recursive:true});
  const ff=async args=>run('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-y',...args],dir);
  const audioFiles=[];
  for(let i=0;i<spec.audio.length;i++) {
    const dest=path.join(work,'audio_'+i+'.wav');
    await ff(['-i',local(spec.audio[i]),'-vn','-ar','48000','-ac','2','-c:a','pcm_s16le',dest]);
    audioFiles.push(dest);
  }
  const concatFile=async (name,files)=>{
    const file=path.join(work,name);
    // All files here are generated by this service, with controlled basenames.
    await fs.writeFile(file,files.map(f=>"file '"+path.basename(f)+"'").join('\n')+'\n');return file;
  };
  const audioList=await concatFile('audio.txt',audioFiles);
  const narration=path.join(dir,'output','narration.wav');
  await ff(['-f','concat','-safe','1','-i',audioList,'-c:a','pcm_s16le',narration]);
  const audioDuration=(await probe(narration)).duration;
  const ratio=spec.ratio || '16:9';
  const dimensions={'16:9':[1280,720],'9:16':[720,1280],'1:1':[1080,1080]}[ratio];
  if(!dimensions) throw new Error('Invalid aspect ratio.');
  const [w,h]=dimensions, clips=[];let total=0;
  for(let i=0;i<spec.segments.length;i++) {
    const seg=spec.segments[i];
    if(!seconds(seg.duration)) throw new Error('Invalid segment duration.');
    const input=local(seg.file), still=seg.type==='image';
    const info=still?null:await probe(input);
    if(!still && !info.streams.includes('video')) throw new Error('Segment has no video.');
    const duration=Math.min(seg.duration,audioDuration-total);
    if(duration<=0.001) break;
    if(!still && info.duration+0.15<duration) throw new Error('Video coverage is too short: '+seg.file);
    const frames=Math.round((total+duration)*30)-Math.round(total*30);
    if(frames<=0) {total+=duration;continue;}
    const dest=path.join(work,'video_'+String(i).padStart(6,'0')+'.mp4');
    const frameDuration=frames/30,fade=Math.min(0.18,frameDuration/4);
    let filters='scale='+w+':'+h+':force_original_aspect_ratio=increase,crop='+w+':'+h+',setsar=1,fps=30';
    const sequence=s=>s.sequence || s.scene;
    if(i===0 || sequence(spec.segments[i-1])!==sequence(seg)) filters+=',fade=t=in:st=0:d='+fade;
    if(i===spec.segments.length-1 || sequence(spec.segments[i+1])!==sequence(seg))
      filters+=',fade=t=out:st='+Math.max(0,frameDuration-fade)+':d='+fade;
    filters+=',tpad=stop_mode=clone:stop_duration=0.2';
    await ff([...(still?['-loop','1']:[]),'-i',input,'-frames:v',String(frames),'-an','-vf',filters,'-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p',dest]);
    clips.push(dest);total+=duration;job.progress=Math.round(10+65*(i+1)/spec.segments.length);
  }
  if(total+0.2<audioDuration) throw new Error('Video coverage does not span the narration.');
  const videoList=await concatFile('video.txt',clips);
  const joined=path.join(work,'joined.mp4');
  await ff(['-f','concat','-safe','1','-i',videoList,'-c','copy',joined]);
  job.progress=80;
  const args=['-i',joined,'-i',narration];
  const filters=[];let labels=['[1:a]'],inputIndex=2;
  if(spec.music) {
    const volume=Math.max(0,Math.min(0.3,Number(spec.musicVolume)||0.08));
    args.push('-stream_loop','-1','-i',local(spec.music));
    filters.push('['+inputIndex+':a]volume='+volume+'[music]');labels.push('[music]');inputIndex++;
  }
  for(const effect of (spec.effects || [])) {
    if(!Number.isFinite(effect.at) || effect.at<0 || effect.at>=audioDuration) throw new Error('Invalid effect time.');
    args.push('-i',local(effect.file));
    const label='fx'+inputIndex, volume=Math.max(0,Math.min(0.3,Number(effect.volume)||0.1));
    filters.push('['+inputIndex+':a]volume='+volume+',adelay='+Math.round(effect.at*1000)+'|'+Math.round(effect.at*1000)+'['+label+']');
    labels.push('['+label+']');inputIndex++;
  }
  if(labels.length>1) filters.push(labels.join('')+'amix=inputs='+labels.length+':duration=first:normalize=0[mix]');
  let videoOptions=['-c:v','copy'],subtitleOptions=[],subtitleMode='none';
  if(spec.subtitles) {
    const subtitleFile=local(spec.subtitles);
    const available=/\bsubtitles\s+V->V/.test(await run('ffmpeg',['-hide_banner','-filters'],dir));
    if(available) {
      videoOptions=['-vf','subtitles='+spec.subtitles,'-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p'];
      subtitleMode='burned';
    } else {
      args.push('-i',subtitleFile);
      subtitleOptions=['-map',inputIndex+':s:0','-c:s','mov_text'];
      subtitleMode='selectable';
    }
  }
  if(filters.length) args.push('-filter_complex',filters.join(';'));
  args.push('-map','0:v:0','-map',labels.length>1?'[mix]':'1:a',...subtitleOptions,...videoOptions,'-c:a','aac','-b:a','192k','-t',String(audioDuration),'-movflags','+faststart');
  const output=path.join(dir,'output','final.mp4');
  await ff([...args,output]);
  job.progress=100;
  await fs.rm(work,{recursive:true,force:true});
  return {output:'output/final.mp4',narration:'output/narration.wav',duration:audioDuration,subtitleMode};
}
async function init() {
  await fs.mkdir(root,{recursive:true,mode:0o700});
  for(const dir of ['prompts','memory','projects','config']) await fs.mkdir(path.join(root,dir),{recursive:true});
  const tokenFile=path.join(root,'config','companion-token');
  try {token=(await fs.readFile(tokenFile,'utf8')).trim();}
  catch(e) {if(e.code!=='ENOENT')throw e;token=crypto.randomBytes(32).toString('hex');await fs.writeFile(tokenFile,token,{mode:0o600,flag:'wx'});}
  const deviceFile=path.join(root,'config','device-id');
  try {deviceId=(await fs.readFile(deviceFile,'utf8')).trim();}
  catch(e) {if(e.code!=='ENOENT')throw e;deviceId=crypto.randomBytes(8).toString('hex');await fs.writeFile(deviceFile,deviceId,{mode:0o600,flag:'wx'});}
  for(const name of ['story-generation.md','scene-generation.md']) {
    try {await fs.copyFile(path.join(defaults,name),path.join(root,'prompts',name),require('node:fs').constants.COPYFILE_EXCL);}
    catch(e) {if(e.code!=='EEXIST') throw e;}
  }
  for(const [name,value] of Object.entries({'preferences.json':{},'character-profiles.json':{},'generation-history.json':[]})) {
    try {await fs.writeFile(path.join(root,'memory',name),JSON.stringify(value,null,2),{flag:'wx'});}
    catch(e){if(e.code!=='EEXIST')throw e;}
  }
  const server=http.createServer(async(req,res)=>{
    const origin=req.headers.origin;
    if(origin && !/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) return json(res,403,{error:'Origin denied.'});
    if(origin) res.setHeader('Access-Control-Allow-Origin',origin);
    res.setHeader('X-Flow-Studio-Protocol',COMPANION_PROTOCOL);
    res.setHeader('Access-Control-Expose-Headers','X-Flow-Studio-Protocol');
    res.setHeader('Access-Control-Allow-Headers','Content-Type, X-Flow-Token, X-Project-Session, X-Project-Lease');
    res.setHeader('Access-Control-Allow-Methods','GET, HEAD, PUT, POST, OPTIONS');
    res.setHeader('Vary','Origin');
    if(req.method==='OPTIONS') {res.writeHead(204);return res.end();}
    const given=String(req.headers['x-flow-token'] || '');
    if(Buffer.byteLength(given)!==Buffer.byteLength(token) || !crypto.timingSafeEqual(Buffer.from(given),Buffer.from(token)))
      return json(res,401,{error:'Invalid companion token.'});
    try {
      const url=new URL(req.url,'http://127.0.0.1');
      const session=String(req.headers['x-project-session'] || ''), lease=String(req.headers['x-project-lease'] || '');
      const projectAccess=async(id,write=false)=>{
        if(!validId(id)) throw Object.assign(new Error('Invalid project.'),{status:400});
        const key=await access.authorize(id,session);
        if(write) {
          access.checkWrite(id,lease);
          if(key) {autoKeys.set(id,{key,until:Date.now()+12*3600000});dirty.add(id);}
        }
        return key;
      };
      const reserve=id=>{
        if(access.active(id) || access.reservations.has(id)) throw Object.assign(new Error('Project is busy.'),{status:409});
        access.reservations.add(id);
      };
      if(url.pathname.startsWith('/v1/drive/') && req.method==='POST') {
        const data=await readJson(req);
        if(url.pathname==='/v1/drive/status') {
          const status=await drive.status();
          if(data.id) {
            await projectAccess(data.id);
            Object.assign(status,{link:await drive.linked(data.id),syncError:syncErrors.get(data.id) || null});
          }
          return json(res,200,status);
        }
        if(url.pathname==='/v1/drive/authorize') return json(res,200,await drive.authorize());
        if(url.pathname==='/v1/drive/restore') {
          const result=await drive.restore(data.folder,data.password);
          return json(res,200,{...result,...await access.unlock(result.id,data.password)});
        }
        const id=data.id,key=await projectAccess(id);
        if(!key) throw Object.assign(new Error('Protect and unlock this project first.'),{status:403});
        if(url.pathname==='/v1/drive/recover-lock') {
          if(data.confirm!==id) throw new Error('Confirm the project ID after stopping all other devices.');
          if(remoteLeases.has(id)) throw new Error('This companion owns the lock. Use Sync now.');
          reserve(id);
          try {
            const link=await drive.linked(id);if(!link) throw new Error('Project is not linked.');
            return json(res,200,await drive.recoverLock(link.folder));
          } finally {access.reservations.delete(id);}
        }
        if(url.pathname==='/v1/drive/link' || url.pathname==='/v1/drive/sync') {
          reserve(id);
          try {
            if(url.pathname.endsWith('/link')) {
              const result=await drive.link(id,key,await access.record(id));
              autoKeys.set(id,{key,until:Date.now()+12*3600000});dirty.delete(id);return json(res,200,result);
            }
            const held=remoteLeases.get(id);
            const result=await drive.sync(id,key,Boolean(held));
            if(held) {await drive.release(held);remoteLeases.delete(id);}
            dirty.delete(id);syncErrors.delete(id);
            return json(res,200,result);
          } finally {access.reservations.delete(id);}
        }
        return json(res,404,{error:'Unknown Drive action.'});
      }
      if(url.pathname.startsWith('/v1/access/') && req.method==='POST') {
        const data=await readJson(req), id=data.id;
        if(!validId(id)) throw new Error('Invalid project ID.');
        if(url.pathname==='/v1/access/status') {
          const protectedProject=Boolean(await access.record(id));
          let authorized=!protectedProject;try{await access.authorize(id,session);authorized=true;}catch{}
          return json(res,200,{protected:protectedProject,authorized});
        }
        if(url.pathname==='/v1/access/create' || url.pathname==='/v1/access/protect') {
          if(url.pathname.endsWith('/protect')) access.checkWrite(id,lease);
          const result=await access.create(id,data.password,url.pathname.endsWith('/protect'));
          if(url.pathname.endsWith('/protect')) {
            try {await isolateLegacyMemory(id);}
            catch(e) {result.warning='Legacy shared memory could not be isolated: '+e.message;}
          }
          return json(res,200,result);
        }
        if(url.pathname==='/v1/access/unlock') return json(res,200,await access.unlock(id,data.password));
        const key=await projectAccess(id);
        if(url.pathname==='/v1/access/lock') {
          if(access.active(id) || access.reservations.has(id)) throw Object.assign(new Error('Pause the running project before locking it.'),{status:409});
          access.lock(id,session);return json(res,200,{ok:true});
        }
        if(url.pathname==='/v1/access/lease') {
          reserve(id);let slot;
          try {
            const link=await drive.linked(id);
            if(link) {
              if(!key) throw new Error('Unlock the Drive-linked project first.');
              if(remoteLeases.has(id)) throw new Error('A previous Drive sync needs attention. Use Sync now first.');
              try {slot=await drive.acquire(link.folder,'Story Studio '+deviceId);}
              catch(e) {
                if(!data.allowOffline || !(e instanceof TypeError || e.status>=500)) throw e;
              }
              if(slot) {
                await drive.refresh(id,key);
                remoteLeases.set(id,slot);
              } else {
                autoKeys.set(id,{key,until:Date.now()+12*3600000});dirty.add(id);
              }
            }
            access.reservations.delete(id);
            return json(res,200,{lease:access.acquire(id,'Story Studio '+deviceId),offline:Boolean(link && !slot)});
          } catch(e) {
            if(slot) await drive.release(slot).catch(()=>{});
            throw e;
          } finally {access.reservations.delete(id);}
        }
        if(url.pathname==='/v1/access/renew') {
          access.renew(id,lease);
          const active=access.active(id),slot=remoteLeases.get(id),link=slot?await drive.linked(id):null;
          const pauseRequested=Boolean(active?.pauseRequested || (slot && link && await drive.pauseRequested(link.folder,slot)));
          return json(res,200,{ok:true,pauseRequested,stopRequested:Boolean(active?.stopRequested)});
        }
        if(url.pathname==='/v1/access/keepalive') {
          access.renew(id,lease);return json(res,200,{ok:true});
        }
        if(url.pathname==='/v1/access/release') {
          access.beginRelease(id,lease);
          if(access.reservations.has(id)) throw Object.assign(new Error('Project sync is already in progress.'),{status:409});
          access.reservations.add(id);
          const slot=remoteLeases.get(id);
          try {
            // Rendering may outlive a paused panel. Finish it before publishing or unlocking.
            await Promise.all([...jobs.values()].filter(j=>j.project===id && j.status==='running').map(j=>jobTasks.get(j.id)));
            if(slot) {
              await drive.sync(id,key,true);await drive.release(slot);remoteLeases.delete(id);dirty.delete(id);syncErrors.delete(id);
            }
          } catch(e) {if(key) {autoKeys.set(id,{key,until:Date.now()+12*3600000});dirty.add(id);}syncErrors.set(id,e.message);throw e;}
          finally {access.release(id,lease);access.reservations.delete(id);}
          return json(res,200,{ok:true});
        }
        if(url.pathname==='/v1/access/monitor') {
          const active=access.active(id);
          if(active) return json(res,200,{active:true,owner:active.owner,expires:active.expires,remote:false});
          const link=await drive.linked(id),lock=link?await drive.lockStatus(link.folder):null;
          return json(res,200,{active:Boolean(lock),owner:lock?.owner || null,remote:Boolean(lock),since:lock?.at || null});
        }
        if(url.pathname==='/v1/access/takeover') {
          const active=access.active(id);
          if(active && !data.force) {
            active.stopRequested=true;return json(res,200,{ready:false,waiting:true,owner:active.owner});
          }
          if(data.force && data.confirm!==id) throw new Error('Confirm the project ID before force releasing.');
          if(access.reservations.has(id)) return json(res,200,{ready:false,waiting:true});
          access.reservations.add(id);
          try {
            // Revoke the old token before any further writes can occur.
            if(active) access.release(id,active.token);
            await Promise.allSettled([...(projectWrites.get(id) || [])]);
            await Promise.all([...jobs.values()].filter(j=>j.project===id && j.status==='running').map(j=>jobTasks.get(j.id)));
            const slot=remoteLeases.get(id);
            if(slot) {
              await drive.sync(id,key,true);await drive.release(slot);remoteLeases.delete(id);
              dirty.delete(id);syncErrors.delete(id);
            }
            return json(res,200,{ready:true});
          } finally {access.reservations.delete(id);}
        }
        if(url.pathname==='/v1/access/pause') {
          const active=access.active(id);
          if(active) {active.pauseRequested=true;return json(res,200,{requested:true,owner:active.owner});}
          const link=await drive.linked(id);
          return json(res,200,link?await drive.requestPause(link.folder):{requested:false});
        }
      }
      if(url.pathname==='/v1/health' && req.method==='GET') {
        let ffmpeg=true;try{await run('ffmpeg',['-version'],root);await run('ffprobe',['-version'],root);}catch{ffmpeg=false;}
        return json(res,200,{ok:true,ffmpeg,elevenLabsApi:Boolean(process.env.ELEVENLABS_API_KEY),claudeApi:Boolean(process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_MODEL)});
      }
      if(url.pathname==='/v1/projects' && req.method==='GET') {
        const entries=await fs.readdir(path.join(root,'projects'),{withFileTypes:true});
        return json(res,200,entries.filter(e=>e.isDirectory() && validId(e.name)).map(e=>e.name));
      }
      if(url.pathname==='/v1/list' && req.method==='GET') {
        const prefix=url.searchParams.get('prefix'),out=[];
        const project=/^projects\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,79})(?:\/|$)/.exec(prefix || '');
        if(project) await projectAccess(project[1]);
        if((prefix || '').startsWith('config')) throw new Error('Protected directory.');
        const dir=/^projects\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(prefix || '') ?
          path.join(root,...prefix.split('/')) : safeFile(prefix);
        await listDir(dir,prefix,out);return json(res,200,out);
      }
      if(url.pathname.startsWith('/v1/file/')) {
        const relative=decodeURIComponent(url.pathname.slice(9)), file=safeFile(relative);
        if(relative.startsWith('config/')) throw new Error('Protected file.');
        const project=/^projects\/([^/]+)\//.exec(relative);
        if(project) await projectAccess(project[1],req.method==='PUT');
        if(req.method==='PUT') {
          const data=await body(req);
          if(project) await writeProject(project[1],lease,file,data);else await atomic(file,data);
          return json(res,200,{size:data.length,sha256:crypto.createHash('sha256').update(data).digest('hex')});
        }
        if(req.method==='GET' || req.method==='HEAD') {
          const stat=await fs.stat(file);
          if(!stat.isFile()) throw Object.assign(new Error('File not found.'),{code:'ENOENT'});
          res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':stat.size,'Cache-Control':'no-store'});
          if(req.method==='HEAD') return res.end();
          const stream=require('node:fs').createReadStream(file);
          stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());
          return stream.pipe(res);
        }
      }
      if(url.pathname==='/v1/import-download' && req.method==='POST') {
        const {project,base,source}=await readJson(req);
        await projectAccess(project,true);
        if(!validId(project) || !validId(base) || typeof source!=='string' || !path.isAbsolute(source))
          throw new Error('Invalid download import.');
        const downloads=await fs.realpath(path.join(os.homedir(),'Downloads'));
        const real=await fs.realpath(source);
        const rel=path.relative(downloads,real);
        if(!rel || rel.startsWith('..'+path.sep) || rel==='..' || path.isAbsolute(rel))
          throw new Error('Download must be inside the local Downloads folder.');
        const ext=path.extname(real).toLowerCase();
        if(!['.mp3','.wav','.m4a','.ogg','.webm'].includes(ext)) throw new Error('Unsupported audio download.');
        const stat=await fs.stat(real);
        if(!stat.isFile() || !stat.size || stat.size>256*1024*1024) throw new Error('Invalid audio download size.');
        const file='audio/'+base+ext;
        const target=safeFile('projects/'+project+'/'+file);
        await writeProject(project,lease,target,await fs.readFile(real));
        const info=await probe(target);
        if(!info.streams.includes('audio')) throw new Error('Downloaded file has no audio stream.');
        return json(res,200,{file,...info});
      }
      if(url.pathname==='/v1/normalize-audio' && req.method==='POST') {
        const {project,file}=await readJson(req);
        await projectAccess(project,true);
        if(!validId(project) || typeof file!=='string' || !/^audio\/[a-zA-Z0-9_-]+\.(mp3|wav|m4a|ogg|webm)$/i.test(file))
          throw new Error('Invalid audio file.');
        const input=safeFile('projects/'+project+'/'+file);
        const output=file.replace(/\.(mp3|wav|m4a|ogg|webm)$/i,'.wav');
        const target=safeFile('projects/'+project+'/'+output);
        if(input!==target) {
          const tmp=target+'.'+crypto.randomBytes(8).toString('hex')+'.tmp.wav';
          await run('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-y','-i',input,'-vn','-ar','48000','-ac','2','-c:a','pcm_s16le',tmp],root);
          try {await writeProject(project,lease,target,await fs.readFile(tmp));}
          finally {await fs.rm(tmp,{force:true});}
        }
        return json(res,200,{file:output,...await probe(target)});
      }
      if(url.pathname==='/v1/probe' && req.method==='POST') {
        const {project,file}=await readJson(req);
        await projectAccess(project);
        if(!validId(project)) throw new Error('Invalid project.');
        return json(res,200,await probe(safeFile('projects/'+project+'/'+file)));
      }
      if(url.pathname==='/v1/claude' && req.method==='POST') {
        const data=await readJson(req);
        await projectAccess(data.project,true);
        if(!process.env.ANTHROPIC_API_KEY || !process.env.ANTHROPIC_MODEL) throw new Error('Configure ANTHROPIC_API_KEY and ANTHROPIC_MODEL.');
        if(typeof data.prompt!=='string' || !data.prompt.length) throw new Error('Invalid prompt.');
        const response=await fetch('https://api.anthropic.com/v1/messages',{
          method:'POST',headers:{'x-api-key':process.env.ANTHROPIC_API_KEY,'anthropic-version':'2023-06-01','Content-Type':'application/json'},
          body:JSON.stringify({model:process.env.ANTHROPIC_MODEL,max_tokens:Math.min(32000,Math.max(1024,Number(data.maxTokens)||16000)),messages:[{role:'user',content:data.prompt}]})
        });
        if(!response.ok) return json(res,response.status,{error:'Claude request failed ('+response.status+').',retryAfter:response.headers.get('retry-after')});
        const result=await response.json();
        if(result.stop_reason==='max_tokens') throw new Error('Claude output was truncated. Increase max tokens or shorten the story.');
        const text=(result.content || []).filter(c=>c.type==='text').map(c=>c.text).join('\n');
        if(data.project && validId(data.project) && ['story','scenes','visuals'].includes(data.task))
          await writeProject(data.project,lease,safeFile('projects/'+data.project+'/assets/'+data.task+'-response.txt'),text);
        return json(res,200,{text});
      }
      if(url.pathname==='/v1/tts' && req.method==='POST') {
        const data=await readJson(req), key=process.env.ELEVENLABS_API_KEY;
        await projectAccess(data.project,true);
        if(!key) throw new Error('Set ELEVENLABS_API_KEY and restart the companion.');
        if(!/^[a-zA-Z0-9]{1,80}$/.test(data.voiceId) || typeof data.text!=='string' || !data.text.length || data.text.length>5000)
          throw new Error('Invalid voice or text.');
        const response=await fetch('https://api.elevenlabs.io/v1/text-to-speech/'+data.voiceId+'/with-timestamps',{
          method:'POST',headers:{'xi-api-key':key,'Content-Type':'application/json'},
          body:JSON.stringify({text:data.text,model_id:data.modelId || 'eleven_multilingual_v2',voice_settings:data.settings || {}})
        });
        if(!response.ok) return json(res,response.status,{error:'ElevenLabs request failed ('+response.status+').',retryAfter:response.headers.get('retry-after')});
        const result=await response.json();
        if(data.project && validId(data.project) && validId(data.chunkId) && result.audio_base64) {
          await writeProject(data.project,lease,safeFile('projects/'+data.project+'/audio/'+data.chunkId+'.mp3'),Buffer.from(result.audio_base64,'base64'));
          if(result.alignment) await writeProject(data.project,lease,safeFile('projects/'+data.project+'/subtitles/'+data.chunkId+'-alignment.json'),JSON.stringify(result.alignment));
        }
        return json(res,200,result);
      }
      if(url.pathname==='/v1/render' && req.method==='POST') {
        const spec=await readJson(req);
        await projectAccess(spec.project,true);
        if(!validId(spec.project)) throw new Error('Invalid project.');
        const job={id:crypto.randomBytes(8).toString('hex'),project:spec.project,status:'running',progress:0};
        jobs.set(job.id,job);
        const task=renderProject(spec.project,spec,job).then(async result=>{
          await atomic(safeFile('projects/'+spec.project+'/assets/render-receipt.json'),JSON.stringify({job:job.id,result}));
          return Object.assign(job,{status:'complete',result});
        })
          .catch(e=>Object.assign(job,{status:'failed',error:e.message})).finally(()=>jobTasks.delete(job.id));
        jobTasks.set(job.id,task);
        return json(res,202,job);
      }
      if(url.pathname.startsWith('/v1/jobs/') && req.method==='GET') {
        const job=jobs.get(url.pathname.slice(9));if(job) await projectAccess(job.project);
        return json(res,job?200:404,job || {error:'Unknown job.'});
      }
      return json(res,404,{error:'Not found.'});
    } catch(e) {return json(res,e.status || (e.code==='ENOENT'?404:400),{error:e.message});}
  });
  server.listen(port,'127.0.0.1',()=>console.log('Flow companion listening on 127.0.0.1:'+port+'\nStorage: '+root+'\nPairing token: '+token));
}
if(require.main===module) init().catch(e=>{console.error(e);process.exitCode=1;});
module.exports={validId};
