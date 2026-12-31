(() => {
  if (window.__flowStudioAssistant) return;
  window.__flowStudioAssistant = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let stopRequested = false;

  const report = (text, extra = {}) => {
    try {
      if (!chrome.runtime?.id) return;
      chrome.runtime.sendMessage({ type: 'studioStatus', text, ...extra }).catch(() => {});
    } catch {}
  };

  // ---------- virtual cursor + trusted click (same proven system as Flow) ----------
  function ensureCursor() {
    let cur = document.getElementById('__flowStudioCursor');
    if (cur) return cur;
    cur = document.createElement('div');
    cur.id = '__flowStudioCursor';
    cur.style.cssText = [
      'position:fixed', 'z-index:2147483647', 'pointer-events:none',
      'width:18px', 'height:18px', 'border-radius:50%',
      'background:rgba(34,197,94,0.9)', 'border:2px solid #fff',
      'box-shadow:0 2px 10px rgba(0,0,0,0.45)',
      'transform:translate(-50%,-50%)',
      'transition:left 0.4s ease, top 0.4s ease, transform 0.12s ease',
      'left:50vw', 'top:50vh'
    ].join(';');
    document.body.appendChild(cur);
    return cur;
  }

  function removeCursor() {
    const cur = document.getElementById('__flowStudioCursor');
    if (cur) cur.remove();
  }

  async function moveAndClick(el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    await sleep(220);
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const cur = ensureCursor();
    cur.style.left = `${x}px`;
    cur.style.top = `${y}px`;
    await sleep(420);
    cur.style.transform = 'translate(-50%,-50%) scale(0.75)';
    await sleep(80);
    let clicked = false;
    try {
      if (chrome.runtime?.id) {
        const res = await chrome.runtime.sendMessage({ type: 'trustedClick', x, y });
        clicked = Boolean(res && res.ok);
      }
    } catch {}
    if (!clicked && typeof el.click === 'function') el.click();
    cur.style.transform = 'translate(-50%,-50%) scale(1)';
  }

  // ---------- auto-detect prompt box and Send/Generate button ----------
  const isVisible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };

  function autoFindPrompt(site) {
    if (site === 'chatgpt') {
      const el = document.querySelector('#prompt-textarea, textarea, [contenteditable="true"]');
      if (el && isVisible(el)) return el;
    }
    if (site === 'claude') {
      const el = document.querySelector('.ProseMirror, [contenteditable="true"], textarea');
      if (el && isVisible(el)) return el;
    }
    const candidates = [...document.querySelectorAll('textarea, [contenteditable="true"], .ProseMirror')]
      .filter((el) => isVisible(el) && !el.disabled && el.getAttribute('aria-hidden') !== 'true');
    if (!candidates.length) return null;
    candidates.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return (rb.width * rb.height) - (ra.width * ra.height);
    });
    return candidates[0];
  }

  function autoFindButton(site, promptEl) {
    if (site === 'elevenlabs') {
      const exact = [...document.querySelectorAll('button, [role="button"]')].find((b) =>
        isVisible(b) && /generate speech/i.test(b.textContent || '')
      );
      if (exact) return exact;
    }
    if (site === 'chatgpt') {
      const el = document.querySelector('button[data-testid="send-button"], button[aria-label*="Send" i]');
      if (el && isVisible(el)) return el;
    }
    if (site === 'claude') {
      const el = document.querySelector('button[aria-label*="Send" i], button[type="submit"]');
      if (el && isVisible(el)) return el;
    }
    const byLabel = [...document.querySelectorAll('button, [role="button"]')].find((b) =>
      isVisible(b) && /generate|send|submit|create|speak/i.test(
        `${b.getAttribute('aria-label') || ''} ${b.textContent || ''}`
      )
    );
    if (byLabel) return byLabel;
    if (promptEl) {
      let container = promptEl.parentElement;
      for (let i = 0; i < 6 && container; i++) {
        const btns = [...container.querySelectorAll('button, [role="button"]')]
          .filter((b) => isVisible(b) && !b.disabled);
        if (btns.length) return btns[btns.length - 1];
        container = container.parentElement;
      }
    }
    return null;
  }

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
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function getLastAssistantText(site) {
    if (site === 'chatgpt') {
      const nodes = [...document.querySelectorAll('[data-message-author-role="assistant"]')];
      return nodes.length ? nodes[nodes.length - 1].innerText.trim() : '';
    }
    if (site === 'claude') {
      const nodes = [...document.querySelectorAll('.font-claude-message, [data-is-streaming], main .prose, article')];
      return nodes.length ? nodes[nodes.length - 1].innerText.trim() : '';
    }
    return '';
  }

  function getLastMarkdown(site) {
    const selector=site==='chatgpt' ? '[data-message-author-role="assistant"]' :
      '.font-claude-message, [data-is-streaming], main .prose, article';
    const nodes=[...document.querySelectorAll(selector)];
    const root=nodes[nodes.length-1];
    if(!root) return '';
    function convert(node) {
      if(node.nodeType===Node.TEXT_NODE) return node.textContent;
      if(node.nodeType!==Node.ELEMENT_NODE) return '';
      const tag=node.tagName.toLowerCase();
      if(['button','svg','script','style'].includes(tag)) return '';
      const body=[...node.childNodes].map(convert).join('');
      if(/^h[1-6]$/.test(tag)) return '\n\n'+'#'.repeat(Number(tag[1]))+' '+body.trim()+'\n\n';
      if(tag==='p' || tag==='div' || tag==='section') return '\n\n'+body.trim()+'\n\n';
      if(tag==='br') return '\n';
      if(tag==='strong' || tag==='b') return '**'+body+'**';
      if(tag==='em' || tag==='i') return '*'+body+'*';
      if(tag==='li') return '\n- '+body.trim();
      return body;
    }
    return convert(root).replace(/\n{3,}/g,'\n\n').trim();
  }

  function isStreaming(site) {
    if (site === 'chatgpt') {
      return Boolean(document.querySelector('button[data-testid="stop-button"], button[aria-label*="Stop" i]'));
    }
    if (site === 'claude') {
      return Boolean(document.querySelector('[data-is-streaming="true"], button[aria-label*="Stop" i]'));
    }
    return false;
  }

  async function runTextTask(site, promptText, task, projectId) {
    stopRequested = false;
    try {
      const { studioControls = {} } = await chrome.storage.local.get(['studioControls']);
      const cfg = studioControls[site] || {};
      const box = (cfg.prompt && document.querySelector(cfg.prompt.selector)) || autoFindPrompt(site);
      if (!box) throw new Error(`${site} prompt box not found on this page.`);

      const beforeText = getLastAssistantText(site);
      report(`Sending ${task} prompt to ${site}...`);
      await moveAndClick(box);
      typeInto(box, promptText);
      await sleep(500);
      const btn = (cfg.button && document.querySelector(cfg.button.selector)) || autoFindButton(site, box);
      if (!btn) throw new Error(`${site} Send button not found on this page.`);
      await moveAndClick(btn);

      report(`Waiting for ${site} to finish ${task}...`);
      const start = Date.now();
      let lastText = beforeText;
      let stableAt = 0;

      while (Date.now() - start < 240000) {
        if (stopRequested) { report('Stopped.', { finished: true }); return {ok:false,error:'Stopped'}; }
        await sleep(1500);
        const nowText = getLastAssistantText(site);
        const busy = isStreaming(site);
        if (nowText && nowText !== beforeText) {
          if (nowText !== lastText) {
            lastText = nowText;
            stableAt = Date.now();
          } else if (!busy && Date.now() - stableAt >= 3500) {
            const resultText=(task==='script' || task==='story') ? (getLastMarkdown(site) || nowText) : nowText;
            report(`Captured ${site} response for ${task}.`, { finished: true });
            if(['story','scenes'].includes(task)) {
              const saved=await chrome.runtime.sendMessage({type:'storeTextResponse',task,text:resultText,projectId});
              if(!saved?.ok) throw new Error(saved?.error || 'Could not save writer response.');
            }
            return {ok:true,resultText};
          }
        }
      }
      throw new Error(`${site} response did not finish within the time limit.`);
    } catch (e) {
      report(`Studio error: ${e.message}`, { finished: true });
      return {ok:false,error:e.message};
    } finally {
      removeCursor();
    }
  }

  async function runElevenLabs(text, title, chunkIndex, sceneNumber, outputPath, voiceLabel, projectId) {
    stopRequested = false;
    try {
      const { studioControls = {} } = await chrome.storage.local.get(['studioControls']);
      const cfg = studioControls.elevenlabs || {};
      if(voiceLabel) {
        const selected=[...document.querySelectorAll('button, [role="combobox"], [aria-selected="true"]')]
          .some(el=>isVisible(el) && (el.textContent || '').toLowerCase().includes(voiceLabel.toLowerCase()));
        if(!selected) throw new Error('Select the configured voice in ElevenLabs before retrying.');
      }
      const box = (cfg.prompt && document.querySelector(cfg.prompt.selector)) || autoFindPrompt('elevenlabs');
      if (!box) throw new Error('ElevenLabs text box not found on this page.');

      const seenAudio = new Set([...document.querySelectorAll('audio')].map((a) => a.currentSrc || a.src).filter(Boolean));
      report(`Sending chunk ${chunkIndex} to ElevenLabs...`);
      await moveAndClick(box);
      typeInto(box, text);
      await sleep(500);
      const btn = (cfg.button && document.querySelector(cfg.button.selector)) || autoFindButton('elevenlabs', box);
      if (!btn) throw new Error('ElevenLabs Generate button not found on this page.');
      await moveAndClick(btn);

      report(`Waiting for ElevenLabs audio chunk ${chunkIndex}...`);
      const start = Date.now();
      while (Date.now() - start < 240000) {
        if (stopRequested) { report('Stopped.', { finished: true }); return { ok: false, error: 'Stopped' }; }
        await sleep(1500);
        const audios = [...document.querySelectorAll('audio')];
        const fresh = audios.find((a) => {
          const s = a.currentSrc || a.src;
          return s && !seenAudio.has(s);
        });
        if (fresh) {
          const url = fresh.currentSrc || fresh.src;
          const cleanTitle = (title || 'flow_project').replace(/[\\/:*?"<>|]/g, '').trim() || 'flow_project';
          const fname = `${cleanTitle}/audio/chunk_${String(chunkIndex).padStart(3, '0')}.mp3`;
          let target = url;
          try {
            const blob = await (await fetch(url, { credentials: 'include' })).blob();
            target = await new Promise((resolve) => {
              const r = new FileReader();
              r.onload = () => resolve(r.result);
              r.readAsDataURL(blob);
            });
          } catch {}
          if (!target.startsWith('data:')) throw new Error('Could not read generated audio.');
          const stored = await chrome.runtime.sendMessage({ type: 'storeAsset', url: target, project: title, kind: 'audio', index: chunkIndex, text, sceneNumber, outputPath, projectId });
          if (!stored?.ok) throw new Error(stored?.error || 'Could not store audio.');
          if(!stored.localPath) {
            const downloaded = await chrome.runtime.sendMessage({ type: 'download', url: target, filename: fname });
            if (!downloaded?.ok) throw new Error(downloaded?.error || 'Audio download failed.');
          }
          report(`Saved audio: ${fname}`, { audioSaved: fname, finished: true });
          return { ok: true, localPath:stored.localPath };
        }
      }
      throw new Error('Timed out waiting for ElevenLabs audio element.');
    } catch (e) {
      report(`ElevenLabs error: ${e.message}`, { finished: true });
      return { ok: false, error: e.message };
    } finally {
      removeCursor();
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'studioRunText') {
      runTextTask(msg.site, msg.prompt, msg.task, msg.projectId).then(sendResponse);
      return true;
    }
    if (msg.type === 'studioRunAudio') {
      runElevenLabs(msg.text, msg.title, msg.chunkIndex, msg.sceneNumber, msg.outputPath, msg.voiceLabel, msg.projectId).then(sendResponse);
      return true;
    }
    if (msg.type === 'studioStop') stopRequested = true;
    sendResponse({ ok: true });
  });
})();
