(() => {
  let workflowCommand=null,workflowProject=null;
  const sendWorker=message=>chrome.runtime.sendMessage({...message,
    ...(workflowProject?{projectId:message.projectId || workflowProject}:{}),
    ...(workflowCommand?{workflowCommand}:{})});

  if (window.__storyStudioFlowVersion) return;
  window.__storyStudioFlowVersion=8;

  let running = false;
  let stopRequested = false;
  let activeRunId = null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const report = (text, extra = {}) => {
    try {
      if (!chrome.runtime?.id) return;
      sendWorker({ type: activeRunId?'status':'studioStatus', text, runId:activeRunId, ...extra }).catch(() => {});
    } catch {}
  };

  // ---------- auto-detect prompt box and Generate button ----------
  const isVisible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };

  function autoFindPrompt() {
    const candidates = [...document.querySelectorAll('textarea, [contenteditable="true"], input[type="text"]')]
      .filter((el) => isVisible(el) && !el.disabled && el.getAttribute('aria-hidden') !== 'true');
    if (!candidates.length) return null;
    // Prefer the largest / lowest composer box on the page (Flow's prompt bar is at the bottom)
    candidates.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return (rb.bottom + rb.width * 0.2) - (ra.bottom + ra.width * 0.2);
    });
    return candidates[0];
  }

  function autoFindGenerateButton(promptEl) {
    // Other Flow controls include Create collection and Add ingredients.
    // Only select an explicitly labeled generation control.
    const matches=b=>[b.getAttribute('aria-label'),b.getAttribute('title'),b.innerText,
      ...(b.getAttribute('aria-labelledby') || '').split(/\s+/).map(id=>document.getElementById(id)?.textContent)]
      .some(s=>/^(start generation|generate(?: (?:image|video))?|send|submit)$/i.test((s || '').trim()));
    let container=promptEl?.parentElement;
    for(let i=0;i<6 && container;i++,container=container.parentElement) {
      const local=[...container.querySelectorAll('button, [role="button"]')].filter(b=>isVisible(b) && matches(b));
      if(local.length===1) return local[0];
      if(local.length>1) return null;
    }
    const global=[...document.querySelectorAll('button, [role="button"]')].filter(b=>isVisible(b) && matches(b));
    return global.length===1?global[0]:null;
  }

  // ---------- virtual cursor overlay & realistic click ----------
  function ensureCursor() {
    let cur = document.getElementById('__storyStudioCursor');
    if (cur) return cur;
    cur = document.createElement('div');
    cur.id = '__storyStudioCursor';
    cur.style.cssText = [
      'position:fixed', 'z-index:2147483647', 'pointer-events:none',
      'width:18px', 'height:18px', 'border-radius:50%',
      'background:rgba(99,102,241,0.9)', 'border:2px solid #fff',
      'box-shadow:0 2px 10px rgba(0,0,0,0.45)',
      'transform:translate(-50%,-50%)',
      'transition:left 0.45s ease, top 0.45s ease, transform 0.12s ease',
      'left:50vw', 'top:50vh'
    ].join(';');
    document.body.appendChild(cur);
    return cur;
  }

  function removeCursor() {
    const cur = document.getElementById('__storyStudioCursor');
    if (cur) cur.remove();
  }

  async function moveAndClick(el) {
    el.scrollIntoView({ behavior: 'instant', block: 'center' });
    await sleep(100);
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const cur = ensureCursor();
    cur.style.left = `${x}px`;
    cur.style.top = `${y}px`;
    await sleep(420);
    cur.style.transform = 'translate(-50%,-50%) scale(0.75)';
    await sleep(90);
    if(stopRequested) throw new Error('Stopped before clicking.');
    if (typeof el.focus === 'function') el.focus({preventScroll:true});
    const current=el.getBoundingClientRect(), clickX=current.left+current.width/2, clickY=current.top+current.height/2;
    const hit=document.elementFromPoint(clickX,clickY);
    if(!el.isConnected || !hit || !(el===hit || el.contains(hit)))
      throw new Error('Flow control moved or is covered. No click was sent.');
    let clicked = false;
    try {
      if (chrome.runtime?.id) {
        const res = await sendWorker({ type: 'trustedClick', x:clickX, y:clickY });
        clicked = Boolean(res && res.ok);
      }
    } catch {}
    if (!clicked) {
      const target = hit;
      const evOpts = { bubbles: true, cancelable: true, composed: true, view: window, clientX: clickX, clientY: clickY, button: 0, buttons: 1 };
      target.dispatchEvent(new PointerEvent('pointerdown', evOpts));
      target.dispatchEvent(new MouseEvent('mousedown', evOpts));
      target.dispatchEvent(new PointerEvent('pointerup', { ...evOpts, buttons: 0 }));
      target.dispatchEvent(new MouseEvent('mouseup', { ...evOpts, buttons: 0 }));
      target.dispatchEvent(new MouseEvent('click', { ...evOpts, buttons: 0 }));
    }
    cur.style.transform = 'translate(-50%,-50%) scale(1)';
  }

  // ---------- typing the prompt ----------
  function typeInto(el, text) {
    el.focus();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    const sel = window.getSelection();
    sel.removeAllRanges();
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.addRange(range);
    document.execCommand('insertText', false, text);
  }

  // Rich-text editors may represent line breaks as separate block elements.
  const promptComparable = text => String(text || '').replace(/[\u200B\uFEFF\s]/g,'').normalize('NFC');
  function promptMatches(el,expected) {
    const values='value' in el?[el.value]:[el.innerText,el.textContent];
    return values.some(value=>promptComparable(value)===promptComparable(expected));
  }

  // ---------- watching for new images & videos ----------
  const srcOf = (el) => el.currentSrc || el.src || '';

  function allMedia() {
    const imgs = [...document.images]
      .filter((i) => srcOf(i))
      .map((el) => ({ el, url: srcOf(el), kind: 'image' }));
    const vids = [...document.querySelectorAll('video')]
      .filter((v) => srcOf(v))
      .map((el) => ({ el, url: srcOf(el), kind: 'video' }));
    return [...imgs, ...vids];
  }

  function isReadyMedia(item, minSize) {
    if (item.kind === 'video') {
      if(item.el.readyState<2 && item.el.preload==='none') item.el.preload='auto';
      return item.el.readyState >= 2;
    }
    return item.el.complete && item.el.naturalWidth >= minSize && item.el.naturalHeight >= minSize;
  }

  // Best-effort detection of Flow still actively generating
  function isGenerating() {
    const busy = document.querySelector('[aria-busy="true"], [role="progressbar"], .loading, .spinner');
    if (busy) return true;
    const textNodes = [...document.querySelectorAll('[role="status"], [aria-live]')];
    return textNodes.some((n) => /generating|creating|rendering|processing|in progress/i.test(n.textContent || ''));
  }

  // Best-effort detection of a generation error message that appeared during this attempt
  function flowErrorNotices() {
    return [...document.querySelectorAll('[role="alert"], [aria-live="assertive"], .error')].map(el=>(el.textContent || '').trim()).filter(text=>/fail|error|invalid|unsupported|rejected|couldn'?t generate|unable to generate|try again|something went wrong|policy|credits/i.test(text));
  }
  function detectError(before=[]) {
    const prior=new Map();for(const text of before)prior.set(text,(prior.get(text)||0)+1);
    const current=new Map();
    for(const text of flowErrorNotices()){
      current.set(text,(current.get(text)||0)+1);
      if(current.get(text)>(prior.get(text)||0))return text.slice(0,1000);
    }
    return null;
  }
  function flowFailure(reason) {
    if(/content policy|safety|unsafe|minor|blocked|sexual|violence|hate/i.test(reason))return {errorCode:'FLOW_CONTENT_BLOCKED',category:'policy'};
    if(/insufficient credits|not enough credits|out of credits|credit balance/i.test(reason))return {errorCode:'FLOW_CREDITS',category:'credits'};
    if(/network|failed to fetch|service unavailable|connection|HTTP [45]\d\d/i.test(reason))return {errorCode:'FLOW_SERVICE_ERROR',category:'network'};
    if(/prompt (?:is )?too long|unsupported (?:prompt format|syntax|parameters?|characters?)|invalid prompt (?:format|syntax|parameters?)|prompt exceeds/i.test(reason))return {errorCode:'FLOW_INVALID_PROMPT',category:'format'};
    if(/prompt.{0,40}reject|invalid prompt|unsupported prompt|prompt.{0,40}not supported/i.test(reason))return {errorCode:'FLOW_PROMPT_REJECTED',category:'rejection'};
    if(/temporar|try again later|generation failed|unable to generate/i.test(reason))return {errorCode:'FLOW_TEMPORARY',category:'temporary'};
    return {errorCode:'FLOW_UNKNOWN_FAILURE',category:'unknown'};
  }
  function unusualActivityWarning() {
    const text=document.body?.innerText || '';
    return /(?:we noticed|we've noticed|we’ve noticed) (?:some )?unusual activity/i.test(text);
  }
  function activityWarningError() {
    const error=new Error('Flow reported unusual activity. Automation stopped. Review the warning and Flow Help Center before continuing.');error.code='ACCOUNT_RESTRICTED';return error;
  }

  function flowBlockedCount() {
    const text=(document.body?.innerText || '').replace(/\s+/g,' ');
    return (text.match(/this result was blocked because it may include a minor in an unsafe context/ig) || []).length;
  }
  const flowBlockedReason='Flow blocked this generation under its child-safety rules. Review the result in Flow and use Send feedback if you believe this is an error. Automatic generation has stopped.';

  // Dynamically waits until new image/video appears and settles.
  // While Flow reports active generation, it keeps waiting past the soft stall timeout.
  async function waitForMedia(seen, opts, expectedType) {
    const start = Date.now();
    const softStallMs = (opts.stallTimeout || 120) * 1000;
    const hardCapMs = (opts.maxWait || 600) * 1000;
    let found = [];
    let lastChange = 0;
    let lastHeartbeat = 0;

    while (Date.now() - start < hardCapMs) {
      if (stopRequested) return { status: 'stopped' };
      if(unusualActivityWarning()) throw activityWarningError();
      if(flowBlockedCount()>(opts.blockedBefore || 0))return {status:'blocked',reason:flowBlockedReason};

      const now = allMedia().filter((m) => {
        if (seen.has(m.url) || (expectedType && m.kind !== expectedType)) return false;
        return isReadyMedia(m, opts.minSize);
      });

      const unique = [];
      const seenUrl = new Set();
      for (const m of now) {
        if (!seenUrl.has(m.url)) { seenUrl.add(m.url); unique.push(m); }
      }

      const key = unique.map((u) => u.url).join('|');
      if (key !== found.map((f) => f.url).join('|')) {
        if (!found.length && unique.length) {
          report(`Detected ${unique.length} new ${unique[0].kind}(s), finalizing...`);
        }
        found = unique;
        lastChange = Date.now();
      }

      const err = detectError(opts.errorsBefore || []);
      if (err) return {status:'error',reason:err,...flowFailure(err)};
      if (found.length && !isGenerating() && Date.now() - lastChange >= opts.settle * 1000) {
        return {status:'ok',items:found};
      }

      const elapsed = Date.now() - start;
      const busy = isGenerating();
      if (elapsed - lastHeartbeat >= 15000) {
        lastHeartbeat = elapsed;
        const secs = Math.round(elapsed / 1000);
        report(`Waiting (${secs}s)${busy ? ' — Flow is still generating...' : '...'}`);
      }

      // If no media has appeared and Flow is NOT busy for longer than softStallMs, treat as failed so we retry.
      if (!found.length && !busy && elapsed >= softStallMs) {
        return { status: 'error', reason: `No output after ${Math.round(elapsed / 1000)}s` };
      }

      await sleep(1000);
    }

    return { status: 'error', reason: `Timed out after ${Math.round(hardCapMs / 1000)}s` };
  }

  // ---------- downloading ----------
  function flowEditPath(raw=location.href) {
    try {return /\/project\/[^/]+\/edit\/[^/]+\/?$/.test(new URL(raw,location.href).pathname)?new URL(raw,location.href).pathname.replace(/\/$/,''):null;}catch{return null;}
  }
  function flowDownloadButton(root) {
    const candidates=[...root.querySelectorAll('button,[role="button"],a[download]')].filter(isVisible);
    const labels=el=>[el.getAttribute('aria-label'),el.getAttribute('title'),el.innerText,
      ...(el.getAttribute('aria-labelledby') || '').split(/\s+/).map(id=>document.getElementById(id)?.textContent)].filter(Boolean).map(text=>text.trim());
    const named=candidates.filter(el=>labels(el).some(text=>/^(download|download media|download video|download clip)$/i.test(text)));
    const preferred=named.filter(el=>labels(el).some(text=>/^download media$/i.test(text)));
    const pool=preferred.length?preferred:named;
    return pool.length===1?pool[0]:null;
  }
  function flowEditorMatches(item) {
    const path=flowEditPath();
    if(!path) return false;
    if(item.editPath) return path===item.editPath;
    const expected=promptComparable(item.prompt);
    if(expected.length<40) return false;
    // The editor may have several hidden preview videos and a different blob URL.
    // Match the saved submitted prompt in history, excluding the editable composer.
    return [...document.querySelectorAll('p,span,div,[role="paragraph"]')].some(el=>isVisible(el)&&
      !el.closest('textarea,input,[contenteditable="true"]')&&
      [el.innerText,el.textContent].some(text=>promptComparable(text)===expected));
  }
  function flowMatchingLink(item,mediaElement) {
    const links=[...document.querySelectorAll('a[href]')].filter(link=>isVisible(link)&&flowEditPath(link.href));
    if(item.editPath){const exact=links.filter(link=>flowEditPath(link.href)===item.editPath);return exact[0] || null;}
    const live=mediaElement?.isConnected && srcOf(mediaElement)===item.url?mediaElement:
      [...document.querySelectorAll('video,img')].find(el=>srcOf(el)===item.url);
    const own=live?.closest('a[href]');if(own && flowEditPath(own.href))return own;
    const expected=promptComparable(item.prompt);
    if(expected.length<40)return null;
    const matching=links.filter(link=>[...link.querySelectorAll('p,span,div,[role="paragraph"]')].some(el=>
      !el.closest('[contenteditable="true"],textarea') && [el.innerText,el.textContent].some(text=>promptComparable(text)===expected)));
    const paths=new Set(matching.map(link=>flowEditPath(link.href)));
    return paths.size===1?matching[0]:null;
  }
  async function openMatchingFlow(item,mediaElement) {
    const originalLink=mediaElement && srcOf(mediaElement)===item.url?mediaElement.closest('a[href]'):null;
    const originalPath=originalLink?flowEditPath(originalLink.href):null;
    if(!item.editPath && originalPath){
      item={...item,editPath:originalPath};
      const receipt=await sendWorker({type:'rememberFlowOutput',...item});
      if(!receipt?.ok)throw new Error(receipt?.error || 'Could not save the generated clip identity.');
    }
    for(let attempt=0;attempt<30;attempt++){
      if(stopRequested)throw new Error('Stopped while locating the saved clip.');
      if(flowEditorMatches(item))return item;
      const link=flowMatchingLink(item,mediaElement);
      if(link){
        const editPath=flowEditPath(link.href);item={...item,editPath};
        const receipt=await sendWorker({type:'rememberFlowOutput',...item,editPath});
        if(!receipt?.ok)throw new Error(receipt?.error || 'Could not save the exact clip identity.');
        await moveAndClick(link);
      }
      await sleep(500);
    }
    return item;
  }
  async function nativeFlowDownload(item,mediaElement) {
    if(item.kind!=='video') throw new Error('Use the matching image download in Flow and import it in Recovery.');
    item=await openMatchingFlow(item,mediaElement);
    let download;
    if(flowEditorMatches(item) && flowBlockedCount()>0){const error=new Error(flowBlockedReason);error.code='FLOW_CONTENT_BLOCKED';throw error;}
    if(flowEditorMatches(item)) download=flowDownloadButton(document);
    // A gallery control must belong to the exact generated tile.
    const ownImages=new Set(mediaElement?.parentElement?.querySelectorAll('img') || []);
    for(let root=download?null:mediaElement?.parentElement;root && root!==document.body;root=root.parentElement){
      const others=[...root.querySelectorAll('video')].filter(el=>srcOf(el)&&srcOf(el)!==item.url);
      const otherImages=[...root.querySelectorAll('img')].filter(el=>!ownImages.has(el) && (el.naturalWidth>=120 || (el.getBoundingClientRect?.().width || 0)>=120));
      if(others.length || otherImages.length) break;
      root.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
      download=flowDownloadButton(root);if(download) break;
    }
    if(!download && mediaElement?.isConnected){
      const link=mediaElement.closest('a[href]');
      let expectedPath=link?flowEditPath(link.href):null;
      const before=flowEditPath();
      await moveAndClick(link || mediaElement);
      for(let attempt=0;attempt<20&&!download;attempt++){
        await sleep(200);
        // Without a saved link identity, require the exact submitted prompt in the editor.
        if(flowEditorMatches({...item,...(expectedPath?{editPath:expectedPath}:{})})){
          download=flowDownloadButton(document);
          if(download && expectedPath)item={...item,editPath:expectedPath};
        }
      }
    }
    if(!download) throw new Error('The selected Flow editor does not match this task yet. Open the generated clip and resume so Story Studio can use its download icon; do not reset the generation.');
    if(flowEditorMatches(item)){
      const remembered=await sendWorker({type:'rememberFlowOutput',...item,editPath:flowEditPath()});
      if(!remembered?.ok)throw new Error(remembered?.error || 'Could not retain the selected clip identity.');
    }
    const begun=await sendWorker({type:'beginFlowDownload',...item});
    if(!begun?.ok) throw new Error(begun?.error || 'Could not track the Flow download.');
    if(!begun.alreadyStarted){
      report('Clicking the selected clip’s download icon...');
      await moveAndClick(download);
      for(let attempt=0;attempt<15;attempt++){
        await sleep(150);
        const originals=[...document.querySelectorAll('[role="menuitem"],[role="option"],button,span')]
          .filter(el=>isVisible(el)&&/^(?:\d+p\s*)?original(?:\s+size)?(?:\s+\d+p)?$/i.test((el.innerText || el.textContent || '').replace(/\s+/g,' ').trim()));
        if(originals.length){await moveAndClick(originals[0].closest('[role="menuitem"],[role="option"],button') || originals[0]);break;}
      }
    }
    report('Waiting for Flow’s original video download...');
    const deadline=Date.now()+120000;
    while(Date.now()<deadline){
      if(stopRequested)throw new Error('Download wait stopped. The existing clip and download record are retained.');
      const result=await sendWorker({type:'collectFlowDownload',...item});
      if(!result?.ok)throw new Error(result?.error || 'Could not collect the Flow video download.');
      if(result.localPath)return result.localPath;
      await sleep(1000);
    }
    throw new Error('The Flow download is still pending. Check Chrome Downloads and resume; the video will not be generated again.');
  }
  async function saveVisual(url,kind,outputPath,projectId,mediaElement,prompt) {
    const item={url,kind,outputPath,projectId,prompt};
    const remembered=await sendWorker({type:'rememberFlowOutput',...item});
    if(!remembered?.ok) throw new Error(remembered?.error || 'Could not preserve the generated output reference.');
    report('Downloading generated '+kind+'...',{outputConfirmed:true,phase:'downloading'});
    if(kind==='video') return nativeFlowDownload(item,mediaElement);
    let workerError;
    if(url.startsWith('https:')) {
      const result=await sendWorker({type:'downloadFlowOutput',...item});
      if(result?.ok) return result.localPath;
      workerError=result?.error;
      if(workerError?.includes('companion upload failed')) throw new Error(workerError);
    }
    let blob;
    try {
      const response=await fetch(url,{credentials:'include',signal:AbortSignal.timeout(120000)});
      if(response.ok)blob=await response.blob();
    }catch { /* Try Flow's own original-size downloader below. */ }
    if(!blob){
      if(kind==='video')return nativeFlowDownload(item,mediaElement);
      throw new Error(workerError || 'Flow generated the image, but reading it failed. Use its Download control and import it in Recovery.');
    }
    const dataUrl=await new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('Could not read the generated media bytes. The output reference is retained.'));reader.readAsDataURL(blob);
    });
    const stored=await sendWorker({type:'storeAsset',url:dataUrl,kind,outputPath,projectId});
    if(!stored?.ok) throw new Error(stored?.error || 'Could not store media.');
    return stored.localPath;
  }

  async function selectMediaMode(kind='video') {
    const controls=()=>[...document.querySelectorAll('button, [role="tab"], [role="button"], [role="radio"], input[type="radio"], [role="switch"], label, span')].filter(isVisible);
    const label=el=>[el.getAttribute('aria-label'),el.getAttribute('title'),el.innerText,el.textContent,
      ...(el.getAttribute('aria-labelledby') || '').split(/\s+/).map(id=>document.getElementById(id)?.textContent),
      ...[...(el.labels || [])].map(l=>l.textContent)].filter(Boolean).map(s=>s.trim()).filter(Boolean);
    const matches=(el,re)=>label(el).some(s=>re.test(s));
    const pattern=new RegExp('^'+kind+'s?(?:\\s+mode)?$','i');
    const findMode=()=>{
      const candidates=controls().filter(el=>matches(el,pattern));
      // Flow can use a visible text label with a visually hidden radio input.
      const semantic=candidates.find(el=>el.matches('button, [role="radio"], [role="tab"], [role="button"], input[type="radio"], label'));
      const el=semantic || candidates[0];
      return el && (el.closest('button, [role="radio"], [role="tab"], [role="button"], label') || el);
    };
    const agent=controls().find(el=>matches(el,/^flow agent$/i));
    const on=el=>el && (el.checked===true || el.getAttribute('aria-checked')==='true' ||
      el.getAttribute('aria-pressed')==='true' || ['checked','on','active'].includes(el.getAttribute('data-state')));
    const selected=el=>on(el) || el.getAttribute('aria-selected')==='true' ||
      ['checked','active','on'].includes(el.getAttribute('data-state')) ||
      Boolean(el.control?.checked || el.querySelector('input[type="radio"]:checked, [aria-checked="true"], [data-state="checked"]'));
    if(on(agent)) throw new Error('Flow Agent is enabled. Turn it off, then resume.');
    let mode=findMode(), opened=false, trigger;
    try {
      if(!mode) {
        const buttons=controls().filter(el=>el.matches('button, [role="button"]'));
        trigger=buttons.find(el=>matches(el,/^(settings trigger|generation settings|model settings)$/i)) ||
          buttons.find(el=>label(el).some(s=>/^(nano banana|imagen|veo)(?:\s|$)/i.test(s)));
        if(trigger) {
          trigger.click();opened=true;
          for(let i=0;i<10 && !mode;i++) {await sleep(150);mode=findMode();}
        }
      }
      if(!mode) throw new Error('Could not find '+kind+' mode in Flow Settings. Open the mode menu and check the controls.');
      if(!selected(mode)) {mode.click();await sleep(500);}
    } finally {
      // Close the settings popover only if we opened it and its modes remain visible.
      if(opened && findMode() && trigger?.isConnected) trigger.click();
    }
  }

  // ---------- Generate one Story Studio visual ----------
  async function generateStudioVisual(item,opts) {
    running=true;stopRequested=false;
    let submitted=false,outputConfirmed=false;
    try {
      await selectMediaMode(item.type);
      if(stopRequested) throw new Error('Stopped before generation.');
      const seen=new Set(allMedia().map(m=>m.url));
      const box=autoFindPrompt();
      if(!box) throw new Error('Prompt box not found on this page.');
      await moveAndClick(box);
      if(stopRequested) throw new Error('Stopped before generation.');
      typeInto(box,item.prompt);
      await sleep(800);
      if(!promptMatches(box,item.prompt)) throw new Error('Prompt did not match the Flow editor. Nothing was submitted.');
      let btn=autoFindGenerateButton(box);
      for(let i=0;i<10 && (!btn || btn.disabled || btn.getAttribute('aria-disabled')==='true');i++) {
        await sleep(500);btn=autoFindGenerateButton(box);
      }
      if(!btn || btn.disabled || btn.getAttribute('aria-disabled')==='true') throw new Error('Generate button is missing or disabled.');
      if(stopRequested) throw new Error('Stopped before generation.');
      if(unusualActivityWarning()) throw activityWarningError();
      allMedia().forEach(m=>seen.add(m.url));
      const blockedBefore=flowBlockedCount(),errorsBefore=flowErrorNotices();
      submitted=true;
      await moveAndClick(btn);
      report('Clicked Generate for '+item.outputPath+', waiting...',{phase:'generating'});
      const result=await waitForMedia(seen,{...opts,blockedBefore,errorsBefore},item.type);
      if(result.status==='stopped') throw new Error('Generation stopped.');
      if(result.status==='blocked'){const error=new Error(result.reason);error.code='FLOW_CONTENT_BLOCKED';throw error;}
      if(result.status==='error'){const error=new Error(result.reason);error.code=result.errorCode;error.failureCategory=result.category;throw error;}
      const media=result.items[0];
      if(!media) throw new Error('Flow returned no visual.');
      outputConfirmed=true;
      const saved=await saveVisual(media.url,media.kind,item.outputPath,item.projectId,media.el,item.prompt);
      report('Saved '+saved,{finished:true,success:true,submitted});
    } catch(e) {
      report('Stopped: '+e.message,{finished:true,success:false,submitted,outputConfirmed,error:e.message,errorCode:e.code,failureCategory:e.failureCategory});
    } finally {removeCursor();running=false;}
  }

  chrome.runtime.onMessage.addListener((msg,sender,sendResponse)=>{
    if(msg.type==='flowMediaPreflight') {
      selectMediaMode(msg.kind==='image'?'image':'video').then(()=>sendResponse({ok:true}),
        e=>sendResponse({ok:false,error:e.message}));
      return true;
    }
    if(msg.type==='flowRecoverDownload') {
      if(running){sendResponse({ok:false,error:'A Flow task is already active. Stop it before recovering this download.'});return;}
      if(msg.item?.kind!=='video' || typeof msg.item.prompt!=='string' || !msg.item.projectId || !msg.item.outputPath){sendResponse({ok:false,error:'No saved generated-clip identity is available.'});return;}
      workflowProject=msg.item.projectId;workflowCommand=msg.workflowCommand || null;activeRunId=null;
      running=true;stopRequested=false;
      const media=[...document.querySelectorAll('video')].find(el=>srcOf(el)===msg.item.url);
      nativeFlowDownload(msg.item,media).then(localPath=>sendResponse({ok:true,localPath}),error=>sendResponse({ok:false,error:error.message,errorCode:error.code})).finally(()=>{running=false;removeCursor();});
      return true;
    }
    if(msg.type==='studioGenerateVisual') {
      if(running) {sendResponse({ok:false,error:'A Story Studio visual is already generating.'});return;}
      if(!msg.runId || !msg.item?.outputPath || !msg.item?.projectId ||
        !['image','video'].includes(msg.item.type) || typeof msg.item.prompt!=='string') {
        sendResponse({ok:false,error:'Invalid Story Studio visual request.'});return;
      }
      workflowCommand=msg.item.workflowCommand || null;workflowProject=msg.item.projectId;
      activeRunId=msg.runId;
      generateStudioVisual(msg.item,msg.opts || {});
      sendResponse({ok:true});return;
    }
    if(msg.type==='studioStopVisual' && msg.runId===activeRunId) {
      stopRequested=true;report('Stopping...');sendResponse({ok:true});return;
    }
  });
})();
