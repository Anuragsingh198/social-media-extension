// Authenticated local companion connection. No credentials are sent to websites.
globalThis.Companion = (() => {
  const base='http://127.0.0.1:8765';
  async function request(route,options={}) {
    const {companionToken}=await chrome.storage.local.get('companionToken');
    if(!companionToken) throw new Error('Enter the local companion pairing token in Story Studio.');
    const response=await fetch(base+route,{...options,headers:{...options.headers,'X-Flow-Token':companionToken}});
    if(!response.ok) {
      let detail={};try {detail=await response.json();} catch {}
      const e=new Error(detail.error || 'Companion request failed ('+response.status+').');
      e.status=response.status;e.retryAfter=detail.retryAfter;throw e;
    }
    return response;
  }
  const json=async(route,options)=> (await request(route,options)).json();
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
  return {request,json,post,put,exists,
    get:async relative=>(await request(file(relative))).blob(),
    text:async relative=>(await request(file(relative))).text(),
    write:async(relative,text,type='text/plain')=>put(relative,new Blob([text],{type})),
    list:async prefix=>json('/v1/list?prefix='+encodeURIComponent(prefix))};
})();
