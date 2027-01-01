// Read-only verification. This never rewrites state or submits generation work.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
async function hash(file) {return crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');}
async function verify(root,baseline) {
  let checkedFiles=0;
  if(baseline) {
    const files=JSON.parse(await fs.readFile(baseline,'utf8'));
    for(const entry of files) {
      const file=path.resolve(root,entry.path);
      if(!file.startsWith(path.resolve(root)+path.sep)) throw new Error('Invalid baseline path.');
      const stat=await fs.stat(file);
      if(stat.size!==entry.bytes || await hash(file)!==entry.sha256) throw new Error('A stored file differs from the backup inventory: '+entry.path);
      checkedFiles++;
    }
  }
  const projects=[];
  for(const item of await fs.readdir(path.join(root,'projects'),{withFileTypes:true})) {
    if(!item.isDirectory()) continue;
    const dir=path.join(root,'projects',item.name),state=JSON.parse(await fs.readFile(path.join(dir,'project-state.json'),'utf8'));
    const completed={audio:0,visuals:0};let uncertain=0;
    for(const [kind,entries] of [['audio',state.audio],['visuals',state.video]]) {
      for(const entry of Object.values(entries || {})) {
        if(entry.status==='inflight') uncertain++;
        if(entry.status!=='done') continue;
        const file=path.resolve(dir,entry.file || '');
        if(!file.startsWith(path.resolve(dir)+path.sep) || !(await fs.stat(file)).size) throw new Error('Invalid completed asset in '+item.name);
        completed[kind]++;
      }
    }
    if(state.render?.status==='complete' && !(await fs.stat(path.join(dir,'output','final.mp4'))).size)
      throw new Error('Completed render is missing for '+item.name);
    projects.push({id:state.id,version:state.version,status:state.status,completed,uncertain});
  }
  return {checkedFiles,projects};
}
if(require.main===module) {
  const args=process.argv.slice(2),option=name=>args[args.indexOf(name)+1];
  const root=args.includes('--root')?option('--root'):process.env.FLOW_STUDIO_HOME || path.join(__dirname,'../youtube-automation');
  verify(root,args.includes('--baseline')?option('--baseline'):null)
    .then(report=>console.log(JSON.stringify(report,null,2))).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={verify};
