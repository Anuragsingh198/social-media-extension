// Validate narration partitions and place visual shots on the measured scene timeline.
globalThis.StudioVisuals = (() => {
  const defaultPrompt=`Plan the visual shots for this narration chunk of a YouTube video.
Chunk ID: {{chunk}}
Visual style and character references: {{style}}
Requested media mode: {{mode}}
Target seconds per visual: {{seconds}} (a pacing guide, adjust for natural story beats).
Scenes with measured audio durations:
{{scenes}}

Return only JSON in this form:
{"chunkId":"{{chunk}}","scenes":[{"id":"scene_001","shots":[{"narration":"verbatim consecutive words from the scene","type":"image","prompt":"Detailed standalone Flow prompt"}]}]}
Keep scene IDs and order. Partition each scene's narration verbatim across its shots, with no missing or repeated words. Decide the number of shots from the actual duration and changes in action, setting or emphasis. Split scenes longer than twice the target into multiple shots, using sentence or clause boundaries. Use image for every shot in image mode, video for every shot in video mode. In mixed mode choose image by default and video when motion adds value. Each prompt should describe the visible subject, action or pose, setting, framing, lighting and consistent character appearance. For video prompts describe motion. Maintain continuity across shots. Return valid JSON with straight double quotes.`;
  const norm=s=>String(s).replace(/[“”]/g,'"').replace(/[‘’]/g,"'").replace(/\s+/g,' ').trim();
  function findTextRange(text,phrase,from=0) {
    let normalized='',offsets=[],space=false;
    for(let i=0;i<text.length;i++) {
      const c=text[i];
      if(/\s/.test(c)) {if(normalized && !space) {normalized+=' ';offsets.push(i);}space=true;}
      else {normalized+=c.replace(/[“”]/g,'"').replace(/[‘’]/g,"'");offsets.push(i);space=false;}
    }
    const start=offsets.findIndex(i=>i>=from);
    if(start<0 || !norm(phrase)) return null;
    const needle=norm(phrase),index=normalized.indexOf(needle,start);
    return index<0?null:{start:offsets[index],end:offsets[index+needle.length-1]+1};
  }
  const findTextOffset=(text,phrase,from=0)=>findTextRange(text,phrase,from)?.start ?? -1;
  function timedBoundaries(text,parts,alignment,duration) {
    const weights=parts.map(p=>Math.max(1,norm(p.narration).length));
    const anchors=[[0,0]];let cursor=0;
    for(let i=0;i<parts.length;i++) {
      const match=findTextRange(text,parts[i].narration,cursor);
      if(!match) continue;
      cursor=match.end;
      if(i && alignment?.characters?.join('')===text) {
        const t=alignment.character_start_times_seconds?.[match.start];
        if(Number.isFinite(t) && t>anchors.at(-1)[1] && t<duration) anchors.push([i,t]);
      }
    }
    anchors.push([parts.length,duration]);
    const boundaries=Array(parts.length+1).fill(0);
    for(let a=1;a<anchors.length;a++) {
      const [left,start]=anchors[a-1],[right,end]=anchors[a];
      const total=weights.slice(left,right).reduce((s,n)=>s+n,0);let used=0;
      boundaries[left]=start;
      for(let i=left;i<right;i++) {used+=weights[i];boundaries[i+1]=start+(end-start)*used/total;}
    }
    return boundaries;
  }
  const stoppedResponse=s=>/^you stopped claude['’]s response[.!]?$/i.test(String(s).trim());
  function validate(plan,chunk,mode,scenes=null,target=6) {
    if(!plan || plan.chunkId!==chunk.id || !Array.isArray(plan.scenes) || plan.scenes.length!==chunk.scenes.length)
      throw new Error('Visual plan does not match '+chunk.id+'.');
    for(let i=0;i<chunk.scenes.length;i++) {
      const scene=plan.scenes[i], source=chunk.scenes[i];
      if(scene.id!==source.id || !Array.isArray(scene.shots) || !scene.shots.length ||
        norm(scene.shots.map(s=>s.narration).join(' '))!==norm(source.narration))
        throw new Error('Visual shots must partition '+source.id+' in order.');
      if(scenes?.[i]?.duration>target*2 && scene.shots.length<2)
        throw new Error('Split long scene '+source.id+' into multiple visual shots.');
      for(const shot of scene.shots) {
        if(typeof shot.narration!=='string' || !norm(shot.narration) || typeof shot.prompt!=='string' || !norm(shot.prompt) ||
          !['image','video'].includes(shot.type) || (mode!=='mixed' && shot.type!==mode))
          throw new Error('Invalid visual shot in '+source.id+'.');
      }
    }
    return plan;
  }
  function place(scene,shots,alignment,chunkText,chunkStart,sceneOffset=null) {
    const weights=shots.map(s=>norm(s.narration).length), total=weights.reduce((a,b)=>a+b,0);
    const sceneAt=sceneOffset ?? (chunkText?findTextOffset(chunkText,scene.narration || shots.map(s=>s.narration).join(' ')):-1);
    let used=0, previous=scene.start, search=Math.max(0,sceneAt);
    if(chunkText) search=findTextRange(chunkText,shots[0].narration,search)?.end ?? search;
    return shots.map((shot,i)=>{
      used+=weights[i];
      let end=i===shots.length-1?scene.end:scene.start+scene.duration*used/total;
      if(i<shots.length-1 && alignment?.characters?.join('')===chunkText) {
        const match=findTextRange(chunkText,shots[i+1].narration,search), at=match?.start ?? -1;
        const measured=alignment.character_start_times_seconds?.[at];
        if(match) search=match.end;
        if(Number.isFinite(measured) && chunkStart+measured>previous && chunkStart+measured<scene.end)
          end=chunkStart+measured;
      }
      if(i<shots.length-1 && (end<=previous || end>=scene.end))
        end=previous+(scene.end-previous)*weights[i]/weights.slice(i).reduce((a,b)=>a+b,0);
      const result={...shot,start:previous,end,duration:end-previous}; previous=end;return result;
    });
  }
  return {validate,place,findTextOffset,findTextRange,timedBoundaries,defaultPrompt,stoppedResponse};
})();
