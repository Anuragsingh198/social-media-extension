const {test}=require('node:test'),assert=require('node:assert/strict');
const {createAccess}=require('../companion/project-access');
test('an expired owner can release its own lease without affecting a replacement',()=>{
  const access=createAccess('/tmp/unused-flow-studio-test');
  const first=access.acquire('project','first');
  access.active('project').expires=Date.now()-1;
  assert.equal(access.active('project'),null);
  assert.throws(()=>access.checkWrite('project',first),/expired/);
  assert.doesNotThrow(()=>access.beginRelease('project',first));
  const second=access.acquire('project','second');
  assert.throws(()=>access.beginRelease('project',first),/replaced/);
  access.release('project',first);
  assert.equal(access.active('project').token,second);
});
test('authorized writes extend the lease and reservations block writes',()=>{
  const access=createAccess('/tmp/unused-flow-studio-test');
  const token=access.acquire('project','owner');
  access.active('project').expires=Date.now()+1000;
  access.checkWrite('project',token);
  assert.ok(access.active('project').expires>Date.now()+60000);
  access.reservations.add('project');
  assert.throws(()=>access.checkWrite('project',token),/syncing/);
});
