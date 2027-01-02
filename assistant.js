(() => {
  let workflowCommand=null,workflowProject=null;
  const sendWorker=message=>chrome.runtime.sendMessage({...message,
    ...(workflowProject?{projectId:message.projectId || workflowProject}:{}),
    ...(workflowCommand?{workflowCommand}:{})});

  if (window.__flowStudioAssistantVersion) return; // A different version requires a page refresh; never attach duplicate listeners.
  window.__flowStudioAssistantVersion = 'version-guard-14';

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let stopRequested = false;
  let activeTaskId=null;

  const report = (text, extra = {}) => {
    try {
      if (!chrome.runtime?.id) return;
      sendWorker({ type: 'studioStatus', text, ...extra }).catch(() => {});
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
    if(stopRequested) throw new Error('Stopped');
    let clicked = false;
    try {
      if (chrome.runtime?.id) {
        const res = await sendWorker({ type: 'trustedClick', x, y });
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

  function claudeResponseRoot() {
    const primary='.font-claude-message, [data-testid="assistant-message"], [data-message-author-role="assistant"], main .prose';
    const candidates=selector=>[...document.querySelectorAll(selector)].filter(el=>
      isVisible(el) && !el.closest('[data-message-author-role="user"], .font-user-message') && (el.textContent || '').trim());
    const nodes=candidates(primary);
    return nodes[nodes.length-1] || candidates('[data-testid="assistant-response"], article[aria-label*="assistant" i]').at(-1) || null;
  }
  function claudeResponseText() {
    const root=claudeResponseRoot();if(!root) return '';
    const blocks=[...root.querySelectorAll('pre code, pre')].filter(el=>!el.querySelector('code'));
    const json=blocks.map(el=>(el.textContent || '').trim()).find(s=>s.startsWith('{') && s.includes('"scenes"'));
    return json || (root.innerText || root.textContent || '').trim();
  }
  function completePlanJson(text) {
    try {
      const raw=text.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
      const parsed=JSON.parse(raw);
      return Array.isArray(parsed.scenes) || Array.isArray(parsed.chunks);
    } catch {return false;}
  }
  function getLastAssistantText(site) {
    if (site === 'chatgpt') {
      const nodes = [...document.querySelectorAll('[data-message-author-role="assistant"]')];
      return nodes.length ? nodes[nodes.length - 1].innerText.trim() : '';
    }
    if (site === 'claude') {
      return claudeResponseText();
    }
    return '';
  }

  function getLastMarkdown(site) {
    const selector=site==='chatgpt' ? '[data-message-author-role="assistant"]' :
      '.font-claude-message, [data-is-streaming], main .prose, article';
    const nodes=[...document.querySelectorAll(selector)];
    const root=site==='claude'?claudeResponseRoot():nodes[nodes.length-1];
    if(!root) return '';
    function convert(node) {
      if(node.nodeType===Node.TEXT_NODE) return node.textContent;
      if(node.nodeType!==Node.ELEMENT_NODE) return '';
      const tag=node.tagName.toLowerCase();
      if(['button','svg','script','style'].includes(tag)) return '';
      const body=[...node.childNodes].map(convert).join('');
      if(/^h[1-6]$/.test(tag)) return '\n\n'+'#'.repeat(Number(tag[1]))+' '+body.trim()+'\n\n';
      if(tag==='p' || tag==='div' || tag==='section') return '\n\n'+body.trim()+'\n\n';
      if(tag==='pre')return '\n\n```'+(node.querySelector('code')?.className?.match(/language-(\w+)/)?.[1]||'')+'\n'+node.textContent+'\n```\n\n';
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
      const root=claudeResponseRoot();
      const marker=root?.closest('[data-is-streaming]');
      if(marker?.getAttribute('data-is-streaming')==='true')return true;
      if(marker?.getAttribute('data-is-streaming')==='false')return false;
      const indicators=[...document.querySelectorAll('[data-is-streaming="true"],button[aria-label*="Stop" i]')].filter(isVisible);
      return indicators.some(el=>el.matches('button') || !root || el===root || el.contains(root) || root.contains(el));
    }
    return false;
  }

  async function runTextTask(site, promptText, task, projectId) {
    stopRequested = false;
    let submitted=false;
    try {
      const { studioControls = {} } = await chrome.storage.local.get(['studioControls']);
      const cfg = studioControls[site] || {};
      const box = (cfg.prompt && document.querySelector(cfg.prompt.selector)) || autoFindPrompt(site);
      if (!box) throw new Error(`${site} prompt box not found on this page.`);

      const beforeText = getLastAssistantText(site);
      let conversation=/\/(?:chat|c)\//.test(location.pathname)?location.pathname:null;
      report(`Sending ${task} prompt to ${site}...`);
      await moveAndClick(box);
      if(stopRequested) throw new Error('Stopped');
      typeInto(box, promptText);
      await sleep(500);
      if(stopRequested) throw new Error('Stopped');
      const btn = (cfg.button && document.querySelector(cfg.button.selector)) || autoFindButton(site, box);
      if (!btn) throw new Error(`${site} Send button not found on this page.`);
      submitted=true;await moveAndClick(btn);

      report(`Waiting for ${site} to finish ${task}...`);
      const start = Date.now();
      let lastText = beforeText;
      let stableAt = 0,lastReport=0;

      while (Date.now() - start < 600000) {
        if (stopRequested) { report('Stopped.', { finished: true }); return {ok:false,error:'Stopped'}; }
        await sleep(1500);
        if(conversation && location.pathname!==conversation)throw new Error('Writer conversation changed during this task. Return to its original conversation and resume; the prompt will not be sent again automatically.');
        const nowText = getLastAssistantText(site);
        if(!conversation && nowText && nowText!==beforeText)conversation=location.pathname;
        const busy = isStreaming(site);
        if(Date.now()-lastReport>15000){report('Writer '+task+': '+nowText.length+' characters; '+(busy?'streaming':'checking completion')+'.');lastReport=Date.now();}
        if(site==='claude' && nowText!==beforeText && /^you stopped claude['’]s response[.!]?$/i.test(nowText.trim()))
          throw new Error('Claude response was stopped. Resume to request it again.');
        if (nowText && nowText !== beforeText) {
          if (nowText !== lastText) {
            lastText = nowText;
            stableAt = Date.now();
          } else if ((!busy && Date.now() - stableAt >= 3500) ||
            (site==='claude' && (task==='scenes' || task==='visuals' || task.startsWith('visuals_')) && completePlanJson(nowText) && Date.now()-stableAt>=10000)) {
            const resultText=(task==='script' || task==='story') ? (getLastMarkdown(site) || nowText) : nowText;
            if(!resultText.trim() || /^you stopped/i.test(resultText.trim()))throw new Error('Writer response is empty or interrupted. Saved work is unchanged.');
            report('Writer completed '+task+'; saving '+resultText.length+' characters.');
            if(['story','scenes','visuals'].includes(task) || /^(?:refinement_[a-f0-9]{32}|visuals_[a-zA-Z0-9_-]{1,80})$/.test(task)) {
              let saved;
              for(let attempt=0;attempt<3;attempt++){saved=await sendWorker({type:'storeTextResponse',task,text:resultText,projectId});if(saved?.ok)break;report('Writer response is complete; retrying its saved receipt ('+(attempt+1)+'/3).');await sleep(500);}
              if(!saved?.ok) throw new Error(saved?.error || 'Could not save writer response.');
            }
            report('Saved writer response for '+task+'; returning completion receipt.',{finished:true});
            return {ok:true,resultText};
          }
        }
      }
      throw new Error(`${site} response did not finish within the time limit.`);
    } catch (e) {
      report(`Studio error: ${e.message}`, { finished: true });
      return {ok:false,error:e.message,submitted};
    } finally {
      removeCursor();
    }
  }

  const editorText=el=>!el?'':('value' in el?el.value:(el.innerText || el.textContent || ''));
  const normalizedEditorText=s=>String(s || '').replace(/[\u200B\uFEFF]/g,'').replace(/\s+/g,' ').trim();
  function narrationMatches(actual,expected) {
    const shown=normalizedEditorText(actual), wanted=normalizedEditorText(expected);
    if(shown===wanted) return true;
    // ElevenLabs embeds speaker controls inside the Tiptap editing host.
    // Ignore them only when the remaining narration matches in full.
    const index=shown.indexOf(wanted);
    if(index<0 || !wanted) return false;
    const prefix=shown.slice(0,index).trim(), suffix=shown.slice(index+wanted.length).trim();
    const speakerHeader=!prefix || /^.{0,160}Type your text with audio tags like \[laughs\] to turn into expressive speech(?:\.\.\.|…)?$/i.test(prefix);
    const speakerFooter=!suffix || /^Add speaker$/i.test(suffix);
    return speakerHeader && speakerFooter;
  }
  function audioEditors() {
    return [...document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]')]
      .filter(el=>isVisible(el) && !el.disabled &&
        (el.tagName==='TEXTAREA' || el.isContentEditable || el.tagName==='INPUT'));
  }
  function focusedEditor(fallback) {
    const active=document.activeElement;
    if(active && (active.tagName==='TEXTAREA' || active.tagName==='INPUT' || active.isContentEditable)) return active;
    return fallback;
  }
  function selectEditorContents(box) {
    box.focus();
    if(box.tagName==='TEXTAREA' || box.tagName==='INPUT') {box.select();return;}
    const range=document.createRange();
    range.selectNodeContents(box);
    const selection=window.getSelection();
    selection.removeAllRanges();selection.addRange(range);
  }
  async function typeCompleteAudioText(box,text,projectId,outputPath) {
    const expected=normalizedEditorText(text);
    await moveAndClick(box);
    let editor=focusedEditor(box);
    selectEditorContents(editor);
    await sleep(100);
    if(editor.tagName==='TEXTAREA' || editor.tagName==='INPUT') {
      typeInto(editor,expected);
    } else {
      const response=await sendWorker({type:'trustedType',text:expected});
      if(!response?.ok) throw new Error(response?.error || 'Could not type into ElevenLabs.');
    }
    await sleep(700);
    let match=audioEditors().find(el=>narrationMatches(editorText(el),expected));
    if(match) return match;
    // Use the actual focused editing host for the fallback, not a wrapper selected by size.
    editor=focusedEditor(editor.isConnected?editor:box);
    if(editor?.isConnected && editor.isContentEditable) {
      selectEditorContents(editor);
      document.execCommand('insertText',false,expected);
      await sleep(700);
      match=audioEditors().find(el=>narrationMatches(editorText(el),expected));
      if(match) return match;
    }
    const candidates=audioEditors().map(el=>({
      tag:el.tagName,role:el.getAttribute('role'),className:String(el.className).slice(0,160),
      focused:el===document.activeElement,text:normalizedEditorText(editorText(el)).slice(0,12000)
    }));
    if(projectId && outputPath) {
      await sendWorker({type:'audioEditorDiagnostic',projectId,
        base:outputPath.split('/').pop(),expected,candidates}).catch(()=>{});
    }
    const actual=normalizedEditorText(editorText(editor));
    throw new Error('ElevenLabs editor contains '+actual.length+' of '+expected.length+
      ' expected characters. Nothing was submitted. Editor details saved to the project assets.');
  }

  function fingerprint(value) {
    let hash=2166136261;
    for(const c of String(value)) {hash^=c.charCodeAt(0);hash=Math.imul(hash,16777619);}
    return (hash>>>0).toString(16);
  }
  function versionEntries() {
    const entries=[];
    for(const button of document.querySelectorAll('button, a[download], [role="button"]')) {
      if(!isVisible(button)) continue;
      const label=[button.getAttribute('aria-label'),button.getAttribute('title'),button.getAttribute('download'),button.textContent]
        .filter(Boolean).join(' ');
      if(!/download/i.test(label)) continue;
      let parent=button.parentElement,card=null,number=null;
      for(let i=0;i<6 && parent;i++,parent=parent.parentElement) {
        const text=parent.innerText || '';
        const versions=[...text.matchAll(/\bVersion\s+(\d+)\b/gi)];
        if(text.length>=1200 || versions.length>1) break;
        if(versions.length===1) {card=parent;number=Number(versions[0][1]);}
      }
      if(!card || entries.some(e=>e.number===number)) continue;
      const refs=[...card.querySelectorAll('audio, source, a[href], [data-generation-id], [data-id], svg path[d], svg rect, svg polyline, [style*="height"]')]
        .flatMap(el=>[el.currentSrc,el.src,el.getAttribute('href'),el.getAttribute('data-generation-id'),el.getAttribute('data-id'),
          el.getAttribute('d'),el.getAttribute('points'),el.getAttribute('x'),el.getAttribute('y'),
          el.getAttribute('width'),el.getAttribute('height'),el.style?.height])
        .filter(Boolean).join('|');
      entries.push({number,button,card,signature:refs?fingerprint(refs):null});
    }
    return entries;
  }
  function playerSignature() {
    const sources=[...document.querySelectorAll('audio')].map(a=>a.currentSrc || a.src).filter(Boolean);
    return sources.length?fingerprint(sources.join('|')):null;
  }
  function generationBusy(button) {
    if(button?.isConnected && button.disabled) return true;
    return [...document.querySelectorAll('button, [role="button"], [role="progressbar"], [aria-busy="true"]')]
      .some(el=>isVisible(el) && (el.getAttribute('aria-busy')==='true' ||
        el.getAttribute('role')==='progressbar' ||
        /generating speech|generating\.\.\.|cancel generation|stop generation/i.test((el.getAttribute('aria-label') || '')+' '+(el.textContent || ''))));
  }
  async function saveVersionMarker(projectId,outputPath,marker) {
    const result=await sendWorker({type:'saveAudioVersionMarker',projectId,
      base:outputPath.split('/').pop(),marker});
    if(!result?.ok) throw new Error(result?.error || 'Could not save the generation marker.');
  }
  async function waitForNewVersion(marker,reference=null,button=null,timeout=240000) {
    const before=new Set(marker.before || []), signatures=marker.signatures || {};
    const deadline=Date.now()+timeout;
    let busySeen=false,heartbeat=Date.now(),stableNumber=null,stableAt=0;
    while(Date.now()<deadline) {
      if(stopRequested) throw new Error('Stopped while waiting for ElevenLabs.');
      const busy=generationBusy(button);
      if(busy) busySeen=true;
      const alert=[...document.querySelectorAll('[role="alert"]')].find(el=>isVisible(el) &&
        /generation failed|could not generate|rate limit|insufficient credits/i.test(el.innerText || ''));
      if(alert) throw new Error('ElevenLabs reported a generation error. Check the site before retrying.');
      const entries=versionEntries();
      const added=entries.filter(e=>!before.has(e.number) ||
        (busySeen && e.signature && signatures[e.number] && e.signature!==signatures[e.number]));
      // Some editors reuse version numbers. Require both a completed busy cycle
      // and a changed player before accepting a replaced version card.
      if(!added.length && busySeen && !busy && reference && marker.player &&
        playerSignature() && playerSignature()!==marker.player) {
        const replaced=entries.filter(e=>reference.get(e.number)!==e.card);
        const selected=entries.filter(e=>e.card.querySelector(
          '[aria-current="true"], button[aria-label*="Pause" i], button[aria-label*="Selected" i]'));
        // Do not guess among several old versions when the site reuses card nodes.
        if(replaced.length===1) added.push(replaced[0]);
        else if(selected.length===1) added.push(selected[0]);
        else if(entries.length===1) added.push(entries[0]);
      }
      const newest=added.length?Math.max(...added.map(e=>e.number)):null;
      if(!busy && newest!==null) {
        if(newest!==stableNumber) {stableNumber=newest;stableAt=Date.now();}
        else if(Date.now()-stableAt>=3000) return newest;
      } else {stableNumber=null;stableAt=0;}
      if(Date.now()-heartbeat>=15000) {
        report('Still waiting for a new ElevenLabs version'+(busy?' (generating)':' (no confirmed version yet)')+'.');
        heartbeat=Date.now();
      }
      await sleep(750);
    }
    throw new Error('No new ElevenLabs version was confirmed. Existing versions were left untouched.');
  }
  async function downloadAudioVersion(projectId,outputPath,number) {
    if(!projectId || !outputPath || !Number.isInteger(number)) throw new Error('No verified version to download.');
    // A version card can appear while the site is still generating. Wait for
    // the generation controls and the card's download control to settle.
    let entry=null, readyAt=0;
    const readyDeadline=Date.now()+240000;
    report('Waiting for ElevenLabs version '+number+' to finish before downloading...');
    while(Date.now()<readyDeadline) {
      if(stopRequested) throw new Error('Stopped while waiting for ElevenLabs.');
      entry=versionEntries().find(e=>e.number===number);
      const disabled=entry && (entry.button.disabled || entry.button.getAttribute('aria-disabled')==='true');
      const play=entry && [...entry.card.querySelectorAll('button, [role="button"]')].find(b=>
        /\bplay\b/i.test([b.getAttribute('aria-label'),b.getAttribute('title'),b.textContent].filter(Boolean).join(' ')));
      if(entry && !disabled && !play?.disabled && !generationBusy(null)) {
        if(!readyAt) readyAt=Date.now();
        if(Date.now()-readyAt>=3000) break;
      } else readyAt=0;
      await sleep(750);
    }
    if(!entry || !readyAt || Date.now()>=readyDeadline) throw new Error('ElevenLabs version '+number+' did not become ready.');
    const base=outputPath.split('/').pop(), started=Date.now();
    report('Downloading verified ElevenLabs version '+number+'...');
    // Click the actual card control. A coordinate click can land on another
    // control while the page scrolls or the version list is re-rendered.
    entry.button.scrollIntoView({behavior:'instant',block:'center'});
    const rect=entry.button.getBoundingClientRect(), cursor=ensureCursor();
    cursor.style.left=(rect.left+rect.width/2)+'px';
    cursor.style.top=(rect.top+rect.height/2)+'px';
    await sleep(450);
    const target=versionEntries().find(e=>e.number===number)?.button;
    if(!target || target.disabled || target.getAttribute('aria-disabled')==='true' || generationBusy(null))
      throw new Error('The ElevenLabs version changed before download. Resume after generation finishes.');
    if(typeof target.click==='function') target.click();
    else target.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));
    const deadline=Date.now()+240000;
    let found=false, heartbeat=Date.now();
    while(Date.now()<deadline) {
      await sleep(1500);
      const result=await sendWorker({type:'collectAudioDownload',projectId,base,started});
      if(!result?.ok) throw new Error(result?.error || 'Could not import the audio download.');
      if(!result.pending && result.localPath) return {ok:true,localPath:result.localPath};
      found=found || result.found;
      if(Date.now()-heartbeat>=15000) {
        report(found?'Waiting for the Chrome audio download to finish...':'Waiting for Chrome to start the ElevenLabs download...');
        heartbeat=Date.now();
      }
      if(!found && Date.now()-started>=20000)
        throw new Error('ElevenLabs download did not start after clicking version '+number+'. Check the version’s Download button and Chrome Downloads before retrying.');
    }
    throw new Error('No completed ElevenLabs download was detected. Check Chrome Downloads.');
  }
  async function recoverSelectedVersion(text,outputPath,projectId,number) {
    try {
      if(!Number.isInteger(number) || number<1) throw new Error('Enter the visible version number.');
      const {studioControls={}}=await chrome.storage.local.get(['studioControls']);
      const cfg=studioControls.elevenlabs || {};
      const box=(cfg.prompt && document.querySelector(cfg.prompt.selector)) || autoFindPrompt('elevenlabs');
      if(!narrationMatches(editorText(box),text)) throw new Error('The ElevenLabs text does not match this chunk.');
      if(!versionEntries().some(e=>e.number===number)) throw new Error('That version is not visible in ElevenLabs.');
      await saveVersionMarker(projectId,outputPath,{completedVersion:number,verifiedAt:Date.now(),manuallySelected:true});
      return await downloadAudioVersion(projectId,outputPath,number);
    } catch(e) {return {ok:false,error:e.message};}
    finally {removeCursor();}
  }
  async function recoverElevenLabsAudio(text,outputPath,projectId,marker) {
    try {
      const {studioControls={}}=await chrome.storage.local.get(['studioControls']);
      const cfg=studioControls.elevenlabs || {};
      const box=(cfg.prompt && document.querySelector(cfg.prompt.selector)) || autoFindPrompt('elevenlabs');
      const shown=normalizedEditorText(editorText(box)), expected=normalizedEditorText(text);
      if(!narrationMatches(shown,expected))
        throw new Error('Current ElevenLabs text does not match this chunk.');
      if(!marker) throw new Error('This older attempt has no verified version marker. Review it and reset this chunk if needed.');
      let number=marker.completedVersion;
      if(!Number.isInteger(number)) {
        number=await waitForNewVersion(marker,null,null,15000);
        await saveVersionMarker(projectId,outputPath,{...marker,completedVersion:number,verifiedAt:Date.now()});
      }
      return await downloadAudioVersion(projectId,outputPath,number);
    } catch(e) {return {ok:false,error:e.message};}
    finally {removeCursor();}
  }

  async function runElevenLabs(text, title, chunkIndex, sceneNumber, outputPath, voiceLabel, projectId) {
    stopRequested = false;
    let submitted=false;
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

      report(`Sending chunk ${chunkIndex} to ElevenLabs...`);
      const verifiedBox=await typeCompleteAudioText(box,text,projectId,outputPath);
      if(stopRequested) throw new Error('Stopped');
      const btn = (cfg.button && document.querySelector(cfg.button.selector)) || autoFindButton('elevenlabs', verifiedBox);
      if (!btn) throw new Error('ElevenLabs Generate button not found on this page.');
      const existing=versionEntries();
      const reference=new Map(existing.map(e=>[e.number,e.card]));
      const marker={before:existing.map(e=>e.number),
        signatures:Object.fromEntries(existing.map(e=>[e.number,e.signature])),
        player:playerSignature(),startedAt:Date.now()};
      await saveVersionMarker(projectId,outputPath,marker);
      if(stopRequested) throw new Error('Stopped');
      submitted=true;
      await moveAndClick(btn);
      report('Waiting for a new ElevenLabs version for chunk '+chunkIndex+'...');
      const number=await waitForNewVersion(marker,reference,btn,240000);
      await saveVersionMarker(projectId,outputPath,{...marker,completedVersion:number,verifiedAt:Date.now()});
      const downloaded=await downloadAudioVersion(projectId,outputPath,number);
      report('Saved audio: '+downloaded.localPath,{finished:true});
      return downloaded;
    } catch (e) {
      report(`ElevenLabs error: ${e.message}`, { finished: true });
      return { ok: false, error: e.message, submitted };
    } finally {
      removeCursor();
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    function runOwnedTask(task) {
      if(activeTaskId) {sendResponse({ok:false,error:'Another browser task is running.',submitted:false});return;}
      activeTaskId=msg.taskId || 'legacy';
      workflowCommand=msg.workflowCommand || null;workflowProject=msg.projectId;
      const taskId=activeTaskId;
      const respond=result=>msg.asyncReceipt?sendWorker({type:'studioTaskResult',taskId,result}).catch(()=>{}):sendResponse(result);
      if(msg.asyncReceipt) sendResponse({accepted:true});
      task().then(respond,e=>respond({ok:false,error:e.message})).finally(()=>{activeTaskId=null;});
    }
    if(msg.type==='studioReadClaudeResponse') {
      sendResponse({ok:true,text:claudeResponseText(),streaming:isStreaming('claude')});return true;
    }
    if (msg.type === 'studioRunText') {
      runOwnedTask(()=>runTextTask(msg.site, msg.prompt, msg.task, msg.projectId));
      return true;
    }
    if(msg.type==='recoverSelectedVersion') {
      if(!activeTaskId) {stopRequested=false;workflowCommand=msg.workflowCommand || null;workflowProject=msg.projectId;}
      recoverSelectedVersion(msg.text,msg.outputPath,msg.projectId,msg.number).then(sendResponse);
      return true;
    }
    if(msg.type==='recoverElevenLabsAudio') {
      if(!activeTaskId) {stopRequested=false;workflowCommand=msg.workflowCommand || null;workflowProject=msg.projectId;}
      recoverElevenLabsAudio(msg.text,msg.outputPath,msg.projectId,msg.marker).then(sendResponse);
      return true;
    }
    if (msg.type === 'studioRunAudio') {
      runOwnedTask(()=>runElevenLabs(msg.text, msg.title, msg.chunkIndex, msg.sceneNumber, msg.outputPath, msg.voiceLabel, msg.projectId));
      return true;
    }
    if (msg.type === 'studioStop' && (!msg.taskId || msg.taskId===activeTaskId)) stopRequested = true;
    sendResponse({ ok: true });
  });
})();
