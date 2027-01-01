import type {WorkflowSnapshot} from '../runtime';
function Stage({title,done,total}: {title:string;done:number;total:number}) {
  return <div><div className="mb-2 flex justify-between text-xs"><span className="text-slate-300">{title}</span>
    <span className="tabular-nums text-slate-400">{total?`${done} / ${total}`:'Not planned yet'}</span></div>
    <div role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={total || 1} aria-valuenow={done}
      className="h-1.5 overflow-hidden rounded-full bg-slate-800"><div className="h-full rounded-full bg-teal-400 transition-[width] duration-300"
      style={{width:total?`${done/total*100}%`:'0%'}}/></div></div>;
}
export function Progress({snapshot}: {snapshot:WorkflowSnapshot}) {
  const audio=snapshot.tasks.filter(t=>t.kind==='audio'),visuals=snapshot.tasks.filter(t=>t.kind==='visual');
  return <section aria-label="Workflow progress" className="mb-4 rounded-2xl border border-slate-700/70 bg-slate-900/90 p-4">
    <div className="mb-4 flex items-center justify-between gap-3"><h2 className="text-sm font-semibold">Production progress</h2>
      <span className={`status-badge ${snapshot.busy?'status-running':''}`}>{snapshot.busy?'Running':snapshot.status.replaceAll('-',' ')}</span></div>
    <div className="grid2"><Stage title="Narration" done={audio.filter(t=>t.status==='done').length} total={audio.length}/>
      <Stage title="Visuals" done={visuals.filter(t=>t.status==='done').length} total={visuals.length}/></div>
    <p className="mt-3 text-[10px] text-slate-500">Saved tasks out of tasks discovered so far. The story determines the final count.</p>
    {!!snapshot.tasks.length && <details className="mt-4"><summary className="cursor-pointer text-xs text-slate-400">Individual tasks</summary>
      <ul className="mt-3 max-h-48 space-y-2 overflow-auto" aria-label="Task statuses">{snapshot.tasks.map(task=><li key={`${task.kind}:${task.id}`} className="flex items-center justify-between gap-2 text-xs">
        <span className="truncate font-mono text-slate-300">{task.id}</span><span className="status-badge">{task.status==='done'?'Saved':task.status==='inflight'?'In progress / verify':task.status}</span>
      </li>)}</ul></details>}
  </section>;
}
