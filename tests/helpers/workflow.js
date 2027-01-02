const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
function workflowHarness(state,overrides={}) {
  const elements=new Map(),calls=[];
  const element=id=>{
    if(!elements.has(id)) elements.set(id,{value:'',checked:false,files:[]});
    return elements.get(id);
  };
  const unexpected=async()=>{throw new Error('Unexpected generation or file mutation.');};
  const context=vm.createContext({console,Blob,URL,Date,confirm:()=>true,$:element,
    browserAutomation:{siteTab:(...args)=>context.siteTab(...args),browserTask:(...args)=>context.browserTask(...args),prepareFlowVisual:(...args)=>context.prepareFlowVisual(...args),generateVisual:(...args)=>context.generateVisual(...args)},
    studioLog:message=>calls.push(['log',message]),
    chrome:{storage:{local:{get:async()=>({})}},runtime:{sendMessage:unexpected},
      tabs:{sendMessage:unexpected},scripting:{executeScript:unexpected}},
    Companion:{exists:async()=>false,list:async()=>[],write:async(...args)=>calls.push(['write',...args]),
      post:unexpected,put:unexpected,text:unexpected},...overrides});
  const files=['studio-timing.js','visual-plan.js','json-repair.js','packages/domain/src/plans.js','apps/extension/src/services/assets.js','apps/extension/src/ui/media-review.js','apps/extension/src/services/workflow-core.js','pipeline.js'];
  for(const file of files) vm.runInContext(fs.readFileSync(path.join(__dirname,'../..',file),'utf8'),context,{filename:file});
  context.fixture=state;
  vm.runInContext("currentState=fixture;health={elevenLabsApi:false};",context);
  return {context,calls,element,evaluate:code=>vm.runInContext(code,context)};
}
const project=()=>({version:1,id:'project-1',title:'Test',settings:{},operations:{story:'done',scenes:'done'},
  logs:[],audio:{},video:{},attempts:{}});
module.exports={workflowHarness,project};
