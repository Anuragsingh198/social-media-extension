const $ = id=>document.getElementById(id);
const timeNow=()=>new Date().toLocaleTimeString([], {hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'});
const studioLog=t=>{
  $('studioLog').textContent+=`[${timeNow()}] ${t}\n`;
  $('studioLog').scrollTop=$('studioLog').scrollHeight;
};
$('clearStudioLog').onclick=()=>{$('studioLog').textContent='';};

// Reuse a matching tab in this window, or open the site's home page.
const siteUrls = {
  claude:'https://claude.ai/',
  elevenlabs:'https://elevenlabs.io/app/speech-synthesis',
  flow:'https://labs.google/fx/tools/flow'
};
function matchesSite(raw,site) {
  try {
    const u=new URL(raw);
    if(u.protocol!=='https:') return false;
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
async function prepareFlowVisual(kind='video') {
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
async function stopFlowGeneration(runId) {
  if(flowTabId===null || !runId) return;
  try {await chrome.tabs.sendMessage(flowTabId,{type:'studioStopVisual',runId});}
  catch(e) {studioLog('Could not stop Flow generation: '+e.message);}
}
chrome.runtime.onMessage.addListener((msg,sender)=>{
  if(msg.type==='status' && msg.runId && msg.runId===studioFlowRunId &&
    (!sender.tab || sender.tab.id===flowTabId)) {
    studioLog(msg.text);
    if(msg.finished && globalThis.flowCompletion)
      globalThis.flowCompletion({success:Boolean(msg.success),submitted:msg.submitted,error:msg.error});
  }
  if(msg.type==='studioStatus') studioLog(msg.text);
});
