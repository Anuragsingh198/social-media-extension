// Media presentation kept separate from generation and recovery services.
globalThis.StudioMediaReview = (() => {
  function create({$,Companion,getProject,document=globalThis.document}) {
    const projectRoot=id=>'projects/'+id+'/';
let visualObserver=null;
const visualUrls=new Set();
let previewUrl=null, previewProject=null, previewGeneration=0;
function clearFinalPreview() {
  previewGeneration++;
  const player=$('finalPlayer');
  player.pause();player.removeAttribute('src');player.load();player.hidden=true;
  $('finalDownload').hidden=true;$('finalDownload').removeAttribute('href');
  if(previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl=null;previewProject=null;
  $('finalPreview').hidden=true;$('previewStatus').textContent='';
  $('btnPreviewFinal').disabled=false;$('btnPreviewFinal').textContent='Watch video';
}
function offerFinalPreview(id) {
  if($('projectSelect').value.trim()!==id) return;
  if(previewProject===id && !$('finalPreview').hidden) return;
  clearFinalPreview();previewProject=id;$('finalPreview').hidden=false;
}
$('btnPreviewFinal').onclick=async()=>{
  const id=previewProject, generation=previewGeneration;
  if(!id || $('projectSelect').value.trim()!==id) return;
  const button=$('btnPreviewFinal'),status=$('previewStatus'),player=$('finalPlayer');
  if(previewUrl) {player.hidden=false;player.play().catch(()=>{});return;}
  button.disabled=true;status.textContent='Loading finished video…';
  try {
    const blob=await Companion.get(projectRoot(id)+'output/final.mp4');
    if(generation!==previewGeneration || $('projectSelect').value.trim()!==id) return;
    previewUrl=URL.createObjectURL(blob.slice(0,blob.size,'video/mp4'));
    player.src=previewUrl;player.hidden=false;
    $('finalDownload').href=previewUrl;$('finalDownload').hidden=false;
    button.textContent='Play video';status.textContent='Use the player controls to pause or seek.';
    player.play().catch(()=>{});
  } catch(e) {
    if(generation===previewGeneration) status.textContent='Could not load video: '+e.message;
  } finally {if(generation===previewGeneration) button.disabled=false;}
};
if(typeof window!=='undefined') window.addEventListener('pagehide',()=>{if(previewUrl) URL.revokeObjectURL(previewUrl);});
function clearVisualReview() {
  visualObserver?.disconnect();visualObserver=null;
  for(const url of visualUrls) URL.revokeObjectURL(url);
  visualUrls.clear();$('visualRows').replaceChildren();
}
function appendVisualReview(shot,project=getProject()) {
  const row=document.createElement('div');row.style.cssText='padding:8px 0;border-bottom:1px solid #444';
  const label=document.createElement('div');
  label.textContent=shot.chunkId+' · '+shot.id+' · '+shot.start.toFixed(1)+'–'+shot.end.toFixed(1)+'s';row.append(label);
  const asset=shot.assets?.[0];
  if(asset) {
    const preview=document.createElement(asset.type==='image'?'img':'video');
    preview.style.cssText='display:block;max-width:100%;max-height:180px;margin-top:4px';
    if(asset.type==='video') {preview.controls=true;preview.preload='none';}
    const load=async()=>{
      try {
        const blob=await Companion.get(projectRoot(project)+asset.file);
        if(!preview.isConnected) return;
        const url=URL.createObjectURL(blob);visualUrls.add(url);preview.src=url;
      } catch(e) {label.textContent+=' · Preview unavailable';}
    };
    row.append(preview);
    if(asset.type==='image') {
      if(!visualObserver) visualObserver=new IntersectionObserver(entries=>{
        for(const e of entries) if(e.isIntersecting) {visualObserver.unobserve(e.target);e.target.loadPreview();}
      });
      row.loadPreview=load;visualObserver.observe(row);
    } else {
      const button=document.createElement('button');button.textContent='Load video preview';
      button.onclick=()=>{button.disabled=true;load();};row.append(button);
    }
  }
  $('visualRows').append(row);
}
    return {clearFinalPreview,offerFinalPreview,clearVisualReview,appendVisualReview};
  }
  return {create};
})();
if(typeof module!=='undefined') module.exports=globalThis.StudioMediaReview;
