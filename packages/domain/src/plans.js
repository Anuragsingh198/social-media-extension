// Story and scene formats shared by the existing UI and future React UI.
globalThis.StudioPlans = (() => {
  const normalizeText=s=>String(s).replace(/[“”]/g,'"').replace(/[‘’]/g,"'").replace(/\s+/g,' ').trim();
  const validName=s=>typeof s==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(s);
function videoLength(preset,minutes) {
  const ranges={short:[60,60,60],medium:[300,300,300],long:[600,900,750]};
  let range=Object.hasOwn(ranges,preset)?ranges[preset]:null;
  if(preset==='custom') {
    const value=Number(minutes);
    if(!Number.isFinite(value) || value<0.5 || value>180) throw new Error('Custom video length must be 0.5–180 minutes.');
    const seconds=Math.round(value*60);range=[seconds,seconds,seconds];
  }
  if(!range) throw new Error('Choose a video length.');
  return {version:1,preset,minSeconds:range[0],maxSeconds:range[1],targetSeconds:range[2]};
}
function videoLengthInstructions(length) {
  if(!length) return '';
  const expected=videoLength(length.preset,length.targetSeconds/60);
  if(['version','minSeconds','maxSeconds','targetSeconds'].some(key=>expected[key]!==length[key])) throw new Error('Invalid saved video length.');
  const range=length.minSeconds===length.maxSeconds?`${length.targetSeconds/60} minutes`:`${length.minSeconds/60}–${length.maxSeconds/60} minutes (aim for ${length.targetSeconds/60} minutes)`;
  const words=Math.round(length.targetSeconds/60*130);
  return `Project video length: ${range}${length.preset==='short'?' · Short':''}. This saved project target takes precedence over conflicting length requests in the story description or template.\nWrite a complete story paced for that narration length, including its opening and conclusion. Use approximately ${words} spoken words as a starting estimate at 130 words per minute; adapt naturally to the requested language and speaking pace. ${length.preset==='short'?'Keep the premise focused, the opening immediate and the ending concise.':''}\nThe target is approximate; the selected voice determines actual audio duration. Do not add timestamps, silence, filler, or production instructions to the narration. Preserve the entire story when planning scenes; actual generated audio timing remains authoritative.`;
}
function timingReport(timeline,segments,target) {
  if(!Number.isFinite(timeline.duration)||timeline.duration<=0)throw new Error('Invalid narration timeline duration.');
  let end=0;
  for(const scene of timeline.scenes){
    if(!Number.isFinite(scene.start)||!Number.isFinite(scene.end)||scene.end<=scene.start||Math.abs(scene.start-end)>0.001)throw new Error('Narration scene timing contains a gap or overlap.');
    end=scene.end;
  }
  if(Math.abs(end-timeline.duration)>0.001)throw new Error('Scene timing does not cover the complete narration.');
  let visuals=null;
  if(segments){
    if(segments.some(s=>!Number.isFinite(s.duration)||s.duration<=0))throw new Error('Invalid visual timing.');
    visuals=segments.reduce((sum,s)=>sum+s.duration,0);
    if(Math.abs(visuals-timeline.duration)>1/30+0.001)throw new Error('Visual timing does not match the narration. Review the saved visual plan before rendering.');
  }
  if(target)videoLengthInstructions(target);
  return {version:1,fps:30,target:target||null,narrationSeconds:timeline.duration,visualSeconds:visuals,
    expectedFinalSeconds:timeline.duration,deltaSeconds:target?timeline.duration-target.targetSeconds:null,
    targetStatus:!target?'unspecified':timeline.duration>=target.minSeconds-0.5&&timeline.duration<=target.maxSeconds+0.5?'within-target':'outside-target',
    authority:'measured-audio',chunks:timeline.chunks||[],scenes:timeline.scenes.map(s=>({id:s.id,chunkId:s.chunkId,start:s.start,end:s.end,startFrame:Math.round(s.start*30),endFrame:Math.round(s.end*30)}))};
}
function validatePlan(plan,story) {
  if(!plan || !Array.isArray(plan.chunks) || !plan.chunks.length) throw new Error('Scene plan has no chunks.');
  const ids=new Set(), check=id=>{if(!validName(id) || ids.has(id)) throw new Error('Invalid or duplicate ID: '+id);ids.add(id);};
  for(const chunk of plan.chunks) {
    check(chunk.id);
    if(typeof chunk.text!=='string' || !chunk.text.trim() || chunk.text.length>5000 || !Array.isArray(chunk.scenes) || !chunk.scenes.length)
      throw new Error('Invalid narration chunk '+chunk.id+'.');
    for(const scene of chunk.scenes) {
      check(scene.id);
      for(const key of ['narration','visual_description','flow_prompt','characters','environment','camera','emotion','transition'])
        if(typeof scene[key]!=='string' || !scene[key].trim()) throw new Error('Missing '+key+' in '+scene.id+'.');
      if(!Number.isFinite(scene.estimated_seconds) || scene.estimated_seconds<=0) throw new Error('Invalid duration in '+scene.id+'.');
    }
    if(normalizeText(chunk.scenes.map(s=>s.narration).join(' '))!==normalizeText(chunk.text))
      throw new Error('Scenes must partition chunk '+chunk.id+' verbatim.');
  }
  if(normalizeText(plan.chunks.map(c=>c.text).join(' '))!==normalizeText(StudioTiming.spoken(story)))
    throw new Error('Chunks must partition the complete story verbatim.');
  return plan;
}
function sceneMarkdown(plan) {
  const sections=plan.chunks.map(c=>'## '+c.id+'\n\n'+c.text+'\n\n'+c.scenes.map(s=>
    '### '+s.id+'\n\n'+['narration','estimated_seconds','visual_description','flow_prompt','characters','environment','camera','emotion','transition']
      .map(k=>'**'+k+'**\n\n'+s[k]).join('\n\n')+
      (s.sequence_id?'\n\n**sequence_id**\n\n'+s.sequence_id:'')+
      (s.continuity?'\n\n**continuity**\n\n'+JSON.stringify(s.continuity,null,2):'')
    ).join('\n\n')).join('\n\n');
  return '# Scene breakdown\n\n'+sections+'\n\n```flow-scenes-json\n'+JSON.stringify(plan,null,2)+'\n```\n';
}
function parseSceneMarkdown(md,story) {
  const match=md.match(/```flow-scenes-json\s*([\s\S]*?)```/);
  if(!match) throw new Error('Scene Markdown is missing its machine-readable block.');
  return validatePlan(JSON.parse(match[1]),story);
}
function normalizeStoryMarkdown(raw,title) {
  let story=String(raw || '').trim()
    .replace(/^```(?:markdown|md)?[ \t]*\n/i,'')
    .replace(/\n```\s*$/,'').trim();
  if(!story || !StudioTiming.spoken(story)) throw new Error('Claude returned an empty story.');
  const first=story.split('\n')[0];
  if(/^#{1,6}\s+/.test(first)) {
    story=story.replace(/^#{1,6}\s+/,'# ');
  } else {
    story='# '+String(title || 'Story').replace(/[\r\n]/g,' ')+'\n\n'+story;
  }
  return story+'\n';
}
  return {validatePlan,sceneMarkdown,parseSceneMarkdown,normalizeStoryMarkdown,videoLength,videoLengthInstructions,timingReport};
})();
if(typeof module!=='undefined') module.exports=globalThis.StudioPlans;
