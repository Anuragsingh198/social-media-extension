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
    return { scene, prompt, title, type, outputPath:typeof x.outputPath==='string'?x.outputPath:undefined, projectId:x.projectId };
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
let studioFlowRunId=null;
async function prepareFlowVideo(kind='video') {
  const tab=await siteTab('flow');
  flowTabId=tab.id;
  await chrome.scripting.executeScript({target:{tabId:tab.id},files:['content.js']});
  let result;
  try {result=await chrome.tabs.sendMessage(tab.id,{type:'flowMediaPreflight',kind});}
  catch {throw new Error('Refresh the Flow tab after reloading the extension, then resume.');}
  if(!result?.ok) throw new Error(result?.error || 'Flow video mode could not be checked. Refresh the Flow tab.');
}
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
    const response=await chrome.tabs.sendMessage(tab.id,msg);
    if(!response?.ok) throw new Error(response?.error || 'Flow did not accept the action.');
    return true;
  } catch(e) {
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
    log('Problem: ' + e.message);
    return false;
  }
}
$('start').onclick = startFlowQueue;

// ---------- Message listener ----------
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type === 'status') {
    if (flowTabId !== null && sender.tab && sender.tab.id !== flowTabId) return;
    log(msg.text);
    if(msg.runId && msg.runId===studioFlowRunId) studioLog(msg.text);
    if(globalThis.flowCompletion && msg.finished && msg.runId && msg.runId===studioFlowRunId)
      globalThis.flowCompletion({success:Boolean(msg.success),submitted:msg.submitted,error:msg.error});
    if (msg.done !== undefined) $('from').value = msg.done + 1;
    if (msg.progress) {
      const { current, total } = msg.progress;
      const pct = total ? Math.round((current / total) * 100) : 0;
      $('progressBar').style.width = `${pct}%`;
      $('progressText').textContent = `${current} / ${total}`;
    }
  }

  if (msg.type === 'studioStatus') studioLog(msg.text);
});

// ---------- Restore saved state ----------
chrome.storage.local.get([
  'json', 'folder', 'retries', 'gap', 'stallTimeout', 'maxWait',
  'studioTitle', 'studioIdea', 'studioRatio'
]).then((s) => {
  if (s.json) $('json').value = s.json;
  if (s.folder) $('folder').value = s.folder;
  if (s.retries !== undefined) $('retries').value = s.retries;
  if (s.gap !== undefined) $('gap').value = s.gap;
  if (s.stallTimeout !== undefined) $('stallTimeout').value = s.stallTimeout;
  if (s.maxWait !== undefined) $('maxWait').value = s.maxWait;
  if (s.studioTitle) $('studioTitle').value = s.studioTitle;
  if(s.studioRatio) $('studioRatio').value=s.studioRatio;
  if (s.studioIdea) $('studioIdea').value = s.studioIdea;
  refreshSceneCount();
});
