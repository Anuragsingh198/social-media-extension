// Download generated Flow media in the extension context; references stay device-local.
globalThis.FlowDownloads=(()=>{
  const sites=new Set(['labs.google','flow.google','flow.google.com']);
  function allowed(raw){try{const u=new URL(raw);return u.protocol==='https:'&&(sites.has(u.hostname)||u.hostname==='storage.googleapis.com'||u.hostname.endsWith('.googleusercontent.com'));}catch{return false;}}
  const validEditPath=value=>typeof value==='string' && /^\/(?:fx\/tools\/flow\/)?project\/[a-zA-Z0-9_-]+\/edit\/[a-zA-Z0-9_-]+$/.test(value);
  function validate(item){if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(item.projectId||'')||!['image','video'].includes(item.kind)||!new RegExp('^'+(item.kind==='video'?'videos':'images')+'/[a-zA-Z0-9_-]+$').test(item.outputPath||''))throw new Error('Invalid Flow download target.');}
  function create({store,companion,fetchMedia=fetch,nativeRecover=null,pageRecover=null}){
    async function remember(item){validate(item);if(item.editPath && !validEditPath(item.editPath))throw new Error('Invalid saved Flow editor identity.');if(!allowed(item.url)&&!/^blob:https:\/\/(labs\.google|flow\.google|flow\.google\.com)\//.test(item.url||''))throw new Error('Unsupported Flow media URL. Use the matching clip’s Download control and import it in Recovery.');
      const project='recovery:'+item.projectId;
      const previous=(await store.list(project)).find(v=>v.index===item.outputPath&&v.kind===item.kind);
      if(previous?.editPath && item.editPath && previous.editPath!==item.editPath)throw new Error('Conflicting Flow clip identities. Existing recovery receipt was retained.');
      if(previous?.blob) return; // Preserve downloaded bytes even if a later callback repeats.
      await store.put({...previous,project,index:item.outputPath,kind:item.kind,remoteUrl:item.url,created:previous?.created || Date.now(),
        prompt:item.prompt || previous?.prompt || null,tabId:item.tabId ?? previous?.tabId ?? null,editPath:item.editPath || previous?.editPath || null});
    }
    async function stage(item,blob){validate(item);
      if(!blob.size||blob.size>256*1024*1024)throw new Error('Flow media is empty or exceeds the 256 MiB download limit.');
      const bytes=new Uint8Array(await blob.slice(0,16).arrayBuffer());
      const text=String.fromCharCode(...bytes);
      let type=blob.type.split(';')[0].toLowerCase();
      if(item.kind==='video'){
        type=text.slice(4,8)==='ftyp'?'video/mp4':bytes[0]===0x1a&&bytes[1]===0x45&&bytes[2]===0xdf&&bytes[3]===0xa3?'video/webm':type;
        if(!type.startsWith('video/'))throw new Error('Flow returned a page instead of a video. Open the correct clip and import its downloaded file.');
      }else{
        type=bytes[0]===0x89&&text.slice(1,4)==='PNG'?'image/png':bytes[0]===0xff&&bytes[1]===0xd8?'image/jpeg':text.startsWith('RIFF')&&text.slice(8,12)==='WEBP'?'image/webp':type;
        if(!['image/png','image/jpeg','image/webp'].includes(type))throw new Error('Flow returned an unsupported image.');
      }
      const ext=type==='video/webm'?'webm':type==='video/quicktime'?'mov':item.kind==='video'?'mp4':type==='image/jpeg'?'jpg':type==='image/webp'?'webp':'png';
      const localPath='projects/'+item.projectId+'/'+item.outputPath+'.'+ext;
      await store.put({project:'recovery:'+item.projectId,index:item.outputPath,kind:item.kind,localPath,blob:blob.slice(0,blob.size,type)});
      return localPath;
    }
    async function upload(item){const project='recovery:'+item.projectId,asset=(await store.list(project)).find(v=>v.index===item.outputPath&&v.kind===item.kind);
      if(!asset?.blob)throw new Error('No downloaded bytes are staged yet.');
      try{await companion.put(asset.localPath,asset.blob);}catch(e){throw new Error('Generated '+item.kind+' is saved in this profile, but the companion upload failed. Reconnect the companion and resume. '+e.message);}
      await store.remove(project,item.kind,item.outputPath);return asset.localPath;
    }
    async function download(item){validate(item);if(!allowed(item.url))throw new Error('This Flow URL requires the page reader or manual import.');
      let response;
      try{response=await fetchMedia(item.url,{credentials:'include',signal:AbortSignal.timeout(120000)});}catch{throw new Error('Flow’s generated media could not be fetched. The output reference is retained; retry through Flow’s Download control.');}
      if(!response.ok||response.url&&!allowed(response.url))throw new Error('Flow media download failed (HTTP '+response.status+'). Open the correct generated clip and import its download.');
      let blob;try{blob=await response.blob();}catch{throw new Error('Flow’s video/image transfer was interrupted while reading its bytes. The output reference is retained; retry its original-size download.');}
      await stage(item,blob);return upload(item);
    }
    async function recover(item){validate(item);const asset=(await store.list('recovery:'+item.projectId)).find(v=>v.index===item.outputPath&&v.kind===item.kind);
      if(!asset){
        if(item.kind==='video'&&item.prompt&&pageRecover)return pageRecover(item,{prompt:item.prompt});
        return null;
      }
      if(asset.blob)return upload(item);
      if(asset.nativeCapture&&nativeRecover)return nativeRecover(item);
      if(asset.kind==='video' && (asset.prompt || item.prompt) && pageRecover)return pageRecover(item,{...asset,prompt:asset.prompt || item.prompt});
      if(!allowed(asset.remoteUrl))throw new Error('The generated output needs its original Flow tab. Download the correct clip and import it in Recovery; do not regenerate it.');
      return download({...item,url:asset.remoteUrl});
    }
    return {remember,stage,upload,download,recover};
  }
  return {allowed,validEditPath,create};
})();
if(typeof module!=='undefined')module.exports=globalThis.FlowDownloads;
