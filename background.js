importScripts('media-store.js');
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
  if (msg.type === 'storeAsset') {
    (async () => {
      try {
        const blob = await (await fetch(msg.url)).blob();
        await FlowMediaStore.put({ project: msg.project, kind: msg.kind, index: msg.index, text: msg.text, blob });
        sendResponse({ ok: true });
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
