// Runs bounded commands from the durable backend scheduler. No panel or DOM is required.
globalThis.StudioWorkflowWorker = (() => {
  const alarm='story-studio-workflow', interval=15000;
  let executing=false, active=null,fastTimer=null;
  let identity;
  function executorId() {
    if(!identity) identity=(async()=>{
      const data=await chrome.storage.local.get('workflowExecutor');
      const id=data.workflowExecutor || 'browser-'+crypto.randomUUID();
      if(!data.workflowExecutor) await chrome.storage.local.set({workflowExecutor:id});
      return id;
    })();
    return identity;
  }
  let profileBeatAt=0;
  let installationIdentity;
  async function profileIdentity(){
    if(installationIdentity)return installationIdentity;
    installationIdentity=(async()=>{
    const id=await executorId(),stored=await chrome.storage.local.get('profileProof');
    const proof=stored.profileProof || crypto.randomUUID()+crypto.randomUUID();
    if(!stored.profileProof)await chrome.storage.local.set({profileProof:proof});return {id,proof};})();
    return installationIdentity;
  }
  async function profileHeartbeat(force=false,knownHealth=null){
    if(!force && Date.now()-profileBeatAt<12000)return;
    const health=knownHealth || await Companion.json('/v1/health');if(!health.profileManagement)return;
    const identity=await profileIdentity(),tabs=await chrome.tabs.query({});
    const available=Object.fromEntries(['claude','chatgpt','flow','elevenlabs','gemini'].map(site=>[site,tabs.filter(tab=>StudioBrowser.matchesSite(tab.url || tab.pendingUrl,site)).length]));
    const {projectAccessSessions={}}=await chrome.storage.session.get('projectAccessSessions');
    const projects=Object.entries(projectAccessSessions).map(([id,session])=>({id,session}));
    await Companion.post('/v1/profiles/heartbeat',{...identity,available,projects});profileBeatAt=Date.now();
  }
  const localChrome={...chrome,tabs:{...chrome.tabs,sendMessage:(id,message)=>chrome.tabs.sendMessage(id,{...message,workflowCommand:active?.command})},runtime:{...chrome.runtime,sendMessage:message=>
    new Promise((resolve,reject)=>{
      try {
        if(!handleStudioMessage({...message,workflowCommand:active?.command},{id:chrome.runtime.id},resolve)) reject(new Error('Unsupported worker operation.'));
      } catch(e) {reject(e);}
    })}};
  const browser=StudioBrowser.create({chrome,log:text=>{if(active) {active.message=text;active.state?.logs.push(new Date().toISOString()+' '+text);}},canRun:()=>active?.control==='run',getCommand:()=>active?.command,requireExistingTabs:()=>!!active?.coordinated,recoverVisual:message=>localChrome.runtime.sendMessage(message),onPhase:(item,phase)=>{if(active){active.phase=phase;const entry=Object.values(active.state?.video || {}).find(v=>v.base===item.outputPath.split('/').pop());if(entry)entry.phase=phase;}}});
  const post=(action,project,extra={})=>Companion.post('/v1/workflow/'+action,{project,...extra});
  async function perform(project,executor,delivery) {
    const command=delivery.command;
    active={project,command:command.id,control:'run',coordinated:delivery.coordinated};
    let state,health,timer,renewing=false;
    const boundary=async()=>{if(active.control!=='run') throw new Error('Workflow '+active.control+'.');};
    const checkpoint=async message=>{
      if(active.fenced) throw new Error('Workflow ownership was lost.');
      if(message) state.logs.push(new Date().toISOString()+' '+message);
      state.updated=new Date().toISOString();
      await Companion.write('projects/'+project+'/project-state.json',JSON.stringify(state,null,2),'application/json');
      await Companion.write('projects/'+project+'/logs/workflow.log',state.logs.join('\n')+'\n');
    };
    const beat=async()=>{
      if(renewing) return;
      renewing=true;
      try {
        await profileHeartbeat(false,health);
        const result=await post('heartbeat',project,{executor,command:command.id,message:active.message,phase:active.phase});
        if(result.status!=='running') {
          active.control=result.status==='pausing'?'pause':'stop';
          // Pause waits for an already submitted operation; Stop/handoff interrupt waits.
          if(result.status!=='pausing') await browser.interruptCurrentWait();
        }
      } catch {
        active.control='stop';active.fenced=true;await browser.interruptCurrentWait();
      } finally {renewing=false;}
    };
    let receipt;
    try {
      await Companion.setLease(project,delivery.lease);
      state=JSON.parse(await Companion.text('projects/'+project+'/project-state.json'));
      health=await Companion.json('/v1/health');active.state=state;
      if(health.profileManagement){state.activeProfile={id:executor,stage:command.stage};state.profileOwners=state.profileOwners || {};
        state.profileOwners[command.stage.kind+':'+(command.stage.item || '')]=executor;await checkpoint('Assigned '+command.stage.kind+' to profile '+executor+'.');}
      active.beat=beat;
      timer=setInterval(()=>beat().catch(()=>{}),interval);
      const stageCompanion={...Companion,post:async(route,data)=>{
        if(!['/v1/claude','/v1/tts'].includes(route)) return Companion.post(route,data);
        const operation='call-'+crypto.randomUUID();
        const request={executor,command:command.id,operation,route:route.slice(4),data};
        // Submit once under an idempotency key; poll small native-backend receipts.
        // Long provider HTTP responses do not keep a Chrome worker fetch open.
        for(let attempt=0;;attempt++) {
          try {await post('provider-start',project,request);break;}
          catch(e) {if(e.status || attempt>=2) throw e;await new Promise(r=>setTimeout(r,500));}
        }
        for(;;) {
          await boundary();
          const response=await post('provider-status',project,{command:command.id,operation});
          if(response.status==='provider-complete') return response.result;
          if(response.status==='provider-failed') {
            const error=new Error(response.result?.error || 'Provider operation failed.');
            error.status=response.code;error.retryAfter=response.result?.retryAfter;throw error;
          }
          await new Promise(r=>setTimeout(r,1500));
        }
      }};
      const engine=StudioWorkflow.create({Companion:stageCompanion,chrome:localChrome,getState:()=>state,getHealth:()=>health,
        getControl:()=>active.control,boundary,checkpoint,browserAutomation:browser});
      const result=await engine.execute(command.stage);
      receipt={executor,command:command.id,ok:true,result};
    } catch(e) {
      if(state && active?.control==='run' && !active.fenced) await checkpoint('Browser stage failed ('+command.stage.kind+'): '+e.message).catch(()=>{});
      receipt={executor,command:command.id,ok:false,error:e.message,errorCode:e.code || (e.status===429?'RATE_LIMIT':[401,403].includes(e.status)?'AUTH_REQUIRED':undefined)};
    }
    finally {
      clearInterval(timer);
      // A lost receipt is retried as the same command; generation itself is never retried here.
      for(let attempt=0;attempt<3;attempt++) {
        try {await post('complete',project,receipt);break;}
        catch(e) {if(e.status===409 || e.status===403) break;await new Promise(r=>setTimeout(r,500));}
      }
      await Companion.setLease(project,null).catch(()=>{});
      active=null;
    }
  }
  async function pump() {
    if(executing) return;
    executing=true;let assigned=false;
    try {
      const health=await Companion.json('/v1/health');
      if(!health.backendWorkflows) return;
      const executor=await executorId();
      if(health.profileManagement)await profileHeartbeat(false,health);
      const {projectAccessSessions={}}=await chrome.storage.session.get('projectAccessSessions');
      const {activeCompanionProject}=await chrome.storage.local.get('activeCompanionProject');
      const ids=[...new Set([...Object.keys(projectAccessSessions),activeCompanionProject?.id].filter(Boolean))];
      for(const project of ids) {
        const status=await post('status',project).catch(()=>null);
        if(!status?.active || status.executor!==executor) continue;
        assigned=true;if(!fastTimer) fastTimer=setInterval(()=>pump().catch(()=>{}),2000);
        const delivery=await post('claim',project,{executor}).catch(()=>null);
        if(delivery?.command) {await perform(project,executor,delivery);break;}
      }
    } catch { /* Offline companions are retried by the alarm, without submitting browser work. */ }
    finally {executing=false;if(!assigned) {clearInterval(fastTimer);fastTimer=null;}}
  }
  async function wake() {
    if(!await chrome.alarms.get(alarm)) await chrome.alarms.create(alarm,{periodInMinutes:0.5});
    if(active?.beat) await active.beat();
    pump().catch(()=>{});
    return {executor:await executorId()};
  }
  chrome.alarms.onAlarm.addListener(a=>{if(a.name===alarm) pump().catch(()=>{});});
  chrome.runtime.onStartup.addListener(()=>wake().catch(()=>{}));
  chrome.runtime.onMessage.addListener((message,sender,respond)=>{
    if(sender.tab || sender.id!==chrome.runtime.id) return;
    if(message.type==='profileHeartbeat'){profileHeartbeat(true).then(()=>executorId()).then(id=>respond({id}),e=>respond({error:e.message}));return true;}
    if(message.type==='profileAvailabilityResolved'){(async()=>{const identity=await profileIdentity();return Companion.post('/v1/profiles/acknowledge',{...identity,project:message.project,platform:message.platform});})().then(respond,e=>respond({error:e.message}));return true;}
    if(message.type==='workflowWake' || message.type==='workflowExecutor') {
      wake().then(respond,e=>respond({error:e.message}));return true;
    }
  });
  // The fast timer exists only during an assigned run. The alarm restores dispatch
  // after worker suspension without keeping an idle worker alive indefinitely.
  wake().catch(()=>{});
  return {pump,wake,executorId,profileHeartbeat};
})();
