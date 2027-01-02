// Correlate only a download initiated for the known generated Flow output.
globalThis.FlowNativeDownloads=(()=>{
  function match(items,capture){
    const fromFlow=raw=>{try{const url=new URL(String(raw).replace(/^blob:/,''));return url.protocol==='https:'&&['labs.google','flow.google','flow.google.com'].includes(url.hostname);}catch{return false;}};
    const candidates=items.filter(item=>{
      const at=Date.parse(item.startTime||'');
      return !capture.baseline.includes(item.id)&&at>=capture.started-500&&at<=capture.started+120000&&(item.state!=='complete'||item.exists!==false)&&
        (item.mime?.startsWith('video/')||/\.(mp4|webm|mov)$/i.test(item.filename||''))&&
        (fromFlow(item.referrer)||fromFlow(item.url)||FlowDownloads.allowed(item.url)||FlowDownloads.allowed(item.finalUrl));
    });
    return {item:candidates.length===1?candidates[0]:null,ambiguous:candidates.length>1};
  }
  function create({downloads,store,companion,now=Date.now}){
    function validate(item){if(item.kind!=='video'||!/^videos\/[a-zA-Z0-9_-]+$/.test(item.outputPath||'')||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(item.projectId||''))throw new Error('Invalid Flow download capture.');}
    async function begin(item){validate(item);const project='recovery:'+item.projectId;
      const asset=(await store.list(project)).find(v=>v.index===item.outputPath&&v.kind==='video');
      if(!asset)throw new Error('Preserve the generated output reference before downloading.');
      if(asset.nativeCapture||asset.blob)return {alreadyStarted:true};
      const existing=await downloads.search({limit:100,orderBy:['-startTime']});
      await store.put({...asset,nativeCapture:{started:now(),baseline:existing.map(v=>v.id)}});return {alreadyStarted:false};
    }
    async function collect(item){validate(item);const project='recovery:'+item.projectId;
      const asset=(await store.list(project)).find(v=>v.index===item.outputPath&&v.kind==='video');
      if(!asset?.nativeCapture)throw new Error('There is no native Flow download to recover.');
      const capture=asset.nativeCapture;
      const items=await downloads.search(Number.isInteger(capture.downloadId)?{id:capture.downloadId}:{startedAfter:new Date(capture.started-500).toISOString(),orderBy:['startTime']});
      const found=match(items,capture);
      if(found.ambiguous)throw new Error('Multiple Flow videos downloaded during this attempt. Import the correct video in Recovery.');
      if(!found.item)return {pending:true};
      const download=found.item;
      if(!Number.isInteger(capture.downloadId)){capture.downloadId=download.id;await store.put({...asset,nativeCapture:capture});}
      if(download.state==='in_progress')return {pending:true};
      if(download.state!=='complete')throw new Error('Flow’s video download was interrupted. Review Chrome Downloads; the generation is retained.');
      const result=await companion.post('/v1/import-visual-download',{project:item.projectId,base:item.outputPath.slice(7),source:download.filename});
      await store.remove(project,'video',item.outputPath);
      return {pending:false,localPath:'projects/'+item.projectId+'/'+result.file};
    }
    return {begin,collect};
  }
  return {create,match};
})();
if(typeof module!=='undefined')module.exports=globalThis.FlowNativeDownloads;
