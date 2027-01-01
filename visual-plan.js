// Validate narration partitions and place visual shots on the measured scene timeline.
globalThis.StudioVisuals = (() => {
  const defaultPrompt=`Plan the visual shots for this narration chunk of a YouTube video.
Chunk ID: {{chunk}}
Visual style and character references: {{style}}
Requested media mode: {{mode}}
Target seconds per visual: {{seconds}}. Each image or video clip must cover at most 10 seconds of audio.
Scenes with measured audio durations:
{{scenes}}

Return only JSON in this form:
{"chunkId":"{{chunk}}","scenes":[{"id":"scene_001","shots":[{"narration":"verbatim consecutive words from the scene","type":"video","prompt":"Detailed standalone Flow prompt","continuity":{"camera":"angle, framing and movement","character_state":"appearance, position, clothing and props","environment":"location, lighting and background","action_start":"opening state","action_end":"ending state","transition":"connection to next shot"}}]}]}
Keep scene IDs and order. Partition each scene's narration verbatim across its shots, with no missing or repeated words. Use the measured audio duration to plan images and video clips of at most 10 seconds. A 35-second sequence needs four connected clips of about 10, 10, 10 and 5 seconds. Split at natural speech or action boundaries where possible. The extension calculates final timestamps from the audio. Use image for every shot in image mode, video for every shot in video mode. In mixed mode choose image or video according to the story. Each prompt must describe the visible subject, action, camera angle and movement, setting, lighting, props and consistent character appearance. For images, capture the exact narrated moment as a still with a specific pose, expression and composition. For video, describe motion and the starting and ending state. Carry the previous clip's ending pose, camera, lighting and action into the next clip when the scene continues. Return valid JSON with straight double quotes.`;
  const videoInstructions=`For animated video, each Flow clip covers at most 10 seconds of the measured narration. Split longer sequences into connected clips, for example 35 seconds into 10 + 10 + 10 + 5 seconds. Keep narration verbatim and in order. Include continuity fields camera, character_state, environment, action_start, action_end and transition. Preserve character identity, clothing, props, screen direction, lighting and location across connected clips. Describe how each clip begins from the preceding ending state. The extension computes final timing from audio.`;
  const imageInstructions=`For still images, plan a distinct image for each meaningful narration window, up to 10 seconds per image and using the requested target duration. Match the exact words and visible moment in each window. Describe the pose, expression, composition, camera angle, lighting, setting and props. Keep character appearance and scene continuity consistent across images and adjacent video clips. Include continuity fields camera, character_state, environment, action_start, action_end and transition. For a still, describe the captured moment in these fields. Preserve narration verbatim and in order. In mixed mode choose image or video per shot.`;
  function visualWindows(start,end,type,target=10,legacy=false) {
    if(!['image','video'].includes(type)) throw new Error('Invalid visual type.');
    if(type==='image' && legacy) return [{start,end,duration:end-start}];
    return clipWindows(start,end,type==='image'?Math.min(10,target):10);
  }
  function clipWindows(start,end,maxSeconds=10) {
    if(!Number.isFinite(start) || !Number.isFinite(end) || end<start || !Number.isFinite(maxSeconds) || maxSeconds<=0)
      throw new Error('Invalid clip timing.');
    const limit=Math.min(10,maxSeconds),windows=[];
    for(let at=start;end-at>0.000001;) {
      const next=Math.min(end,at+limit);
      windows.push({start:at,end:next,duration:next-at});at=next;
    }
    return windows;
  }
  function narrationSlice(text,from,to,timing=null) {
    const words=String(text).trim().split(/\s+/).filter(Boolean);
    let a=Math.max(0,Math.min(words.length,Math.round(from*words.length)));
    let b=Math.max(a,Math.min(words.length,Math.round(to*words.length)));
    if(timing?.alignment?.characters?.join('')===timing?.chunkText && Number.isInteger(timing?.offset)) {
      const times=timing.alignment.character_start_times_seconds || [], starts=[];let cursor=timing.offset;
      for(const word of words) {
        const match=findTextRange(timing.chunkText,word,cursor);
        if(!match || !Number.isFinite(times[match.start])) break;
        starts.push(times[match.start]);cursor=match.end;
      }
      if(starts.length===words.length && starts.length) {
        const nearest=t=>starts.reduce((best,v,i)=>Math.abs(v-t)<Math.abs(starts[best]-t)?i:best,0);
        a=from<=0?0:nearest(timing.start);
        b=to>=1?words.length:Math.max(a,nearest(timing.end));
      }
    }
    return words.slice(a,b).join(' ');
  }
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
  function validate(plan,chunk,mode,scenes=null,target=6,requireContinuity=false) {
    if(!plan || plan.chunkId!==chunk.id || !Array.isArray(plan.scenes) || plan.scenes.length!==chunk.scenes.length)
      throw new Error('Visual plan does not match '+chunk.id+'.');
    for(let i=0;i<chunk.scenes.length;i++) {
      const scene=plan.scenes[i], source=chunk.scenes[i];
      if(scene.id!==source.id || !Array.isArray(scene.shots) || !scene.shots.length ||
        norm(scene.shots.map(s=>s.narration).join(' '))!==norm(source.narration))
        throw new Error('Visual shots must partition '+source.id+' in order.');
      const limit=mode==='image'?Math.min(10,target):10;
      if(scenes?.[i]?.duration>limit*2 && scene.shots.length<2)
        throw new Error('Split long scene '+source.id+' into multiple visual shots.');
      if(requireContinuity && Number.isFinite(scenes?.[i]?.duration) &&
        scene.shots.length<Math.ceil((scenes[i].duration-0.001)/limit))
        throw new Error('Add distinct visual shots to cover the timing of '+source.id+'.');
      for(const shot of scene.shots) {
        if(typeof shot.narration!=='string' || !norm(shot.narration) || typeof shot.prompt!=='string' || !norm(shot.prompt) ||
          !['image','video'].includes(shot.type) || (mode!=='mixed' && shot.type!==mode))
          throw new Error('Invalid visual shot in '+source.id+'.');
        if(requireContinuity &&
          ['camera','character_state','environment','action_start','action_end','transition']
            .some(key=>typeof shot.continuity?.[key]!=='string' || !shot.continuity[key].trim()))
          throw new Error('Missing visual continuity details in '+source.id+'.');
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
  return {validate,place,findTextOffset,findTextRange,timedBoundaries,clipWindows,visualWindows,narrationSlice,defaultPrompt,videoInstructions,imageInstructions,stoppedResponse};
})();
