// Local audio mixing and WebM rendering in the extension side panel.
globalThis.FlowRender = (() => {
  async function audioBuffer(project) {
    const assets = (await FlowMediaStore.list(project))
      .filter(a => a.kind === 'audio').sort((a,b) => Number(a.index) - Number(b.index));
    if (!assets.length) throw new Error('Generate audio first.');
    const context = new AudioContext();
    try {
      const buffers = [];
      for (const a of assets) buffers.push(await context.decodeAudioData(await a.blob.arrayBuffer()));
      const rate = context.sampleRate;
      const channels = Math.max(...buffers.map(b => b.numberOfChannels));
      const result = context.createBuffer(channels, buffers.reduce((n,b) => n+b.length, 0), rate);
      let offset = 0;
      for (const b of buffers) {
        for (let c=0;c<channels;c++) result.getChannelData(c).set(b.getChannelData(Math.min(c,b.numberOfChannels-1)), offset);
        offset += b.length;
      }
      return result;
    } finally { await context.close(); }
  }
  function wav(buffer) {
    const channels = buffer.numberOfChannels, frames = buffer.length;
    const bytes = new ArrayBuffer(44 + frames*channels*2), v = new DataView(bytes);
    const str = (o,s) => [...s].forEach((c,i) => v.setUint8(o+i,c.charCodeAt(0)));
    str(0,'RIFF'); v.setUint32(4,36+frames*channels*2,true); str(8,'WAVE'); str(12,'fmt ');
    v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,channels,true);
    v.setUint32(24,buffer.sampleRate,true); v.setUint32(28,buffer.sampleRate*channels*2,true);
    v.setUint16(32,channels*2,true); v.setUint16(34,16,true); str(36,'data'); v.setUint32(40,frames*channels*2,true);
    let pos=44;
    for (let i=0;i<frames;i++) for(let c=0;c<channels;c++) {
      const x=Math.max(-1,Math.min(1,buffer.getChannelData(c)[i]));
      v.setInt16(pos,x<0?x*32768:x*32767,true); pos+=2;
    }
    return new Blob([bytes],{type:'audio/wav'});
  }
  function seconds(s) {
    if (typeof s === 'number') return s;
    const parts=String(s).trim().replace(',','.').split(':').map(Number);
    return parts.reduce((a,b)=>a*60+b,0);
  }
  function startTime(scene) {
    if (scene.start !== undefined) return seconds(scene.start);
    return seconds(String(scene.timestamp || '').split(/\s*(?:-->|–|—|-)\s*/)[0]);
  }
  async function render(project, scenes, ratio, progress, mediaType) {
    if (!globalThis.MediaRecorder) throw new Error('MediaRecorder is unavailable.');
    const audio = await audioBuffer(project);
    const assets = (await FlowMediaStore.list(project)).filter(a => mediaType ? a.kind === mediaType : (a.kind === 'image' || a.kind === 'video'));
    const ordered = [...scenes].sort((a,b)=>Number(a.scene)-Number(b.scene));
    const visuals = [];
    const urls = [];
    const context = new AudioContext();
    let stream, recorder, source;
    try {
      for (const scene of ordered) {
        const prefix=String(scene.scene).padStart(6,'0')+'_';
        const asset=assets.find(a=>String(a.index).startsWith(prefix));
        if (!asset) throw new Error('Missing media for scene '+scene.scene);
        const url=URL.createObjectURL(asset.blob); urls.push(url);
        const el=asset.kind==='video' ? document.createElement('video') : new Image();
        if (asset.kind==='video') { el.muted=true; el.loop=true; el.playsInline=true; }
        await new Promise((resolve,reject)=>{
          el.onload=resolve; el.onloadeddata=resolve; el.onerror=()=>reject(new Error('Cannot decode scene '+scene.scene));
          el.src=url;
        });
        visuals.push({el, start:startTime(scene), video:asset.kind==='video'});
      }
      if (visuals.some((v,i)=>!Number.isFinite(v.start) || v.start<0 || (i && v.start<=visuals[i-1].start)))
        throw new Error('Scene timestamps must be valid and strictly increasing.');
      const canvas=document.createElement('canvas');
      const [rw,rh]=(ratio || '16:9').split(':').map(Number);
      canvas.width=rw>=rh?1280:Math.round(1280*rw/rh);
      canvas.height=rh>=rw?1280:Math.round(1280*rh/rw);
      const ctx=canvas.getContext('2d');
      const destination=context.createMediaStreamDestination();
      source=context.createBufferSource(); source.buffer=audio; source.connect(destination);
      const videoStream=canvas.captureStream(30);
      stream=new MediaStream([...videoStream.getVideoTracks(),...destination.stream.getAudioTracks()]);
      const mimeType=['video/webm;codecs=vp9,opus','video/webm;codecs=vp8,opus','video/webm']
        .find(t=>MediaRecorder.isTypeSupported(t));
      if (!mimeType) throw new Error('WebM recording is unavailable.');
      recorder=new MediaRecorder(stream,{mimeType});
      const chunks=[];
      const finished=new Promise((resolve,reject)=>{
        recorder.ondataavailable=e=>{if(e.data.size) chunks.push(e.data);};
        recorder.onerror=e=>reject(e.error || new Error('Recording failed.'));
        recorder.onstop=()=>resolve(new Blob(chunks,{type:'video/webm'}));
      });
      await context.resume();
      let active=-1, frame, clipRecorder;
      const clipSaves=[];
      function finishClip() {
        if (!clipRecorder || clipRecorder.state==='inactive') return;
        clipRecorder.stop();
      }
      function beginClip(sceneNumber) {
        const clip=new MediaRecorder(stream,{mimeType});
        const parts=[];
        clip.ondataavailable=e=>{if(e.data.size) parts.push(e.data);};
        const saved=new Promise((resolve,reject)=>{
          clip.onstop=()=>FlowMediaStore.put({project,kind:'clip',index:String(sceneNumber).padStart(6,'0'),blob:new Blob(parts,{type:'video/webm'})}).then(resolve,reject);
          clip.onerror=e=>reject(e.error || new Error('Clip recording failed.'));
        });
        clipSaves.push(saved);
        clip.start();
        clipRecorder=clip;
      }
      const draw=()=>{
        const t=context.currentTime-start;
        let index=0;
        for(let i=1;i<visuals.length;i++) if(visuals[i].start<=t) index=i;
        if(index!==active) {
          finishClip();
          beginClip(ordered[index].scene);
          if(active>=0 && visuals[active].video) visuals[active].el.pause();
          active=index;
          if(visuals[index].video) visuals[index].el.play().catch(()=>{});
        }
        const {el}=visuals[index];
        const w=el.videoWidth||el.naturalWidth, h=el.videoHeight||el.naturalHeight;
        ctx.fillStyle='#000'; ctx.fillRect(0,0,canvas.width,canvas.height);
        if(w && h) {
          const scale=Math.max(canvas.width/w,canvas.height/h);
          ctx.drawImage(el,(canvas.width-w*scale)/2,(canvas.height-h*scale)/2,w*scale,h*scale);
        }
        progress(Math.min(100,Math.round(t/audio.duration*100)));
        frame=requestAnimationFrame(draw);
      };
      const start=context.currentTime;
      recorder.start(); source.start(start); draw();
      await new Promise(resolve=>{source.onended=resolve;});
      cancelAnimationFrame(frame);
      finishClip();
      recorder.stop();
      const result=await finished;
      await Promise.all(clipSaves);
      return result;
    } finally {
      if(recorder && recorder.state!=='inactive') recorder.stop();
      if(stream) stream.getTracks().forEach(t=>t.stop());
      if(source) { try { source.stop(); } catch {} }
      await context.close();
      urls.forEach(URL.revokeObjectURL);
    }
  }
  return {audioBuffer,wav,render};
})();
