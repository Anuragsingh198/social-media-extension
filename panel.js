const $ = (id) => document.getElementById(id);

const timeNow = () => new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
const log = (t) => {
  $('log').textContent += `[${timeNow()}] ${t}\n`;
  $('log').scrollTop = $('log').scrollHeight;
  $('statusText').textContent = t;
};
const studioLog = (t) => {
  $('studioLog').textContent += `[${timeNow()}] ${t}\n`;
  $('studioLog').scrollTop = $('studioLog').scrollHeight;
};

// ---------- Tabs ----------
function switchTab(name) {
  const isFlow = name === 'flow';
  $('tabFlow').classList.toggle('active', isFlow);
  $('paneFlow').classList.toggle('active', isFlow);
  $('tabStudio').classList.toggle('active', !isFlow);
  $('paneStudio').classList.toggle('active', !isFlow);
}
$('tabFlow').onclick = () => switchTab('flow');
$('tabStudio').onclick = () => switchTab('studio');

// ---------- Flow Queue ----------
function parseScenes(text) {
  const data = JSON.parse(text);
  const rootTitle = (!Array.isArray(data) && data.title) ? String(data.title).trim() : '';
  const rootType = (!Array.isArray(data) && data.type) ? String(data.type).trim().toLowerCase() : '';
  const list = Array.isArray(data) ? data : data.scenes;
  if (!Array.isArray(list) || !list.length) throw new Error('No scenes found in the JSON.');
  const used = new Set();
  return list.map((x, i) => {
    const scene = Number(x.scene ?? x.scene_number ?? x.scene_no ?? x.id);
    const prompt = String(x.prompt ?? x.image_prompt ?? x.video_prompt ?? '').trim();
    const title = String(x.title ?? rootTitle ?? '').trim();
    const type = String(x.type ?? x.media_type ?? rootType ?? '').trim().toLowerCase();
    if (!Number.isInteger(scene) || scene < 0) throw new Error(`Item ${i + 1}: scene number is missing or not a whole number.`);
    if (!prompt) throw new Error(`Scene ${scene}: prompt is empty.`);
    const key = `${type}:${scene}`;
    if (used.has(key)) throw new Error(`Scene ${scene}${type ? ` (${type})` : ''} appears twice.`);
    used.add(key);
    return { scene, prompt, title, type };
  }).sort((a, b) => a.scene - b.scene);
}

function refreshSceneCount() {
  try {
    const list = parseScenes($('json').value);
    $('sceneCount').textContent = `${list.length} scene${list.length === 1 ? '' : 's'}`;
    $('sceneCount').style.color = '#22c55e';
  } catch {
    $('sceneCount').textContent = $('json').value.trim() ? 'Invalid JSON' : '0 scenes';
    $('sceneCount').style.color = $('json').value.trim() ? '#f59e0b' : '#8f96a8';
  }
}

// Reuse a matching tab in this window, or open the site's home page.
const siteUrls = {
  chatgpt:'https://chatgpt.com/',
  claude:'https://claude.ai/',
  elevenlabs:'https://elevenlabs.io/app/speech-synthesis',
  flow:'https://labs.google/fx/tools/flow'
};
function matchesSite(raw,site) {
  try {
    const u=new URL(raw);
    if(u.protocol!=='https:') return false;
    if(site==='chatgpt') return ['chatgpt.com','chat.openai.com'].includes(u.hostname);
    if(site==='claude') return u.hostname==='claude.ai';
    if(site==='elevenlabs') return u.hostname==='elevenlabs.io';
    if(site==='flow') return ['flow.google','flow.google.com'].includes(u.hostname) ||
      (u.hostname==='labs.google' && /\/flow(?:\/|$)/i.test(u.pathname));
    return false;
  } catch { return false; }
}
const openingTabs=new Map();
let flowTabId=null;
async function siteTab(site) {
  if(!siteUrls[site]) throw new Error('Unknown site: '+site);
  if(openingTabs.has(site)) return openingTabs.get(site);
  const task=(async()=>{
    const tabs=await chrome.tabs.query({currentWindow:true});
    const matches=tabs.filter(t=>matchesSite(t.url || t.pendingUrl,site));
    matches.sort((a,b)=>Number(b.active)-Number(a.active) || (b.lastAccessed || 0)-(a.lastAccessed || 0));
    let tab=matches[0] || await chrome.tabs.create({url:siteUrls[site],active:true});
    await chrome.tabs.update(tab.id,{active:true});
    const deadline=Date.now()+90000;
    while(Date.now()<deadline) {
      tab=await chrome.tabs.get(tab.id);
      if(tab.status==='complete' && matchesSite(tab.url,site)) return tab;
      if(tab.status==='complete' && tab.url && !matchesSite(tab.url,site) &&
        !tab.url.startsWith('chrome://')) {
        throw new Error('Sign in or open '+site+' in its tab, then retry.');
      }
      await new Promise(r=>setTimeout(r,500));
    }
    throw new Error('Timed out loading '+site+'. Check its tab and retry.');
  })();
  openingTabs.set(site,task);
  try { return await task; } finally { openingTabs.delete(site); }
}
async function send(msg) {
  try {
    let tab;
    if(msg.type==='stop') {
      if(flowTabId!==null) {
        try { tab=await chrome.tabs.get(flowTabId); } catch {}
      }
      if(!tab) {
        const tabs=await chrome.tabs.query({currentWindow:true});
        tab=tabs.find(t=>matchesSite(t.url,'flow'));
      }
      if(!tab) throw new Error('No Flow tab found.');
    } else {
      log('Opening Google Flow...');
      tab=await siteTab('flow');
      flowTabId=tab.id;
    }
    await chrome.scripting.executeScript({target:{tabId:tab.id},files:['content.js']});
    await chrome.tabs.sendMessage(tab.id,msg);
    return true;
  } catch(e) {
    autoExport=false;
    log('Flow action failed: '+e.message);
    return false;
  }
}

$('stop').onclick = () => send({ type: 'stop' });
$('clearLog').onclick = () => { $('log').textContent = ''; };
$('clearStudioLog').onclick = () => { $('studioLog').textContent = ''; };
$('file').onchange = async (e) => {
  if (!e.target.files[0]) return;
  $('json').value = await e.target.files[0].text();
  refreshSceneCount();
};
$('json').oninput = refreshSceneCount;

async function startFlowQueue() {
  try {
    const scenes = parseScenes($('json').value).filter((s) => s.scene >= Number($('from').value));
    if (!scenes.length) throw new Error('No scenes at or after the start number.');
    const folder = $('folder').value.replace(/[\\/:*?"<>|]/g, '').trim() || 'flow_scenes';
    const retries = Number($('retries').value);
    const gap = Number($('gap').value);
    const stallTimeout = Number($('stallTimeout').value);
    const maxWait = Number($('maxWait').value);

    chrome.storage.local.set({ json: $('json').value, folder, retries, gap, stallTimeout, maxWait });
    $('progressBar').style.width = '0%';
    $('progressText').textContent = `0 / ${scenes.length}`;

    return await send({
      type: 'start',
      scenes,
      opts: {
        folder,
        retries: Number.isFinite(retries) ? retries : 3,
        gap: Number.isFinite(gap) ? gap : 4,
        stallTimeout: Number.isFinite(stallTimeout) ? stallTimeout : 120,
        maxWait: Number.isFinite(maxWait) ? maxWait : 600,
        settle: 4,
        minSize: 250
      }
    });
  } catch (e) {
    autoExport=false;
    log('Problem: ' + e.message);
    return false;
  }
}
$('start').onclick = startFlowQueue;

// ---------- Story Studio (ChatGPT / Claude / ElevenLabs, no API keys) ----------
let audioChunkCounter = 1;
let latestScenesJson = '';

async function sendStudio(msg) {
  try {
    studioLog('Opening '+msg.site+'...');
    const tab=await siteTab(msg.site);
    await chrome.scripting.executeScript({target:{tabId:tab.id},files:['assistant.js']});
    await chrome.tabs.sendMessage(tab.id,msg);
  } catch(e) { studioLog('Site action failed: '+e.message); }
}

let pendingTitle = '';
let plannedScenes = [];
let audioBusy = false;
let autoExport = false;
const projectTitle = () => $('studioTitle').value.trim().replace(/[\\/:*?"<>|]/g, '') || 'flow_project';
async function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  try {
    const result = await chrome.downloads.download({url, filename, saveAs:false, conflictAction:'uniquify'});
    if (result === undefined) throw new Error('Download failed.');
  } finally { setTimeout(()=>URL.revokeObjectURL(url), 60000); }
}
function formatScript(text,title) {
  let md=text.trim().replace(/^```(?:markdown|md)?\s*\n/i,'').replace(/\n```\s*$/,'').trim();
  if(!/^#\s+/m.test(md)) md='# '+title+'\n\n'+md;
  if(!/^##\s+Introduction\b/im.test(md)) {
    const lines=md.split('\n');
    const titleLine=lines.findIndex(l=>/^#\s+/.test(l));
    lines.splice(titleLine+1,0,'','## Introduction','');
    md=lines.join('\n');
  }
  if(!/^##\s+Conclusion\b/im.test(md)) {
    const paragraphs=md.split(/\n\s*\n/);
    const last=paragraphs[paragraphs.length-1];
    if(!last.startsWith('#') && paragraphs.length>3) paragraphs.splice(paragraphs.length-1,0,'## Conclusion');
    else paragraphs.push('## Conclusion');
    md=paragraphs.join('\n\n');
  }
  return md+'\n';
}
async function saveMarkdown(text, title) {
  text=formatScript(text,title);
  await saveBlob(new Blob([text],{type:'text/markdown'}), title+'/script.md');
  $('studioScript').value=text;
  await FlowMediaStore.put({project:title,kind:'script',index:0,blob:new Blob([text],{type:'text/markdown'})});
  await chrome.storage.local.set({studioScript:text, studioTitle:title});
}
$('btnLoadProject').onclick=async()=>{
  try {
    const title=projectTitle(), assets=await FlowMediaStore.list(title);
    if(!assets.length) throw new Error('No locally saved project with this title.');
    for(const [kind,id] of [['script','studioScript'],['transcript','studioTranscript']]) {
      const asset=assets.find(a=>a.kind===kind);
      if(asset) $(id).value=await asset.blob.text();
    }
    latestScenesJson='';
    const scenes=assets.find(a=>a.kind==='scenes');
    if(scenes) {
      latestScenesJson=await scenes.blob.text();
      $('json').value=latestScenesJson;
      const data=JSON.parse(latestScenesJson);
      if(data.type) $('studioType').value=data.type;
      if(data.aspect_ratio) $('studioRatio').value=data.aspect_ratio;
      refreshSceneCount();
    }
    $('mediaStatus').textContent=assets.length+' local assets loaded.';
    studioLog('Loaded local project '+title+'.');
  } catch(e) { studioLog(e.message); }
};
$('btnGenScript').onclick = () => {
  const idea = $('studioIdea').value.trim();
  const title = projectTitle();
  const site = $('studioWriter').value;
  if (!idea) return studioLog('Enter a story description first.');
  pendingTitle=title;
  const prompt = [
    `Write a complete spoken narration script for a video titled "${title}".`,
    `Story description: ${idea}`,
    'Return only a well-formatted Markdown document. Use a # title, ## Introduction, clearly titled ## sections for the main story, and a final ## Conclusion.',
    'Write natural spoken narration in paragraphs under each heading. Keep production notes, bullet lists, code fences and links out of the narration. Maintain consistent character names and descriptions throughout.'
  ].join('\n\n');
  chrome.storage.local.set({ studioTitle:title, studioIdea:idea });
  sendStudio({ type:'studioRunText', site, task:'script', prompt });
};
$('btnSaveMarkdown').onclick = async () => {
  try {
    if (!$('studioScript').value.trim()) throw new Error('No script to save.');
    await saveMarkdown($('studioScript').value,projectTitle());
    studioLog('Saved script.md.');
  } catch(e) { studioLog(e.message); }
};
async function makeLocalTranscript(title) {
  const assets=(await FlowMediaStore.list(title)).filter(a=>a.kind==='audio').sort((a,b)=>a.index-b.index);
  const context=new AudioContext();
  let offset=0, rows=[];
  try {
    for(const a of assets) {
      if(!a.text) throw new Error('Audio text is missing. Regenerate audio.');
      const buffer=await context.decodeAudioData(await a.blob.arrayBuffer());
      rows.push(...StudioTiming.align(a.text,buffer,offset));
      offset+=buffer.duration;
    }
  } finally { await context.close(); }
  if(!rows.length) throw new Error('No audio available.');
  const subtitles=StudioTiming.srt(rows);
  $('studioTranscript').value=subtitles;
  await chrome.storage.local.set({studioTranscript:subtitles});
  await FlowMediaStore.put({project:title,kind:'transcript',index:0,blob:new Blob([subtitles],{type:'application/x-subrip'})});
  await saveBlob(new Blob([subtitles],{type:'application/x-subrip'}),title+'/transcript.srt');
  studioLog('Saved locally estimated timestamps. Review or import corrected subtitles if needed.');
}
$('btnGenAudio').onclick = async () => {
  if(audioBusy) return studioLog('Audio generation is already running.');
  const title=projectTitle();
  audioBusy=true;
  try {
    studioLog('Opening ElevenLabs...');
    const tab=await siteTab('elevenlabs');
    const edited=$('studioScript').value.trim();
    if(edited) await FlowMediaStore.put({project:title,kind:'script',index:0,blob:new Blob([edited],{type:'text/markdown'})});
    const script=(await FlowMediaStore.list(title)).find(a=>a.kind==='script');
    if(!script) throw new Error('No saved narration script for this project.');
    const text=StudioTiming.spoken(await script.blob.text());
    if(!text) throw new Error('The saved script has no narration.');
    await chrome.scripting.executeScript({target:{tabId:tab.id},files:['assistant.js']});
    await FlowMediaStore.removeKind(title,'audio');
    const chunks=StudioTiming.split(text);
    for(let i=0;i<chunks.length;i++) {
      studioLog(`Generating audio chunk ${i+1}/${chunks.length} (${chunks[i].length} characters).`);
      const result=await chrome.tabs.sendMessage(tab.id,{type:'studioRunAudio',text:chunks[i],title,chunkIndex:i+1});
      if(!result?.ok) throw new Error(result?.error || 'Audio generation failed.');
    }
    await makeLocalTranscript(title);
    const wav=FlowRender.wav(await FlowRender.audioBuffer(title));
    await FlowMediaStore.put({project:title,kind:'audioMix',index:0,blob:wav});
    await saveBlob(wav,title+'/audio/narration.wav');
    studioLog('Saved combined narration.wav.');
  } catch(e) { studioLog('Audio error: '+e.message); }
  finally { audioBusy=false; }
};
$('btnMixAudio').onclick=async()=>{
  try {
    const title=projectTitle(), blob=FlowRender.wav(await FlowRender.audioBuffer(title));
    await FlowMediaStore.put({project:title,kind:'audioMix',index:0,blob});
    await saveBlob(blob,title+'/audio/narration.wav');
    studioLog('Saved combined WAV.');
  } catch(e) { studioLog(e.message); }
};
$('transcriptFile').onchange=async(e)=>{
  try {
    if(!e.target.files[0]) return;
    const raw=await e.target.files[0].text();
    StudioTiming.parse(raw);
    $('studioTranscript').value=raw;
    await FlowMediaStore.put({project:projectTitle(),kind:'transcript',index:0,blob:new Blob([raw],{type:'text/plain'})});
    await chrome.storage.local.set({studioTranscript:raw});
    studioLog('Imported timestamped subtitles.');
  } catch(err) { studioLog(err.message); }
};
$('btnGenScenes').onclick=()=>{
  try {
    const rows=StudioTiming.parse($('studioTranscript').value);
    const title=projectTitle(), type=$('studioType').value, ratio=$('studioRatio').value;
    plannedScenes=StudioTiming.scenes(rows,20);
    pendingTitle=title;
    const prompt=[
      `Create visual prompts for exactly 20 scenes for "${title}". Return only valid JSON.`,
      `Use this schema: {"title":${JSON.stringify(title)},"type":${JSON.stringify(type)},"aspect_ratio":${JSON.stringify(ratio)},"characters":[{"name":"...","appearance":"..."}],"scenes":[{"scene":1,"start":0,"end":5,"narration":"...","prompt":"..."}]}`,
      'Use the supplied scene numbers, start and end times, and narration exactly. Name every character present in the prompt. Describe every recurring character with the same fixed appearance, clothing and distinguishing features in every relevant prompt. Include each character present in the scene, plus setting, action, lighting and camera framing. Keep visual continuity across scenes.',
      'Timed scenes:\n'+JSON.stringify(plannedScenes)
    ].join('\n\n');
    chrome.storage.local.set({studioTranscript:$('studioTranscript').value});
    sendStudio({type:'studioRunText',site:$('studioWriter').value,task:'scenes',prompt});
  } catch(e) { studioLog(e.message); }
};
$('btnExportVideo').onclick=async()=>{
  const button=$('btnExportVideo');
  button.disabled=true;
  try {
    const title=projectTitle(), data=JSON.parse(latestScenesJson || $('json').value);
    const scenes=data.scenes || data;
    if(!Array.isArray(scenes) || !scenes.length) throw new Error('No scenes to export.');
    const blob=await FlowRender.render(title,scenes,data.aspect_ratio || $('studioRatio').value,
      p=>{$('mediaStatus').textContent='Rendering video: '+p+'%';},data.type || $('studioType').value);
    await FlowMediaStore.put({project:title,kind:'export',index:0,blob});
    await saveBlob(blob,title+'/final.webm');
    const clips=(await FlowMediaStore.list(title)).filter(a=>a.kind==='clip');
    for(const clip of clips) await saveBlob(clip.blob,title+'/clips/scene_'+clip.index+'.webm');
    $('mediaStatus').textContent='Video and clips saved locally.';
    studioLog('Exported final video and scene clips with audio.');
  } catch(e) { studioLog('Export error: '+e.message); }
  finally { button.disabled=false; }
};

function extractJson(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text.trim();
  const first = candidate.indexOf('{');
  const last = candidate.lastIndexOf('}');
  if (first >= 0 && last > first) return candidate.slice(first, last + 1);
  return candidate;
}

$('btnSendToFlow').onclick = () => {
  const raw = latestScenesJson || $('json').value;
  if (!raw) return studioLog('No scenes JSON available yet.');
  $('json').value = raw;
  $('folder').value = $('studioTitle').value.trim() || $('folder').value;
  refreshSceneCount();
  switchTab('flow');
  log('Loaded scenes JSON from Story Studio.');
};

$('btnRunFlow').onclick=async()=>{
  try {
    const scenes=parseScenes(latestScenesJson || $('json').value);
    if(!scenes.length) throw new Error('Generate scenes first.');
    if(!scenes.every(s=>s.title===projectTitle())) throw new Error('Project title must match the scenes JSON title.');
    $('json').value=latestScenesJson || $('json').value;
    $('from').value=0;
    autoExport=true;
    await startFlowQueue();
    if(autoExport) studioLog('Flow queue started. Video export follows a successful run.');
  } catch(e) { autoExport=false; studioLog(e.message); }
};

$('btnSaveProject').onclick = () => {
  const title = ($('studioTitle').value.trim() || 'flow_project').replace(/[\\/:*?"<>|]/g, '');
  const project = {
    title,
    type: $('studioType').value,
    aspect_ratio: $('studioRatio').value,
    idea: $('studioIdea').value,
    script: $('studioScript').value,
    transcript: $('studioTranscript').value,
    scenes_json: latestScenesJson || $('json').value
  };
  const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  chrome.runtime.sendMessage({ type: 'download', url, filename: `${title}/project.json` }, () => {
    URL.revokeObjectURL(url);
    studioLog(`Saved Downloads/${title}/project.json`);
  });
};

// ---------- Message listener ----------
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type === 'status') {
    if (flowTabId !== null && sender.tab && sender.tab.id !== flowTabId) return;
    log(msg.text);
    if(autoExport && msg.finished) {
      autoExport=false;
      if(msg.success) {
        switchTab('studio');
        $('btnExportVideo').click();
      } else studioLog('Flow stopped before export.');
    }
    if (msg.done !== undefined) $('from').value = msg.done + 1;
    if (msg.progress) {
      const { current, total } = msg.progress;
      const pct = total ? Math.round((current / total) * 100) : 0;
      $('progressBar').style.width = `${pct}%`;
      $('progressText').textContent = `${current} / ${total}`;
    }
  }

  if (msg.type === 'studioStatus') {
    studioLog(msg.text);
    if (msg.task === 'script' && msg.resultText) {
      $('studioScript').value = msg.resultText;
      saveMarkdown(msg.resultText, pendingTitle || projectTitle()).then(()=>studioLog('Saved script.md.')).catch(e=>studioLog(e.message));
    }
    if (msg.task === 'scenes' && msg.resultText) {
      let data;
      try {
        data=JSON.parse(extractJson(msg.resultText));
        if(!Array.isArray(data.scenes) || data.scenes.length!==20) throw new Error('Writer must return exactly 20 scenes.');
        const seen=new Set();
        data.scenes=data.scenes.map((s,i)=>{
          const number=Number(s.scene);
          const timing=plannedScenes.find(p=>p.scene===number);
          if(!timing || seen.has(number) || !String(s.prompt || '').trim()) throw new Error('Invalid or duplicate scene.');
          seen.add(number);
          const characters=Array.isArray(data.characters)?data.characters:[];
          const appearances=characters.filter(c=>String(s.prompt).toLowerCase().includes(String(c.name).toLowerCase()))
            .map(c=>c.name+': '+c.appearance).join('; ');
          return {...s,...timing,prompt:String(s.prompt)+(appearances?' Character appearance: '+appearances:'')};
        });
        data.title=pendingTitle || projectTitle();
        latestScenesJson=JSON.stringify(data,null,2);
      } catch(e) { studioLog('Invalid scenes JSON: '+e.message); return; }
      $('json').value = latestScenesJson;
      chrome.storage.local.set({ json: latestScenesJson });
      refreshSceneCount();
      const title=data.title;
      const blob=new Blob([latestScenesJson],{type:'application/json'});
      FlowMediaStore.put({project:title,kind:'scenes',index:0,blob}).then(()=>saveBlob(blob,title+'/scenes.json'))
        .then(()=>studioLog('Saved scenes.json locally and to Downloads.')).catch(e=>studioLog(e.message));
    }
  }
});

// ---------- Restore saved state ----------
chrome.storage.local.get([
  'json', 'folder', 'retries', 'gap', 'stallTimeout', 'maxWait',
  'studioTitle', 'studioIdea', 'studioScript', 'studioTranscript'
]).then((s) => {
  if (s.json) $('json').value = s.json;
  if (s.folder) $('folder').value = s.folder;
  if (s.retries !== undefined) $('retries').value = s.retries;
  if (s.gap !== undefined) $('gap').value = s.gap;
  if (s.stallTimeout !== undefined) $('stallTimeout').value = s.stallTimeout;
  if (s.maxWait !== undefined) $('maxWait').value = s.maxWait;
  if (s.studioTitle) $('studioTitle').value = s.studioTitle;
  if (s.studioIdea) $('studioIdea').value = s.studioIdea;
  if (s.studioScript) $('studioScript').value = s.studioScript;
  if (s.studioTranscript) $('studioTranscript').value = s.studioTranscript;
  refreshSceneCount();
});
