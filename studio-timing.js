// Estimate narration boundaries from the locally generated audio and known script.
globalThis.StudioTiming = (() => {
  function spoken(markdown) {
    return markdown.replace(/\r/g,'').split('\n').filter(l=>!/^\s*(?:#{1,6}\s|---+\s*$|```)/.test(l))
      .join('\n').replace(/\*\*([^*]+)\*\*/g,'$1').replace(/\*([^*]+)\*/g,'$1')
      .replace(/^\s*[-*]\s+/gm,'').trim();
  }
  function split(text, max=5000) {
    const chunks=[];
    while(text.length>max) {
      let cut=Math.max(text.lastIndexOf('\n',max),text.lastIndexOf('. ',max-1)+1);
      if(cut<max*0.5) cut=text.lastIndexOf(' ',max);
      if(cut<=0) cut=max;
      chunks.push(text.slice(0,cut).trim()); text=text.slice(cut).trim();
    }
    if(text) chunks.push(text);
    return chunks;
  }
  function stamp(t) {
    const ms=Math.max(0,Math.round(t*1000));
    const h=Math.floor(ms/3600000), m=Math.floor(ms/60000)%60, s=Math.floor(ms/1000)%60;
    return [h,m,s].map(n=>String(n).padStart(2,'0')).join(':')+','+String(ms%1000).padStart(3,'0');
  }
  function align(text, buffer, offset) {
    const phrases=text.match(/[^.!?\n]+[.!?]+(?:["”']|$)?|[^\n]+/g)?.map(x=>x.trim()).filter(Boolean) || [text];
    const weights=phrases.map(p=>Math.max(1,p.split(/\s+/).length));
    const total=weights.reduce((a,b)=>a+b,0);
    const data=buffer.getChannelData(0), rate=buffer.sampleRate;
    // Find quiet windows near each expected phrase boundary.
    const quiet=[];
    const step=Math.max(1,Math.floor(rate*0.02));
    let maxRms=0; const levels=[];
    for(let i=0;i<data.length;i+=step) {
      let sum=0,n=0;
      for(let j=i;j<Math.min(i+step,data.length);j+=8) {sum+=data[j]*data[j];n++;}
      const rms=Math.sqrt(sum/Math.max(1,n)); levels.push(rms); maxRms=Math.max(maxRms,rms);
    }
    for(let i=1;i<levels.length-1;i++) if(levels[i]<maxRms*0.065 && levels[i-1]<maxRms*0.1)
      quiet.push((i+0.5)*step/rate);
    let cumulative=0, previous=0;
    return phrases.map((text,i)=>{
      cumulative+=weights[i];
      const expected=buffer.duration*cumulative/total;
      let end=i===phrases.length-1?buffer.duration:expected;
      if(i<phrases.length-1) {
        const choices=quiet.filter(t=>t>previous+0.12 && t<buffer.duration-0.12 && Math.abs(t-expected)<Math.min(1.5,buffer.duration*0.08));
        if(choices.length) end=choices.reduce((a,b)=>Math.abs(b-expected)<Math.abs(a-expected)?b:a);
        end=Math.max(previous+0.01, Math.min(end,buffer.duration-0.01));
      }
      const item={start:offset+previous,end:offset+end,text}; previous=end; return item;
    });
  }
  function srt(rows) {
    return rows.map((r,i)=>`${i+1}\n${stamp(r.start)} --> ${stamp(r.end)}\n${r.text}\n`).join('\n');
  }
  function parse(raw) {
    const time=s=>s.replace(',','.').split(':').map(Number).reduce((a,b)=>a*60+b,0);
    const rows=[];
    for(const block of raw.replace(/^WEBVTT[^\n]*\n/,'').replace(/\r/g,'').split(/\n\s*\n/)) {
      const lines=block.trim().split('\n');
      const i=lines.findIndex(l=>l.includes('-->'));
      if(i<0) continue;
      const m=lines[i].match(/(\d{1,2}:\d{2}(?::\d{2})?[.,]\d+)\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d+)/);
      if(m) rows.push({start:time(m[1]),end:time(m[2]),text:lines.slice(i+1).join(' ').replace(/<[^>]+>/g,'')});
    }
    if(!rows.length || rows.some((r,i)=>r.end<=r.start || (i && r.start<rows[i-1].start))) throw new Error('Import valid chronological SRT or VTT subtitles.');
    return rows;
  }
  function scenes(rows, count=20) {
    if(rows.length<count) {
      const start=rows[0].start,end=rows[rows.length-1].end;
      return Array.from({length:count},(_,i)=>{
        const a=start+(end-start)*i/count,b=start+(end-start)*(i+1)/count;
        return {scene:i+1,start:a,end:b,narration:rows.filter(r=>r.end>a && r.start<b).map(r=>r.text).join(' ')};
      });
    }
    return Array.from({length:count},(_,i)=>{
      const group=rows.slice(Math.floor(i*rows.length/count),Math.floor((i+1)*rows.length/count));
      return {scene:i+1,start:i===0?0:group[0].start,end:group[group.length-1].end,narration:group.map(r=>r.text).join(' ')};
    });
  }
  return {spoken,split,stamp,align,srt,parse,scenes};
})();
