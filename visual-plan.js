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
  function place(scene,shots,alignment,chunkText,chunkStart) {
    const weights=shots.map(s=>norm(s.narration).length), total=weights.reduce((a,b)=>a+b,0);
    const sceneAt=chunkText?.indexOf(shots.map(s=>s.narration).join(' ')) ?? -1;
    let used=0, previous=scene.start, search=Math.max(0,sceneAt);
    return shots.map((shot,i)=>{
      used+=weights[i];
      let end=i===shots.length-1?scene.end:scene.start+scene.duration*used/total;
      if(i<shots.length-1 && alignment?.characters?.join('')===chunkText) {
        const at=chunkText.indexOf(shots[i+1].narration,search);
        const measured=alignment.character_start_times_seconds?.[at];
        if(at>=0) search=at+shots[i+1].narration.length;
        if(Number.isFinite(measured) && chunkStart+measured>previous && chunkStart+measured<scene.end)
          end=chunkStart+measured;
      }
      if(i<shots.length-1 && (end<=previous || end>=scene.end))
        end=previous+(scene.end-previous)*weights[i]/weights.slice(i).reduce((a,b)=>a+b,0);
      const result={...shot,start:previous,end,duration:end-previous}; previous=end;return result;
    });
  }
  return {validate,place,defaultPrompt,stoppedResponse};
})();
