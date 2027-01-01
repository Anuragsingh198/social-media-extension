// Cloud controls use the local companion. Provider credentials never enter the extension.
(() => {
  if(!$('btnCloudStatus')) return;
  const message=text=>{$('cloudStatus').textContent=text;};
  const cloud=async(action,data={})=>{
    const capabilities=await Companion.json('/v1/health');
    if(!capabilities.cloudSync) throw new Error('Restart the updated Python companion, then reconnect to enable cloud sync.');
    return Companion.post('/v1/cloud/'+action,data);
  };
  let transfer=false;
  async function waitJob(id) {
    for(;;) {
      const job=await Companion.json('/v1/cloud/jobs/'+encodeURIComponent(id),{project:value('projectSelect') || undefined});
      message('Cloud '+job.action+' · '+job.progress+'% · '+job.status);
      if(job.status==='complete') return job.result;
      if(['failed','interrupted'].includes(job.status)) throw new Error(job.error || 'Cloud transfer needs attention. Local files are retained.');
      await delay(1000);
    }
  }
  $('btnCloudStatus').onclick=async()=>{
    try {
      const id=value('projectSelect'),status=await cloud('status',id?{id}:{});
      message(!status.configured?(status.mode==='direct'?'Fill these .env values, then restart: '+status.missing.join(', '):'Fill FLOW_CLOUD_URL and FLOW_CLOUD_TOKEN in the companion .env, then restart it.'):
        status.error?'Cloud sync needs attention: '+status.error:
        status.linked?'Connected · revision '+status.revision+' · '+status.pending+' pending snapshots.'+(status.localChanges?' Local changes need syncing.':' All local files match the last backup.'):'Connected. Choose a protected project to back up.');
    } catch(e){message(e.message);}
  };
  $('btnCloudList').onclick=async()=>{
    try {
      const projects=await cloud('list'),select=$('cloudProjectSelect');
      select.replaceChildren(new Option('Choose a cloud project',''));
      for(const project of projects) select.add(new Option(project.title+' · revision '+project.revision,project.id));
      message(projects.length+' cloud projects available.');
    } catch(e){message(e.message);}
  };
  for(const [button,action] of [['btnCloudLink','link'],['btnCloudSync','sync']]) $(button).onclick=async()=>{
    if(transfer) return;
    try {
      if(busy) throw new Error('Stop the workflow and wait for checkpoint sync before a manual cloud transfer.');
      const id=value('projectSelect');if(!id) throw new Error('Select and unlock a saved project first.');
      transfer=true;message('Preparing encrypted cloud backup…');
      const job=await cloud(action,{id});await waitJob(job.id);
      message('Cloud backup verified. Stop this device before resuming the project on another device.');
    } catch(e){message(e.message);}
    finally {transfer=false;}
  };
  for(const [button,action] of [['btnCloudRestore','restore'],['btnCloudRefresh','refresh']]) $(button).onclick=async()=>{
    if(transfer) return;
    let password;
    try {
      if(busy) throw new Error('Stop the workflow before restoring or refreshing cloud data.');
      const id=value('projectSelect');
      let cloudId=value('cloudProjectSelect');password=$('cloudPassword').value;
      if(action==='refresh') {
        if(!id) throw new Error('Select and unlock the local project to refresh.');
        cloudId=(await cloud('status',{id})).cloudId;
      }
      if(!cloudId || !password) throw new Error('Choose a cloud project and enter its project password.');
      transfer=true;
      const job=await cloud(action,{id:action==='refresh'?id:undefined,cloudId,password});
      $('cloudPassword').value='';hidePasswords();
      const result=await waitJob(job.id);
      const session=await Companion.post('/v1/access/unlock',{id:result.id,password});
      password=null;await Companion.setSession(result.id,session.session);
      await refreshProjects();$('projectSelect').value=result.id;await $('projectSelect').onchange();
      message('All project files verified. Click Run / resume project to continue with saved media.');
    } catch(e){message(e.message);}
    finally {password=null;transfer=false;}
  };
})();
