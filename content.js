(() => {
  if (window.__flowBulkVersion===2) return;
  window.__flowBulkVersion=2;
  window.__flowBulk = true;

  let running = false;
  let stopRequested = false;
  let activeRunId = null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const report = (text, extra = {}) => {
    try {
      if (!chrome.runtime?.id) return;
      chrome.runtime.sendMessage({ type: 'status', text, runId:activeRunId, ...extra }).catch(() => {});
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
    let cur = document.getElementById('__flowBulkCursor');
    if (cur) return cur;
    cur = document.createElement('div');
    cur.id = '__flowBulkCursor';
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
    const cur = document.getElementById('__flowBulkCursor');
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
        const res = await chrome.runtime.sendMessage({ type: 'trustedClick', x:clickX, y:clickY });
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
  function detectError() {
    const alerts = [...document.querySelectorAll('[role="alert"], [aria-live="assertive"], .error')];
    for (const el of alerts) {
      const t = (el.textContent || '').trim();
      if (/fail|error|couldn'?t generate|unable to generate|try again|something went wrong|policy/i.test(t)) {
        return t.slice(0, 120);
      }
    }
    return null;
  }
  function unusualActivityWarning() {
    const text=document.body?.innerText || '';
    return /(?:we noticed|we've noticed|we’ve noticed) (?:some )?unusual activity/i.test(text);
  }
  function activityWarningError() {
    return new Error('Flow reported unusual activity. Automation stopped. Review the warning and Flow Help Center before continuing.');
  }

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

      if (found.length && !isGenerating() && Date.now() - lastChange >= opts.settle * 1000) {
        return { status: 'ok', items: found };
      }

      const err = detectError();
      if (err && !found.length) {
        return { status: 'error', reason: err };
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
  function sanitizeSegment(str, fallback) {
    const clean = String(str || '')
      .replace(/[\\/:*?"<>|]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return clean || fallback;
  }

  async function save(url, baseName, kind, project, index, outputPath, projectId) {
    let target = url;
    let ext = kind === 'video' ? 'mp4' : 'png';
    try {
      const res = await fetch(url, { credentials: 'include' });
      const blob = await res.blob();
      if (blob.type.startsWith('image/')) {
        ext = blob.type.split('/')[1].replace('jpeg', 'jpg').split(';')[0];
      } else if (blob.type.startsWith('video/')) {
        ext = blob.type.split('/')[1].replace('quicktime', 'mov').split(';')[0];
      }
      target = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.readAsDataURL(blob);
      });
    } catch (e) {
      if (url.startsWith('blob:')) throw e;
    }
    if (!target.startsWith('data:')) {
      const response = await fetch(target, { credentials: 'include' });
      if (!response.ok) throw new Error('Could not read generated media.');
      const blob = await response.blob();
      target = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    }
    const stored = await chrome.runtime.sendMessage({ type: 'storeAsset', url: target, project, kind, index, outputPath, projectId });
    if (!stored?.ok) throw new Error(stored?.error || 'Could not store media.');
    if(stored.localPath) return stored.localPath;
    const dl = await chrome.runtime.sendMessage({ type: 'download', url: target, filename: `${baseName}.${ext}` });
    if (!dl || !dl.ok) throw new Error(dl ? dl.error : 'download failed');
    return `${baseName}.${ext}`;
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

  // ---------- main loop: one scene at a time with dynamic wait & auto-retry ----------
  async function run(scenes, opts) {
    running = true;
    stopRequested = false;
    let submitted=false;
    const { prompt, button } = await chrome.storage.local.get(['prompt', 'button']);
    if(opts.requireVideoMode || opts.requireImageMode) {
      try {await selectMediaMode(opts.requireImageMode?'image':'video');}
      catch(e) {report('Stopped: '+e.message,{finished:true,success:false,submitted,error:e.message});running=false;removeCursor();return;}
    }
    const seen = new Set(allMedia().map((m) => m.url));
    const done = [];
    const maxRetries = Math.max(0, Number(opts.retries ?? 3));

    try {
      for (const [index, item] of scenes.entries()) {
        if (stopRequested) break;
        const name = `scene_${String(item.scene).padStart(3, '0')}`;
        const expectedType = item.type ? String(item.type).toLowerCase() : null;
        const titleFolder = sanitizeSegment(item.title || opts.folder, 'flow_scenes');

        let succeeded = false;
        let lastReason = '';

        for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
          if (stopRequested) break;
          if(unusualActivityWarning()) throw activityWarningError();
          const label = attempt === 1
            ? `${index + 1}/${scenes.length}: generating ${name}`
            : `${index + 1}/${scenes.length}: retrying ${name} (attempt ${attempt}/${maxRetries + 1})`;
          report(label, { progress: { current: index, total: scenes.length, scene: item.scene, attempt } });

          const box = (prompt && document.querySelector(prompt.selector)) || autoFindPrompt();
          if (!box) throw new Error('Prompt box not found on this page.');
          await moveAndClick(box);
          if(stopRequested) break;
          typeInto(box, item.prompt);
          await sleep(800);
          if (!promptMatches(box,item.prompt)) {
            lastReason = `Prompt for ${name} did not match the Flow editor. Nothing was submitted.`;
            continue;
          }

          // Wait up to 5s for the Generate button to become enabled after typing
          let btn = (button && document.querySelector(button.selector)) || autoFindGenerateButton(box);
          for (let w = 0; w < 10; w++) {
            if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') break;
            await sleep(500);
            btn = (button && document.querySelector(button.selector)) || autoFindGenerateButton(box);
          }
          if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') {
            lastReason = 'Generate button is missing or disabled.';
            await sleep(2000);
            continue;
          }

          // Mark everything currently on page as seen before clicking Generate
          if(stopRequested) break;
          if(unusualActivityWarning()) throw activityWarningError();
          allMedia().forEach((m) => seen.add(m.url));
          submitted=true;
          await moveAndClick(btn);
          report(`Clicked Generate for ${name}, waiting...`);

          const result = await waitForMedia(seen, opts, expectedType);
          if (result.status === 'stopped') break;

          if (result.status === 'error') {
            lastReason = result.reason;
            report(`Failed ${name}: ${result.reason}${attempt <= maxRetries ? ' — retrying...' : ''}`);
            await sleep(3000);
            continue;
          }

          for (const [n, media] of result.items.entries()) {
            seen.add(media.url);
            const typeFolder = sanitizeSegment(
              item.type || (media.kind === 'video' ? 'video' : 'image'),
              media.kind
            );
            const fullBase = `${titleFolder}/${typeFolder}/${name}${n ? `_${n + 1}` : ''}`;
            const savedPath = await save(media.url, fullBase, media.kind, item.title || opts.folder, `${String(item.scene).padStart(6, '0')}_${n}`, item.outputPath ? item.outputPath+(n?'_variant_'+n:'') : undefined, item.projectId);
            report(`Saved ${savedPath}`);
          }

          done.push(item.scene);
          succeeded = true;
          report(`Done ${name}`, { done: item.scene, progress: { current: index + 1, total: scenes.length, scene: item.scene } });
          break;
        }

        if (stopRequested) break;
        if (!succeeded) {
          throw new Error(`Could not generate ${name} after ${maxRetries + 1} attempts (${lastReason}).`);
        }

        if (index < scenes.length - 1) await sleep(opts.gap * 1000);
      }

      report(
        stopRequested ? `Stopped. ${done.length} saved.` : `Finished! ${done.length} saved.`,
        { finished: true, success: !stopRequested, submitted }
      );
    } catch (e) {
      report(`Stopped: ${e.message} (${done.length} saved)`, { finished: true, success:false, submitted, error:e.message });
    } finally {
      removeCursor();
      running = false;
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if(msg.type==='flowVideoPreflight' || msg.type==='flowMediaPreflight') {
      const kind=msg.kind==='image'?'image':'video';
      selectMediaMode(kind).then(()=>sendResponse({ok:true}),e=>sendResponse({ok:false,error:e.message}));
      return true;
    }
    if (msg.type === 'start') {
      if (running) {
        report('Already running.');
        sendResponse({ok:false,error:'Flow queue is already running.'});
        return;
      }
      activeRunId=msg.runId || null;
      run(msg.scenes, msg.opts);
    }
    if (msg.type === 'stop' && (!msg.runId || msg.runId===activeRunId)) { stopRequested = true; report('Stopping...'); }
    sendResponse({ ok: true });
  });
})();
