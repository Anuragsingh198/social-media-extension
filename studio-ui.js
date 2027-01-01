const $ = id=>document.getElementById(id);
const timeNow=()=>new Date().toLocaleTimeString([], {hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'});
const studioLog=t=>{
  $('studioLog').textContent+=`[${timeNow()}] ${t}\n`;
  $('studioLog').scrollTop=$('studioLog').scrollHeight;
};
$('clearStudioLog').onclick=()=>{$('studioLog').textContent='';};

const browserAutomation=StudioBrowser.create({chrome,log:studioLog,canRun:()=>control==='run' && !leaseLost});
const {siteTab,prepareFlowVisual,browserTask,interruptCurrentWait,startLeaseChannel}=browserAutomation;
