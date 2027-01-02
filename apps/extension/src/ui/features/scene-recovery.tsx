import {useState} from 'react';
import {Action,Card} from '../components/controls';
type Config={autoEnabled:boolean;maxAttempts:number;continueIndependent:boolean};
type Version={id:string;prompt:string;explanation:string;source:string;created:string};
type Task={status:string;kind:string;file?:string;error?:string;errorCode?:string;repairError?:string;prompt?:string;promptOverride?:string;originalPrompt?:string};
type History={originalPrompt:string;safetyBlocked?:boolean;successfulVersion?:string;assetReference?:{path:string};versions:Version[];events:{id:string;status:string;reason:string;at:string}[];operations:{id:string;status:string}[];ready?:Version};
type Data={project:string;config:Config;tasks:Record<string,Task>;history:{tasks:Record<string,History>}};
const selected=()=> (document.getElementById('projectSelect') as HTMLSelectElement)?.value;
const api=()=> (globalThis as any).Companion;
export function SceneRecovery(){
 const [data,setData]=useState<Data|null>(null),[item,setItem]=useState(''),[draft,setDraft]=useState(''),[status,setStatus]=useState('Unlock a project in Studio, then load its scene recovery history.'),[busy,setBusy]=useState(false);
 function choose(value:Data,id:string){setItem(id);const history=value.history.tasks[id],task=value.tasks[id];setDraft(history?.ready?.prompt || task?.promptOverride || task?.prompt || '');}
 async function load(){setBusy(true);try{const project=selected();if(!project)throw new Error('Select and unlock a project in Studio first.');const health=await api().json('/v1/health');if(!health.promptRefinement)throw new Error('Restart the Python companion to enable scene recovery.');const value=await api().post('/v1/refinement/list',{project});setData(value);choose(value,value.tasks[item]?item:Object.keys(value.tasks)[0]||'');setStatus('Loaded saved scene history. Stop production before changing recovery settings.');}catch(e){setStatus((e as Error).message);}finally{setBusy(false);}}
 async function action(name:string,extra:Record<string,unknown>={}){setBusy(true);try{if(!data||selected()!==data.project)throw new Error('Reload scene history after switching projects.');const result=await api().post('/v1/refinement/'+name,{project:data.project,item,...extra});const value=await api().post('/v1/refinement/list',{project:data.project});setData(value);choose(value,item);setStatus(result.message || 'Saved. Run / resume in Studio to continue; completed files remain available.');}catch(e){setStatus((e as Error).message);}finally{setBusy(false);}}
 const task=data?.tasks[item],history=data?.history.tasks[item],blocked=task?.status==='blocked'||history?.safetyBlocked;
 const format=task?.kind==='video'&&task?.errorCode==='FLOW_INVALID_PROMPT'&&!blocked&&['rejected','manual-review'].includes(task.status);
 return <Card title="Scene recovery" caption="Repair explicit format or unsupported-syntax errors with Claude. Safety blocks require review in Flow; ambiguous, credit and network failures use existing recovery tools.">
 <Action onClick={load} disabled={busy}>Load scene history</Action><p className="hint mt-3" role="status">{status}</p>
 {data&&<fieldset disabled={busy} className="min-w-0 border-0 p-0">
 <p className="hint">Project: {data.project}. The Scene Prompt Refinement master is editable in Prompt History as scene-prompt-refinement.md.</p>
 <label className="field"><span><input type="checkbox" checked={data.config.autoEnabled} onChange={e=>setData({...data,config:{...data.config,autoEnabled:e.target.checked}})}/> Automatically repair format errors</span></label>
 <label className="field">Maximum Claude repair attempts per scene<input type="number" min="0" max="5" value={data.config.maxAttempts} onChange={e=>setData({...data,config:{...data.config,maxAttempts:Number(e.target.value)}})}/></label>
 <label className="field"><span><input type="checkbox" checked={data.config.continueIndependent} onChange={e=>setData({...data,config:{...data.config,continueIndependent:e.target.checked}})}/> Continue independent scenes while others need review</span></label>
 <Action onClick={()=>action('configure',{config:data.config})}>Save repair settings</Action>
 <label className="field">Scene task<select aria-label="Scene task" value={item} onChange={e=>choose(data,e.target.value)}>{Object.entries(data.tasks).map(([id,t])=><option key={id} value={id}>{id} · {t.status}</option>)}</select></label>
 {task&&<><p className="hint">{task.error || 'No failure recorded.'} {task.repairError}</p>{blocked&&<p role="alert" className="hint">Flow safety block: review the provider notice or send feedback in Flow. Automatic rewriting and retries are disabled for this task.</p>}
 <details className="disclosure"><summary>Original prompt</summary><pre className="whitespace-pre-wrap break-words text-xs">{history?.originalPrompt || task.originalPrompt || task.prompt || 'Historical prompt was not recorded.'}</pre></details>
 <label className="field">Repair draft<textarea rows={8} value={draft} disabled={!format} onChange={e=>setDraft(e.target.value)}/></label>
 <div className="row"><Action disabled={!format||data.config.maxAttempts<1} onClick={()=>action('request')}>Queue Claude format repair</Action><Action disabled={!format||!draft.trim()} onClick={()=>action('edit',{prompt:draft})}>Save edited repair</Action><Action disabled={!format||!history?.ready} onClick={()=>action('apply',{version:history?.ready?.id})}>Apply saved repair</Action></div>
 <Action disabled={task.status!=='done'||!!blocked} onClick={()=>{if(confirm('Generate a new attempt for '+item+'? Previous files will be retained.'))void action('regenerate',{expectedFile:task.file});}}>Regenerate this scene</Action>
 <p className="hint">{history?.operations.length || 0} Claude repair operations reserved. Use Run / resume after queuing or applying. Interrupted submissions are recovered before any new attempt. Final assembly waits for complete narration coverage.</p>
 {history?.successfulVersion&&<p className="hint">Successful version: {history.successfulVersion} · Asset: {history.assetReference?.path}</p>}
 <details className="disclosure"><summary>Prompt versions and failures</summary>{history?.versions.map((v,i)=><article key={v.id+':'+i} className="mt-3"><p className="hint">{v.source} · {v.created} · {v.explanation}</p><pre className="whitespace-pre-wrap break-words text-xs">{v.prompt}</pre></article>)}{history?.events.map(e=><p className="hint" key={e.id}>{e.at} · {e.status} · {e.reason}</p>)}</details>
 </>}
 </fieldset>}
 </Card>;
}
