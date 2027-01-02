import {Component,useEffect,useState,type ReactNode} from 'react';
import {createRoot} from 'react-dom/client';
import {Guide} from './features/guide';
import {Profiles} from './features/profiles';
import {ProjectContext} from './features/project-context';
import {Storage} from './features/storage';
import {SceneRecovery} from './features/scene-recovery';
import {Prompts} from './features/prompts';
import {Workspace} from './features/workspace';
import {Progress} from './components/Progress';
import {useWorkflow} from './hooks/useWorkflow';
import {startRuntime} from './runtime';
import './theme.css';

class ErrorBoundary extends Component<{children:ReactNode},{failed:boolean}> {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render(){return this.state.failed?<div className="p-6" role="alert">Story Studio could not display this page. Your saved project files have not been changed. <a href="panel-legacy.html">Open the previous interface</a>.</div>:this.props.children;}
}
function App() {
  const [boot,setBoot]=useState<'loading'|'ready'|'error'>('loading'),[error,setError]=useState('');
  const snapshot=useWorkflow();
  const [tab,setTab]=useState('studio'),[syncStatus,setSyncStatus]=useState('');
  async function syncAll(){try{const {projectAccessSessions={}}=await chrome.storage.session.get('projectAccessSessions');const projects=Object.entries(projectAccessSessions as Record<string,string>).map(([id,session])=>({id,session}));if(!projects.length)throw new Error('Unlock the projects you want to synchronize first.');const api=(globalThis as any).Companion;const job=await api.post('/v1/storage/sync-all',{projects});for(;;){const state=await api.json('/v1/cloud/jobs/'+job.id);setSyncStatus('Sync All · '+state.progress+'%');if(state.status==='complete'){setSyncStatus(state.partial?'Some projects need attention: '+state.results.filter((r:any)=>r.status!=='complete').map((r:any)=>r.project+': '+r.error).join('; '):'All '+projects.length+' unlocked projects synchronized.');break;}if(['failed','interrupted'].includes(state.status))throw new Error(state.error);await new Promise(resolve=>setTimeout(resolve,1000));}}catch(e){setSyncStatus((e as Error).message);}}
  useEffect(()=>{let mounted=true;startRuntime().then(()=>{if(mounted)setBoot('ready');},e=>{if(mounted){setError(String(e.message));setBoot('error');}});return()=>{mounted=false;};},[]);
  return <div className="mx-auto max-w-3xl px-4 pb-8 pt-5 sm:px-6">
    <header className="mb-5 flex items-center gap-3"><div className="flex size-10 items-center justify-center rounded-xl bg-teal-400/10 font-semibold text-teal-300 ring-1 ring-teal-400/20" aria-hidden="true">S</div>
      <div className="min-w-0 flex-1"><h1 className="text-lg font-semibold tracking-tight">Story Studio</h1><p className="text-xs text-slate-400">Claude · ElevenLabs · Google Flow</p></div>
      <span className="rounded-full border border-slate-700 px-2 py-1 text-[10px] text-slate-400">STORY WORKSPACE</span>
    </header>
    <div className="workspace-navigation" role="tablist" aria-label="Workspace tabs">
      {[{label:'CREATE',items:[['studio','Studio'],['sceneRecovery','Scene Recovery'],['profiles','Profiles']]},{label:'PROJECT & MEDIA',items:[['projectContext','Project Context'],['cloudStorage','Cloud Storage'],['localStorage','Local Storage']]},{label:'TOOLS & HELP',items:[['prompts','Prompt History'],['guide','How to Use']]}].map(group=><div className="nav-group" key={group.label}><p className="eyebrow">{group.label}</p><div className="row">{group.items.map(([id,label])=><button key={id} role="tab" aria-selected={tab===id} onClick={()=>setTab(id)}>{label}</button>)}</div></div>)}
    </div><div className="workspace-toolbar"><span>One story. Saved progress. Connected media.</span><button disabled={boot!=='ready'} onClick={syncAll}>Sync All</button></div>{syncStatus&&<p role="status" className="info-banner">{syncStatus}</p>}
    {tab==='profiles'&&<Profiles/>}{tab==='projectContext'&&<ProjectContext/>}{tab==='guide'&&<Guide/>}{tab==='cloudStorage'&&<Storage location="cloud"/>}{tab==='localStorage'&&<Storage location="local"/>}
    {tab==='prompts'&&<Prompts/>}{tab==='sceneRecovery'&&<SceneRecovery/>}
    <div hidden={tab!=='studio'}>
    <nav aria-label="Studio navigation" className="sticky top-0 z-10 mb-4 flex gap-1 overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/95 p-1 backdrop-blur">
      {[['project','Project'],['execution','Production'],['timeline','Visuals'],['assets','Assets'],['activity','Activity']].map(([id,label])=><a key={id} href={`#${id}`} className="rounded-lg px-3 py-2 text-xs text-slate-300 transition hover:bg-slate-800 hover:text-white">{label}</a>)}
    </nav>
    {boot==='loading' && <p role="status" className="mb-4 animate-pulse text-xs text-teal-300">Opening your studio…</p>}
    {boot==='error' && <div role="alert" className="mb-4 rounded-xl border border-rose-700 bg-rose-950/50 p-4 text-sm text-rose-200">{error} <a href="panel-legacy.html">Open previous interface</a></div>}
    <Progress snapshot={snapshot}/>
    <fieldset disabled={boot!=='ready'} className="min-w-0 border-0 p-0"><Workspace/></fieldset>
    </div>
    <footer className="mt-6 text-center text-[11px] text-slate-500">Your projects stay in your companion folder, with MongoDB and R2 sync when linked.</footer>
  </div>;
}
const container=document.getElementById('root');
if(!container) throw new Error('Story Studio root is missing.');
createRoot(container).render(<ErrorBoundary><App/></ErrorBoundary>);
