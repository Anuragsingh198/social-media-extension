// Story and scene formats shared by the existing UI and future React UI.
globalThis.StudioPlans = (() => {
  const normalizeText=s=>String(s).replace(/[“”]/g,'"').replace(/[‘’]/g,"'").replace(/\s+/g,' ').trim();
  const validName=s=>typeof s==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(s);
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
  return {validatePlan,sceneMarkdown,parseSceneMarkdown,normalizeStoryMarkdown};
})();
if(typeof module!=='undefined') module.exports=globalThis.StudioPlans;
