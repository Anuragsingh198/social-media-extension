import {useEffect,useState} from 'react';
import {workflowEvent,type WorkflowSnapshot} from '../runtime';
export function useWorkflow() {
  const [snapshot,setSnapshot]=useState<WorkflowSnapshot>({projectId:null,status:'ready',busy:false,tasks:[]});
  useEffect(()=>{
    const listener=(event:Event)=>setSnapshot((event as CustomEvent<WorkflowSnapshot>).detail);
    window.addEventListener(workflowEvent,listener);
    return ()=>window.removeEventListener(workflowEvent,listener);
  },[]);
  return snapshot;
}
