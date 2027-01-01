importScripts('visual-recovery-store.js','companion-client.js','download-matching.js');
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
// The side panel can be throttled while a generation tab is active.
// Alarms wake the service worker independently of the panel's timers.
const leaseAlarm='story-studio-lease-keepalive';
const leasePorts=new Map();
chrome.runtime.onConnect.addListener(port=>{
  if(port.name!=='story-studio-lease') return;
  port.onMessage.addListener(message=>{
    if(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(message?.id || '')) leasePorts.set(port,message.id);
  });
  port.onDisconnect.addListener(()=>leasePorts.delete(port));
});
async function ensureLeaseAlarm() {
  if(!await chrome.alarms.get(leaseAlarm)) await chrome.alarms.create(leaseAlarm,{periodInMinutes:1});
}
ensureLeaseAlarm().catch(()=>{});
chrome.runtime.onStartup.addListener(()=>ensureLeaseAlarm().catch(()=>{}));
chrome.alarms.onAlarm.addListener(alarm=>{
  if(alarm.name!==leaseAlarm) return;
  (async()=>{
    const ids=[...new Set(leasePorts.values())];
    await Promise.all(ids.map(id=>
      Companion.post('/v1/access/keepalive',{id}).catch(()=>{})));
  })().catch(()=>{});
});

async function trustedClick(tabId, x, y) {
  const target = { tabId };
  let attached = false;
  try {
    await chrome.debugger.attach(target, '1.3');
    attached = true;
  } catch (e) {
    // Already attached or cannot attach
    if (!/Another debugger/i.test(e.message || '')) return { ok: false, error: e.message };
  }
  try {
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved', x, y
    });
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type: 'mousePressed', x, y, button: 'left', clickCount: 1
    });
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased', x, y, button: 'left', clickCount: 1
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    if (attached) await chrome.debugger.detach(target).catch(() => {});
  }
}

// Insert paragraphs through the browser's editing commands for rich-text editors.
async function trustedType(tabId,text) {
  const target={tabId};let attached=false;
  try {
    await chrome.debugger.attach(target,'1.3');attached=true;
    const command=(method,params)=>chrome.debugger.sendCommand(target,method,params);
    // The content script has selected the editor's contents with a DOM Range.
    await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});
    await command('Input.dispatchKeyEvent',{type:'keyUp',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});
    await command('Input.insertText',{text:String(text)});
    return {ok:true};
  } catch(e) {return {ok:false,error:e.message};}
  finally {if(attached) await chrome.debugger.detach(target).catch(()=>{});}
}

// Downloads & trusted clicks are done here because content scripts cannot use chrome.downloads or chrome.debugger.
function handleStudioMessageInner(msg, sender, sendResponse) {
  if(msg.type==='saveAudioVersionMarker' && sender.tab) {
    (async()=>{
      try {
        if(!/^https:\/\/elevenlabs\.io\//.test(sender.tab.url || '') ||
          !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(msg.projectId || '') ||
          !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(msg.base || '')) throw new Error('Invalid version marker.');
        await Companion.write('projects/'+msg.projectId+'/assets/'+msg.base+'-version.json',JSON.stringify(msg.marker),'application/json');
        sendResponse({ok:true});
      } catch(e) {sendResponse({ok:false,error:e.message});}
    })();
    return true;
  }
  if(msg.type==='audioEditorDiagnostic' && sender.tab) {
    (async()=>{
      try {
        if(!/^https:\/\/elevenlabs\.io\//.test(sender.tab.url || '') ||
          !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(msg.projectId || '') ||
          !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(msg.base || '')) throw new Error('Invalid diagnostic.');
        await Companion.write('projects/'+msg.projectId+'/assets/'+msg.base+'-editor-diagnostic.json',
          JSON.stringify({expected:msg.expected,candidates:msg.candidates},null,2),'application/json');
        sendResponse({ok:true});
      } catch(e) {sendResponse({ok:false,error:e.message});}
    })();
    return true;
  }
  if(msg.type==='trustedType' && sender.tab) {
    trustedType(sender.tab.id,msg.text).then(sendResponse);
    return true;
  }
  if((msg.type==='collectAudioDownload' || msg.type==='findExistingAudioDownload') &&
    (msg.type==='findExistingAudioDownload' ? !sender.tab && sender.id===chrome.runtime.id : Boolean(sender.tab))) {
    (async()=>{
      try {
        if((sender.tab && !/^https:\/\/elevenlabs\.io\//.test(sender.tab.url || '')) ||
          !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(msg.projectId || '') ||
          !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(msg.base || '') ||
          !Number.isFinite(msg.started)) throw new Error('Invalid audio download request.');
        const items=await chrome.downloads.search({startedAfter:new Date(msg.started-500).toISOString(),orderBy:['startTime']});
        const match=matchAudioDownload(items,msg.started,true);
        if(match.ambiguous) throw new Error('Multiple audio downloads match. Use Recovery options to import the correct file.');
        const item=match.item;
        if(!item || item.state==='in_progress') return sendResponse({ok:true,pending:true,found:Boolean(item)});
        if(item.state!=='complete') throw new Error('ElevenLabs download was interrupted.');
        const saved=await Companion.post('/v1/import-download',{project:msg.projectId,base:msg.base,source:item.filename});
        sendResponse({ok:true,localPath:'projects/'+msg.projectId+'/'+saved.file});
      } catch(e) {sendResponse({ok:false,error:e.message});}
    })();
    return true;
  }
  if(msg.type==='storeTextResponse') {
    (async()=>{
      try {
        const {activeCompanionProject}=await chrome.storage.local.get('activeCompanionProject');
        const id=msg.projectId || activeCompanionProject?.id;
        if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id || '') || !['story','scenes','visuals'].includes(msg.task)) throw new Error('No active project.');
        await Companion.write('projects/'+id+'/assets/'+msg.task+'-response.txt',msg.text);
        sendResponse({ok:true});
      } catch(e) {sendResponse({ok:false,error:e.message});}
    })();
    return true;
  }
  if(msg.type==='recoverStagedAsset') {
    (async()=>{
      try {
        if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(msg.projectId || '') ||
          !/^(images|videos)\/[a-zA-Z0-9_-]+$/.test(msg.outputPath || '')) throw new Error('Invalid recovery target.');
        const project='recovery:'+msg.projectId;
        const assets=await VisualRecoveryStore.list(project);
        const asset=assets.find(a=>a.index===msg.outputPath && a.kind===msg.kind);
        if(!asset) return sendResponse({ok:true,recovered:false});
        await Companion.put(asset.localPath,asset.blob);
        await VisualRecoveryStore.remove(project,asset.kind,asset.index);
        sendResponse({ok:true,recovered:true,localPath:asset.localPath});
      } catch(e) {sendResponse({ok:false,error:e.message});}
    })();
    return true;
  }
  if(msg.type==='storeAsset' && sender.tab) {
    (async()=>{
      try {
        const host=new URL(sender.tab.url || '').hostname;
        const flow=host==='labs.google' || host==='flow.google' || host==='flow.google.com';
        if(!flow || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(msg.projectId || '') ||
          !/^(images|videos)\/[a-zA-Z0-9_-]+$/.test(msg.outputPath || '') ||
          !['image','video'].includes(msg.kind) ||
          !msg.outputPath.startsWith(msg.kind==='image'?'images/':'videos/') ||
          typeof msg.url!=='string' || !msg.url.startsWith('data:')) throw new Error('Invalid Story Studio visual.');
        const blob=await (await fetch(msg.url)).blob();
        const ext=msg.kind==='image'?(blob.type.includes('jpeg')?'jpg':blob.type.includes('webp')?'webp':'png'):
          (blob.type.includes('webm')?'webm':blob.type.includes('quicktime')?'mov':'mp4');
        const localPath='projects/'+msg.projectId+'/'+msg.outputPath+'.'+ext;
        // Preserve the output locally until the companion confirms the upload.
        await VisualRecoveryStore.put({project:'recovery:'+msg.projectId,kind:msg.kind,index:msg.outputPath,localPath,blob}).catch(()=>{});
        await Companion.put(localPath,blob);
        await VisualRecoveryStore.remove('recovery:'+msg.projectId,msg.kind,msg.outputPath).catch(()=>{});
        sendResponse({ok:true,localPath});
      } catch(e) {sendResponse({ok:false,error:e.message});}
    })();
    return true;
  }
  if (msg.type === 'trustedClick' && sender.tab) {
    trustedClick(sender.tab.id, msg.x, msg.y).then(sendResponse);
    return true;
  }
}
// Content callbacks are fenced to the command that launched them. Late callbacks
// from a previous profile/run cannot borrow a replacement run's lease.
function handleStudioMessage(msg,sender,sendResponse) {
  const writes=new Set(['storeAsset','storeTextResponse','saveAudioVersionMarker','audioEditorDiagnostic','collectAudioDownload','trustedClick','trustedType']);
  if(sender.tab && writes.has(msg.type) && msg.projectId) {
    (async()=>{
      try {
        const health=await Companion.json('/v1/health');
        if(health.backendWorkflows) await Companion.post('/v1/workflow/validate',{project:msg.projectId,command:msg.workflowCommand || null});
        if(!handleStudioMessageInner(msg,sender,sendResponse)) sendResponse({ok:false,error:'Unsupported browser callback.'});
      } catch(e) {sendResponse({ok:false,error:e.message});}
    })();
    return true;
  }
  return handleStudioMessageInner(msg,sender,sendResponse);
}
chrome.runtime.onMessage.addListener(handleStudioMessage);
importScripts('studio-timing.js','visual-plan.js','json-repair.js','packages/domain/src/plans.js',
  'apps/extension/src/adapters/browser.js','apps/extension/src/services/assets.js',
  'apps/extension/src/services/workflow-core.js','apps/extension/src/services/workflow-worker.js');
