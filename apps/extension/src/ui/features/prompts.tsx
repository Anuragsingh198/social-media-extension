import {useState} from 'react';
import {Action,Card} from '../components/controls';

type Version={id:string;version:number;content:string;created:string;source:string};
type Registry={prompts:Record<string,{active:string;versions:Version[];archived?:boolean}>;bindings:Record<string,{task:string;attempt:number;recorded:string;prompts:Record<string,string>}>};
const fields:Record<string,string>={'story-generation.md':'storyPrompt','scene-generation.md':'scenePrompt','visual-generation.md':'visualPrompt'};
const selected=()=> (document.getElementById('projectSelect') as HTMLSelectElement)?.value;
const api=()=> (globalThis as any).Companion;
export function Prompts({projectId,onSaved}:{projectId?:string;onSaved?:()=>Promise<void>}={}){
 const [registry,setRegistry]=useState<Registry|null>(null),[project,setProject]=useState(''),[name,setName]=useState('story-generation.md'),[version,setVersion]=useState(''),[content,setContent]=useState(''),[status,setStatus]=useState('Select and unlock a project in Studio, then load its prompt history.'),[working,setWorking]=useState(false);
 function choose(data:Registry,next:string){setName(next);const prompt=data.prompts[next],active=prompt?.versions.find(v=>v.id===prompt.active);setVersion(active?.id||'');setContent(active?.content||'');}
 async function load(){setWorking(true);try{const id=projectId || selected();if(projectId&&selected()!==projectId)throw new Error('Reload after changing projects.');if(!id)throw new Error('Select a saved project in Studio first.');const health=await api().json('/v1/health');if(!health.promptVersions)throw new Error('Restart the Python companion to enable prompt history.');const result=await api().post('/v1/prompts/list',{project:id});if(selected()!==id)throw new Error('Reload after changing projects.');setProject(id);setRegistry(result.registry);choose(result.registry,name);setStatus('Loaded '+result.source+(result.revision!==null?' · revision '+result.revision:'')+'.');}catch(e){setStatus((e as Error).message);}finally{setWorking(false);}}
 async function change(action:'edit'|'activate'|'default'){
  setWorking(true);try{if(!registry||selected()!==project)throw new Error('Reload prompt history after changing projects.');if(action==='edit'){const required:Record<string,string[]>={'scene-prompt-refinement.md':['{{context}}'],'story-generation.md':['{{topic}}'],'scene-generation.md':['{{story}}'],'visual-generation.md':['{{chunk}}','{{scenes}}','{{mode}}','{{seconds}}']};if(!(required[name]||[]).every(value=>content.includes(value)))throw new Error('Keep the generation placeholders in this prompt.');}
   const result=await api().post('/v1/prompts/'+action,{project,name,cloudRequired:!!projectId,expected:registry.prompts[name]?.active??null,content,version});if(selected()!==project)throw new Error('Prompt saved for the previous project. Load the current project again.');const field=document.getElementById(fields[name]) as HTMLTextAreaElement|null;if(field)field.value=result.result.content;
   const updated=await api().post('/v1/prompts/list',{project});setRegistry(updated.registry);choose(updated.registry,name);if(onSaved)await onSaved();setStatus('Prompt version saved. Completed audio and images retain their existing status.');
  }catch(e){setStatus((e as Error).message);}finally{setWorking(false);}
 }
 const prompt=registry?.prompts[name];
 const bindings=Object.values(registry?.bindings||{}).filter(binding=>binding.prompts[name]===version);
 return <Card title="Master prompt history" caption="Version the existing story, scene and visual templates. Stop production before editing. Earlier versions remain available; saving a prompt does not regenerate completed assets.">
 <Action onClick={load} disabled={working}>Load prompt history</Action><p role="status" className="hint mt-3">{status}</p>
 {registry&&<fieldset disabled={working} className="min-w-0 border-0 p-0"><p className="hint">Project: {project}</p><label className="field">Generation template<select aria-label="Generation template" value={name} onChange={e=>choose(registry,e.target.value)}>{Object.entries(registry.prompts).filter(([,v])=>!v.archived).map(([key])=><option key={key}>{key}</option>)}</select></label>
 <label className="field">Saved version<select aria-label="Saved prompt version" value={version} onChange={e=>{setVersion(e.target.value);setContent(prompt?.versions.find(v=>v.id===e.target.value)?.content||'');}}>{prompt?.versions.map(v=><option value={v.id} key={v.id}>Version {v.version}{v.id===prompt.active?' · active':''} · {v.created}</option>)}</select></label>
 <label className="field">Prompt content<textarea aria-label="Versioned prompt content" rows={14} value={content} onChange={e=>setContent(e.target.value)}/></label>
 <div className="row"><Action onClick={()=>change('edit')}>Save as new version</Action><Action onClick={()=>change('activate')} disabled={!version||version===prompt?.active}>Activate selected version</Action><Action onClick={()=>change('default')}>Restore saved default</Action></div>
 <p className="hint mt-3">{bindings.length} recorded generation attempts used this master version. Historical tasks created before version tracking remain unchanged.</p>{bindings.length>0&&<details className="disclosure"><summary>Generation references</summary><ul>{bindings.map(v=><li key={v.task+':'+v.attempt+':'+v.recorded}>{v.task} · attempt {v.attempt}</li>)}</ul></details>}
 </fieldset>}
 </Card>;
}
