export type TaskState={id:string;kind:'audio'|'visual';status:string};
export type WorkflowSnapshot={projectId:string|null;status:string;busy:boolean;tasks:TaskState[]};
export const workflowEvent='story-studio:workflow';
export const runtimeScripts=[
  'companion-client.js','studio-timing.js','visual-plan.js','apps/extension/src/adapters/browser.js',
  'studio-ui.js','json-repair.js','packages/domain/src/plans.js',
  'apps/extension/src/services/assets.js','apps/extension/src/ui/media-review.js','apps/extension/src/services/workflow-core.js','pipeline.js','apps/extension/src/ui/cloud.js'
] as const;
let startup:Promise<void>|undefined;
export function startRuntime():Promise<void> {
  if(startup) return startup;
  startup=(async()=>{
    if(!globalThis.chrome?.runtime?.id) throw new Error('Open Story Studio from the Chrome extension side panel.');
    for(const file of runtimeScripts) await new Promise<void>((resolve,reject)=>{
      const script=document.createElement('script');script.src=chrome.runtime.getURL(file);script.async=false;
      script.onload=()=>resolve();script.onerror=()=>reject(new Error('Could not load '+file+'. Reload the extension and reopen Story Studio.'));
      document.head.append(script);
    });
  })();
  return startup;
}
