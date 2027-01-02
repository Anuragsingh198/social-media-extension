const {spawnSync}=require('node:child_process'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const python=process.env.FLOW_TEST_PYTHON || path.join(root,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
for(const backend of ['node','python']) {
  const result=spawnSync(process.execPath,['--test','tests/companion.test.js'],{
    cwd:root,env:{...process.env,FLOW_TEST_BACKEND:backend,FLOW_TEST_PYTHON:python},stdio:'inherit'});
  if(result.status!==0) process.exit(result.status || 1);
}
const result=spawnSync(python,['-m','pytest','-c','apps/backend/pyproject.toml','apps/backend/tests','-q'],{cwd:root,stdio:'inherit'});
process.exit(result.status || (result.error?1:0));
