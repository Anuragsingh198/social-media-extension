// Browser lifecycle and dispatch. Workflow state is supplied by the caller.
globalThis.StudioBrowser = (() => {
  const siteUrls={claude:'https://claude.ai/',elevenlabs:'https://elevenlabs.io/app/speech-synthesis',
    flow:'https://labs.google/fx/tools/flow'};
  function matchesSite(raw,site) {
    try {
      const u=new URL(raw);
      if(u.protocol!=='https:') return false;
      if(site==='claude') return u.hostname==='claude.ai';
      if(site==='elevenlabs') return u.hostname==='elevenlabs.io';
      return site==='flow' && (['flow.google','flow.google.com'].includes(u.hostname) ||
        u.hostname==='labs.google' && /\/flow(?:\/|$)/i.test(u.pathname));
    } catch {return false;}
  }
  function create({chrome,log,canRun=()=>true,uuid=()=>crypto.randomUUID(),wait=ms=>new Promise(r=>setTimeout(r,ms)),getCommand=()=>null}) {
    const openingTabs=new Map();let flowTabId=null,flowRun=null,activeTask=null;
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
          if(tab.status==='complete' && tab.url && !matchesSite(tab.url,site) && !tab.url.startsWith('chrome://'))
            throw new Error('Sign in or open '+site+' in its tab, then retry.');
          await wait(500);
        }
        throw new Error('Timed out loading '+site+'. Check its tab and retry.');
      })();
      openingTabs.set(site,task);
      try {return await task;} finally {openingTabs.delete(site);}
    }
    async function prepareFlowVisual(kind='video') {
      const tab=await siteTab('flow');flowTabId=tab.id;
      const installed=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>window.__storyStudioFlowVersion || 0});
      if(installed?.[0]?.result && installed[0].result!==7) throw new Error('Refresh the Flow tab after reloading the extension, then resume.');
      await chrome.scripting.executeScript({target:{tabId:tab.id},files:['content.js']});
      let result;
      try {result=await chrome.tabs.sendMessage(tab.id,{type:'flowMediaPreflight',kind});}
      catch {throw new Error('Refresh the Flow tab after reloading the extension, then resume.');}
      if(!result?.ok) throw new Error(result?.error || 'Flow media mode could not be checked. Refresh the Flow tab.');
    }
    async function browserTask(tabId,message) {
      if(!canRun()) return {ok:false,submitted:false,error:'Stopped before submission.'};
      const taskId=uuid(),workflowCommand=getCommand();
      let resolve,timer;
      const finished=new Promise(r=>{resolve=r;});
      activeTask={tabId,taskId,resolve};
      try {
        const reply=await chrome.tabs.sendMessage(tabId,{...message,taskId,workflowCommand,asyncReceipt:Boolean(workflowCommand)});
        if(!reply?.accepted) return reply;
        // Content work completes through a separate receipt, avoiding a multi-minute
        // pending Chrome API call. The backend fences this command independently.
        timer=setTimeout(()=>resolve({ok:false,error:'Browser task receipt timed out.'}),660000);
        return await finished;
      } finally {clearTimeout(timer);if(activeTask?.taskId===taskId) activeTask=null;}
    }
    async function generateVisual(item,opts) {
      if(!canRun()) return {success:false,submitted:false,error:'Stopped before submission.'};
      if(flowRun) throw new Error('A Story Studio visual is already generating.');
      if(flowTabId===null) throw new Error('Prepare the Flow tab before generation.');
      let resolve;const finished=new Promise(r=>{resolve=r;});
      const run={id:uuid(),resolve};flowRun=run;
      try {
        const response=await chrome.tabs.sendMessage(flowTabId,{type:'studioGenerateVisual',runId:run.id,item:{...item,workflowCommand:getCommand()},opts});
        if(!response?.ok) return {success:false,submitted:false,error:response?.error || 'Flow did not accept the visual. Check the Story Studio log.'};
        return await finished;
      } finally {if(flowRun===run) flowRun=null;}
    }
    async function interruptCurrentWait() {
      if(activeTask) await chrome.tabs.sendMessage(activeTask.tabId,{type:'studioStop',taskId:activeTask.taskId}).catch(()=>{});
      if(flowRun) await chrome.tabs.sendMessage(flowTabId,{type:'studioStopVisual',runId:flowRun.id})
        .catch(e=>log('Could not stop Flow generation: '+e.message));
    }
    function onMessage(msg,sender) {
      if(msg.type==='studioTaskResult' && activeTask && msg.taskId===activeTask.taskId && sender.tab?.id===activeTask.tabId) activeTask.resolve(msg.result);
      if(msg.type==='status' && flowRun && msg.runId===flowRun.id && (!sender.tab || sender.tab.id===flowTabId)) {
        log(msg.text);
        if(msg.finished) flowRun.resolve({success:Boolean(msg.success),submitted:msg.submitted,error:msg.error,...(msg.errorCode?{errorCode:msg.errorCode}:{}),...(msg.failureCategory?{failureCategory:msg.failureCategory}:{})});
      }
      if(msg.type==='studioStatus') log(msg.text);
    }
    chrome.runtime.onMessage.addListener(onMessage);
    function startLeaseChannel(id) {
      let port=null,closed=false,retry=null;
      function connect() {
        if(closed) return;
        try {
          port=chrome.runtime.connect({name:'story-studio-lease'});
          port.onDisconnect.addListener(()=>{if(!closed) retry=setTimeout(connect,1000);});port.postMessage({id});
        } catch {if(!closed) retry=setTimeout(connect,1000);}
      }
      connect();return ()=>{closed=true;clearTimeout(retry);try {port?.disconnect();} catch {}};
    }
    return {siteTab,prepareFlowVisual,browserTask,generateVisual,interruptCurrentWait,startLeaseChannel};
  }
  return {create,matchesSite};
})();
if(typeof module!=='undefined') module.exports=globalThis.StudioBrowser;
