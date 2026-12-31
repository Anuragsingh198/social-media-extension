(() => {
  if (window.__flowBulk) return;
  window.__flowBulk = true;

  let running = false;
  let stopRequested = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const report = (text, extra = {}) => {
    try {
      if (!chrome.runtime?.id) return;
      chrome.runtime.sendMessage({ type: 'status', text, ...extra }).catch(() => {});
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
    const byLabel = [...document.querySelectorAll('button, [role="button"]')].find((b) =>
      isVisible(b) && /generate|create|submit|send/i.test(
        `${b.getAttribute('aria-label') || ''} ${b.textContent || ''}`
      )
    );
    if (byLabel) return byLabel;

    // Otherwise pick the rightmost enabled button inside the prompt container
    if (promptEl) {
      let container = promptEl.parentElement;
      for (let i = 0; i < 6 && container; i++) {
        const btns = [...container.querySelectorAll('button, [role="button"]')]
          .filter((b) => isVisible(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true');
        if (btns.length) {
          btns.sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right);
          return btns[0];
        }
        container = container.parentElement;
      }
    }
    return null;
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
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    await sleep(250);
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const cur = ensureCursor();
    cur.style.left = `${x}px`;
    cur.style.top = `${y}px`;
    await sleep(420);
    cur.style.transform = 'translate(-50%,-50%) scale(0.75)';
    await sleep(90);
    if (typeof el.focus === 'function') el.focus();
    let clicked = false;
    try {
      if (chrome.runtime?.id) {
        const res = await chrome.runtime.sendMessage({ type: 'trustedClick', x, y });
        clicked = Boolean(res && res.ok);
      }
    } catch {}
    if (!clicked) {
      const target = document.elementFromPoint(x, y) || el;
      const evOpts = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, button: 0, buttons: 1 };
      target.dispatchEvent(new PointerEvent('pointerdown', evOpts));
      target.dispatchEvent(new MouseEvent('mousedown', evOpts));
      target.dispatchEvent(new PointerEvent('pointerup', { ...evOpts, buttons: 0 }));
      target.dispatchEvent(new MouseEvent('mouseup', { ...evOpts, buttons: 0 }));
      target.dispatchEvent(new MouseEvent('click', { ...evOpts, buttons: 0 }));
      if (target !== el && typeof el.click === 'function') el.click();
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

  const shownText = (el) => ('value' in el ? el.value : el.textContent).replace(/\s+/g, ' ').trim();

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
      return item.el.readyState >= 1 || Boolean(item.url);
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

      if (found.length && Date.now() - lastChange >= opts.settle * 1000) {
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

    if (found.length) return { status: 'ok', items: found };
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

  async function selectVideoMode() {
    const controls=[...document.querySelectorAll('button, [role="tab"], [role="button"]')].filter(isVisible);
    const video=controls.find(el=>/^video(?:\s+mode)?$/i.test((el.getAttribute('aria-label') || el.textContent || '').trim()));
    if(!video) throw new Error('Select Video mode in Flow, then retry after checking the site.');
    const selected=video.getAttribute('aria-selected')==='true' || video.getAttribute('aria-pressed')==='true' ||
      video.getAttribute('data-state')==='active';
    if(!selected) {await moveAndClick(video);await sleep(700);}
  }

  // ---------- main loop: one scene at a time with dynamic wait & auto-retry ----------
  async function run(scenes, opts) {
    running = true;
    stopRequested = false;
    const { prompt, button } = await chrome.storage.local.get(['prompt', 'button']);
    if(opts.requireVideoMode) {
      try {await selectVideoMode();}
      catch(e) {report('Stopped: '+e.message,{finished:true,success:false});running=false;removeCursor();return;}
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
          const label = attempt === 1
            ? `${index + 1}/${scenes.length}: generating ${name}`
            : `${index + 1}/${scenes.length}: retrying ${name} (attempt ${attempt}/${maxRetries + 1})`;
          report(label, { progress: { current: index, total: scenes.length, scene: item.scene, attempt } });

          const box = (prompt && document.querySelector(prompt.selector)) || autoFindPrompt();
          if (!box) throw new Error('Prompt box not found on this page.');
          await moveAndClick(box);
          typeInto(box, item.prompt);
          await sleep(800);
          if (shownText(box) !== item.prompt.replace(/\s+/g, ' ').trim()) {
            lastReason = `Prompt for ${name} was not typed correctly.`;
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
          allMedia().forEach((m) => seen.add(m.url));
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
        { finished: true, success: !stopRequested }
      );
    } catch (e) {
      report(`Stopped: ${e.message} (${done.length} saved)`, { finished: true });
    } finally {
      removeCursor();
      running = false;
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'start') {
      if (running) {
        report('Already running.');
        sendResponse({ok:false,error:'Flow queue is already running.'});
        return;
      }
      run(msg.scenes, msg.opts);
    }
    if (msg.type === 'stop') { stopRequested = true; report('Stopping...'); }
    sendResponse({ ok: true });
  });
})();
