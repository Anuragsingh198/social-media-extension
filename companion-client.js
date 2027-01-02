// Authenticated local companion connection. No credentials are sent to websites.
globalThis.Companion = (() => {
  const base='http://127.0.0.1:8765';
  const panelLeases=new Map();
  const isPanel=typeof document!=='undefined';
  async function sessionData() {
    return chrome.storage.session.get(['projectAccessSessions','projectLeases']);
  }
  async function setEntry(key,id,value) {
    const data=await chrome.storage.session.get(key), map=data[key] || {};
    if(value) map[id]=value;else delete map[id];
    await chrome.storage.session.set({[key]:map});
  }
  async function request(route,options={}) {
    const {companionToken}=await chrome.storage.local.get('companionToken');
    if(!companionToken) throw new Error('Enter the local companion pairing token in Story Studio.');
    const url=new URL(route,base), relative=decodeURIComponent(url.pathname), prefix=url.searchParams.get('prefix') || '';
    let project=options.project || /^\/v1\/file\/projects\/([^/]+)\//.exec(relative)?.[1] || /^projects\/([^/]+)(?:\/|$)/.exec(prefix)?.[1];
    if(!project && options.body && typeof options.body==='string') {
      try {const data=JSON.parse(options.body);project=data.project || (/^\/v1\/(access|cloud)\//.test(relative)?data.id:null);} catch {}
    }
    const {project:ignored,...fetchOptions}=options;
    const {projectAccessSessions={},projectLeases={}}=await sessionData();
    // Each panel sends only its own lease. The worker uses the shared copy to save Flow outputs.
    const projectLease=isPanel?panelLeases.get(project):projectLeases[project];
    const timeout=/^\/v1\/(?:claude|tts)$/.test(route)?660000:options.method==='PUT' || route.includes('/storage/cloud-file')?120000:45000;
    const signal=options.signal || (typeof AbortSignal!=='undefined'?AbortSignal.timeout(timeout):undefined);
    let response;
    try {response=await fetch(base+route,{...fetchOptions,signal,headers:{...options.headers,'X-Flow-Token':companionToken,
      ...(projectAccessSessions[project]?{'X-Project-Session':projectAccessSessions[project]}:{}),
      ...(projectLease?{'X-Project-Lease':projectLease}:{})}});}
    catch(error) {if(['TimeoutError','AbortError'].includes(error?.name))throw new Error('The companion request timed out. Resume to verify its saved receipt; do not regenerate an uncertain task.');throw new Error('Local companion could not be reached. Check that it is running, reconnect, and resume. Generated media staged in this profile is retained.');}
    if(response.headers.get('X-Flow-Studio-Protocol')!=='4')
      throw new Error('The running companion is outdated. Pause the project, restart the companion, then reconnect.');
    if(!response.ok) {
      let detail={};try {detail=await response.json();} catch {}
      const e=new Error(detail.error || 'Companion request failed ('+response.status+').');
      e.status=response.status;e.retryAfter=detail.retryAfter;throw e;
    }
    return response;
  }
  const readBody=async(response,kind)=>{try{return await response[kind]();}catch{throw new Error('The local companion response ended before it could be read. Reconnect and resume to verify the saved task; do not reset or regenerate it automatically.');}};
  const json=async(route,options)=> {
    const result=await readBody(await request(route,options),'json');
    if(result.cloudJob) {
      const until=Date.now()+1800000;
      for(;;) {
        if(Date.now()>until)throw new Error('Cloud synchronization is still pending. Its durable job is retained; check cloud status before resuming generation.');
        const job=await readBody(await request('/v1/cloud/jobs/'+encodeURIComponent(result.cloudJob),{project:result.cloudProject}),'json');
        if(job.status==='complete') break;
        if(['failed','interrupted'].includes(job.status)) {
          const error=new Error(job.error || 'Cloud checkpoint could not be confirmed. Local files are retained.');
          error.status=job.errorStatus || 503;throw error;
        }
        await new Promise(resolve=>setTimeout(resolve,1000));
      }
    }
    return result;
  };
  const post=(route,data)=>json(route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const file=relative=>'/v1/file/'+relative.split('/').map(encodeURIComponent).join('/');
  async function put(relative,blob) {
    const result=await json(file(relative),{method:'PUT',body:blob});
    if(result.size!==blob.size) throw new Error('File size verification failed: '+relative);
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
    if(hash!==result.sha256) throw new Error('File checksum verification failed: '+relative);
    return result;
  }
  async function exists(relative) {
    try {await request(file(relative),{method:'HEAD'});return true;} catch(e){if(e.status===404)return false;throw e;}
  }
  async function setLease(id,token) {
    if(token) {panelLeases.set(id,token);await setEntry('projectLeases',id,token);return;}
    const previous=panelLeases.get(id);panelLeases.delete(id);
    const {projectLeases={}}=await chrome.storage.session.get('projectLeases');
    if(previous && projectLeases[id]===previous) await setEntry('projectLeases',id,null);
  }
  return {request,json,post,put,exists,
    setSession:(id,token)=>setEntry('projectAccessSessions',id,token),
    setLease,
    get:async relative=>readBody(await request(file(relative)),'blob'),
    text:async relative=>readBody(await request(file(relative)),'text'),
    write:async(relative,text,type='text/plain')=>put(relative,new Blob([text],{type})),
    list:async prefix=>json('/v1/list?prefix='+encodeURIComponent(prefix))};
})();
