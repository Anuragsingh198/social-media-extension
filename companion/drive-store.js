// Optional Google Drive storage. Tokens and links stay outside project exports.
const crypto=require('node:crypto'), fs=require('node:fs/promises'), path=require('node:path'), http=require('node:http');
const {failure,validId,derive}=require('./project-access');
const random=()=>crypto.randomBytes(32).toString('base64url');
function seal(key,bytes,aad) {
  const iv=crypto.randomBytes(12), cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(aad));
  return Buffer.concat([iv,cipher.update(bytes),cipher.final(),cipher.getAuthTag()]);
}
function open(key,bytes,aad) {
  if(bytes.length<28) throw failure('Invalid encrypted backup.');
  const decipher=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
  decipher.setAAD(Buffer.from(aad));decipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]);
}
const cloudKey=key=>Buffer.from(crypto.hkdfSync('sha256',key,Buffer.alloc(0),Buffer.from('flow-studio-drive-v1'),32));
const validDriveId=id=>typeof id==='string' && /^[A-Za-z0-9_-]{10,200}$/.test(id);
async function atomic(file,data) {
  await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
  const tmp=file+'.'+random()+'.tmp';await fs.writeFile(tmp,data,{mode:0o600});await fs.rename(tmp,file);
}
function createDrive(root,access) {
  const dir=path.join(root,'config','drive'), vault=path.join(dir,'tokens.enc'), linksFile=path.join(dir,'links.json');
  const clientId=process.env.GOOGLE_DRIVE_CLIENT_ID, secret=process.env.GOOGLE_DRIVE_CLIENT_SECRET;
  const scope=process.env.GOOGLE_DRIVE_SCOPE==='full'?'https://www.googleapis.com/auth/drive':'https://www.googleapis.com/auth/drive.file';
  const vaultSecret=process.env.FLOW_STUDIO_VAULT_KEY;
  const configured=Boolean(clientId && secret && vaultSecret && vaultSecret.length>=32);
  const vaultKey=()=>crypto.createHash('sha256').update('flow-studio-vault-v1\0'+vaultSecret).digest();
  let cached=null, accessToken=null, tokenUntil=0, oauthPending=false;
  const inFlight=new Set();
  async function links() {try{return JSON.parse(await fs.readFile(linksFile,'utf8'));}catch(e){if(e.code==='ENOENT')return {};throw e;}}
  async function saveLink(id,link) {const all=await links();all[id]=link;await atomic(linksFile,JSON.stringify(all));}
  async function tokens() {
    if(!configured) throw failure('Configure the Google desktop OAuth client and vault key first.');
    if(cached) return cached;
    try {
      cached=JSON.parse(open(vaultKey(),await fs.readFile(vault),'oauth-v1'));
      if(cached.scope!==scope) {cached=null;throw failure('Drive scope changed. Reconnect Drive.');}
      return cached;
    }
    catch(e){if(e.status) throw e;if(e.code==='ENOENT') throw failure('Connect Google Drive first.');throw failure('Could not unlock the local Drive token vault.');}
  }
  async function tokenRequest(params) {
    const res=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({...params,client_id:clientId,client_secret:secret})});
    if(!res.ok) throw failure('Google OAuth failed ('+res.status+'). Reconnect Drive.');return res.json();
  }
  async function token() {
    const saved=await tokens();
    if(accessToken && Date.now()<tokenUntil) return accessToken;
    const result=await tokenRequest({grant_type:'refresh_token',refresh_token:saved.refresh_token});
    accessToken=result.access_token;tokenUntil=Date.now()+Math.max(0,(result.expires_in-60)*1000);return accessToken;
  }
  async function authorize() {
    if(!configured) throw failure('Set GOOGLE_DRIVE_CLIENT_ID, GOOGLE_DRIVE_CLIENT_SECRET and FLOW_STUDIO_VAULT_KEY.');
    if(oauthPending) throw failure('A Google sign-in is already pending.');
    oauthPending=true;
    const state=random(), verifier=random(), challenge=crypto.createHash('sha256').update(verifier).digest('base64url');
    let timer,server;
    const close=()=>{clearTimeout(timer);oauthPending=false;server?.close();};
    server=http.createServer(async(req,res)=>{
      const u=new URL(req.url,'http://127.0.0.1');
      if(u.pathname!=='/oauth/callback' || u.searchParams.get('state')!==state) {res.writeHead(400);return res.end('Invalid request.');}
      try {
        const code=u.searchParams.get('code');if(!code) throw new Error('Authorization declined.');
        const redirect='http://127.0.0.1:'+server.address().port+'/oauth/callback';
        const result=await tokenRequest({grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:redirect});
        if(!result.refresh_token) throw new Error('No refresh token returned. Revoke the previous grant and reconnect.');
        cached={refresh_token:result.refresh_token,scope};
        await atomic(vault,seal(vaultKey(),Buffer.from(JSON.stringify(cached)),'oauth-v1'));
        accessToken=result.access_token;tokenUntil=Date.now()+Math.max(0,(result.expires_in-60)*1000);
        res.end('Drive connected. You can close this tab.');
      } catch(e) {res.writeHead(400);res.end('Drive connection failed. Return to Story Studio.');}
      finally {close();}
    });
    try {await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});}
    catch(e){close();throw e;}
    timer=setTimeout(close,300000);timer.unref();
    const redirect='http://127.0.0.1:'+server.address().port+'/oauth/callback';
    const params=new URLSearchParams({client_id:clientId,redirect_uri:redirect,response_type:'code',
      scope,access_type:'offline',prompt:'consent',state,
      code_challenge:challenge,code_challenge_method:'S256'});
    return {url:'https://accounts.google.com/o/oauth2/v2/auth?'+params};
  }
  async function api(url,options={}) {
    const res=await fetch(url,{...options,headers:{...options.headers,Authorization:'Bearer '+await token()}});
    if(!res.ok) throw failure('Google Drive request failed ('+res.status+').',res.status);
    return res;
  }
  const base='https://www.googleapis.com/drive/v3/files';
  async function list(folder) {
    if(!validDriveId(folder)) throw failure('Invalid Drive folder ID.');
    const files=[];let pageToken='';
    do {
      const q=new URLSearchParams({q:"'"+folder+"' in parents and trashed = false",fields:'nextPageToken,files(id,name,appProperties)',
        pageSize:'1000',supportsAllDrives:'true',includeItemsFromAllDrives:'true',...(pageToken?{pageToken}:{})});
      const data=await (await api(base+'?'+q)).json();files.push(...(data.files || []));pageToken=data.nextPageToken;
    } while(pageToken);
    return files;
  }
  async function read(id) {
    if(!validDriveId(id)) throw failure('Invalid Drive file ID.');
    return Buffer.from(await (await api(base+'/'+id+'?alt=media&supportsAllDrives=true')).arrayBuffer());
  }
  async function createMeta(meta) {
    return (await api(base+'?supportsAllDrives=true&fields=id',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(meta)})).json();
  }
  async function upload(meta,bytes) {
    const res=await api('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id',
      {method:'POST',headers:{'Content-Type':'application/json','X-Upload-Content-Type':'application/octet-stream','X-Upload-Content-Length':String(bytes.length)},body:JSON.stringify(meta)});
    const location=res.headers.get('location');
    if(!location || !/^https:\/\/(?:[a-z0-9-]+\.)*googleapis\.com\//i.test(location)) throw failure('Invalid Drive upload URL.');
    return (await api(location,{method:'PUT',headers:{'Content-Type':'application/octet-stream'},body:bytes})).json();
  }
  async function update(id,bytes) {
    return api('https://www.googleapis.com/upload/drive/v3/files/'+id+'?uploadType=media&supportsAllDrives=true',
      {method:'PATCH',headers:{'Content-Type':'application/octet-stream'},body:bytes});
  }
  async function nextId() {
    const data=await (await api(base+'/generateIds?count=1&space=drive')).json();return data.ids[0];
  }
  async function header(folder) {
    const h=(await list(folder)).filter(f=>f.appProperties?.flowType==='header');
    if(h.length!==1) throw failure('Drive folder is missing a unique Flow Studio header.');
    return JSON.parse((await read(h[0].id)).toString());
  }
  async function createFolder(id,record) {
    const folder=await createMeta({name:'Flow Studio '+id,mimeType:'application/vnd.google-apps.folder'});
    const lockId=await nextId();
    await upload({name:'flow-studio.json',parents:[folder.id],appProperties:{flowType:'header'}},
      Buffer.from(JSON.stringify({version:1,id,salt:record.salt,lockId})));
    return folder.id;
  }
  async function acquire(folder,owner) {
    const h=await header(folder);let id=h.lockId;
    for(let n=0;n<1000;n++) {
      if(!validDriveId(id)) throw failure('Invalid Drive lock slot.');
      try {
        await upload({id,name:'flow-lock',parents:[folder],appProperties:{flowType:'lock'}},
          Buffer.from(JSON.stringify({state:'held',owner,at:new Date().toISOString()})));
        return id;
      } catch(e) {if(e.status!==409) throw e;}
      const slot=JSON.parse((await read(id)).toString());
      if(slot.state!=='released') throw failure('Drive project is locked by '+(slot.owner || 'another device')+'.',409);
      id=slot.next;
    }
    throw failure('Drive lock history needs maintenance.');
  }
  async function release(id) {
    const next=await nextId();await update(id,Buffer.from(JSON.stringify({state:'released',next})));
  }
  function heads(files) {
    const snapshots=files.filter(f=>f.appProperties?.flowType==='snapshot');
    const parents=new Set(snapshots.map(f=>f.appProperties.parent));
    return snapshots.filter(f=>!parents.has(f.appProperties.revision));
  }
  async function inventory(id) {
    const entries=[];const start=path.join(root,'projects',id);
    async function walk(dir,prefix='') {
      for(const entry of await fs.readdir(dir,{withFileTypes:true})) {
        if(entry.isSymbolicLink() || entry.name.endsWith('.tmp') || entry.name.startsWith('work-')) continue;
        const rel=prefix?prefix+'/'+entry.name:entry.name, full=path.join(dir,entry.name);
        if(entry.isDirectory()) await walk(full,rel);
        else if(entry.isFile()) {
          const stat=await fs.stat(full);if(stat.size>256*1024*1024) throw failure('Drive backup file exceeds 256 MiB: '+rel);
          const bytes=await fs.readFile(full),hash=crypto.createHash('sha256').update(bytes).digest('hex');
          entries.push({path:rel,hash});
        }
      }
    }
    await walk(start);return entries.sort((a,b)=>a.path.localeCompare(b.path));
  }
  const digest=entries=>crypto.createHash('sha256').update(JSON.stringify(entries.map(({path,hash})=>({path,hash})))).digest('hex');
  async function sync(id,key,lockHeld=false) {
    if(inFlight.has(id)) throw failure('Drive sync already running.',409);
    const link=(await links())[id];if(!link) return {linked:false};
    if(!key) throw failure('Unlock the project before syncing.',403);
    inFlight.add(id);let lock;
    try {
      if(!lockHeld) lock=await acquire(link.folder,'Drive sync');
      const files=await list(link.folder), tips=heads(files);
      if(tips.length>1) throw failure('Drive has conflicting snapshots. No files were overwritten.',409);
      const remote=tips[0]?.appProperties.revision || null;
      if(remote!==link.base) throw failure('Drive changed on another device. Restore into a new local copy or resolve the conflict before syncing.',409);
      const entries=await inventory(id), fingerprint=digest(entries);
      if(fingerprint===link.fingerprint) return {linked:true,unchanged:true};
      const ck=cloudKey(key), manifest=[];
      const byName=new Map(files.filter(f=>f.appProperties?.flowType==='blob').map(f=>[f.name,f.id]));
      for(const entry of entries) {
        const name='b-'+crypto.createHmac('sha256',ck).update(entry.hash).digest('hex');
        let blobId=byName.get(name);
        if(!blobId) {
          const bytes=await fs.readFile(path.join(root,'projects',id,...entry.path.split('/')));
          if(crypto.createHash('sha256').update(bytes).digest('hex')!==entry.hash) throw failure('Project changed during backup.',409);
          blobId=(await upload({name,parents:[link.folder],appProperties:{flowType:'blob'}},seal(ck,bytes,name))).id;
          byName.set(name,blobId);
        }
        manifest.push({...entry,blobId});
      }
      const revision=crypto.randomUUID(), snapshot={version:1,id,revision,parent:remote,entries:manifest};
      await upload({name:'snapshot-'+revision,parents:[link.folder],appProperties:{flowType:'snapshot',revision,parent:remote || 'root'}},
        seal(ck,Buffer.from(JSON.stringify(snapshot)),'snapshot:'+revision));
      await saveLink(id,{...link,base:revision,fingerprint});return {linked:true,revision,files:entries.length};
    } finally {inFlight.delete(id);if(lock) await release(lock);}
  }
  async function link(id,key,record) {
    if(!key || !record) throw failure('Protect and unlock the project first.');
    if((await links())[id]) throw failure('Project is already linked to Drive.',409);
    const folder=await createFolder(id,record);await saveLink(id,{folder,base:null,fingerprint:null});
    const result=await sync(id,key);return {...result,folder};
  }
  async function materialize(folder,h,key,staging) {
    const ck=cloudKey(key);
    const files=await list(folder), tips=heads(files);
    if(tips.length!==1) throw failure('Drive must have exactly one current snapshot.',409);
    const tip=tips[0], revision=tip.appProperties.revision;
    let snapshot;try {snapshot=JSON.parse(open(ck,await read(tip.id),'snapshot:'+revision).toString());}
    catch {throw failure('Incorrect password or damaged backup.',403);}
    if(snapshot.id!==h.id || !Array.isArray(snapshot.entries)) throw failure('Invalid snapshot.');
    for(const entry of snapshot.entries) {
      if(typeof entry.path!=='string' || entry.path.split('/').some(p=>!p || p==='.' || p==='..' || !/^[a-zA-Z0-9_. -]+$/.test(p)) ||
        !validDriveId(entry.blobId) || !/^[a-f0-9]{64}$/.test(entry.hash)) throw failure('Invalid snapshot entry.');
      const name='b-'+crypto.createHmac('sha256',ck).update(entry.hash).digest('hex');
      const bytes=open(ck,await read(entry.blobId),name);
      if(crypto.createHash('sha256').update(bytes).digest('hex')!==entry.hash) throw failure('Backup checksum mismatch.');
      await atomic(path.join(staging,...entry.path.split('/')),bytes);
    }
    return {revision,fingerprint:digest(snapshot.entries)};
  }
  async function restore(folder,password) {
    const h=await header(folder);if(!validId(h.id) || h.version!==1) throw failure('Invalid project backup.');
    const {key,verifier}=await derive(password,h.salt);
    const dest=path.join(root,'projects',h.id);
    try {await fs.stat(dest);throw failure('This project already exists locally. Restore on a device without that project to avoid overwriting changes.',409);}
    catch(e){if(e.code!=='ENOENT') throw e;}
    if(await access.record(h.id)) throw failure('A local password record already exists for this project.',409);
    const staging=path.join(root,'restore-'+random());await fs.mkdir(staging,{mode:0o700});
    try {
      const result=await materialize(folder,h,key,staging);
      await access.importRecord(h.id,{version:1,salt:h.salt,verifier});
      await fs.rename(staging,dest);
      await saveLink(h.id,{folder,base:result.revision,fingerprint:result.fingerprint});
      return {id:h.id};
    } finally {await fs.rm(staging,{recursive:true,force:true});}
  }
  async function refresh(id,key) {
    const link=(await links())[id];if(!link) return;
    const tips=heads(await list(link.folder));
    if(tips.length!==1) throw failure('Drive has missing or conflicting snapshots.',409);
    const remote=tips[0].appProperties.revision;if(remote===link.base) return;
    if(digest(await inventory(id))!==link.fingerprint)
      throw failure('Local and Drive copies both changed. Resolve the conflict before running.',409);
    const h=await header(link.folder);if(h.id!==id) throw failure('Drive project identity mismatch.');
    const staging=path.join(root,'restore-'+random()), backup=path.join(root,'backups',id+'-'+Date.now());
    await fs.mkdir(staging,{mode:0o700});
    try {
      const result=await materialize(link.folder,h,key,staging);
      await fs.mkdir(path.dirname(backup),{recursive:true,mode:0o700});
      await fs.rename(path.join(root,'projects',id),backup);
      try {await fs.rename(staging,path.join(root,'projects',id));}
      catch(e) {await fs.rename(backup,path.join(root,'projects',id));throw e;}
      await saveLink(id,{...link,base:result.revision,fingerprint:result.fingerprint});
    } finally {await fs.rm(staging,{recursive:true,force:true});}
  }
  async function recoverLock(folder) {
    const h=await header(folder);let id=h.lockId;
    for(let n=0;n<1000;n++) {
      if(!validDriveId(id)) throw failure('Invalid Drive lock slot.');
      let slot;try {slot=JSON.parse((await read(id)).toString());} catch(e) {if(e.status===404) return {released:false};throw e;}
      if(slot.state==='released') {id=slot.next;continue;}
      if(slot.state!=='held') throw failure('Invalid Drive lock state.');
      await release(id);return {released:true,owner:slot.owner};
    }
    throw failure('Drive lock history needs maintenance.');
  }
  async function lockStatus(folder) {
    const h=await header(folder);let id=h.lockId;
    for(let n=0;n<1000;n++) {
      if(!validDriveId(id)) throw failure('Invalid Drive lock slot.');
      let slot;try {slot=JSON.parse((await read(id)).toString());} catch(e) {if(e.status===404) return null;throw e;}
      if(slot.state==='released') {id=slot.next;continue;}
      if(slot.state!=='held') throw failure('Invalid Drive lock state.');
      return {id,owner:slot.owner,at:slot.at};
    }
    throw failure('Drive lock history needs maintenance.');
  }
  async function pauseRequested(folder,slot) {
    return (await list(folder)).some(f=>f.appProperties?.flowType==='pause' && f.appProperties.slot===slot);
  }
  async function requestPause(folder) {
    const lock=await lockStatus(folder);if(!lock) return {requested:false};
    if(!await pauseRequested(folder,lock.id))
      await createMeta({name:'flow-pause',parents:[folder],appProperties:{flowType:'pause',slot:lock.id}});
    return {requested:true,owner:lock.owner};
  }
  return {configured,authorize,links,link,sync,restore,refresh,acquire,release,recoverLock,lockStatus,pauseRequested,requestPause,
    status:async()=>({configured,connected:configured?Boolean(await tokens().catch(()=>null)):false}),
    linked:async id=>(await links())[id] || null};
}
module.exports={createDrive,seal,open,cloudKey,validDriveId};
