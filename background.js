importScripts('media-store.js','companion-client.js');
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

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
    if (attached) chrome.debugger.detach(target).catch(() => {});
  }
}

// Downloads & trusted clicks are done here because content scripts cannot use chrome.downloads or chrome.debugger.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if(msg.type==='storeTextResponse') {
    (async()=>{
      try {
        const {activeCompanionProject}=await chrome.storage.local.get('activeCompanionProject');
        const id=msg.projectId || activeCompanionProject?.id;
        if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id || '') || !['story','scenes'].includes(msg.task)) throw new Error('No active project.');
        await Companion.write('projects/'+id+'/assets/'+msg.task+'-response.txt',msg.text);
        sendResponse({ok:true});
      } catch(e) {sendResponse({ok:false,error:e.message});}
    })();
    return true;
  }
  if (msg.type === 'storeAsset') {
    (async () => {
      try {
        const blob = await (await fetch(msg.url)).blob();
        let localPath;
        if(msg.outputPath) {
          const {activeCompanionProject}=await chrome.storage.local.get('activeCompanionProject');
          const id=msg.projectId || (activeCompanionProject?.title===msg.project ? activeCompanionProject.id : null);
          if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id || '')) throw new Error('No active local project.');
          const ext=msg.kind==='audio' ? (blob.type.includes('wav')?'wav':'mp3') :
            (blob.type.includes('webm')?'webm':blob.type.includes('quicktime')?'mov':'mp4');
          localPath='projects/'+id+'/'+msg.outputPath+'.'+ext;
          await Companion.put(localPath,blob);
        }
        await FlowMediaStore.put({ project: msg.project, kind: msg.kind, index: msg.index, text: msg.text, sceneNumber: msg.sceneNumber, localPath, blob });
        sendResponse({ ok: true, localPath });
      } catch (e) { sendResponse({ ok: false, error: e.message }); }
    })();
    return true;
  }
  if (msg.type === 'download') {
    chrome.downloads.download(
      { url: msg.url, filename: msg.filename, conflictAction: 'uniquify', saveAs: false },
      (id) => sendResponse(chrome.runtime.lastError
        ? { ok: false, error: chrome.runtime.lastError.message }
        : { ok: true, id })
    );
    return true;
  }
  if (msg.type === 'trustedClick' && sender.tab) {
    trustedClick(sender.tab.id, msg.x, msg.y).then(sendResponse);
    return true;
  }
});
